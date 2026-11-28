import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePixel } from '../lib/desktop/pixel.js'
import { parseReply } from '../lib/hypr/lua.js'
import { barLayers } from '../lib/desktop/shell.js'
import { matchLayer } from '../lib/a11y.js'

test('parsePixel understands sRGB text from ImageMagick', () => {
  assert.deepEqual(parsePixel('srgb(23,25,37)'), { hex: '#171925', rgb: { r: 23, g: 25, b: 37 }, alpha: 255 })
  assert.deepEqual(parsePixel('srgba(255,0,0,0.5)'), { hex: '#ff0000', rgb: { r: 255, g: 0, b: 0 }, alpha: 128 })
  assert.deepEqual(parsePixel('rgba(1.0,0.5,0.0,1.0)'), { hex: '#ff8000', rgb: { r: 255, g: 128, b: 0 }, alpha: 255 })
  assert.equal(parsePixel('nonsense'), null)
})

test('bar layers are recognised by namespace', () => {
  const layers = {
    'eDP-1': { levels: { '0': [{ namespace: 'waybar', x: 8, y: 3, w: 1520, h: 30, pid: 579 }], '2': [{ namespace: 'swaync', x: 1, y: 2, w: 3, h: 4 }] } },
  }
  const bars = barLayers(layers)
  assert.equal(bars.length, 1)
  assert.equal(bars[0].namespace, 'waybar')
  assert.equal(bars[0].x, 8)
  assert.equal(barLayers({}).length, 0)
})

test('a layer surface can stand in for an application with no window', () => {
  const layers = { 'eDP-1': { levels: { '2': [{ namespace: 'waybar', x: 8, y: 3, w: 1520, h: 30 }] } } }
  const layer = matchLayer('waybar', layers)
  assert.equal(layer.namespace, 'waybar')
  assert.equal(layer.x, 8)
  assert.equal(matchLayer('firefox', layers), null)
})

test('parseReply keeps prints separate from the payload', () => {
  const parsed = parseReply('first\nsecond\n__DSH_{"ok":true,"value":42}')
  assert.equal(parsed.found, true)
  assert.equal(parsed.prints, 'first\nsecond')
  assert.equal(parsed.value.value, 42)
})
