/**
 * hypr_events: recent events and event waits.
 * @module dsh-hyprland/tools/events
 */
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read the Hyprland event stream or wait for one matching event before acting. "recent" returns buffered events; ' +
  '"wait" resolves the moment an event matches (no polling) and can attach a fresh snapshot. A timeout returns ' +
  'matched:false instead of an error. Events are the socket2 names (openwindow, closewindow, activewindow, ' +
  'workspacev2, focusedmonv2, movewindowv2, windowtitlev2, fullscreen, pin, urgent, submap, openlayer, custom, ...).'

export function createEventsTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_events',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['recent', 'wait', 'send'], required: true },
      name: { type: 'string', description: 'Event name (optionally a prefix, e.g. "window".)' },
      match: {
        type: 'object',
        additionalProperties: false,
        description: 'Field filters applied to the event payload.',
        properties: {
          class: { type: 'string' },
          title: { type: 'string' },
          address: { type: 'string' },
          workspace: { type: 'string' },
          monitor: { type: 'string' },
          data: { type: 'string', description: 'Regular expression matched against the raw payload.' },
        },
      },
      limit: { type: 'integer', description: 'recent: maximum events (default 20).' },
      timeoutMs: { type: 'integer', description: 'wait: timeout in milliseconds (default 5000, max 120000).' },
      snapshot: { type: 'boolean', description: 'wait: include a snapshot of the active window/workspace on match (default true).' },
      data: { type: 'string', description: 'send: the event payload delivered to every client listening on the socket (hyprland emits it as "custom>data").' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const events = service.events
        if (!events) fail(Code.INTERNAL, 'The event stream is not initialized.')
        const action = requireString(args.action, 'action')
        if (action === 'recent') {
          const items = events.recent({ name: args.name, limit: optionalInteger(args.limit, 20, 'limit', 500) })
          return { action: 'recent', count: items.length, events: items }
        }
        if (action === 'send') {
          // hl.dsp.event sends one payload to every client listening on the
          // event socket; it is how a script tells another one to act.
          const data = requireString(args.data, 'data')
          if (service.config.dryRun) return { dryRun: true, would: { action, data } }
          const result = await service.dispatchExpression('hl.dsp.event(' + JSON.stringify(data) + ')', { signal: exec.signal })
          if (result.ok !== true) fail(Code.HYPRLAND_ACTION_FAILED, result.error ?? 'Hyprland rejected the event.')
          return { action: 'send', sent: data, passEvent: result.result?.pass_event === true }
        }
        if (action === 'wait') {
          const predicate = buildPredicate(args.name, args.match)
          const timeoutMs = optionalInteger(args.timeoutMs, 5000, 'timeoutMs', 120000)
          const outcome = await events.wait(predicate, { timeoutMs, signal: exec.signal })
          const value = { action: 'wait', matched: outcome.matched, elapsedMs: outcome.elapsedMs }
          if (outcome.matched) value.event = outcome.event
          if (outcome.matched && args.snapshot !== false) {
            value.activeWindow = await service.activeWindow({ signal: exec.signal }).catch(() => null)
            value.activeWorkspace = await service.activeWorkspace({ signal: exec.signal }).catch(() => null)
          }
          return value
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}

function buildPredicate(name, match) {
  let regex
  if (match && typeof match.data === 'string' && match.data !== '') {
    try {
      regex = new RegExp(match.data)
    } catch {
      fail(Code.INVALID_ARGUMENT, 'match.data is not a valid regular expression.')
    }
  }
  return (event) => {
    if (typeof name === 'string' && name !== '') {
      if (event.name !== name && !event.name.startsWith(name)) return false
    }
    if (regex && !regex.test(event.data)) return false
    if (match) {
      for (const key of ['class', 'title', 'address', 'workspace', 'monitor']) {
        const wanted = match[key]
        if (wanted === undefined) continue
        if (!matchesField(event, String(wanted))) return false
      }
    }
    return true
  }
}

function matchesField(event, wanted) {
  if (event.data === wanted) return true
  for (const field of event.fields) {
    if (field === wanted) return true
    if (field.split(',').includes(wanted)) return true
  }
  return event.data.includes(wanted)
}
