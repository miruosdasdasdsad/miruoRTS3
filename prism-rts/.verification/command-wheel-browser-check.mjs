import { spawn } from 'node:child_process'
import { mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'

const root=process.cwd(),output=path.join(root,'.verification'),profile=path.join(output,'chrome-command-wheel-profile')
await mkdir(output,{recursive:true})
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const server=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:'4182'},windowsHide:true,stdio:'ignore'})
const chrome=spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-timer-throttling','--disable-renderer-backgrounding','--remote-debugging-port=9232',`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:'ignore'})
let socket,cdp,evaluate,latest
const checks=[],screenshots=[],errors=[]
try{
  let tabs
  for(let i=0;i<60;i++){try{tabs=await(await fetch('http://127.0.0.1:9232/json/list')).json();if(tabs.some(t=>t.type==='page'))break}catch{}await wait(200)}
  assert.ok(tabs?.some(t=>t.type==='page'),'isolated Chrome available')
  socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl)
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})})
  const pending=new Map();let next=0
  socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result)}}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)})
  cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}))})
  evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
  const state=async()=>latest=await evaluate('window.__qaTools.read_battle_state.execute()')
  const click=selector=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw new Error('Unavailable: '+${JSON.stringify(selector)});e.click()})()`)
  const until=async(predicate,label,limit=18000)=>{const end=Date.now()+limit;while(Date.now()<end){const s=await state();if(predicate(s))return s;await wait(100)}throw new Error('Timeout: '+label)}
  const pause=value=>evaluate(`window.__qaTools.set_battle_paused.execute({paused:${value}})`)
  const shot=async name=>{await wait(180);const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(path.join(output,name),Buffer.from(r.data,'base64'));screenshots.push(name)}
  const mouse=(type,p,button='left',buttons)=>cdp('Input.dispatchMouseEvent',{type,...p,button,clickCount:1,...(buttons===undefined?{}:{buttons})})
  const mouseTap=async p=>{await mouse('mousePressed',p);await mouse('mouseReleased',p);await wait(70)}
  const touch=(type,points)=>cdp('Input.dispatchTouchEvent',{type,touchPoints:points.map((p,i)=>({...p,id:i+1,radiusX:3,radiusY:3,force:1}))})
  let camera
  const point=entity=>evaluate(`(()=>{const r=document.querySelector('#game').getBoundingClientRect();return{x:r.x+r.width/2+(${entity.x}-${camera.x})*${camera.z},y:r.y+r.height/2+(${entity.y}-${camera.y})*${camera.z}}})()`)
  const elementPoint=selector=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('Missing '+${JSON.stringify(selector)});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  const wheelButton=async label=>{
    const p=await evaluate(`(()=>{const e=[...document.querySelectorAll('.wheel-item')].find(b=>b.querySelector('strong').textContent===${JSON.stringify(label)});if(!e||e.disabled)throw new Error('Wheel item unavailable: '+${JSON.stringify(label)});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await mouseTap(p)
  }
  const open=async entity=>{await click('#deselect-btn');await mouseTap(await point(entity));assert.equal(await evaluate('document.querySelector("#command-wheel").hidden'),false,'building click opens wheel')}
  const coreAllocation=s=>s.entities.filter(e=>e.kind==='core').map(({id,dock,targetDock,energy,x,y,dest,orders})=>({id,dock,targetDock,energy,x,y,dest,orders}))
  await cdp('Page.enable');await cdp('Runtime.enable')
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false})
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"window.__labels=[];const ft=CanvasRenderingContext2D.prototype.fillText,cr=CanvasRenderingContext2D.prototype.clearRect;CanvasRenderingContext2D.prototype.clearRect=function(...a){if(this.canvas.id==='game')window.__labels=[];return cr.apply(this,a)};CanvasRenderingContext2D.prototype.fillText=function(t,...a){if(this.canvas.id==='game')window.__labels.push(String(t));return ft.call(this,t,...a)};const sr=CanvasRenderingContext2D.prototype.strokeRect;CanvasRenderingContext2D.prototype.strokeRect=function(...a){if(this.canvas.id==='minimap')window.__miniRect=[...a];return sr.apply(this,a)};window.__qaTools={};Object.defineProperty(document,'modelContext',{value:{registerTool(tool){window.__qaTools[tool.name]=tool;}}});"})
  await cdp('Page.navigate',{url:'http://127.0.0.1:4182/'})
  for(let i=0;i<60;i++){if(await evaluate('!!window.__qaTools?.read_battle_state'))break;await wait(100)}
  assert.deepEqual(errors,[],'no startup errors')
  assert.equal(await evaluate('!!document.querySelector(".sidebar")'),false,'sidebar removed from DOM')
  assert.equal(await evaluate('Math.round(document.querySelector("#game").getBoundingClientRect().width)===innerWidth'),true,'desktop battlefield fills former sidebar space')
  await click('#start-btn');await click('#debug-btn')
  await evaluate("for(const [id,value] of [['ai-enabled',false],['game-speed','4'],['energy-rate','100']]){const e=document.querySelector('#'+id);if(typeof value==='boolean')e.checked=value;else e.value=value;e.dispatchEvent(new Event('change'))}")
  await click('[data-close="debug-dialog"]')

  let s=await state();const hq=s.entities.find(e=>e.team===0&&e.type==='hq'),cores=s.entities.filter(e=>e.team===0&&e.kind==='core')
  camera={x:hq.x,y:hq.y,z:.66};await click('#home-btn')
  const entity=(s,id)=>s.entities.find(e=>e.id===id)
  const place=async(type,label,x,y)=>{
    await open(hq);await wheelButton(label)
    await until(s=>entity(s,hq.id).buildJob?.remaining===0,type+' ready')
    await wheelButton(label);await mouseTap(await point({x,y}))
    return(await until(s=>s.entities.some(e=>e.team===0&&e.type===type&&Math.abs(e.x-x)<3),type+' placed')).entities.find(e=>e.team===0&&e.type===type&&Math.abs(e.x-x)<3)
  }
  await place('power','电场',hq.x+180,hq.y-210)
  const barracks=await place('barracks','兵营',hq.x+330,hq.y-20)
  const second=await place('barracks','兵营',hq.x+200,hq.y+230)
  const academy=await place('academy','战术学院',hq.x+430,hq.y-220)
  await place('factory','战车工厂',hq.x+440,hq.y+170)
  await pause(true);await click('#debug-btn')
  await evaluate("document.querySelector('#energy-rate').value='0';document.querySelector('#energy-rate').dispatchEvent(new Event('change'))")
  await click('[data-close="debug-dialog"]')
  const dock=async(core,building)=>{
    await click(`[data-core="${core.id}"]`);await click('#home-btn');await mouseTap(await point(building));await pause(false)
    await until(s=>entity(s,core.id).dock===building.id,'core docked');await pause(true)
  }
  await dock(cores[1],barracks);await dock(cores[2],second)
  assert.equal(await evaluate("document.querySelectorAll('#cores .core-card').length"),3)
  assert.equal(await evaluate("/[\\p{Script=Han}A-Za-z]/u.test(document.querySelector('#cores').textContent)"),false,'ledger contains only symbols and digits')
  assert.equal(await evaluate("!!document.querySelector('.sidebar,#object-info,#tech-popover,#log-popover,[data-production-toggle],[data-research-toggle]')"),false)
  checks.push('full-width battlefield has a permanent symbol-only per-core ledger and no detail, history, global technology or production pause controls')

  await open(barracks);await wheelButton('棱镜步兵');await open(second);await wheelButton('狙击手')
  await pause(false);await until(s=>entity(s,barracks.id).job&&entity(s,second.id).job,'two continuous recipes begin');await pause(true)
  s=await state();const firstCycle=entity(s,barracks.id).productionCycle
  await pause(false);await until(s=>entity(s,barracks.id).productionCycle>=firstCycle+2&&entity(s,barracks.id).job?.paidCost===45,'two units produced and next cycle paid');await pause(true)
  s=await state();assert.equal(entity(s,barracks.id).productionType,'infantry');assert.equal(entity(s,second.id).productionType,'sniper')
  assert.equal('queue' in entity(s,barracks.id),false)
  await open(barracks);const job=structuredClone(entity(await state(),barracks.id).job),balance=entity(await state(),cores[1].id).energy
  assert.equal(job?.paidCost,45,'refund test starts with an unfinished paid unit')
  for(let i=0;i<4;i++)await wheelButton('棱镜步兵')
  assert.deepEqual(entity(await state(),barracks.id).job,job);assert.equal(entity(await state(),cores[1].id).energy,balance)
  await wheelButton('火箭兵');s=await state()
  assert.equal(entity(s,barracks.id).job,null);assert.equal(entity(s,barracks.id).productionType,'rocketeer');assert.equal(entity(s,cores[1].id).energy,balance+45)
  await pause(false);await until(s=>entity(s,barracks.id).job?.type==='rocketeer','new recipe starts');await pause(true)
  checks.push('one selection loops production; repeated selection adds no orders; changing units immediately refunds the unfinished old unit')
  await click('#deselect-btn');await click('#deselect-btn');await mouseTap(await point(barracks));await wait(200)
  assert.equal(await evaluate(`window.__labels.includes('◇'+${entity(await state(),cores[1].id).energy})`),true,'selected building balance is painted on map')
  assert.equal(await evaluate(`window.__labels.includes('${barracks.maxHp}/${barracks.maxHp}')`),true,'selected building health is painted numerically')
  assert.equal(await evaluate("window.__labels.some(t=>/伤害|射程|速度|视野|圈内兵力|累计核心/.test(t))"),false)
  await shot('command-wheel-desktop.png')

  const drag=async(building,target,touching=false,cancel=false)=>{
    await click('#deselect-btn');await click('#deselect-btn');const start=await point(building),before=coreAllocation(await state())
    if(touching)await touch('touchStart',[start]);else await mouse('mousePressed',start)
    await wait(460);assert.equal(await evaluate('document.querySelector("#command-wheel").hidden'),false)
    assert.deepEqual(coreAllocation(await state()),before)
    const outside=await evaluate("(()=>{const r=document.querySelector('#command-wheel').getBoundingClientRect();return{x:r.right+10,y:r.y+r.height/2}})()")
    if(touching)await touch('touchMove',[outside]);else await mouse('mouseMoved',outside,'left',1)
    const dest=await point(target)
    if(touching)await touch('touchMove',[dest]);else await mouse('mouseMoved',dest,'left',1)
    assert.equal(await evaluate('document.querySelector("#core-drag-status").hidden'),false)
    assert.deepEqual(coreAllocation(await state()),before,'preview cannot refund or unplug a core')
    if(cancel){if(touching)await touch('touchCancel',[]);else{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await mouse('mouseReleased',dest)}assert.deepEqual(coreAllocation(await state()),before)}
    else if(touching)await touch('touchEnd',[]);else await mouse('mouseReleased',dest)
  }
  await click('#home-btn');const ground={x:hq.x+500,y:hq.y+350}
  await drag(barracks,ground,false,true)
  s=await state();const paidUnit=entity(s,barracks.id).job.paidCost,unitBalance=entity(s,cores[1].id).energy
  await drag(barracks,ground)
  s=await state();assert.equal(entity(s,barracks.id).job,null);assert.equal(entity(s,cores[1].id).energy,unitBalance+paidUnit)
  await dock(cores[1],barracks)
  await until(s=>entity(s,barracks.id).job,'production restarts after return')
  assert.ok(entity(await state(),barracks.id).job.remaining>4,'new rocketeer starts with full duration')
  checks.push('actual core drag refunds unfinished unit work on commit; cancelled previews preserve it; returning a core restarts the chosen recipe from zero')

  await dock(cores[2],academy);await open(academy);await wheelButton('棱镜火控')
  await pause(false);await until(s=>entity(s,academy.id).researchJob.remaining<16,'research advances');await pause(true)
  const researchBalance=entity(await state(),cores[2].id).energy
  await drag(academy,ground)
  s=await state();assert.equal(entity(s,academy.id).researchJob,null);assert.equal(entity(s,cores[2].id).energy,researchBalance+180)
  await dock(cores[2],academy);await open(academy);await wheelButton('棱镜火控')
  assert.equal(entity(await state(),academy.id).researchJob.remaining,18)
  await pause(false);await until(s=>s.technologies[0].includes('academy'),'new research completes');await pause(true)
  await open(academy);assert.equal(await evaluate('document.querySelector("#wheel-state").textContent'),'✓')
  checks.push('unplugging research fully refunds and discards progress; a new choice restarts at full time; completed status lives on the building wheel')

  await click('#home-btn');await click('#debug-btn');await click('#spawn-infantry');await click('[data-close="debug-dialog"]');await click('#deselect-btn')
  const boxStart=await point(hq),boxEnd=await point({x:hq.x+240,y:hq.y+240}),beforeBox=coreAllocation(await state())
  await mouse('mousePressed',boxStart);await mouse('mouseMoved',boxEnd,'left',1);await mouse('mouseReleased',boxEnd)
  assert.ok((await state()).selection.length>=5);assert.deepEqual(coreAllocation(await state()),beforeBox)
  assert.equal(await evaluate('document.querySelector("#command-wheel").hidden'),true)
  assert.equal(await evaluate('document.querySelector("#select-type").hidden||document.querySelector("#waypoints-btn").hidden'),false)
  checks.push('pre-hold desktop dragging box-selects; extra troop commands appear in the bottom bar')
  await click('#help-btn');assert.equal(await evaluate('document.querySelectorAll("#unit-reference tbody tr").length'),8);await click('[data-close="help-dialog"]')

  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});await wait(200);await click('#home-btn');await click('#deselect-btn');await click('#deselect-btn')
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
  const start=await point(hq),before=coreAllocation(await state())
  await touch('touchStart',[start]);await wait(460);await shot('command-wheel-mobile-portrait.png')
  assert.deepEqual(coreAllocation(await state()),before)
  const sector=await evaluate("(()=>{const e=[...document.querySelectorAll('.wheel-item')].find(e=>e.querySelector('strong').textContent==='电场');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()")
  await touch('touchMove',[sector]);await touch('touchEnd',[]);assert.equal(entity(await state(),hq.id).buildJob.type,'power')
  const buildBalance=entity(await state(),cores[0].id).energy
  await drag(hq,{x:hq.x+100,y:hq.y+260},true,true)
  assert.equal(entity(await state(),hq.id).buildJob.type,'power')
  await drag(hq,{x:hq.x+100,y:hq.y+260},true)
  s=await state();assert.equal(entity(s,hq.id).buildJob,null);assert.equal(entity(s,cores[0].id).energy,buildBalance+120)
  await dock(cores[0],hq)
  checks.push('portrait trusted touch selects inside the wheel; pulling out the yard core refunds and clears unfinished construction')

  await click('#home-btn');await click('#deselect-btn');await click('#deselect-btn')
  const holdPoint=await point(hq),cancelBefore=coreAllocation(await state())
  await touch('touchStart',[holdPoint]);await wait(460)
  await touch('touchStart',[holdPoint,{x:holdPoint.x+80,y:holdPoint.y-60}]);await touch('touchEnd',[])
  assert.deepEqual(coreAllocation(await state()),cancelBefore);assert.equal(entity(await state(),hq.id).buildJob,null)
  assert.equal(await evaluate('document.querySelector("#command-wheel").hidden'),true)
  await touch('touchStart',[holdPoint]);await touch('touchMove',[{x:holdPoint.x+60,y:holdPoint.y+25}]);await touch('touchEnd',[])
  assert.deepEqual(coreAllocation(await state()),cancelBefore)
  await click('#home-btn');await click('#select-army');await wait(180)
  const visibleControls=await evaluate("[...document.querySelectorAll('.command-bar button:not([hidden])')].map(e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,right:r.right,bottom:r.bottom}})")
  assert.equal(visibleControls.length,6);assert.ok(visibleControls.every(r=>r.x>=0&&r.right<=390&&r.bottom<=844))
  await shot('continuous-production-mobile-controls.png')
  checks.push('portrait layout has six usable troop commands without overflow; two-finger and pre-hold panning cancel safely')
  await cdp('Emulation.setDeviceMetricsOverride',{width:320,height:710,deviceScaleFactor:1,mobile:true});await wait(200)
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
  assert.equal(await evaluate("(()=>{const a=document.querySelector('#cores').getBoundingClientRect(),b=document.querySelector('#capture-hud').getBoundingClientRect();return a.right<=b.left})()"),true)
  await shot('continuous-production-mobile-narrow.png')
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await wait(150)


  await click('#deselect-btn');await click('#deselect-btn');await click('#home-btn')
  const corner={x:20,y:120}
  const center=await point(hq),panFrom={x:300,y:600},panTo={x:300+corner.x-center.x,y:600+corner.y-center.y}
  await touch('touchStart',[panFrom]);await touch('touchMove',[panTo]);await touch('touchEnd',[])
  await touch('touchStart',[corner]);await wait(460);await touch('touchMove',[{x:corner.x+4,y:corner.y+4}])
  assert.equal(await evaluate('document.querySelector("#command-wheel").hidden'),false,'corner reaches the battlefield below the core strip')
  assert.equal(await evaluate('document.querySelector("#core-drag-status").hidden'),true)
  assert.equal(await evaluate("(()=>{const r=document.querySelector('#command-wheel').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})()"),true)
  await shot('command-wheel-mobile-edge.png');await touch('touchCancel',[])
  checks.push('a wheel clamped inward at a screen corner cannot accidentally pull a core')

  await cdp('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:1,mobile:true});await wait(200);await click('#home-btn');await click('#deselect-btn');await click('#deselect-btn')
  await open(hq);await wheelButton('电场');const swapBefore=await state(),hqMoney=entity(swapBefore,cores[0].id).energy,bCore=entity(swapBefore,barracks.id).core,bJob=entity(swapBefore,barracks.id).job
  await drag(hq,barracks,true)
  s=await state();assert.equal(entity(s,hq.id).buildJob,null);assert.equal(entity(s,barracks.id).job,null)
  assert.equal(entity(s,cores[0].id).energy,hqMoney+120);assert.equal(entity(s,bCore).energy,entity(swapBefore,bCore).energy+(bJob?.paidCost||0))
  await pause(false);await until(s=>entity(s,cores[0].id).dock===barracks.id&&entity(s,bCore).dock===hq.id,'swapped cores arrive');await pause(true)
  await click('#home-btn');await open(hq);await shot('command-wheel-mobile-landscape.png')
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true)
  assert.equal(await evaluate("(()=>{const r=document.querySelector('#command-wheel').getBoundingClientRect(),c=document.querySelector('#game').getBoundingClientRect();return r.left>=c.left&&r.right<=c.right&&r.top>=c.top&&r.bottom<=c.bottom})()"),true)
  await drag(hq,{x:hq.x+180,y:hq.y+100},true,true)
  checks.push('landscape core swap refunds both unfinished tasks, retains reservations and travel, and fits the whole wheel in the battlefield')
  await click('#home-btn');await click('#deselect-btn');await click('#deselect-btn')
  const edgeStart=await point(hq),edgeAllocation=coreAllocation(await state())
  await touch('touchStart',[edgeStart]);await wait(460)
  const outer=await evaluate("(()=>{const r=document.querySelector('#command-wheel').getBoundingClientRect();return{x:r.right+10,y:r.y+r.height/2}})()")
  await touch('touchMove',[outer]);const miniBefore=await evaluate('window.__miniRect')
  const edgePoint=await evaluate("(()=>{const r=document.querySelector('#game').getBoundingClientRect();return{x:r.right-2,y:r.y+r.height/2}})()")
  await touch('touchMove',[edgePoint]);await wait(350)
  const miniAfter=await evaluate('window.__miniRect');assert.ok(Math.abs(miniBefore[0]-miniAfter[0])>.2,'edge drag pans the actual minimap viewport')
  assert.deepEqual(coreAllocation(await state()),edgeAllocation);await touch('touchCancel',[])
  checks.push('edge core drag pans the real viewport without committing or refunding the previewed task')

  assert.deepEqual(errors,[],'no browser runtime exceptions')
  await writeFile(path.join(output,'command-wheel-browser-report.json'),JSON.stringify({passed:true,checks,screenshots,errors},null,2))
  console.log(JSON.stringify({passed:true,checks,screenshots,errors}))
}catch(error){
  await writeFile(path.join(output,'command-wheel-browser-report.json'),JSON.stringify({passed:false,message:error.message,stack:error.stack,checks,screenshots,errors,lastState:latest},null,2))
  if(cdp)try{const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(path.join(output,'command-wheel-failure.png'),Buffer.from(r.data,'base64'))}catch{}
  console.error(error);process.exitCode=1
}finally{
  if(cdp)try{await cdp('Browser.close')}catch{}
  socket?.close();chrome.kill();server.kill();await wait(700)
  const resolved=await realpath(profile).catch(()=>null),parent=await realpath(output)
  if(resolved===path.join(parent,'chrome-command-wheel-profile')&&resolved.startsWith(path.resolve(root)+path.sep))await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
