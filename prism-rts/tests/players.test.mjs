import test from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../dist/engine.js'
import { applyPlayerCommand, readPlayerState } from '../dist/players.js'
import { fieldAction } from '../dist/interaction.js'
import { productionFacilities, productionOrder } from '../dist/production.js'
import { coreFromHit, previewCoreDrop } from '../dist/core-drag.js'

const duel = (options = {}) => new World({ mode: 'pvp', terrain: [], obstacles: [], objectives: false,
  bases: [{ x: 550, y: 800 }, { x: 3050, y: 800 }], balance: { economy: { startingEnergy: 2000 } }, ...options })
const advance = (world, seconds) => { for (let i = 0; i < Math.round(seconds * 30); i++) world.update(1 / 30) }
const send = (world, team, command) => {
  const result = applyPlayerCommand(world, team, command)
  assert.equal(result.ok, true, JSON.stringify({ team, command, result }))
  return result
}
const relocate = (world, entity, x, y) => { entity.x = x; entity.y = y; world.visibilityDirty = true; world.refreshVisibility() }
const producers = world => [0, 1].map(team => {
  const hq = world.base(team), direction = team ? -1 : 1
  world.addBuilding('power', team, hq.x, 500)
  return world.addBuilding('barracks', team, hq.x + direction * 250, 800)
})

test('pvp locks shared rules and disables AI, reveal and invincibility while single player stays compatible', () => {
  const world = duel({ ai: true, invincible: true, fog: false })
  assert.equal(world.config.ai, false)
  assert.equal(world.config.fog, true)
  assert.equal(world.config.invincible, false)
  assert.equal(Object.isFrozen(world.config), true)
  assert.throws(() => { world.config.ai = true }, TypeError)
  advance(world, 15)
  for (const team of [0, 1]) {
    assert.equal(world.all(team, 'building').length, 1)
    assert.equal(world.all(team, 'unit').length, 0)
    assert.deepEqual(world.cores(team).map(core => core.energy), [2090, 2090, 2090])
    assert.equal(world.resultFor(team), null)
  }
  const single = new World()
  assert.equal(single.config.ai, true)
  single.config.ai = false
  assert.throws(() => new World({ mode: 'unknown' }), RangeError)
})

test('both players build, place, dock cores, produce and research through the same command boundary', () => {
  const world = duel(), buildings = []
  for (const type of ['power', 'barracks', 'academy']) {
    for (const team of [0, 1]) send(world, team, { kind: 'build', type, team: 1 - team })
    advance(world, world.buildings[type].time + .2)
    for (const team of [0, 1]) {
      const hq = world.base(team), direction = team ? -1 : 1
      const position = type === 'power' ? { x: hq.x, y: 500 } : type === 'barracks' ? { x: hq.x + direction * 250, y: 800 } : { x: hq.x + direction * 120, y: 1080 }
      const reply = send(world, team, { kind: 'place', type, ...position })
      assert.equal(reply.entity, undefined, 'responses never expose mutable world objects')
      if (type === 'barracks') buildings[team] = world.byId(reply.entityId)
    }
  }
  for (const team of [0, 1]) {
    const academy = world.all(team, 'building').find(building => building.type === 'academy')
    const [, productionCore, researchCore] = world.cores(team)
    send(world, team, { kind: 'produce', buildingId: buildings[team].id, type: 'infantry' })
    send(world, team, { kind: 'dock', coreId: productionCore.id, buildingId: buildings[team].id })
    send(world, team, { kind: 'dock', coreId: researchCore.id, buildingId: academy.id })
  }
  advance(world, 12)
  for (const team of [0, 1]) {
    assert.ok(world.stats[team].produced >= 2)
    const academy = world.all(team, 'building').find(building => building.type === 'academy')
    send(world, team, { kind: 'research', buildingId: academy.id })
  }
  advance(world, world.buildings.academy.technology.time + .2)
  for (const team of [0, 1]) {
    assert.equal(world.technologyActive(team, 'academy'), true)
    assert.ok(world.cores(team).every(core => core.dock))
    assert.ok(readPlayerState(world, team).technologies.includes('academy'))
  }
})

