#!/usr/bin/env node
/**
 * The MCP server entry point: the plugin's tools over stdio.
 *
 * It refuses to start where Hyprland is not the compositor, exactly like the
 * plugin: a server whose every tool fails is worse than one clear message.
 */
import { hasHyprland } from '../lib/index.js'
import { createMcpServer, serveStdio } from '../lib/mcp/server.js'

const stderr = (message) => {
  process.stderr.write('dsh-hyprland-mcp: ' + message + String.fromCharCode(10))
}

if (!hasHyprland()) {
  stderr('no Hyprland instance socket was found under $XDG_RUNTIME_DIR/hypr, so every tool would fail.')
  stderr('Start a Hyprland session, or run this server inside one.')
  process.exit(1)
}

const server = createMcpServer({ log: stderr })
const stop = async () => {
  try {
    await server.close()
  } catch {
    /* the exit path must not throw */
  }
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

// A client that closes stdin is asking the server to stop: the compositor
// event stream and the browser session keep handles open, so the process has
// to be ended explicitly instead of waiting for an event loop that never
// empties.
serveStdio(server)
  .then(stop)
  .catch(async (error) => {
    stderr(String(error?.message ?? error))
    await stop()
  })
