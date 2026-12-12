// Classic Red Alert mouse routing. Cancelling selection never cancels unit orders.
const attackTarget = (hit, team) => hit && hit.team !== team && (hit.kind === 'unit' || hit.kind === 'building') ? hit.id : null;
export function fieldAction({ right = false, mode = null, selection = [], hit = null, shift = false, team = 0 }) {
  if (right) return { kind: mode ? 'cancel-mode' : 'deselect' };
  if (team !== 0 && team !== 1) return { kind: 'deselect' };
  if (mode) return { kind: mode.kind, targetId: attackTarget(hit, team) };
  const core = selection.length === 1 && selection[0].kind === 'core' && selection[0].team === team ? selection[0] : null;
  if (core && hit?.kind === 'building' && hit.team === team) return { kind: 'dock', core, building: hit };
  if (hit?.team === team) return { kind: 'select', entity: hit, append: shift && hit.kind === 'unit' };
  const movers = selection.filter(e => e.team === team && (e.kind === 'unit' || e.kind === 'core'));
  if (movers.length) {
    const hasTroops = movers.some(e => e.kind === 'unit');
    if (hit?.team === 1 - team && hit.kind === 'core') return { kind: 'protected-core' };
    if (hit?.team === -1 && hit.kind === 'core' && !hasTroops) return { kind: 'cannot-collect' };
    if (hit?.kind === 'capture' && !hasTroops) return { kind: 'cannot-capture' };
    if (attackTarget(hit, team) !== null && !hasTroops) return { kind: 'cannot-attack' };
    return { kind: 'command', movers, targetId: attackTarget(hit, team) };
  }
  return hit ? { kind: 'select', entity: hit, append: false } : { kind: 'deselect' };
}
