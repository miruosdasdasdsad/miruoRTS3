import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const output = '.verification', profile = await mkdtemp(join(output, 'art-chrome-'))
const executable = process.env.CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/chromium')
const report = { passed: false, checks: [], screenshots: [], errors: [] }
const server = createServer(async (req, res) => {
  const file = req.url === '/' ? 'index.html' : req.url.slice(1)
  const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css' }
  try {
    assert.match(file, /^[\w-]+\.(html|js|css)$/)
    const data = await readFile(join('dist', file))
    res.writeHead(200, { 'Content-Type': mime[file.split('.')[1]] + '; charset=utf-8' }).end(data)
  } catch { res.writeHead(404).end() }
})
let chrome, socket, cdp
const shot = async name => {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const file = `art-${name}.png`
  await writeFile(join(output, file), Buffer.from(data, 'base64'))
  report.screenshots.push(file)
}
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    `--user-data-dir=${join(process.cwd(), profile)}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' })
  chrome.on('error', e => report.errors.push(e.message))
  let tab
  for (let i = 0; i < 100 && !tab; i++) {
    assert.ok(!report.errors.length && chrome.exitCode === null, 'Chrome failed to start. Check CHROME_PATH')
    await wait(100)
    try {
      const port = parseInt(await readFile(join(profile, 'DevToolsActivePort'), 'utf8'))
      const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      tab = tabs.find(t => t.type === 'page')
    } catch {}
  }
  assert.ok(tab, 'isolated Chrome page available')
  socket = new WebSocket(tab.webSocketDebuggerUrl)
  await once(socket, 'open')
  const pending = new Map()
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(new Error('Chrome disconnected'))
    pending.clear()
  }
  let sequence = 0
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data)
    if (method === 'Runtime.exceptionThrown') report.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text)
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    error ? request.reject(new Error(error.message)) : request.resolve(result)
  }
  cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const click = id => evaluate(`document.getElementById('${id}').click()`)
  const state = () => evaluate('window.__qaTools.read_battle_state.execute()')
  const pause = paused => evaluate(`window.__qaTools.set_battle_paused.execute({paused:${paused}})`)
  const viewport = (width, height, mobile) => cdp('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: mobile ? 2 : 1 })
  const layout = async name => {
    await wait(250)
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), name + ' has no horizontal overflow')
    assert.ok(await evaluate(`['game','minimap'].every(id => {
      const c = document.getElementById(id), r = c.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && c.width === Math.round(r.width * devicePixelRatio) && c.height === Math.round(r.height * devicePixelRatio)
    })`), name + ' canvas sizes match display density')
    await shot(name)
    report.checks.push(name + ' layout, battlefield and minimap resolution')
  }

  await cdp('Page.enable')
  await cdp('Runtime.enable')
  await viewport(1440, 960, false)
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "window.__qaTools = {}; Object.defineProperty(document,'modelContext',{value:{registerTool(tool){ window.__qaTools[tool.name] = tool }}})" })
  await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` })
  for (let i = 0; i < 100 && !await evaluate('!!window.__qaTools?.read_battle_state'); i++) await wait(100)
  for (const [width, height] of [[320, 710], [390, 844], [844, 390], [1440, 960]]) {
    await viewport(width, height, width < 1000)
    await wait(400)
    assert.ok(await evaluate(`(() => {
      const box = document.getElementById('start-card'), button = document.getElementById('start-btn')
      const r = button.getBoundingClientRect()
      return document.documentElement.scrollWidth <= innerWidth && box.scrollWidth <= box.clientWidth &&
        r.top > 0 && r.bottom <= innerHeight && button.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
    })()`), 'launch controls fit the viewport at ' + width)
    if (width === 390 || width === 1440) await shot('launch-' + width)
  }
  report.checks.push('launch controls fit and remain usable at four viewport sizes')
  await click('start-btn')
  await pause(true)
  await layout('desktop-base')
  const initial = await state(), enemy = initial.entities.find(e => e.team === 1 && e.type === 'hq')
  await click('home-btn')
  const center = await evaluate("(() => { const r = document.getElementById('game').getBoundingClientRect(); return { x: r.x+r.width/2, y: r.y+r.height/2 } })()")
  const tapCenter = async () => {
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...center, button: 'left', clickCount: 1 })
  }
  await tapCenter()
  assert.ok(await evaluate(`(() => {
    const icons = [...document.querySelectorAll('.wheel-item canvas')]
    return icons.length === 7 && icons.every(c => c.clientWidth && c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(v => v))
  })()`))
  await shot('desktop-wheel')
  report.checks.push('the construction wheel displays all seven battlefield glyphs')
  await click('overview-btn')
  await wait(180)
  const enemyPixels = () => evaluate(`(() => {
    const game = document.getElementById('game'), mini = document.getElementById('minimap')
    const x = ${enemy.x}, y = ${enemy.y}, w = ${initial.map.w}, h = ${initial.map.h}
    const scale = Math.min(.66, game.width / w * .92, game.height / h * .92)
    const pixel = (c, px, py) => [...c.getContext('2d').getImageData(Math.floor(px), Math.floor(py), 1, 1).data]
    return [pixel(game, game.width/2 + (x-w/2)*scale, game.height/2 + (y-h/2)*scale), pixel(mini, x/w*mini.width, y/h*mini.height)]
  })()`)
  const hidden = await enemyPixels()
  assert.ok(initial.config.fog && !initial.fog.teams[0].visibleEntityIds.includes(enemy.id))
  assert.equal(await evaluate("document.getElementById('capture-timer').textContent"), '--:--')
  await click('fog-enabled')
  await layout('desktop-terrain')
  const revealed = await enemyPixels()
  for (const i of [0, 1]) assert.notDeepEqual(revealed[i], hidden[i])
  await click('fog-enabled')
  await wait(180)
  assert.deepEqual(await enemyPixels(), hidden)
  assert.equal((await state()).fog.teams[0].exploredCells, initial.fog.teams[0].exploredCells)
  report.checks.push('fog hides the enemy HQ and objective timer, temporary reveal leaves no trace on either map')

  await click('debug-btn')
  await click('ai-enabled')
  await evaluate("const speed = document.getElementById('game-speed'); speed.value='4'; speed.dispatchEvent(new Event('change'))")
  for (const type of ['infantry', 'tank', 'sniper', 'striker', 'enemy', 'enemy']) {
    if (type === 'sniper' || type === 'striker') await evaluate(`document.getElementById('debug-unit').value='${type}'; document.getElementById('spawn-selected').click()`)
    else await click('spawn-' + type)
  }
  await evaluate(`document.querySelector('[data-close="debug-dialog"]').click()`)
  await click('select-army')
  const squad = (await state()).selection
  assert.equal(squad.length, 11)
  const zoom = () => evaluate("parseInt(document.getElementById('zoom-label').textContent)")
  await click('overview-btn')
  const overview = await zoom()
  for (let i = 0; i < 6; i++) await click('zoom-in')
  await click('attack-btn')
  await tapCenter()
  await wait(200)
  assert.ok(await zoom() > overview)
  const order = await state()
  assert.deepEqual(order.selection, squad)
  assert.ok(order.entities.filter(e => squad.includes(e.id)).every(e => e.dest && e.stance === 'attack'))
  report.checks.push('overview and zoom retain the selected mixed force and accept an attack move')
  await click('deselect-btn')
  await pause(false)
  for (let i = 0; i < 200 && (await state()).time < 19; i++) await wait(80)
  await pause(true)
  const battle = await state()
  assert.ok(battle.entities.some(e => e.team === 1 && e.kind === 'unit' && battle.fog.teams[0].visibleEntityIds.includes(e.id) && e.hp < e.maxHp))
  assert.notEqual(await evaluate("document.getElementById('capture-timer').textContent"), '--:--')
  await shot('desktop-combat')
  report.checks.push('a visible firefight at the central objective reveals the countdown')
  await click('zoom-out')
  await viewport(390, 844, true)
  await layout('portrait')
  await click('zoom-out')
  await click('zoom-out')
  await viewport(844, 390, true)
  await layout('landscape')
  assert.ok(await evaluate(`(() => {
    const box = id => document.getElementById(id).getBoundingClientRect()
    return box('battle-message').bottom < box('game').top + box('game').height / 3
  })()`), 'landscape alerts stay above the battlefield center')
  assert.deepEqual(report.errors, [])
  report.passed = true
} catch (error) {
  report.errors.push(error.stack)
  if (cdp && socket.readyState === WebSocket.OPEN) await shot('failure').catch(() => {})
  process.exitCode = 1
} finally {
  socket?.close()
  chrome?.kill()
  server.close()
  await writeFile(join(output, 'art-browser-report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}
