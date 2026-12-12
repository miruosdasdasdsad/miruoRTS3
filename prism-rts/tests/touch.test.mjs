import test from 'node:test'
import assert from 'node:assert/strict'
import { cameraAnchor, panZoom, dragAction, doubleTap, unitsInBox, edgeScroll } from '../dist/touch.js'
import { unprojectPoint } from '../dist/render.js'

test('a second tap must be close in time and space on the same unit', () => {
  const a = { id: 7, x: 50, y: 20, time: 500 }
  assert.ok(doubleTap(a, { ...a, x: 62, time: 720 }))
  for (const change of [{ id: 6 }, { x: 95 }, { time: 821 }]) assert.ok(!doubleTap(a, { ...a, ...change }))
  assert.ok(!doubleTap(null, a))
})

test('the current command takes priority over free cores and default camera drags', () => {
  const touch = { button: 0, mouse: false }
  assert.equal(dragAction(touch), 'pan')
  assert.equal(dragAction({ ...touch, mouse: true }), 'box')
  assert.equal(dragAction({ ...touch, freeCore: true }), 'core')
  for (const mode of ['attack', 'waypoints', 'rally', 'build']) {
    assert.equal(dragAction({ ...touch, mode, freeCore: true }), 'pan')
  }
  assert.equal(dragAction({ ...touch, mode: 'build', onPreview: true }), 'adjust')
  for (const mode of ['box', 'add']) {
    assert.equal(dragAction({ ...touch, mode, freeCore: true }), 'box')
    assert.equal(dragAction({ ...touch, mode, button: 2 }), 'pan')
  }
})

test('boxes work in all directions and edge scroll is bounded and symmetric', () => {
  const units = [{ id: 1, x: 11, y: 30 }, { id: 2, x: 31, y: 10 }, { id: 3, x: 8, y: 6 }]
  for (const x of [10, 30]) for (const y of [10, 30]) {
    const a = { x, y }, b = { x: 40 - x, y: 40 - y }
    assert.deepEqual(unitsInBox(units, a, b), [1])
    assert.deepEqual(unitsInBox(units, a, b, 2), [1, 2])
  }
  assert.deepEqual(edgeScroll({ x: 14, y: 390 }, 844, 390), { x: .5, y: -1 })
  assert.deepEqual(edgeScroll({ x: 845, y: 1 }, 844, 390), { x: 0, y: 0 })
})

test('pinch anchors a world point across translation, clamping and a finger change', () => {
  const view = { width: 800, height: 400, camera: { x: 800, y: 650, z: .5 },
    world(x, y) { return unprojectPoint(this.camera, this.width, this.height, x, y) },
    minZoom: () => .1, clampCamera() {} }
  const points = new Map([[1, { x: 200, y: 120 }], [2, { x: 300, y: 240 }]])
  const anchor = cameraAnchor(points, view)
  points.set(1, { x: 170, y: 80 })
  points.set(2, { x: 370, y: 320 })
  panZoom(points, anchor, view)
  assert.equal(view.camera.z, 1)
  assert.deepEqual(view.world(270, 200), anchor.world)
  points.set(3, { x: 600, y: 40 })
  panZoom(points, anchor, view)
  assert.deepEqual(view.world(270, 200), anchor.world)
  points.set(2, { x: 790, y: 380 })
  panZoom(points, anchor, view)
  assert.equal(view.camera.z, 1.7)
  assert.deepEqual(view.world(480, 230), anchor.world)
  points.delete(1)
  points.delete(2)
  const last = cameraAnchor(points, view)
  points.set(3, { x: 710, y: 60 })
  panZoom(points, last, view)
  assert.deepEqual(view.world(710, 60), last.world)
  assert.equal(view.camera.z, 1.7)
  points.clear()
  assert.equal(cameraAnchor(points, view), null)
})
