/**
 * Put back a runtime change recorded by a process that was killed before its
 * undo ran. Only what can be re-applied from data is handled; anything else
 * is reported instead of being silently skipped.
 * @module dsh-hyprland/hypr/recover
 */
import { spawn } from 'node:child_process'
import { noteDeviceState } from '../core/device-note.js'

/** Apply one recorded state. Returns a short description of what it did. */
export async function recoverState(service, state) {
  if (!state || typeof state !== 'object') return 'nothing recorded'
  if (state.type === 'device') {
    for (const change of state.changes ?? []) {
      await service.lua(
        'hl.device({ name = ' + JSON.stringify(change.name) + ', enabled = ' + (change.enabled === true ? 'true' : 'false') + ' }) return { ok = true }',
        {},
      )
      noteDeviceState(change.name, change.enabled === true)
    }
    return 'device ' + (state.changes ?? []).map((change) => change.name + '=' + change.enabled).join(',')
  }
  if (state.type === 'a11y') {
    await new Promise((resolve) => {
      const child = spawn('busctl', ['--user', 'set-property', 'org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Status', 'IsEnabled', 'b', state.enabled === true ? 'true' : 'false'], { stdio: 'ignore' })
      child.on('error', () => resolve())
      child.on('close', () => resolve())
    })
    return 'accessibility ' + (state.enabled === true)
  }
  if (state.type === 'layout') {
    await service.lua('hl.config({ general = { layout = ' + JSON.stringify(String(state.default)) + ' } }) return { ok = true }', {})
    return 'layout ' + state.default
  }
  if (state.type === 'bind-remove') {
    await service.lua('hl.unbind(' + JSON.stringify(String(state.keys)) + ') return { ok = true }', {})
    return 'bind ' + state.keys
  }
  if (state.type === 'config') {
    await service.lua('hl.config({ ' + String(state.path) + ' = ' + state.valueJson + ' }) return { ok = true }', {})
    return 'config ' + state.path
  }
  return 'not recoverable: ' + String(state.type)
}
