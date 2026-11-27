/**
 * AT-SPI bridge: the accessibility tree as text with precise geometry.
 *
 * GTK/Qt applications publish their widgets over AT-SPI with roles, labels and
 * window-relative rectangles. Wayland has no global surface coordinates, so
 * this module joins every frame with the matching Hyprland window and reports
 * absolute logical-layout rectangles that hypr_input can click directly.
 * @module dsh-hyprland/a11y
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Code, fail } from './errors.js'

const HELPER = fileURLToPath(new URL('./a11y/atspi.py', import.meta.url))

/** Run the Python helper with one JSON request. */
function runHelper(request, { timeoutMs = 8000, python = 'python3', signal } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(python, [HELPER], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, code: 'A11Y_UNAVAILABLE', error: String(error?.message ?? error) })
      return
    }
    const stdout = []
    const stderr = []
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, code: 'A11Y_TIMEOUT', error: 'The AT-SPI helper did not answer within ' + timeoutMs + 'ms.' })
    }, timeoutMs)
    const onAbort = () => {
      child.kill('SIGKILL')
      finish({ ok: false, code: 'ABORTED', error: 'The operation was aborted.' })
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) =>
      finish({ ok: false, code: 'A11Y_UNAVAILABLE', error: String(error?.message ?? error) }),
    )
    child.on('close', () => {
      const text = Buffer.concat(stdout).toString('utf8').trim()
      if (text === '') {
        finish({
          ok: false,
          code: 'A11Y_UNAVAILABLE',
          error: 'The AT-SPI helper produced no output: ' + (Buffer.concat(stderr).toString('utf8').trim().slice(0, 200) || 'no stderr'),
        })
        return
      }
      try {
        finish(JSON.parse(text))
      } catch {
        finish({ ok: false, code: 'INTERNAL', error: 'Unparseable AT-SPI output: ' + text.slice(0, 200) })
      }
    })
    child.stdin.end(JSON.stringify(request))
  })
}

/** Find the layer surface whose namespace matches an application name. */
export function matchLayer(name, layers) {
  const wanted = String(name ?? '').toLowerCase()
  if (wanted === '') return null
  for (const [monitor, info] of Object.entries(layers ?? {})) {
    for (const [level, items] of Object.entries(info?.levels ?? {})) {
      for (const item of items ?? []) {
        const namespace = String(item.namespace ?? '').toLowerCase()
        if (namespace === wanted) return { ...item, monitor, level }
      }
    }
  }
  return null
}

/** Match one AT-SPI application to a Hyprland window. */
export function matchWindow(app, windows) {
  if (Array.isArray(windows) && windows.length > 0) {
    if (typeof app.pid === 'number' && app.pid > 0) {
      const byPid = windows.find((window) => window.pid === app.pid)
      if (byPid) return byPid
    }
    const name = String(app.name ?? '').toLowerCase()
    if (name !== '') {
      const byClass = windows.find(
        (window) => String(window.class ?? '').toLowerCase() === name || String(window.initialClass ?? '').toLowerCase() === name,
      )
      if (byClass) return byClass
      const byTitle = windows.find((window) => String(window.title ?? '').toLowerCase().includes(name))
      if (byTitle) return byTitle
    }
  }
  return null
}

/** Attach absolute logical rectangles to a frame and its elements. */
export function absolutize(app, frame, window) {
  const origin = window ? { x: Number(window.at?.x ?? 0), y: Number(window.at?.y ?? 0) } : { x: 0, y: 0 }
  const frameRect = frame.rect ?? { x: 0, y: 0, w: 0, h: 0 }
  const baseX = origin.x + (Number.isFinite(frameRect.x) && frameRect.x > -1000 ? frameRect.x : 0)
  const baseY = origin.y + (Number.isFinite(frameRect.y) && frameRect.y > -1000 ? frameRect.y : 0)
  const elements = []
  for (const element of frame.elements ?? []) {
    const rect = element.rect
    if (!rect || rect.offscreen === true) continue
    const local = { x: Number(rect.x) || 0, y: Number(rect.y) || 0, w: Number(rect.w) || 0, h: Number(rect.h) || 0 }
    elements.push({
      role: element.role,
      name: element.name,
      local,
      logical: { x: baseX + local.x, y: baseY + local.y, w: local.w, h: local.h },
      center: { x: Math.round(baseX + local.x + local.w / 2), y: Math.round(baseY + local.y + local.h / 2) },
      actions: element.actions ?? [],
      state: element.state ?? {},
      ...(element.description === undefined ? {} : { description: element.description }),
      ...(element.text === undefined ? {} : { text: element.text }),
      depth: element.depth,
    })
  }
  return {
    app: app.name,
    pid: app.pid,
    frame: frame.title,
    window: window
      ? { class: window.class, title: window.title, address: window.address, at: window.at, size: window.size, monitor: window.monitor }
      : null,
    logicalOrigin: { x: baseX, y: baseY },
    elements,
  }
}

