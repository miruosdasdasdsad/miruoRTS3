import test from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../dist/engine.js'
import { productionOrder } from '../dist/production.js'

const advance=(w,seconds)=>{for(let i=0;i<Math.round(seconds*30);i++)w.update(1/30)}
function fixture(){
  const w=new World({ai:false,rate:0,objectives:false,terrain:[],obstacles:[],bases:[{x:370,y:800},{x:2030,y:800}],balance:{economy:{basePower:100}}})
  const a=w.addBuilding('barracks',0,650,800),b=w.addBuilding('barracks',0,650,1100),[hqCore,ca,cb]=w.cores(0)
  for(const [core,building] of [[ca,a],[cb,b]]){w.assign(core.id,building.id);core.energy=1000}
  hqCore.energy=1000;advance(w,10)
  return {w,a,b,ca,cb,hqCore}
}

test('one choice continuously produces multiple units without storing waiting orders',()=>{
  const {w,a,ca}=fixture();productionOrder(w,a.id,'infantry');advance(w,12.3)
  assert.equal(w.stats[0].produced,3)
  assert.equal(a.productionType,'infantry');assert.equal('queue' in a,false)
  assert.ok(a.job);assert.equal(ca.energy,1000-45*4)
})

test('reselecting the active recipe preserves its current progress and balance',()=>{
  const {w,a,ca}=fixture();productionOrder(w,a.id,'infantry');advance(w,1)
  const job=structuredClone(a.job),energy=ca.energy
  for(let i=0;i<15;i++)assert.equal(productionOrder(w,a.id,'infantry').ok,true)
  assert.deepEqual(a.job,job);assert.equal(ca.energy,energy)
})

test('switching recipes immediately refunds the old task and never finishes an old unit',()=>{
  const {w,a,b,ca,cb}=fixture();w.addBuilding('academy',0,1000,500)
  productionOrder(w,a.id,'infantry');productionOrder(w,b.id,'infantry');advance(w,3)
  const other=structuredClone(b.job),otherEnergy=cb.energy
  productionOrder(w,a.id,'rocketeer')
  assert.equal(ca.energy,1000);assert.equal(a.job,null);assert.equal(a.productionType,'rocketeer')
  assert.deepEqual(b.job,other);assert.equal(cb.energy,otherEnergy)
  advance(w,1.1);assert.equal(a.job.type,'rocketeer');assert.equal(ca.energy,910)
  assert.equal(w.all(0,'unit').filter(u=>u.type==='infantry').length,1)
})

test('unplugging each unfinished task refunds its payer and discards all elapsed progress',()=>{
  for(const kind of ['build','unit','research']){
    const {w,a,ca,hqCore}=fixture(),building=kind==='build'?w.base(0):kind==='research'?w.addBuilding('academy',0,1000,700):a
    const core=kind==='build'?hqCore:ca
    if(kind==='research'){w.assign(core.id,building.id);advance(w,8)}
    const energy=core.energy
    if(kind==='build')w.startBuilding(0,'power')
    if(kind==='unit')productionOrder(w,a.id,'infantry')
    if(kind==='research')w.research(building.id)
    advance(w,1)
    const key=kind==='build'?'buildJob':kind==='research'?'researchJob':'job',job=building[key]
    assert.ok(job.remaining<job.total)
    w.undock(core.id)
    assert.equal(building[key],null);assert.equal(core.energy,energy);assert.equal(job.paidCost,0)
    w.undock(core.id);assert.equal(core.energy,energy,'unplug is idempotent')
    w.assign(core.id,building.id);advance(w,2)
    if(kind==='unit'){assert.ok(a.job.remaining>2);assert.equal(w.stats[0].produced,0)}
    else assert.equal(building[key],null,'cancelled build and research require a fresh choice')
  }
})

test('ready construction and completed research survive unplugging without a refund',()=>{
  const {w,hqCore}=fixture(),hq=w.base(0)
  w.startBuilding(0,'power');advance(w,6.2);const energy=hqCore.energy,job=hq.buildJob
  assert.equal(job.remaining,0);w.undock(hqCore.id)
  assert.equal(hq.buildJob,job);assert.equal(hqCore.energy,energy)
  assert.equal(w.deployBuilding(0,'power',550,570).ok,true)
})

test('swapping two active production cores refunds both payers before travel and restarts from full duration',()=>{
  const {w,a,b,ca,cb}=fixture()
  productionOrder(w,a.id,'infantry');productionOrder(w,b.id,'infantry');advance(w,2)
  assert.equal(w.assign(ca.id,b.id,{swap:true}).ok,true)
  assert.equal(a.job,null);assert.equal(b.job,null);assert.equal(ca.energy,1000);assert.equal(cb.energy,1000)
  assert.equal(w.stats[0].spent,0);advance(w,1)
  assert.equal(a.job,null);assert.equal(b.job,null)
  for(let i=0;i<300&&!(ca.dock===b.id&&cb.dock===a.id);i++)w.update(1/30)
  assert.equal(ca.dock,b.id);assert.equal(cb.dock,a.id)
  assert.ok(a.job&&b.job);assert.equal(w.stats[0].produced,0)
})

test('local energy and population shortages wait without forgetting the selected recipe',()=>{
  const {w,a,ca}=fixture();ca.energy=44;productionOrder(w,a.id,'infantry');advance(w,2)
  assert.equal(a.job,null);assert.equal(ca.energy,44);assert.equal(a.productionType,'infantry')
  for(let i=0;i<60;i++)w.addUnit('infantry',0,1100+i%10*35,1300+Math.floor(i/10)*35)
  ca.energy=90;advance(w,1);assert.equal(a.job,null);assert.equal(ca.energy,90)
  w.all(0,'unit')[0].hp=0;advance(w,.2);assert.equal(a.job.type,'infantry');assert.equal(ca.energy,45)
})
