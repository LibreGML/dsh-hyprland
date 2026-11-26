import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutBox, monitorLogicalBox, normalizeMonitor, normalizeWindow, normalizeWorkspace } from '../lib/hypr/state.js'

test('monitor logical boxes account for scale and transform', () => {
  const base = { id: 0, name: 'eDP-1', width: 1920, height: 1080, x: 0, y: 0, scale: 1.25, transform: 0 }
  const normal = monitorLogicalBox(base)
  assert.deepEqual(normal.box, { x: 0, y: 0, w: 1536, h: 864 })
  assert.deepEqual(normal.physical, { w: 1920, h: 1080 })
  const rotated = monitorLogicalBox({ ...base, transform: 1 })
  assert.deepEqual(rotated.box, { x: 0, y: 0, w: 864, h: 1536 })
})

test('layoutBox unions every enabled monitor', () => {
  const monitors = [
    normalizeMonitor({ id: 0, name: 'A', width: 1920, height: 1080, x: 0, y: 0, scale: 1, transform: 0 }),
    normalizeMonitor({ id: 1, name: 'B', width: 1920, height: 1080, x: 1920, y: 0, scale: 1, transform: 0 }),
    normalizeMonitor({ id: 2, name: 'C', width: 1920, height: 1080, x: 0, y: 0, scale: 1, transform: 0, disabled: true }),
  ]
  assert.deepEqual(layoutBox(monitors), { x: 0, y: 0, w: 3840, h: 1080 })
})

test('windows normalize arrays into points and attach their monitor name', () => {
  const monitors = [normalizeMonitor({ id: 0, name: 'eDP-1', width: 1536, height: 864, x: 0, y: 0, scale: 1, transform: 0 })]
  const window = normalizeWindow(
    {
      address: '0x1',
      class: 'kitty',
      title: 'term',
      at: [10, 20],
      size: [300, 400],
      workspace: { id: 1, name: '1', address: '1', type: 'normal' },
      monitor: 0,
      floating: true,
      fullscreen: 0,
      grouped: [],
      tags: [],
    },
    monitors,
    '0x1',
  )
  assert.deepEqual(window.at, { x: 10, y: 20 })
  assert.deepEqual(window.size, { w: 300, h: 400 })
  assert.deepEqual(window.box, { x: 10, y: 20, w: 300, h: 400 })
  assert.equal(window.monitor, 'eDP-1')
  assert.equal(window.active, true)
})

test('workspaces resolve their monitor name', () => {
  const workspace = normalizeWorkspace({ id: 2, name: '2', monitorID: 0, windows: 3, tiledLayout: 'scrolling' }, new Map([[0, 'eDP-1']]))
  assert.equal(workspace.monitor, 'eDP-1')
  assert.equal(workspace.tiledLayout, 'scrolling')
})
