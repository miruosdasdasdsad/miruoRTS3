// Gesture distances are CSS pixels. Never scale them with DPR or map zoom.
export const TAP_SLOP = 10
export const BOX_HOLD_MS = 320

export function doubleTap(previous, tap) {
  return !!previous && previous.id === tap.id && tap.time - previous.time <= 320 &&
    Math.hypot(tap.x - previous.x, tap.y - previous.y) <= 32
}

export function dragAction({ mouse, button, mode, onPreview, freeCore }) {
  if (button !== 0) return 'pan'
  if (mode === 'box' || mode === 'add') return 'box'
  if (mode) return mode === 'build' && onPreview ? 'adjust' : 'pan'
  if (freeCore) return 'core'
  return mouse ? 'box' : 'pan'
}

export function unitsInBox(units, a, b, margin = 0) {
  const left = Math.min(a.x, b.x) - margin, top = Math.min(a.y, b.y) - margin
  const right = Math.max(a.x, b.x) + margin, bottom = Math.max(a.y, b.y) + margin
  return units.filter(u => u.x >= left && u.x <= right && u.y >= top && u.y <= bottom).map(u => u.id)
}

export function edgeScroll({ x, y }, width, height) {
  if (x < 0 || y < 0 || x > width || y > height) return { x: 0, y: 0 }
  const axis = (v, size) => Math.max(0, 1 - v / 28) - Math.max(0, 1 - (size - v) / 28)
  return { x: axis(x, width), y: axis(y, height) }
}

// A second contact claims the entire sequence. Keep the same map point under
// the centroid, even while the two fingers move by different amounts.
function contacts(pointers) {
  const [a, b] = pointers.values()
  if (!a) return null
  const x = b ? (a.x + b.x) / 2 : a.x, y = b ? (a.y + b.y) / 2 : a.y
  const span = b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
  return { x, y, span }
}

export function cameraAnchor(pointers, view) {
  const pair = contacts(pointers)
  return pair && { span:pair.span, z:view.camera.z, world:view.world(pair.x,pair.y) }
}

export function panZoom(pointers, anchor, view) {
  const { x, y, span } = contacts(pointers)
  // A near-coincident pair is useful for panning, but its ratio is unstable.
  const scale = Math.max(24, span) / Math.max(24, anchor.span)
  view.camera.z = Math.min(1.7, Math.max(view.minZoom(), anchor.z * scale))
  view.camera.x = anchor.world.x - (x - view.width / 2) / view.camera.z
  view.camera.y = anchor.world.y - (y - view.height / 2) / view.camera.z
  view.clampCamera()
}
