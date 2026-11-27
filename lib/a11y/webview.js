/**
 * WebKitGTK / Tauri web content reachability.
 *
 * WebKitGTK publishes its GTK chrome over AT-SPI but not the DOM: this build
 * ships no WebKitWebDriver, and WEBKIT_INSPECTOR_SERVER only listens until an
 * inspector client performs the WebKit remote-inspector handshake. This module
 * probes that socket and reports the truth instead of pretending the page can be
 * read through AT-SPI.
 * @module dsh-hyprland/a11y/webview
 */
import { connect } from 'node:net'

/** Try the WebKit remote inspector handshake, without inventing a protocol. */
export function probeInspector(service, { host = '127.0.0.1', port = 9222, timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    let answered = false
    const finish = (value) => {
      if (answered) return
      answered = true
      clearTimeout(timer)
      try {
        socket.destroy()
      } catch {
        /* already closed */
      }
      resolve(value)
    }
    const timer = setTimeout(() => {
      finish({
        listening: true,
        domReachable: false,
        reason:
          'The WebKit remote inspector accepted a TCP connection but did not answer without its binary handshake, so the DOM cannot be read this way either.',
        remedies: [
          'restart the application with GTK_MODULES=gail:atk-bridge to at least read its GTK chrome (hypr_app action:"relaunch")',
          'read the page by pixels with hypr_look and act with hypr_input',
          'a WebKitWebDriver (W3C) session is required for real DOM automation, and this build does not ship it',
        ],
      })
    }, timeoutMs)
    socket.on('connect', () => {
      socket.write('{"message":"setup","connectionID":1}\n')
    })
    socket.on('data', (chunk) => {
      const text = chunk.toString('utf8').slice(0, 400)
      finish({
        listening: true,
        domReachable: text.trim() !== '',
        handshake: text.trim(),
        reason: text.trim() === '' ? 'connected but the inspector sent no handshake' : 'the inspector answered',
      })
    })
    socket.on('error', (error) => {
      finish({
        listening: false,
        domReachable: false,
        error: String(error?.code ?? error?.message ?? error),
        reason:
          'No WebKit remote inspector is listening. Set WEBKIT_INSPECTOR_SERVER=127.0.0.1:9222 before starting the application to enable it.',
        remedies: [
          'restart the application with WEBKIT_INSPECTOR_SERVER=127.0.0.1:9222',
          'read the page by pixels with hypr_look and act with hypr_input',
          'AT-SPI exposes the GTK chrome only; this WebKitGTK build does not publish the DOM',
        ],
      })
    })
  })
}