test('ownership is checked for every selected entity before any command mutates either player', () => {
  const world = duel(), [first, second] = producers(world)
  const own = world.addUnit('infantry', 0, 1100, 1000), enemy = world.addUnit('infantry', 1, 2500, 1000)
  const neutral = world.addCore(-1, 1800, 1200, 0)
  const before = world.snapshot()
  const commands = [
    { kind: 'command', ids: [own.id, enemy.id], x: 1300, y: 1200 },
    { kind: 'stop', ids: [own.id, enemy.id] },
    { kind: 'command', ids: [neutral.id], x: 1300, y: 1200 },
    { kind: 'produce', buildingId: second.id, type: 'infantry' },
    { kind: 'research', buildingId: second.id },
    { kind: 'rally', buildingId: second.id, x: 2300, y: 1200 },
    { kind: 'dock', coreId: world.cores(1)[0].id, buildingId: first.id },
    { kind: 'dock', coreId: world.cores(0)[0].id, buildingId: second.id }
  ]
  for (const command of commands) {
    assert.equal(applyPlayerCommand(world, 0, command).ok, false, command.kind)
    assert.deepEqual(world.snapshot(), before, command.kind)
  }
  assert.equal(applyPlayerCommand(world, 1, { kind: 'produce', buildingId: first.id, type: 'infantry' }).ok, false)
  assert.deepEqual(world.snapshot(), before)
})

test('malformed commands, invalid players and unsupported operations leave the simulation untouched', () => {
  const world = duel(), unit = world.addUnit('infantry', 0, 1100, 1000), [building] = producers(world)
  const before = world.snapshot()
  const commands = [null, [], {}, { kind: 'debug' }, { kind: 'build', type: 'constructor' },
    { kind: 'place', type: 'power', x: NaN, y: 500 },
    { kind: 'command', ids: [], x: 1200, y: 1200 },
    { kind: 'command', ids: [unit.id], x: '1200', y: 1200 },
    { kind: 'command', ids: [unit.id], x: 1200, y: Infinity },
    { kind: 'command', ids: [unit.id], x: 1200, y: 1200, append: 'false' },
    { kind: 'command', ids: [unit.id], x: 1200, y: 1200, targetId: {} },
    { kind: 'produce', buildingId: building.id, type: '__proto__' },
    { kind: 'stop', ids: [world.base(0).id] },
    { kind: 'rally', buildingId: building.id, x: 1200, y: null },
    { kind: 'dock', coreId: world.cores(0)[0].id, buildingId: building.id, swap: 'true' }
  ]
  for (const command of commands) {
    assert.equal(applyPlayerCommand(world, 0, command).ok, false, JSON.stringify(command))
    assert.deepEqual(world.snapshot(), before)
  }
  for (const team of [-1, 2, '0', null, undefined]) {
    assert.equal(applyPlayerCommand(world, team, { kind: 'build', type: 'power' }).ok, false)
    assert.throws(() => readPlayerState(world, team), RangeError)
    assert.throws(() => world.resultFor(team), RangeError)
  }
  assert.deepEqual(world.snapshot(), before)
})

test('guessed hidden target IDs behave like ordinary ground commands without exposing live coordinates', () => {
  for (const team of [0, 1]) {
    const world = duel(), unit = world.addUnit('tank', team, 1700, 1600)
    const enemy = world.addUnit('tank', 1 - team, 2400, 1600)
    assert.equal(world.canSee(team, enemy), false)
    send(world, team, { kind: 'command', ids: [unit.id], x: 1900, y: 1600, targetId: enemy.id })
    assert.equal(unit.target, null)
    assert.equal(unit.stance, 'move')
    assert.equal(world.effects.at(-1).attack, false)
    const destination = { ...unit.dest }
    relocate(world, enemy, 2700, 1800)
    advance(world, .5)
    assert.deepEqual(unit.dest, destination)
  }
})