/**
 * Read the accessibility tree, joined with Hyprland window geometry.
 * @param {any} service
 * @param {{ action?: string, app?: string, query?: string, role?: string, depth?: number, maxNodes?: number, signal?: AbortSignal }} options
 */
export async function a11y(service, options = {}) {
  const python = service.config.a11y?.python || 'python3'
  const timeoutMs = service.config.a11y?.timeoutMs || 8000
  const reply = await runHelper(
    {
      action: options.action ?? 'tree',
      app: options.app,
      query: options.query,
      role: options.role,
      depth: options.depth,
      maxNodes: options.maxNodes,
    },
    { python, timeoutMs, signal: options.signal },
  )
  if (reply.ok !== true) {
    const mapped =
      reply.code === 'A11Y_UNAVAILABLE'
        ? Code.A11Y_UNAVAILABLE
        : reply.code === 'NOT_FOUND'
          ? Code.WINDOW_NOT_FOUND
          : reply.code === 'INVALID_ARGUMENT'
            ? Code.INVALID_ARGUMENT
            : reply.code === 'A11Y_TIMEOUT'
              ? Code.HYPRLAND_TIMEOUT
              : Code.INTERNAL
    fail(mapped, reply.error ?? 'The accessibility tree is unavailable.')
  }
  const windows = await service.windows({ signal: options.signal }).catch(() => [])
  const layers = await service.layers({ signal: options.signal }).catch(() => ({}))
  if (reply.action === 'status') {
    return {
      action: 'status',
      enabled: Array.isArray(reply.apps) && reply.apps.length > 0,
      apps: (reply.apps ?? []).map((app) => ({ ...app, window: matchWindow(app, windows)?.class ?? null })),
      hint:
        'Accessibility must be enabled per application: GTK_MODULES=gail:atk-bridge for GTK, QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 for Qt, or the desktop toolkit-accessibility flag. hypr_exec passes env so an app can be launched with it.',
    }
  }
  if (reply.action === 'invoke') {
    return {
      action: 'invoke',
      app: reply.app,
      frame: reply.frame,
      element: reply.element,
      actionName: reply.actionName,
      invoked: reply.invoked === true,
    }
  }
  if (reply.action === 'set-text') {
    return {
      action: 'set-text',
      app: reply.app,
      frame: reply.frame,
      index: reply.index,
      length: reply.length,
      ...(reply.via === undefined ? {} : { via: reply.via }),
    }
  }
  if (reply.action === 'find') {
    const results = (reply.results ?? []).filter((entry) => {
      if (entry.pid === undefined || !Number.isFinite(entry.pid) || entry.pid <= 0) return true
      try {
        process.kill(entry.pid, 0)
        return true
      } catch (error) {
        return error?.code === 'EPERM'
      }
    }).map((entry) => {
      const window = matchWindow({ name: entry.app, pid: entry.pid }, windows)
      const frame = { title: entry.frame, rect: entry.frameRect, elements: [entry.element] }
      const joined = absolutize({ name: entry.app, pid: entry.pid }, frame, window)
      return { ...joined, element: joined.elements[0] ?? null, elements: undefined }
    })
    return { action: 'find', count: results.length, results }
  }
  const processAlive = (pid) => {
    if (!Number.isFinite(pid) || pid <= 0) return true
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return error?.code === 'EPERM'
    }
  }
  const stale = []
  const apps = (reply.apps ?? []).map((app) => {
    const window = matchWindow(app, windows)
    const layer = window ? null : matchLayer(app.name, layers)
    return {
      app: app.name,
      pid: app.pid,
      stale: window === null && layer === null && !processAlive(app.pid),
      window: window ? { class: window.class, address: window.address, at: window.at } : null,
      layer: layer ? { namespace: layer.namespace, monitor: layer.monitor, at: { x: layer.x, y: layer.y }, size: { w: layer.w, h: layer.h } } : null,
      frames: (app.frames ?? []).map((frame) => absolutize(app, frame, window ?? (layer ? { at: { x: layer.x, y: layer.y } } : null))),
    }
  })
  const live = apps.filter((app) => {
    if (app.stale !== true) return true
    stale.push({ app: app.app, pid: app.pid })
    return false
  })
  return { action: 'tree', count: live.length, apps: live, stale }
}
