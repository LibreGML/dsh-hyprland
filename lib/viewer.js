/**
 * Optional live desktop viewer.
 *
 * Serves a self-contained page plus a multipart JPEG stream. The routes are
 * read-only, loopback-only and pass the harness connection fence when that
 * service exists, so the viewer can never become an unauthenticated input
 * channel.
 * @module dsh-hyprland/viewer
 */

const VIEWER_PATH = '/dsh-hyprland/viewer'
const FRAMES_PATH = '/dsh-hyprland/frames'
const FRAME_PATH = '/dsh-hyprland/frame.jpg'

/** Whether a request came from this machine. */
function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** Mount the viewer routes when the profile carries a web server. */
export function installViewer(ctx, service) {
  let requestRejection = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (connectionCtx) => {
      connectionCtx.effect(
        () => {
          const connection = connectionCtx.connection
          if (connection && typeof connection.requestRejection === 'function') {
            requestRejection = (req) => connection.requestRejection(req)
          }
          return () => {
            requestRejection = null
          }
        },
        'dsh-hyprland:viewer-auth',
      )
    })
  }

  const trusted = (req) => {
    if (!isLoopback(req)) return false
    if (requestRejection) {
      try {
        if (requestRejection(req) !== undefined) return false
      } catch {
        return false
      }
    }
    return true
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () => {
        const disposers = [
          webCtx.webServer.register({
            kind: 'exact',
            path: VIEWER_PATH,
            handler: (req, res) => {
              if (!trusted(req)) {
                res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
                res.end('forbidden')
                return
              }
              res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
              res.end(viewerHtml(service))
            },
          }),
          webCtx.webServer.register({
            kind: 'exact',
            path: FRAME_PATH,
            handler: async (req, res) => {
              if (!trusted(req)) {
                res.writeHead(403)
                res.end()
                return
              }
              try {
                const capture = await service.capture({
                  target: 'monitor',
                  scale: service.config.viewer.scale,
                  format: 'jpeg',
                  quality: service.config.viewer.quality,
                  save: false,
                })
                res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store', 'content-length': String(capture.bytes) })
                res.end(capture.data)
              } catch (error) {
                res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
                res.end(String(error?.message ?? error))
              }
            },
          }),
          webCtx.webServer.register({
            kind: 'exact',
            path: FRAMES_PATH,
            handler: (req, res) => streamFrames(req, res, service, trusted),
          }),
        ]
        return () => {
          for (const dispose of disposers.reverse()) dispose()
        }
      },
      'dsh-hyprland:viewer-routes',
    )
  })
}

/** Stream multipart JPEG frames until the client disconnects. */
function streamFrames(req, res, service, trusted) {
  if (!trusted(req)) {
    res.writeHead(403)
    res.end()
    return
  }
  const fps = Math.max(1, Math.min(30, Number(service.config.viewer.fps) || 5))
  const interval = Math.max(50, Math.round(1000 / fps))
  res.writeHead(200, {
    'content-type': 'multipart/x-mixed-replace; boundary=frame',
    'cache-control': 'no-store',
    connection: 'close',
  })
  let closed = false
  let busy = false
  const stop = () => {
    closed = true
  }
  req.on('close', stop)
  req.on('error', stop)
  res.on('close', stop)
  res.on('error', stop)

  const tick = async () => {
    if (closed) return
    if (busy) {
      setTimeout(tick, interval)
      return
    }
    busy = true
    try {
      const capture = await service.capture({
        target: 'monitor',
        scale: service.config.viewer.scale,
        format: 'jpeg',
        quality: service.config.viewer.quality,
        save: false,
      })
      if (closed) return
      res.write('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + capture.bytes + '\r\n\r\n')
      res.write(capture.data)
      res.write('\r\n')
    } catch (error) {
      if (!closed) res.write('--frame\r\nContent-Type: text/plain\r\n\r\n' + String(error?.message ?? error) + '\r\n')
    } finally {
      busy = false
      if (!closed) setTimeout(tick, interval)
    }
  }
  void tick()
}

/** The self-contained viewer page. */
function viewerHtml(service) {
  const instance = service.instance?.signature ?? ''
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Hyprland desktop</title>',
    '<style>',
    'body{margin:0;background:#0b0f14;color:#cdd6f4;font:13px/1.5 system-ui,sans-serif;display:flex;flex-direction:column;min-height:100vh}',
    'header{display:flex;gap:12px;align-items:center;padding:10px 14px;border-bottom:1px solid #1f2937}',
    'header b{font-weight:600;color:#89b4fa}h1{font-size:14px;margin:0}',
    'main{flex:1;display:flex;align-items:center;justify-content:center;padding:14px}',
    'img{max-width:100%;max-height:calc(100vh - 120px);border:1px solid #1f2937;border-radius:6px;image-rendering:auto}',
    'footer{padding:8px 14px;color:#6c7086;border-top:1px solid #1f2937;font-size:12px}',
    'a{color:#89b4fa}',
    '</style></head><body>',
    '<header><h1>Hyprland desktop</h1><b>live</b><span id="meta"></span></header>',
    '<main><img id="stream" alt="Hyprland desktop stream"></main>',
    '<footer>Read-only mirror fed by grim at ' + service.config.viewer.fps + ' fps. This page never sends input. ' +
      'Instance: ' + instance + '</footer>',
    '<script>',
    'const img=document.getElementById("stream");',
    'const meta=document.getElementById("meta");',
    'function connect(){img.src="/dsh-hyprland/frames?t="+Date.now();}',
    'img.addEventListener("load",()=>{meta.textContent="streaming"});',
    'img.addEventListener("error",()=>{meta.textContent="reconnecting";setTimeout(connect,1500)});',
    'connect();',
    '</script></body></html>',
  ].join('\n')
}