test('both players can append movement, stop troops and set independent rally points', () => {
  const world = duel(), buildings = producers(world)
  for (const team of [0, 1]) {
    const direction = team ? -1 : 1, unit = world.addUnit('infantry', team, world.base(team).x + direction * 400, 1200)
    send(world, team, { kind: 'command', ids: [unit.id], x: unit.x + direction * 100, y: 1250 })
    send(world, team, { kind: 'command', ids: [unit.id], x: unit.x + direction * 180, y: 1300, append: true, attackMove: true })
    assert.equal(unit.orders.length, 1)
    send(world, team, { kind: 'stop', ids: [unit.id] })
    assert.equal(unit.orders.length, 0)
    assert.equal(unit.path.length, 0)
    assert.equal(unit.stance, 'hold')
    send(world, team, { kind: 'rally', buildingId: buildings[team].id, x: unit.x, y: 1200 })
    assert.deepEqual(buildings[team].rally, { x: unit.x, y: 1200 })
    assert.equal(world.effects.at(-1).team, team)
  }
})

test('production and core gestures accept either player while keeping the original default perspective', () => {
  const world = duel(), buildings = producers(world)
  for (const team of [0, 1]) {
    const building = buildings[team], core = world.cores(team)[1]
    assert.deepEqual(productionFacilities(world, 'infantry', team).map(entity => entity.id), [building.id])
    assert.equal(productionOrder(world, building.id, 'infantry', false, team).ok, true)
    assert.equal(productionOrder(world, buildings[1 - team].id, 'infantry', false, team).ok, false)
    assert.equal(coreFromHit(world, core, team), core)
    assert.equal(coreFromHit(world, world.cores(1 - team)[1], team), null)
    assert.equal(previewCoreDrop(world, core.id, building, building, team).ok, true)
    assert.equal(previewCoreDrop(world, core.id, buildings[1 - team], buildings[1 - team], team).ok, false)
    const unit = { id: 100 + team, kind: 'unit', team }, enemy = { id: 200 + team, kind: 'unit', team: 1 - team }
    assert.equal(fieldAction({ team, selection: [unit], hit: enemy }).targetId, enemy.id)
    assert.equal(fieldAction({ team, selection: [core], hit: building }).kind, 'dock')
    assert.equal(fieldAction({ team, selection: [unit], hit: world.cores(1 - team)[1] }).kind, 'protected-core')
  }
  assert.equal(coreFromHit(world, world.cores(1)[1]), null)
  assert.equal(productionOrder(world, buildings[1].id, 'infantry').ok, false)
})

test('core transfers refund and reset only the issuing player unfinished production', () => {
  const world = duel(), buildings = producers(world)
  for (const team of [0, 1]) {
    send(world, team, { kind: 'dock', coreId: world.cores(team)[1].id, buildingId: buildings[team].id })
    send(world, team, { kind: 'produce', buildingId: buildings[team].id, type: 'infantry' })
  }
  advance(world, 6)
  const enemyJob = structuredClone(buildings[1].job), enemyEnergy = world.cores(1)[1].energy
  const core = world.cores(0)[1], paidCost = buildings[0].job.paidCost, energy = core.energy
  send(world, 0, { kind: 'command', ids: [core.id], x: 1100, y: 1200 })
  assert.equal(buildings[0].job, null)
  assert.equal(core.energy, energy + paidCost)
  assert.deepEqual(buildings[1].job, enemyJob)
  assert.equal(world.cores(1)[1].energy, enemyEnergy)
})

test('each player receives only their own economy, technology, statistics and current vision', () => {
  const world = duel()
  world.technologies[1].add('academy')
  world.cores(1)[0].energy = 91234
  world.stats[1].kills = 37
  for (const team of [0, 1]) {
    const view = readPlayerState(world, team)
    assert.equal(view.team, team)
    assert.equal(view.result, null)
    assert.equal(view.entities.filter(entity => entity.team === 1 - team).length, 0)
    assert.equal(view.entities.filter(entity => entity.team === team).length, 4)
    assert.deepEqual(view.stats, world.stats[team])
    assert.deepEqual(view.power, world.grid(team))
    assert.deepEqual(view.technologies, [...world.technologies[team]])
    assert.deepEqual(view.fog.visible, [...world.fog.teams[team].visible])
    assert.deepEqual(view.fog.explored, [...world.fog.teams[team].explored])
    assert.equal(view.config, undefined)
  }
  assert.equal(JSON.stringify(readPlayerState(world, 0)).includes('91234'), false)
})

