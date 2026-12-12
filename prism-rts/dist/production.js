import { UNITS } from './engine.js';

export function productionUnits(producerType) {
  return Object.keys(UNITS).filter(type => UNITS[type].producer === producerType);
}

// Each selection is bound to one actual building; there is no shared primary producer.
export function productionFacilities(world, unitType, team = 0) {
  const type = (world.units || UNITS)[unitType]?.producer;
  return type && (team === 0 || team === 1) ? world.all(team, 'building').filter(b => b.type === type && !b.construction) : [];
}

export function productionOrder(world, buildingId, unitType, right = false, team = 0) {
  const b = world.byId(buildingId), d = (world.units || UNITS)[unitType];
  if ((team !== 0 && team !== 1) || !b || b.team !== team || b.kind !== 'building' || !d || d.producer !== b.type || b.construction || world.result) {
    return { ok: false, reason: '此生产建筑不可用' };
  }
  if (right) return { ok: false, reason: '拖出核心可停止生产' };
  const result = world.enqueue(b.id, unitType);
  return result.ok ? { ok: true, message: `持续生产${d.name}` } : result;
}

// These symbols describe current work, never aggregate energy across cores.
export function buildingWorkState(world, b) {
  const d = world.buildings[b.type], job = b.buildJob || b.researchJob || b.job;
  if (b.buildJob?.remaining === 0) return { kind: 'ready', symbol: '✓' };
  if (d.technology && world.technologyActive(b.team, b.type)) return { kind: 'complete', symbol: '✓' };
  if (d.acceptsCore && !world.dockedCore(b)) return { kind: 'core', symbol: '◇×' };
  if (d.power > 0 && !world.grid(b.team).ok) return { kind: 'power', symbol: 'ϟ×' };
  if (b.productionType && world.all(b.team, 'unit').length >= 60) return { kind: 'cap', symbol: '⬡×' };
  if (job?.paused) return { kind: 'paused', symbol: 'Ⅱ' };
  const cost = b.productionType ? world.units[b.productionType].cost : b.buildJob?.cost;
  if (!job?.paidCore && cost != null && world.energyFor(b) < cost) return { kind: 'energy', symbol: '◇!' };
  if (job) return { kind: 'working', symbol: '▶' };
  return { kind: 'idle', symbol: '○' };
}

export function coreWorkState(world, core) {
  if (core.targetDock || core.dest || core.path?.length) return { kind: 'moving', symbol: '→' };
  const building = world.byId(core.dock);
  return building ? buildingWorkState(world, building) : { kind: 'free', symbol: '◇' };
}
