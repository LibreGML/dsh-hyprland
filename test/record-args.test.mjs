/**
 * Recording: names must not collide, and audioDevice must not be silent.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordingPath, recordingArgs } from '../lib/desktop/record.js'

test('two recordings in the same second never share a name', () => {
  // Measured: recordingPath kept only whole seconds, so two starts inside one
  // second returned the same path and the second overwrote the first file.
  const at = new Date(2026, 11, 3, 21, 30, 5, 120)
  const first = recordingPath('/tmp/videos', 'mp4', at)
  const second = recordingPath('/tmp/videos', 'mp4', new Date(2026, 11, 3, 21, 30, 5, 480))
  assert.notEqual(first, second, 'two recordings in one second shared a name')
  assert.match(first, /recording-\d{8}-\d{6}/)
  assert.ok(first.endsWith('.mp4'))
  assert.ok(second.endsWith('.mp4'))
})

test('a newer timestamp sorts after the older one', () => {
  const early = recordingPath('/tmp', 'mp4', new Date(2026, 11, 3, 21, 30, 5, 100))
  const late = recordingPath('/tmp', 'mp4', new Date(2026, 11, 3, 21, 30, 5, 900))
  assert.ok(early < late, 'the names do not sort by time: ' + early + ' / ' + late)
})

test('an audioDevice without audio is refused, not ignored', () => {
  // audioDevice only reaches wf-recorder through -a, so passing it with
  // audio:false silently recorded a silent video.
  assert.throws(
    () => recordingArgs({ path: '/tmp/a.mp4', target: 'monitor', monitor: 'eDP-1', framerate: 30, codec: 'auto', audio: false, audioDevice: 'alsa_output.pci.monitor' }),
    (error) => {
      assert.equal(error.code, 'INVALID_ARGUMENT')
      return true
    },
  )
})

test('a codec the container cannot hold is refused', () => {
  // webm holds VP8/VP9/AV1, not H.264: wf-recorder fails at the muxer with a
  // message that names neither the codec nor the container.
  assert.throws(
    () => recordingArgs({ path: '/tmp/a.webm', target: 'monitor', monitor: 'eDP-1', framerate: 30, codec: 'libx264', audio: false }),
    (error) => {
      assert.equal(error.code, 'INVALID_ARGUMENT')
      assert.match(error.message, /webm/i)
      return true
    },
  )
})