test('visible opponents expose battlefield properties without leaking orders, core energy or production internals', () => {
  const world = duel(), building = world.addBuilding('barracks', 1, 1800, 1200)
  const core = world.cores(1)[1]
  world.undock(core.id)
  core.dock = building.id; core.x = building.x; core.y = building.y; core.energy = 91234; building.core = core.id
  building.job = { type: 'infantry', remaining: 2, total: 4, paidCore: core.id, paidCost: 45 }
  building.rally = { x: 2900, y: 1700 }
  const enemy = world.addUnit('tank', 1, 1800, 1350)
  enemy.orders.push({ x: 2700, y: 1700, targetId: world.base(0).id })
  world.addUnit('scout', 0, 1500, 1200)
  const view = readPlayerState(world, 0)
  for (const entity of [building, core, enemy]) {
    const visible = view.entities.find(item => item.id === entity.id)
    assert.ok(visible)
    assert.equal(visible.hp, entity.hp)
    for (const key of ['energy', 'core', 'job', 'researchJob', 'buildJob', 'orders', 'target', 'path', 'dest', 'rally', 'aiRole']) assert.equal(visible[key], undefined, key)
  }
  assert.equal(JSON.stringify(view).includes('91234'), false)
})

test('player views retain stale building discoveries until the player actually scouts the location again', () => {
  const world = duel(), enemy = world.addBuilding('barracks', 1, 1800, 1200), scout = world.addUnit('scout', 0, 1500, 1200)
  assert.ok(readPlayerState(world, 0).entities.some(entity => entity.id === enemy.id))
  relocate(world, scout, 1000, 1700)
  world.damage(enemy, 10000, { team: 0 })
  const hidden = readPlayerState(world, 0)
  assert.equal(hidden.entities.some(entity => entity.id === enemy.id), false)
  const memory = hidden.fog.rememberedBuildings.find(entity => entity.id === enemy.id)
  assert.ok(memory)
  assert.deepEqual(Object.keys(memory).sort(), ['id', 'kind', 'r', 'team', 'type', 'x', 'y'])
  assert.equal(hidden.events.some(event => event.text.includes('兵营被摧毁')), false)
  relocate(world, scout, 1500, 1200)
  assert.equal(readPlayerState(world, 0).fog.rememberedBuildings.some(entity => entity.id === enemy.id), false)
})

test('private construction and research notifications are delivered to the issuing player on both sides', () => {
  const world = duel()
  for (const team of [0, 1]) send(world, team, { kind: 'build', type: team ? 'barracks' : 'power' })
  for (const team of [0, 1]) {
    const messages = readPlayerState(world, team).events.map(event => event.text)
    assert.ok(messages.some(text => text.includes(`已添加${team ? '兵营' : '电场'}`)))
    assert.equal(messages.some(text => text.includes(`已添加${team ? '电场' : '兵营'}`)), false)
  }
  advance(world, 9)
  const second = readPlayerState(world, 1).events
  assert.ok(second.some(event => event.text.includes('兵营已就绪')))
  assert.equal(second.some(event => event.text.includes('电场已就绪')), false)
})

test('hidden objectives, enemy order markers, distant combat and one-ended projectiles never reach a player view', () => {
  const world = duel({ objectives: true }), point = world.capturePoint
  const enemy = world.addUnit('infantry', 1, point.x, point.y)
  world.stop([enemy.id]); advance(world, .1)
  world.effects.push({ type: 'order', team: 1, x: 600, y: 900, life: 1 })
  world.effects.push({ type: 'burst', x: 2800, y: 1600, life: 1 })
  world.shots.push({ x: 600, y: 900, tx: 2800, ty: 1600, team: 1, life: 1 })
  const hidden = readPlayerState(world, 0)
  assert.equal(hidden.capturePoint.known, false)
  for (const key of ['owner', 'progress', 'contested', 'occupants', 'rewards']) assert.equal(hidden.capturePoint[key], undefined, key)
  assert.equal(hidden.effects.some(effect => effect.type === 'order' && effect.team === 1), false)
  assert.equal(hidden.effects.some(effect => effect.type === 'burst'), false)
  assert.equal(hidden.shots.length, 0)
  assert.equal(hidden.events.some(event => event.text.includes('开始控制')), false)
  const visible = readPlayerState(world, 1).capturePoint
  assert.equal(visible.known, true)
  assert.equal(visible.owner, 1)
  assert.equal(visible.occupants, undefined)
  assert.equal(visible.rewards, undefined)
})

