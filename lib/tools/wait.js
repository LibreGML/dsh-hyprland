/**
 * hypr_wait: wait until the screen settles or a window appears.
 * @module dsh-hyprland/tools/wait
 */
import { capture, imageSize } from '../desktop/capture.js'
import { resolveWaylandSocket } from '../hypr/instance.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Wait without polling by hand: "settle" captures the screen (or one region) repeatedly and resolves once the pixels ' +
  'stop changing, which is what a rendering application or an animation needs; "window" waits for a window selector to ' +
  'appear and returns it; "gone" waits for it to disappear; "layer"/"layer-gone" wait for a layer surface such as ' +
  'rofi, wofi or fuzzel, which are launchers rather than windows. A timeout is a normal settled:false / matched:false answer.'

export function createWaitTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_wait',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['settle', 'window', 'gone', 'layer', 'layer-gone', 'a11y', 'text', 'modal', 'value'], required: true },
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
      mode: { type: 'string', enum: ['appear', 'disappear', 'gone', 'state'], description: 'a11y: what to wait for (default appear).' },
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
        if (action === 'text' || action === 'a11y') {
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
            const mode = args.mode ?? 'appear'
            if ((mode === 'appear' || mode === 'state') && seen) {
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
          const deadline = Date.now() + timeoutMs
          const started = Date.now()
          let current = null
          while (Date.now() < deadline) {
            const screen = await service.readText({ limit: 600, signal: exec.signal }).catch(() => null)
            current = (screen?.lines ?? []).find((line) => String(line.text).includes(wanted)) ?? null
            if (current) return { action, matched: true, elapsedMs: Date.now() - started, element, line: current }
            await delay(Math.max(60, Number(args.intervalMs) || 150), exec.signal)
          }
          return { action, matched: false, elapsedMs: Date.now() - started, element }
        }
        if (action !== 'settle') fail(Code.INVALID_ARGUMENT, 'Unknown wait action "' + action + '".')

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
        const intervalMs = Math.max(40, Math.min(2000, Number(args.intervalMs) || 120))
        const required = Math.max(1, Math.min(10, Number(args.stable) || 2))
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
