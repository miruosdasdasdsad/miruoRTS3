import test from 'node:test';
import assert from 'node:assert/strict';
import { World, UNITS } from '../dist/engine.js';
import { productionFacilities, productionOrder, productionUnits, buildingWorkState, coreWorkState } from '../dist/production.js';

const advance = (w, seconds) => { for (let i = 0; i < Math.round(seconds * 30); i++) w.update(1 / 30); };
const pair = type => {
  const w = new World({ ai: false, rate: 0, terrain: [], obstacles: [], objectives: false, bases: [{x:370,y:800},{x:2030,y:800}] });
  w.addBuilding('power', 0, 500, 500);
  const buildingType = UNITS[type].producer;
  const a = w.addBuilding(buildingType, 0, 650, 700), b = w.addBuilding(buildingType, 0, 650, 1040);
  const [ca, cb] = w.cores(0).slice(1);
  assert.equal(w.assign(ca.id, a.id).ok, true); assert.equal(w.assign(cb.id, b.id).ok, true);
  advance(w, 8); assert.equal(ca.dock, a.id); assert.equal(cb.dock, b.id);
  return { w, a, b, ca, cb };
};

for (const type of ['infantry', 'tank']) {
  test(`two ${UNITS[type].producer} buildings continuously produce independently`, () => {
    const {w,a,b,ca,cb}=pair(type),d=UNITS[type];ca.energy=cb.energy=d.cost*3;
    assert.deepEqual(productionFacilities(w,type).map(e=>e.id),[a.id,b.id]);
    productionOrder(w,a.id,type);productionOrder(w,b.id,type);advance(w,.5);
    const job=structuredClone(b.job);w.undock(ca.id);
    assert.equal(a.job,null);assert.equal(ca.energy,d.cost*3);assert.deepEqual(b.job,job);
    advance(w,d.time*3+.5);assert.equal(w.stats[0].produced,3);assert.equal(cb.energy,0);
    assert.equal(a.productionType,type);assert.equal(b.productionType,type);
  });
}

test('one factory without a core or enough local energy never blocks another factory',()=>{
  for(const blockedBy of ['core','energy']){
    const {w,a,b,cb}=pair('infantry');if(blockedBy==='core')w.undock(cb.id);else cb.energy=44;
    productionOrder(w,a.id,'infantry');productionOrder(w,b.id,'infantry');advance(w,5);
    assert.equal(w.stats[0].produced,1);assert.equal(b.job,null);assert.equal(b.productionType,'infantry');
    assert.equal(productionFacilities(w,'infantry').length,2);
  }
});

test('destroyed producers reject stale choices and never redirect commands to another building',()=>{
  const {w,a,b,ca}=pair('infantry');productionOrder(w,a.id,'infantry');productionOrder(w,b.id,'infantry');advance(w,.5);
  const job=structuredClone(b.job),energy=ca.energy;w.damage(a,a.hp,{team:1});
  assert.equal(ca.dock,null);assert.equal(ca.energy,energy,'destruction does not refund unfinished work');
  assert.deepEqual(productionFacilities(w,'infantry').map(e=>e.id),[b.id]);
  assert.equal(productionOrder(w,a.id,'infantry').ok,false);assert.deepEqual(b.job,job);
});

test('production choices reject enemy buildings, incorrect producers and locked units without changing the active recipe',()=>{
  const {w,a}=pair('infantry'),enemy=w.addBuilding('barracks',1,1600,600);
  productionOrder(w,a.id,'infantry');advance(w,1);const job=structuredClone(a.job);
  for(const [id,type] of [[a.id,'tank'],[enemy.id,'infantry'],[a.id,'sniper']])assert.equal(productionOrder(w,id,type).ok,false);
  assert.deepEqual(a.job,job);assert.equal(a.productionType,'infantry');
  assert.equal(productionFacilities(w,'infantry').some(e=>e.id===enemy.id),false);
});

test('each producer lists its complete roster including advanced units',()=>{
  assert.deepEqual(productionUnits('barracks').sort(),['infantry','rocketeer','sniper','striker']);
  assert.deepEqual(productionUnits('factory').sort(),['artillery','heavyTank','scout','tank']);
  assert.deepEqual(productionUnits('power'),[]);
});

test('right clicking a recipe cannot pause, cancel or refund production',()=>{
  const {w,a,ca}=pair('infantry');productionOrder(w,a.id,'infantry');advance(w,1);
  const job=structuredClone(a.job),energy=ca.energy;productionOrder(w,a.id,'infantry',true);
  assert.deepEqual(a.job,job);assert.equal(ca.energy,energy);
});

test('work symbols distinguish local shortages, active work, idle and traveling cores',()=>{
  const {w,a,ca}=pair('infantry');
  assert.equal(coreWorkState(w,ca).kind,'idle');
  productionOrder(w,a.id,'infantry');ca.energy=0;
  assert.equal(buildingWorkState(w,a).kind,'energy');
  ca.energy=100;advance(w,.2);assert.equal(coreWorkState(w,ca).kind,'working');
  w.addBuilding('factory',0,950,600);w.addBuilding('factory',0,1100,600);w.addBuilding('factory',0,1250,600);
  assert.equal(buildingWorkState(w,a).kind,'power');
  w.undock(ca.id);assert.equal(buildingWorkState(w,a).kind,'core');assert.equal(coreWorkState(w,ca).kind,'free');
  w.assign(ca.id,a.id);assert.equal(coreWorkState(w,ca).kind,'moving');
});
