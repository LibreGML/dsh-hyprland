import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VirtualPointer } from '../lib/wayland/virtual-pointer.js'
import { fixed, wlString } from '../lib/wayland/wire.js'

function readU32(buffer, offset) {
  return buffer.readUInt32LE(offset)
}

test('wayland argument encoders match the wire format', () => {
  const two = wlString('ab')
  assert.equal(two.length, 8)
  assert.equal(two.readUInt32LE(0), 3)
  assert.equal(two.subarray(4, 6).toString(), 'ab')
  const four = wlString('abcd')
  assert.equal(four.length, 12)
  assert.equal(fixed(1.5).readInt32LE(0), 384)
  assert.equal(fixed(-2).readInt32LE(0), -512)
})

/**
 * A tiny fake compositor: it answers get_registry with one manager global and
 * answers sync so VirtualPointer.ensure() can complete.
 */
function fakeWayland(socketPath, { advertise }) {
  const messages = []
  const state = { registryId: 0 }
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0)
    let registryId = 0
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 8) {
        const objectId = readU32(buffer, 0)
        const sizeOpcode = readU32(buffer, 4)
        const size = sizeOpcode >>> 16
        if (buffer.length < size) return
        const opcode = sizeOpcode & 0xffff
        const payload = buffer.subarray(8, size)
        buffer = buffer.subarray(size)
        messages.push({ objectId, opcode, payload })
        if (objectId === 1 && opcode === 1) {
          registryId = readU32(payload, 0)
          state.registryId = registryId
          if (advertise) {
            const name = Buffer.alloc(4)
            name.writeUInt32LE(7, 0)
            const iface = wlString('zwlr_virtual_pointer_manager_v1')
            const version = Buffer.alloc(4)
            version.writeUInt32LE(2, 0)
            const body = Buffer.concat([name, iface, version])
            const header = Buffer.alloc(8)
            header.writeUInt32LE(registryId, 0)
            header.writeUInt32LE(((8 + body.length) << 16) | 0, 4)
            socket.write(Buffer.concat([header, body]))
          }
        }
        if (objectId === 1 && opcode === 0) {
          const callbackId = readU32(payload, 0)
          const body = Buffer.alloc(4)
          const header = Buffer.alloc(8)
          header.writeUInt32LE(callbackId, 0)
          header.writeUInt32LE((12 << 16) | 0, 4)
          socket.write(Buffer.concat([header, body]))
        }
      }
    })
    socket.on('error', () => {})
  })
  return new Promise((resolve) => {
    server.listen(socketPath, () => resolve({ server, messages, state }))
  })
}

test('a missing virtual-pointer manager reports INPUT_UNAVAILABLE', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-wl-'))
  const path = join(root, 'wayland-9')
  const fake = await fakeWayland(path, { advertise: false })
  const pointer = new VirtualPointer(path)
  try {
    await assert.rejects(pointer.ensure(), (error) => error.code === 'INPUT_UNAVAILABLE')
  } finally {
    pointer.close()
    await new Promise((resolve) => fake.server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure binds the manager and creates a virtual pointer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-wl-'))
  const path = join(root, 'wayland-8')
  const fake = await fakeWayland(path, { advertise: true })
  const pointer = new VirtualPointer(path)
  try {
    await pointer.ensure()
    assert.equal(pointer.ready, true)
    const bind = fake.messages.find((message) => message.objectId === fake.state.registryId && message.opcode === 0)
    assert.ok(bind, 'registry bind was sent')
    const managerId = readU32(bind.payload, bind.payload.length - 4)
    const create = fake.messages.find((message) => message.objectId === managerId && message.opcode === 0)
    assert.ok(create, 'create_virtual_pointer was sent')
    pointer.moveTo(100, 200, { x: 0, y: 0, w: 400, h: 400 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const motion = fake.messages.find((message) => message.opcode === 1 && message.payload.length === 20)
    assert.ok(motion, 'motion_absolute was sent')
    // The encoded value must decode back inside the pixel that was asked for:
    // the compositor floors the round trip, so a bare x lands on x-1.
    const decode = (raw, extent) => Math.floor((raw / 65535) * extent)
    assert.equal(decode(readU32(motion.payload, 4), 400), 100)
    assert.equal(decode(readU32(motion.payload, 8), 400), 200)
  } finally {
    pointer.close()
    await new Promise((resolve) => fake.server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})