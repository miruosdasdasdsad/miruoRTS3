import { MAP } from './engine.js'
import { productionOrder, productionUnits } from './production.js'

const playerTeam = team => team === 0 || team === 1
const identifier = value => Number.isSafeInteger(value) && value > 0
const point = command => Number.isFinite(command.x) && Number.isFinite(command.y)
const clone = value => JSON.parse(JSON.stringify(value))
const failure = reason => ({ ok: false, reason })
const own = (world, team, id, kind) => {
  const entity = identifier(id) ? world.byId(id) : null
  return entity?.team === team && (!kind || entity.kind === kind) ? entity : null
}
const movers = (world, team, ids) => {
  if (!Array.isArray(ids) || !ids.length) return null
  const entities = [...new Set(ids)].map(id => own(world, team, id))
  return entities.every(entity => entity && ['unit', 'core'].includes(entity.kind)) ? entities : null
}
const reply = result => {
  const response = { ok: result.ok }
  for (const key of ['reason', 'message', 'accepted', 'rejected', 'adjusted', 'queued', 'swapped', 'sourceId', 'displacedCoreId']) {
    if (result[key] !== undefined) response[key] = result[key]
  }
  if (result.entity) response.entityId = result.entity.id
  return response
}

// The caller supplies the player's identity. A command payload cannot choose its team.
// Low-level World methods remain trusted simulation/AI/fixture APIs.
export function applyPlayerCommand(world, team, command) {
  if (!playerTeam(team)) return failure('玩家身份无效')
  if (world.result) return failure('本局已结束')
  if (!command || typeof command !== 'object' || Array.isArray(command)) return failure('指令参数无效')
  switch (command.kind) {
    case 'build':
    case 'place': {
      if (typeof command.type !== 'string' || !Object.hasOwn(world.buildings, command.type)) return failure('建筑类型无效')
      if (command.kind === 'place' && !point(command)) return failure('放置坐标无效')
      return reply(command.kind === 'build' ? world.startBuilding(team, command.type) : world.deployBuilding(team, command.type, command.x, command.y))
    }
    case 'produce': {
      if (!own(world, team, command.buildingId, 'building')) return failure('指令对象不可用')
      if (typeof command.type !== 'string' || !Object.hasOwn(world.units, command.type)) return failure('兵种类型无效')
      return reply(productionOrder(world, command.buildingId, command.type, false, team))
    }
    case 'research': {
      if (!own(world, team, command.buildingId, 'building')) return failure('指令对象不可用')
      return reply(world.research(command.buildingId))
    }
    case 'dock': {
      if (!own(world, team, command.coreId, 'core') || !own(world, team, command.buildingId, 'building')) return failure('指令对象不可用')
      if (command.swap !== undefined && typeof command.swap !== 'boolean') return failure('换核参数无效')
      return reply(world.assign(command.coreId, command.buildingId, { swap: command.swap ?? true }))
    }
    case 'command':
    case 'stop': {
      const entities = movers(world, team, command.ids)
      if (!entities) return failure('请选择己方部队或核心')
      const ids = entities.map(entity => entity.id)
      if (command.kind === 'stop') {
        world.stop(ids)
        return { ok: true, accepted: ids.length }
      }
      if (!point(command) || ['attackMove', 'append'].some(key => command[key] !== undefined && typeof command[key] !== 'boolean') ||
          command.targetId != null && !identifier(command.targetId)) return failure('移动指令参数无效')
      const target = world.byId(command.targetId)
      // Hidden and nonexistent IDs have the same behavior: only the supplied ground
      // position is used. Neither existence, allegiance nor live coordinates leak.
      const attackable = target && target.team !== team && ['unit', 'building'].includes(target.kind) && world.canSee(team, target)
      if (attackable && !entities.some(entity => entity.kind === 'unit')) return failure('核心不能攻击目标')
      return reply(world.command(ids, command.x, command.y, attackable ? target.id : null, command.attackMove ?? false, command.append ?? false))
    }
    case 'rally': {
      const building = own(world, team, command.buildingId, 'building')
      if (!building || building.construction || !productionUnits(building.type).length) return failure('指令对象不可用')
      if (!point(command)) return failure('集结点坐标无效')
      const radius = Math.max(...productionUnits(building.type).map(type => world.units[type].r))
      const destination = world.freePosition(command.x, command.y, radius)
      const origin = world.freePosition(building.x + (team ? -1 : 1) * (building.r + 34), building.y + 35, radius)
      if (!destination || !origin || !world.findPath({ ...origin, r: radius }, destination).length) return failure('无法到达此集结点，请选择相连的陆地')
      building.rally = destination
      world.effects.push({ type: 'order', team, ...destination, life: 1.2, max: 1.2 })
      return { ok: true }
    }
    default: return failure('不支持此指令')
  }
}

const publicEntity = entity => {
  const view = {}
  for (const key of ['id', 'kind', 'type', 'team', 'x', 'y', 'r', 'hp', 'maxHp', 'angle', 'construction', 'buildTime', 'deployed', 'hit']) {
    if (entity[key] !== undefined) view[key] = entity[key]
  }
  return view
}

// A detached, JSON-safe player view, not a diagnostic or restorable world snapshot.
// Real team knowledge is used even when a single-player debug observer reveals all.
export function readPlayerState(world, team) {
  if (!playerTeam(team)) throw new RangeError('玩家身份必须为 0 或 1')
  world.refreshVisibility()
  const fog = world.fog.teams[team]
  const visibleAt = (x, y) => world.fog.stateAt(team, x, y) === 2
  const visible = entity => entity.team === team || visibleAt(entity.x, entity.y)
  const capture = world.capturePoint
  let capturePoint = null
  if (capture) {
    const { id, kind, type, x, y, r, duration } = capture
    const known = visibleAt(x, y) || capture.occupants[team] > 0
    capturePoint = { id, kind, type, x, y, r, duration, known }
    if (known) Object.assign(capturePoint, { owner: capture.owner, progress: capture.progress, contested: capture.contested })
  }
  return {
    kind: 'prism-rts-player-state', version: 1, team, time: world.time, winner: world.winner, result: world.resultFor(team),
    balance: clone(world.balance), map: { ...MAP, terrain: clone(world.terrain), obstacles: clone(world.obstacles) },
    power: world.grid(team), stats: clone(world.stats[team]), technologies: [...world.technologies[team]], unlockedUnits: [...world.unlockedUnits[team]],
    fog: { cellSize: world.fog.cellSize, cols: world.fog.cols, rows: world.fog.rows, visible: [...fog.visible], explored: [...fog.explored], rememberedBuildings: clone(world.fog.rememberedBuildings(team)) },
    entities: world.all().filter(entity => entity.kind !== 'capture' && visible(entity)).map(entity => entity.team === team ? clone(entity) : publicEntity(entity)),
    capturePoint,
    events: world.events.filter(event => !event.visibleTo || event.visibleTo.includes(team)).map(event => ({ id: event.id, time: event.time, text: event.text, level: event.level })),
    shots: clone(world.shots.filter(shot => visibleAt(shot.x, shot.y) && visibleAt(shot.tx, shot.ty))),
    effects: clone(world.effects.filter(effect => ['order', 'blocked-order'].includes(effect.type) ? effect.team === team : visibleAt(effect.x, effect.y)))
  }
}
