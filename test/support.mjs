/**
 * Test support: temporary Hyprland runtime trees and fake sockets.
 * @module dsh-hyprland/test/support
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'

/** Create one temporary runtime root plus one instance directory. */
export async function makeRuntime(signature = 'TEST_SIG_1') {
  const root = await mkdtemp(join(tmpdir(), 'dsh-hypr-test-'))
  const dir = join(root, 'hypr', signature)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'hyprland.lock'), '4242\n')
  return {
    root,
    signature,
    dir,
    socketPath: join(dir, '.socket.sock'),
    eventSocketPath: join(dir, '.socket2.sock'),
    async cleanup() {
      await rm(root, { recursive: true, force: true })
    },
  }
}

/**
 * Serve one reply per request on a Unix socket.
 * The handler receives the full request and returns the reply string.
 */
export async function serveRequests(socketPath, handler) {
  const sockets = new Set()
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
    })
    socket.on('end', () => {
      void Promise.resolve(handler(buffer))
        .then((reply) => {
          if (reply === undefined || reply === null) return
          socket.write(String(reply))
        })
        .catch(() => {})
        .finally(() => socket.end())
    })
    socket.on('error', () => {})
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  return {
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(() => resolve()))
    },
    connections: () => server.connections,
  }
}

/** Serve an event stream: on connect, call onClient(write, close). */
export async function serveEvents(socketPath, onClient) {
  const sockets = new Set()
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    const write = (line) => socket.write(line + '\n')
    const close = () => socket.destroy()
    onClient(write, close)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  return {
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

/** Encode one plugin reply with the expected marker. */
export function markerReply(payload) {
  return '__DSH_' + JSON.stringify(payload)
}
/** Serve a socket that accepts requests and never answers (timeout tests). */
export async function serveSilent(socketPath) {
  const sockets = new Set()
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('data', () => {})
    socket.on('error', () => {})
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  return {
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
