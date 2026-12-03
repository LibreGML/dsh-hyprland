/**
 * Audio devices: parsing and selector rules, pinned by the real backend output.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseWpctlList,
  parseWpctlInspect,
  parseWpctlVolumeLine,
  parsePactlShort,
  parsePactlDetail,
  resolveAudioDevice,
} from '../lib/desktop/audio.js'

// Captured from "wpctl list audio sinks" on this machine (TSV, * = default).
const LIST = '57\talsa_output.pci-0000_00_1f.3.analog-stereo\taudio/sink\t*\n'
const LIST_TWO = '57\talsa_output.pci-0000_00_1f.3.analog-stereo\taudio/sink\t*\n60\talsa_output.usb-Headset.analog-stereo\taudio/sink\n'

test('wpctl list is parsed as id, name, class and the default marker', () => {
  const devices = parseWpctlList(LIST)
  assert.equal(devices.length, 1)
  assert.deepEqual(
    { id: devices[0].id, name: devices[0].name, class: devices[0].class, default: devices[0].default },
    { id: 57, name: 'alsa_output.pci-0000_00_1f.3.analog-stereo', class: 'audio/sink', default: true },
  )
  // A device without the asterisk is not the default, which is the whole
  // point of listing more than one.
  const two = parseWpctlList(LIST_TWO)
  assert.equal(two.length, 2)
  assert.equal(two[0].default, true)
  assert.equal(two[1].default, false)
  // Header and blank lines carry no id, so they are skipped.
  assert.deepEqual(parseWpctlList('Audio\n\n'), [])
})

test('wpctl inspect prefers node.description over device.description', () => {
  const inspect = parseWpctlInspect(
    '    node.description = "Built-in Audio Analog Stereo"\n    device.description = "HDA Intel PCH"\n    api.alsa.card.name = "HDA Intel PCH"\n',
  )
  // The node is the output; the device is the card that owns it, so naming the
  // card would label two outputs of one card identically.
  assert.equal(inspect.description, 'Built-in Audio Analog Stereo')
  assert.equal(inspect.properties['device.description'], 'HDA Intel PCH')
  assert.equal(parseWpctlInspect('nothing here').description, null)
})

test('wpctl get-volume reads the level and the mute marker', () => {
  assert.deepEqual(parseWpctlVolumeLine('Volume: 0.53'), { percent: 53, muted: false })
  // A muted device still reports its level: the marker is what says it is muted.
  assert.deepEqual(parseWpctlVolumeLine('Volume: 0.53 [MUTED]'), { percent: 53, muted: true })
  assert.deepEqual(parseWpctlVolumeLine('Volume: 1.00 [MUTED]'), { percent: 100, muted: true })
  assert.deepEqual(parseWpctlVolumeLine('garbage'), { percent: null, muted: false })
})

test('pactl short and detail are parsed', () => {
  const short = parsePactlShort('57\talsa_output.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 48000Hz\tIDLE\n', 'sink')
  assert.equal(short.length, 1)
  assert.equal(short[0].id, 57)
  assert.equal(short[0].class, 'audio/sink')
  const source = parsePactlShort('58\talsa_input.pci\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED\n', 'source')
  assert.equal(source[0].class, 'audio/source')
  const detail = parsePactlDetail(
    'Sink #57\n\tState: IDLE\n\tName: alsa_output.pci\n\tDescription: Built-in Audio Analog Stereo\n\tMute: no\n\tVolume: front-left: 34459 /  53% / -16.00 dB,   front-right: 34459 /  53% / -16.00 dB\n',
  )
  const entry = detail.get(57)
  assert.equal(entry.description, 'Built-in Audio Analog Stereo')
  assert.equal(entry.percent, 53)
  assert.equal(entry.muted, false)
})

test('a device selector matches id, name, description and substring', () => {
  const devices = [
    { id: 57, name: 'alsa_output.pci-0000_00_1f.3.analog-stereo', description: 'Built-in Audio Analog Stereo', default: true },
    { id: 60, name: 'alsa_output.usb-Headset.analog-stereo', description: 'USB Headset', default: false },
  ]
  // The id a caller just read from the list.
  assert.equal(resolveAudioDevice(devices, '57').id, 57)
  // The node name, exactly and as a substring.
  assert.equal(resolveAudioDevice(devices, 'alsa_output.usb-Headset.analog-stereo').id, 60)
  assert.equal(resolveAudioDevice(devices, 'Headset').id, 60)
  // The description, exactly and as a substring, case-insensitively.
  assert.equal(resolveAudioDevice(devices, 'USB Headset').id, 60)
  assert.equal(resolveAudioDevice(devices, 'usb headset').id, 60)
})

test('an ambiguous or unknown selector is an error, never a guess', () => {
  const devices = [
    { id: 57, name: 'alsa_output.a', description: 'Built-in Audio', default: true },
    { id: 60, name: 'alsa_output.b', description: 'Built-in Audio', default: false },
  ]
  // Two devices share the description: picking the first one would route the
  // audio to a device the caller did not name.
  assert.throws(() => resolveAudioDevice(devices, 'Built-in'), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /matches 2 devices/)
    return true
  })
  assert.throws(() => resolveAudioDevice(devices, 'nonexistent'), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.match(error.message, /Available:/)
    return true
  })
  assert.throws(() => resolveAudioDevice(devices, ''), (error) => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    return true
  })
})
