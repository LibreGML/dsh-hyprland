/**
 * hypr_wait: wait until the screen settles or a window appears.
 * @module dsh-hyprland/tools/wait
 */
import { waitElement } from '../a11y/actions.js'
import { WHICH } from '../a11y/element-match.js'
import { capture, imageSize } from '../desktop/capture.js'
import { resolveWaylandSocket } from '../hypr/instance.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Wait without polling by hand: "settle" captures the screen (or one region) repeatedly and resolves once the pixels ' +
  'stop changing, which is what a rendering application or an animation needs; "window" waits for a window selector to ' +
  'appear and returns it; "gone" waits for it to disappear; "layer"/"layer-gone" wait for a layer surface such as ' +
  'rofi, wofi or fuzzel, which are launchers rather than windows; "element" waits for one control to appear, ' +
  'disappear, become enabled, checked, focused, expanded, visible, to read back a value or to change state at all ' +
  '(which:"state" compares the control\'s own flags, not whether some text is on screen); "text"/"a11y" wait for text. ' +
  'A timeout is a normal settled:false / matched:false answer.'

export function createWaitTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_wait',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['settle', 'window', 'gone', 'layer', 'layer-gone', 'a11y', 'text', 'modal', 'value', 'element'], required: true },
      monitor: { type: 'string', description: 'settle: monitor name (default focused monitor).' },
      region: {
        type: 'object',
        additionalProperties: false,
        description: 'settle: logical rectangle to watch instead of the whole monitor.',
        properties: {
          x: { type: 'number', required: true },
          y: { type: 'number', required: true },
          w: { type: 'number', required: true },
          h: { type: 'number', required: true },
        },
      },
      window: { type: 'string', description: 'window/gone: window selector to wait for.' },
      namespace: { type: 'string', description: 'layer/layer-gone: layer namespace, e.g. rofi, wofi or fuzzel.' },
      app: { type: 'string', description: 'a11y: restrict to one application name.' },
      role: { type: 'string', description: 'a11y: role substring, e.g. button or document web.' },
      query: { type: 'string', description: 'a11y: text or /regex/ matched against role, name and text.' },
      text: { type: 'string', description: 'text/value: the literal text to wait for (or the value a field must read back).' },
      mode: { type: 'string', enum: ['appear', 'disappear', 'gone', 'state'], description: 'a11y: what to wait for (default appear); "state" waits for an element state change.' },
      which: { type: 'string', enum: WHICH, description: 'element: the state to wait for (appear, enabled, checked, focused, value, name, ...).' },
      target: { type: 'string', description: 'value: element id from hypr_read.' },
      value: { type: 'string', description: 'value: the text the element must read back.' },
      timeoutMs: { type: 'integer', description: 'Deadline in milliseconds (default 5000, max 60000).' },
      intervalMs: { type: 'integer', description: 'settle: sampling interval (default 120ms).' },
      stable: { type: 'integer', description: 'settle: consecutive identical frames required (default 2).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        const timeoutMs = optionalInteger(args.timeoutMs, 5000, 'timeoutMs', 60000)
        if (action === 'layer' || action === 'layer-gone') {
          const namespace = requireString(args.namespace, 'namespace').toLowerCase()
          const deadline = Date.now() + timeoutMs
          const started = Date.now()
          let found = null
          while (Date.now() < deadline) {
            const layers = await service.layers({ signal: exec.signal }).catch(() => ({}))
            found = null
            for (const [monitor, info] of Object.entries(layers ?? {})) {
              for (const [level, items] of Object.entries(info?.levels ?? {})) {
                for (const item of items ?? []) {
                  if (String(item.namespace ?? '').toLowerCase() === namespace) {
                    found = { namespace: item.namespace, monitor, level, x: item.x, y: item.y, w: item.w, h: item.h, pid: item.pid }
                  }
                }
              }
            }
            if (action === 'layer' && found) return { action, matched: true, elapsedMs: Date.now() - started, layer: found }
            if (action === 'layer-gone' && !found) return { action, matched: true, elapsedMs: Date.now() - started }
            await delay(Math.max(60, Number(args.intervalMs) || 150), exec.signal)
          }
          return { action, matched: false, layer: found }
        }
        if (action === 'window' || action === 'gone') {
          const selector = requireString(args.window, 'window')
          const deadline = Date.now() + timeoutMs
          let found = null
          while (Date.now() < deadline) {
            found = await service.findWindow(selector, { signal: exec.signal }).catch(() => null)
            if (action === 'window' && found) return { action, matched: true, elapsedMs: timeoutMs - (deadline - Date.now()), window: found }
            if (action === 'gone' && !found) return { action, matched: true, elapsedMs: timeoutMs - (deadline - Date.now()) }
            await delay(args.intervalMs ?? 200, exec.signal)
          }
          return { action, matched: false, window: found }
        }
        // "a11y" is in the schema enum, in the description and in the help
        // text, but no branch handled it: the action always ended in
        // "Unknown wait action". It waits for a control like "text" does, with
        // the application scope its own "app" parameter documents.
        if (action === 'element') {
          const which = args.which ?? 'appear'
          const query = typeof args.query === 'string' && args.query !== '' ? args.query : typeof args.text === 'string' && args.text !== '' ? args.text : undefined
          const selector = { app: args.app, role: args.role, query }
          if (typeof args.target === 'string' && args.target !== '') {
            // An element id names a control a read already found: its app, role
            // and name are the identity, and an id that is no longer known is
            // refused instead of waiting on whatever the name matches now.
            const identified = service.registry.get(args.target)
            if (!identified) fail(Code.INVALID_ARGUMENT, 'No element "' + args.target + '" is known; call hypr_read first.')
            selector.app = identified.app ?? selector.app
            selector.role = identified.role ?? selector.role
            selector.query = identified.name ?? selector.query
            // The node path the read already resolved is carried over: one
            // inspect costs 2 ms while finding the node again walks the whole
            // application tree (measured 182 ms), and a wait that re-walked on
            // every round turned a one-round hit into a third of a second.
            if (Array.isArray(identified.path) && identified.path.length > 0) selector.path = identified.path
          }
          if (!selector.query && !selector.role) {
            fail(Code.INVALID_ARGUMENT, 'element needs an identity: target from hypr_read, or role/query/text.')
          }
          const expected = which === 'value' || which === 'name' ? args.value ?? args.text : undefined
          const result = await waitElement(service, selector, {
            which,
            expected,
            timeoutMs,
            intervalMs: args.intervalMs,
            signal: exec.signal,
          })
          if (result.error) fail(Code.INVALID_ARGUMENT, result.error)
          return { action, ...result }
        }
        if (action === 'text' || action === 'a11y') {
          const mode = args.mode ?? 'appear'
          if (mode === 'state') {
            // "state" was answered as "appeared": the loop returned the moment
            // the text was on screen, so a control that had not changed at all
            // was reported as changed. It is an element question now, and an
            // element identity is required instead of a text one.
            const query = typeof args.query === 'string' && args.query !== '' ? args.query : undefined
            if (!query && typeof args.role !== 'string') {
              fail(Code.INVALID_ARGUMENT, 'mode:"state" needs the element: pass query (its name) or role, or use action:"element".')
            }
            const stateResult = await waitElement(service, { app: args.app, role: args.role, query }, {
              which: 'state',
              timeoutMs,
              intervalMs: args.intervalMs,
              signal: exec.signal,
            })
            if (stateResult.error) fail(Code.INVALID_ARGUMENT, stateResult.error)
            return { action, mode, ...stateResult }
          }
          const wanted = requireString(args.text ?? args.query ?? args.value, action === 'a11y' ? 'query' : 'text')
          const deadline = Date.now() + timeoutMs
          const started = Date.now()
          let seen = false
          let last = null
          while (Date.now() < deadline) {
            const screen = await service
              .readText({
                app: args.app,
                // `role` narrows the wait to one kind of control ("push
                // button", "label"); it was declared and never read, so a wait
                // matched text anywhere on screen.
                roles: typeof args.role === 'string' && args.role !== '' ? [args.role] : undefined,
                limit: 600,
                signal: exec.signal,
              })
              .catch(() => null)
            const lines = screen?.lines ?? []
            seen = lines.some((line) => String(line.text).includes(wanted))
            last = lines.find((line) => String(line.text).includes(wanted)) ?? null
            if ((mode === 'appear') && seen) {
              return { action, matched: true, elapsedMs: Date.now() - started, line: last }
            }
            if ((mode === 'disappear' || mode === 'gone') && !seen) {
              return { action, matched: true, elapsedMs: Date.now() - started }
            }
            await delay(Math.max(60, Number(args.intervalMs) || 120), exec.signal)
          }
          return { action, matched: false, elapsedMs: Date.now() - started, seen, line: last }
        }
        if (action === 'modal') {
          const wanted = (args.mode ?? 'appear') !== 'disappear'
          const deadline = Date.now() + timeoutMs
          const started = Date.now()
          let found = null
          while (Date.now() < deadline) {
            const screen = await service.readText({ limit: 600, signal: exec.signal }).catch(() => null)
            found = (screen?.lines ?? []).find((line) => /dialog|alert/i.test(String(line.role))) ?? null
            if (wanted && found) return { action, matched: true, elapsedMs: Date.now() - started, dialog: found }
            if (!wanted && !found) return { action, matched: true, elapsedMs: Date.now() - started }
            await delay(Math.max(60, Number(args.intervalMs) || 120), exec.signal)
          }
          return { action, matched: false, elapsedMs: Date.now() - started, dialog: found }
        }
        if (action === 'value') {
          const id = requireString(args.target ?? args.text, 'text')
          const element = service.registry.get(id)
          if (!element) fail(Code.INVALID_ARGUMENT, 'No element "' + id + '" is known; call hypr_read first.')
          const wanted = String(args.text ?? args.value ?? '')
          if (wanted === '') fail(Code.INVALID_ARGUMENT, 'value needs the text the element must read back.')
          // The value of the element is read back through the element, not
          // through the screen: matching a line anywhere on screen returned
          // "matched" for a text that happened to be drawn elsewhere while
          // the field itself still held the old value.
          const result = await waitElement(service, { app: element.app, role: element.role, query: element.name }, {
            which: 'value',
            expected: wanted,
            timeoutMs,
            intervalMs: args.intervalMs,
            signal: exec.signal,
          })
          if (result.error) fail(Code.INVALID_ARGUMENT, result.error)
          return { action, ...result, element }
        }
        if (action !== 'settle') fail(Code.INVALID_ARGUMENT, 'Unknown wait action "' + action + '".')

        // The progress reporter the MCP transport hands over, if any: a caller
        // that asked for progress updates gets one per sample instead of a
        // silent wait that looks like a hang.
        const report = typeof exec?.progress === 'function'
          ? (progress, message) => exec.progress({ progress, message })
          : null
        const waylandSocket = await resolveWaylandSocket(service.config, service.env)
        const region = args.region
        let frame
        if (region) {
          frame = { x: Number(region.x), y: Number(region.y), w: Number(region.w), h: Number(region.h) }
        } else {
          const { monitors, focused } = await service.monitors({ signal: exec.signal })
          const monitor = args.monitor
            ? monitors.find((item) => item.name === String(args.monitor))
            : focused ?? monitors[0]
          if (!monitor) fail(Code.INVALID_ARGUMENT, 'No monitor matched "' + String(args.monitor ?? 'focused') + '".')
          frame = { ...monitor.box }
        }
        // A sampling interval the caller gave is validated rather than clamped:
        // "intervalMs": -5 was silently raised to 40 ms and the wait then ran
        // its whole timeout, which is the same silent clamp this plugin already
        // refuses for maxResults, timeoutMs and framerate. Zero keeps the
        // documented default, so only a negative value or a non-number is
        // refused.
        const asked = optionalInteger(args.intervalMs, 0, 'intervalMs', 2000)
        const intervalMs = Math.max(40, asked === 0 ? 120 : asked)
        const stableAsked = optionalInteger(args.stable, 0, 'stable', 10)
        const required = Math.max(1, stableAsked === 0 ? 2 : stableAsked)
        const deadline = Date.now() + timeoutMs
        const started = Date.now()
        let previous = null
        let identical = 0
        let samples = 0
        while (Date.now() < deadline) {
          const shot = await capture({
            waylandSocket,
            env: service.env,
            region: frame,
            scale: 0.15,
            format: 'png',
            timeoutMs: service.config.timeouts.capture,
            maxBytes: 4 * 1024 * 1024,
            signal: exec.signal,
          }).catch(() => null)
          samples += 1
          // A settle can take the whole timeout, so its progress is reported
          // when the client asked for it: a counter with a readable message,
          // and the counter only ever grows.
          report?.(samples, 'sampling the screen, ' + identical + ' of ' + required + ' identical frames')
          if (shot) {
            if (previous !== null && shot.data.equals(previous)) identical += 1
            else identical = 0
            previous = shot.data
            if (identical >= required) {
              return { action: 'settle', settled: true, elapsedMs: Date.now() - started, samples, frame, size: { width: shot.width, height: shot.height } }
            }
          }
          await delay(intervalMs, exec.signal)
        }
        return { action: 'settle', settled: false, elapsedMs: Date.now() - started, samples, frame }
      })
    },
  }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('The operation was aborted.')
      error.name = 'AbortError'
      reject(error)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      const error = new Error('The operation was aborted.')
      error.name = 'AbortError'
      reject(error)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
