// Run from prism-rts. CHROME_PATH may point at a local Chrome/Chromium executable.
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const profile = await mkdtemp(join(tmpdir(),'prism-touch-'))
const executable = process.env.CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'chromium')
const launch = (exe,args,env) => spawn(exe,args,{env,windowsHide:true,stdio:'ignore'})
const server = launch(process.execPath,['server.mjs'],{...process.env,PORT:'4185'})
const chrome = launch(executable,['--headless=new','--disable-gpu','--no-first-run','--disable-background-timer-throttling','--disable-renderer-backgrounding','--remote-debugging-port=9235','--user-data-dir='+profile,'about:blank'])
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
const checks = [], screenshots = [], errors = [], layouts = []
let socket, cdp
const report = {passed:false,checks,layouts,screenshots,errors}
for (const proc of [chrome,server]) proc.on('error',err => errors.push(err.message))
async function shot(name) {
  await wait(140)
  const file = 'mobile-'+name+'.png'
  const r = await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await writeFile(join('.verification',file),Buffer.from(r.data,'base64'))
  screenshots.push(file)
}

try {
  let tab
  for (let i=0;i<60 && !tab && !errors.length;i++) {
    try { tab = (await (await fetch('http://127.0.0.1:9235/json/list')).json()).find(t => t.type === 'page') } catch {}
    await wait(150)
  }
  assert.ok(tab,'isolated Chrome startup: '+errors.join(', '))
  socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve,reject) => { socket.onopen = resolve; socket.onerror = reject })
  const pending = new Map()
  let seq = 0
  socket.onclose = () => {
    for (const {reject} of pending.values()) reject(new Error('Chrome disconnected'))
    pending.clear()
  }
  socket.onmessage = ({data}) => {
    const m = JSON.parse(data)
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
    if (!pending.has(m.id)) return
    const {resolve,reject} = pending.get(m.id)
    pending.delete(m.id)
    if (m.error) reject(new Error(m.error.message))
    else resolve(m.result)
  }
  cdp = (method,params={}) => new Promise((resolve,reject) => {
    const id = ++seq
    pending.set(id,{resolve,reject})
    socket.send(JSON.stringify({id,method,params}))
  })
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  await cdp('Page.enable')
  await cdp('Runtime.enable')
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.qa={}
    Object.defineProperty(document,'modelContext',{value:{registerTool(t){qa[t.name]=t}}})
    const stroke=CanvasRenderingContext2D.prototype.strokeRect
    CanvasRenderingContext2D.prototype.strokeRect=function(...args){
      if(this.canvas.id==='minimap') qa.viewport=args
      return stroke.apply(this,args)
    }`})
  const until = async (test,reason) => {
    for (let i=0;i<100;i++) { if (await test()) return; await wait(100) }
    throw new Error(reason)
  }
  const state = () => evaluate('qa.read_battle_state.execute()')
  const pause = value => evaluate('qa.set_battle_paused.execute({paused:'+value+'})')
  const metrics = async (width,height,mobile=true,deviceScaleFactor=1) => {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile})
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:mobile,maxTouchPoints:5})
    await wait(180)
  }
  const load = async () => {
    await cdp('Page.navigate',{url:'http://127.0.0.1:4185/'})
    await until(() => evaluate('!!window.qa?.read_battle_state && !!qa.viewport'),'game not loaded')
    await wait(420)
  }
  const center = selector => evaluate(`(()=>{
    const e=document.querySelector('${selector}'),r=e.getBoundingClientRect()
    const x=r.left+r.width/2,y=r.top+r.height/2
    if(!r.width||e.disabled||!e.contains(document.elementFromPoint(x,y)))throw Error('Control obstructed: ${selector}')
    return {x,y}
  })()`)
  const camera = () => evaluate(`(()=>{
    const [x,y,w,h]=qa.viewport,m=document.querySelector('#minimap'),r=document.querySelector('#game').getBoundingClientRect()
    return {x:(x+w/2)*3600/m.width,y:(y+h/2)*2400/m.height,z:r.width*m.width/(3600*w),cx:r.left+r.width/2,cy:r.top+r.height/2}
  })()`)
  const project = (c,u) => ({x:c.cx+(u.x-c.x)*c.z,y:c.cy+(u.y-c.y)*c.z})
  const move = (p,x,y) => ({x:p.x+x,y:p.y+y})
  const input = (type,...points) => cdp('Input.dispatchTouchEvent',{type,touchPoints:points.map((p,i)=>({id:i+1,force:1,radiusX:4,radiusY:4,...p}))})
  const down = (...points) => input('touchStart',...points)
  const drag = (...points) => input('touchMove',...points)
  const up = async () => { await input('touchEnd'); await wait(60) }
  const tap = async p => { await down(p); await up() }
  const press = async selector => tap(await center(selector))
  const mouse = (type,p,button='left',buttons=1) => cdp('Input.dispatchMouseEvent',{type,...p,button,buttons,clickCount:1})
  const click = async p => { await mouse('mousePressed',p); await mouse('mouseReleased',p,'left',0); await wait(80) }
  const own = (s,kind) => s.entities.filter(e => e.team === 0 && e.kind === kind)
  const spawnArmy = () => evaluate(`document.querySelector('#debug-btn').click()
    document.querySelector('#spawn-infantry').click()
    document.querySelector('#debug-dialog').close()`)
  const selected = async () => (await state()).selection.sort((a,b) => a-b)
  const army = async () => own(await state(),'unit')
  const selectionAndOrders = async () => {
    const s = await state()
    return {selection:s.selection,units:own(s,'unit'),cores:own(s,'core')}
  }
  const close = (a,b,tolerance=.5) => assert.ok(Math.abs(a-b)<tolerance,a+' should be near '+b)
  const checkLayout = async (width,height) => {
    const result = await evaluate(`(()=>{
      const buttons=[...document.querySelectorAll('.field-dock button:not([hidden]),#capture-hud,.core-card,#pause-btn')]
      const sizes=buttons.map(e=>{
        const r=e.getBoundingClientRect()
        const top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
        return {id:e.id,w:r.width,h:r.height,covered:!e.contains(top)||r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight}
      })
      return {width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth,
        count:sizes.length,minWidth:Math.floor(Math.min(...sizes.map(s=>s.w))),minHeight:Math.floor(Math.min(...sizes.map(s=>s.h))),
        blocked:sizes.filter(s=>s.covered)}
    })()`)
    layouts.push(result)
    assert.equal(result.width,width)
    assert.equal(result.height,height)
    assert.equal(result.overflow,false)
    assert.deepEqual(result.blocked,[])
    assert.equal(result.count,19)
    assert.ok(result.minHeight>=42 && result.minWidth>=42,JSON.stringify(result))
  }
  await metrics(1440,960,false)
  await load()
  await click(await center('#start-btn'))
  await pause(true)
  await spawnArmy()
  await click(await center('#deselect-btn'))
  let c = await camera(), units = await army(), first = project(c,units[0])
  await mouse('mousePressed',move(first,-18,-20))
  await mouse('mouseMoved',move(first,90,54))
  await mouse('mouseReleased',move(first,90,54),'left',0)
  assert.equal((await selected()).length,5)
  await click(move(first,150,-110))
  assert.ok((await army()).every(u => u.dest))
  await shot('desktop')
  await mouse('mousePressed',first,'right',2)
  await mouse('mouseReleased',first,'right',0)
  assert.deepEqual(await selected(),[])
  assert.ok((await army()).every(u => u.dest))
  checks.push('Desktop box, orders and right click preserve existing routes')

  await metrics(390,844,true,2)
  await load()
  await press('#start-btn')
  await pause(true)
  await spawnArmy()
  await checkLayout(390,844)
  c = await camera()
  units = await army()
  first = project(c,units[0])
  const ids = units.map(u => u.id), hq = own(await state(),'building')[0], home = project(c,hq)
  await press('#deselect-btn')
  await down(first); await drag(move(first,7,2)); await up()
  assert.deepEqual(await selected(),[ids[0]])
  await tap(move(first,3,-2))
  assert.deepEqual(await selected(),ids)
  checks.push('Small finger jitter selects one and a second tap selects the visible type')
  const a = move(first,-12,-15), b = move(first,35,10)
  await down(a); await wait(410); await drag(b)
  await shot('box')
  await up()
  assert.deepEqual(await selected(),ids.slice(0,2))
  await press('#add-btn')
  assert.equal(await evaluate("document.querySelector('#add-btn').getAttribute('aria-pressed')"),'true')
  await tap(first)
  assert.deepEqual(await selected(),[ids[1]])
  await tap({x:290,y:330})
  assert.ok((await army()).every(u => !u.dest))
  await down(move(first,-12,13)); await drag(move(first,38,35)); await up()
  assert.deepEqual(await selected(),[ids[1],ids[3],ids[4]])
  await press('#add-btn')
  await press('#box-btn')
  await down(move(first,-16,-13)); await drag(move(first,62,40)); await up()
  assert.deepEqual(await selected(),ids)
  await down({x:260,y:280}); await wait(410); await drag({x:330,y:340}); await up()
  assert.deepEqual(await selected(),ids)
  checks.push('Hold selection, direct box, additive toggle, empty rectangle and guarded ground taps')

  await press('#attack-btn')
  await tap({x:320,y:345})
  assert.ok((await army()).every(u => u.stance==='attack' && u.dest))
  await press('#waypoints-btn')
  await tap({x:300,y:475})
  await tap({x:250,y:535})
  assert.ok((await army()).every(u => u.orders.length===2))
  await press('#cancel-mode')
  const before = await selectionAndOrders()
  await down(home); await drag(move(home,45,30)); await up()
  const pan = await camera()
  close(pan.x,c.x-45/c.z)
  assert.deepEqual(await selectionAndOrders(),before)
  const pa = {x:115,y:255}, pb = {x:235,y:255}
  await down(pa); await down(pa,pb)
  await drag(move(pa,-10,25),move(pb,50,25))
  await wait(110)
  const zoom = await camera()
  close(zoom.z,pan.z*1.5,.001)
  close(zoom.x+(195-zoom.cx)/zoom.z,pan.x+(175-pan.cx)/pan.z)
  close(zoom.y+(280-zoom.cy)/zoom.z,pan.y+(255-pan.cy)/pan.z)
  await down(move(pa,-10,25),move(pb,50,25),{x:300,y:360})
  await drag(move(pa,-10,25),move(pb,50,25),{x:250,y:375})
  await up()
  assert.deepEqual(await selectionAndOrders(),before)
  close((await camera()).z,zoom.z,.001)
  checks.push('Attack and two queued orders survive pre-hold pan, translated pinch and a third finger')
  const map = await center('#minimap')
  await down(move(map,-30,0)); await drag(move(map,30,0)); await up()
  assert.ok((await camera()).x>2250)
  assert.deepEqual(await selectionAndOrders(),before)
  await press('#focus-btn')
  close((await camera()).x,units.reduce((n,u)=>n+u.x,0)/5)
  await shot('portrait')
  await press('#home-btn')
  c = await camera()
  const base = project(c,hq), free = project(c,own(await state(),'core')[1])
  await down(free); await drag(move(free,40,50))
  assert.equal(await evaluate("document.querySelector('#core-drag-status').hidden"),false)
  await input('touchCancel')
  await wait(100)
  assert.deepEqual(await selectionAndOrders(),before)
  await down(free); await drag(await center('#stop-btn')); await up()
  assert.deepEqual(await selectionAndOrders(),before,'dropping over the controls cancels the core drag')
  await down(base); await wait(460)
  assert.equal(await evaluate("document.querySelector('#command-wheel').hidden"),false)
  await down(base,await center('#stop-btn')); await up()
  assert.deepEqual(await selectionAndOrders(),before)
  assert.equal(await evaluate("document.querySelector('#command-wheel').hidden"),true)
  await down({x:270,y:290}); await wait(420); await drag({x:350,y:410})
  await input('touchCancel')
  await wait(60)
  assert.deepEqual(await selectionAndOrders(),before)
  checks.push('Minimap drag, troop focus, cancelled core, second contact over Stop and interrupted box preserve selection and orders')
  await press('#stop-btn')
  assert.ok((await army()).every(u => !u.dest && !u.orders.length))
  await evaluate("document.querySelector('#game-speed').value='4';document.querySelector('#game-speed').dispatchEvent(new Event('change'))")
  await tap(base)
  const power = '.wheel-item[data-wheel-index="0"]'
  await press(power)
  await pause(false)
  await until(async () => own(await state(),'building')[0].buildJob?.remaining===0,'power not ready')
  await pause(true)
  await press(power)
  await tap(base)
  assert.equal(await evaluate("document.querySelector('#confirm-build').disabled"),true)
  const candidate = move(base,115,-110), adjusted = move(candidate,30,15)
  await tap(candidate)
  assert.equal(own(await state(),'building').length,1)
  await down(candidate); await drag(adjusted); await up()
  await shot('placement')
  await press('#cancel-mode')
  assert.equal(own(await state(),'building')[0].buildJob.remaining,0)
  await tap(base); await press(power); await tap(candidate)
  await down(candidate); await drag(adjusted); await up()
  await down(adjusted); await drag(move(adjusted,-50,80)); await input('touchCancel'); await wait(80)
  await press('#confirm-build')
  const placed = own(await state(),'building')
  assert.equal(placed.length,2)
  assert.equal(placed[1].type,'power')
  close(placed[1].x,hq.x+145/c.z,2)
  close(placed[1].y,hq.y-95/c.z,2)
  checks.push('Blocked site, adjustable ghost, cancel while ready and explicit confirmation at the final world position')

  await press('#select-army')
  for (const [width,height] of [[320,568],[360,720],[568,320],[640,360],[740,320],[844,390],[932,430],[1024,600],[1280,800]]) {
    await metrics(width,height)
    await checkLayout(width,height)
    await press('#home-btn')
    const view = await camera()
    close(view.z,c.z,.001)
    for (const core of own(await state(),'core').filter(u => !u.dock)) {
      const pos = project(view,core)
      assert.equal(await evaluate(`document.elementFromPoint(${pos.x},${pos.y})?.id`),'game','free core accessible after returning home at '+width)
    }
    if (width===640 || width===844 || width===320 || width===1280) await shot(String(width))
  }
  checks.push('Portrait, landscape and tablet controls remain reachable and inside the viewport')
  assert.deepEqual(errors,[])
  report.passed = true
} catch (error) {
  report.failure = error.stack
  if (cdp && socket?.readyState === WebSocket.OPEN) await shot('failure').catch(()=>{})
  process.exitCode = 1
} finally {
  await writeFile('.verification/mobile-browser-report.json',JSON.stringify(report,null,2))
  console.log(JSON.stringify(report,null,2))
  if (socket?.readyState === WebSocket.OPEN && cdp) {
    await Promise.race([cdp('Browser.close').catch(()=>{}),wait(800)])
  }
  socket?.close()
  chrome.kill()
  server.kill()
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