test('both players can claim neutral cores and contest a point using ordinary troop commands', () => {
  for (const team of [0, 1]) {
    const world = duel({ objectives: true, balance: { economy: { captureDuration: 2 } } }), point = world.capturePoint
    const collector = world.addUnit('heavyTank', team, point.x - 80, point.y + 500)
    const defender = world.addUnit('heavyTank', 1 - team, point.x + 400, point.y)
    world.stop([collector.id, defender.id])
    const loot = world.addCore(-1, point.x, point.y + 400, 0)
    send(world, team, { kind: 'command', ids: [collector.id], x: loot.x, y: loot.y })
    advance(world, 4)
    assert.equal(loot.team, team)
    send(world, 1 - team, { kind: 'command', ids: [defender.id], x: point.x + 30, y: point.y })
    advance(world, 12)
    assert.equal(point.owner, 1 - team)
    assert.ok(world.cores(1 - team).length > 3)
    send(world, team, { kind: 'command', ids: [collector.id], x: point.x - 30, y: point.y })
    for (let i = 0; i < 600 && !point.contested; i++) world.update(1 / 30)
    assert.equal(point.contested, true)
    const progress = point.progress, rewards = [...point.rewards]
    advance(world, .2)
    assert.equal(point.progress, progress)
    assert.deepEqual(point.rewards, rewards)
  }
})

test('player views and successful replies are detached from mutable simulation state', () => {
  const world = duel()
  send(world, 0, { kind: 'build', type: 'power' })
  const view = readPlayerState(world, 0), hq = view.entities.find(entity => entity.type === 'hq')
  hq.hp = 1; hq.buildJob.remaining = 0
  view.balance.economy.rate = 100
  view.fog.visible.fill(1)
  view.events[0].text = 'changed'
  view.map.terrain.push({ type: 'lake' })
  assert.notEqual(world.base(0).hp, 1)
  assert.ok(world.base(0).buildJob.remaining > 0)
  assert.equal(world.balance.economy.rate, 6)
  assert.ok(world.fog.teams[0].visible.includes(0))
  assert.equal(world.events.some(event => event.text === 'changed'), false)
  assert.equal(world.terrain.length, 0)
  assert.doesNotThrow(() => JSON.stringify(view))
})

test('either player can win through combat, and the first result cannot be reversed or advanced afterwards', () => {
  for (const team of [0, 1]) {
    const world = duel(), target = world.base(1 - team), loser = 1 - team
    for (let i = 0; i < 8; i++) {
      const unit = world.addUnit('tank', team, target.x + (team ? -210 : 210), target.y - 180 + i * 42)
      send(world, team, { kind: 'command', ids: [unit.id], x: target.x, y: target.y, targetId: target.id, attackMove: true })
    }
    advance(world, 25)
    assert.equal(world.winner, team)
    assert.equal(world.resultFor(team), 'victory')
    assert.equal(world.resultFor(loser), 'defeat')
    assert.equal(readPlayerState(world, team).result, 'victory')
    assert.equal(readPlayerState(world, loser).result, 'defeat')
    const winnerBase = world.base(team), before = world.snapshot()
    world.damage(winnerBase, 100000, { team: loser })
    world.update(.2)
    for (const actor of [0, 1]) assert.equal(applyPlayerCommand(world, actor, { kind: 'build', type: 'power' }).ok, false)
    assert.deepEqual(world.snapshot(), before)
    assert.equal(world.winner, team)
  }
})

test('a decisive shot stops later entities from finishing production in the same simulation step', () => {
  const world = duel(), target = world.base(1)
  const attacker = world.addUnit('tank', 0, target.x - 220, target.y)
  world.stop([attacker.id]); target.hp = 1
  const building = world.addBuilding('barracks', 1, target.x - 350, target.y + 250), core = world.cores(1)[1]
  core.dock = building.id; core.x = building.x; core.y = building.y; building.core = core.id
  world.enqueue(building.id, 'infantry')
  building.job = { type: 'infantry', remaining: 1 / 60, total: 4, paidCore: core.id, paidCost: 45, paused: false }
  const remaining = building.job.remaining
  world.update(1 / 30)
  assert.equal(world.winner, 0)
  assert.equal(world.stats[1].produced, 0)
  assert.equal(building.job.remaining, remaining)
})
