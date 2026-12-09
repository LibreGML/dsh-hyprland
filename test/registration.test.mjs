import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, hasHyprland } from '../lib/index.js'
import { normalizeConfig } from '../lib/core/config.js'
import { createTools, TOOL_FACTORIES } from '../lib/tools/registry.js'

// The definitions are built from the FACTORY TABLE, not through apply(): apply
// refuses to mount where no Hyprland instance is reachable (that check is its own
// test), so building the tools is what a machine without a session can still do —
// and a checkout tested in CI is exactly that machine.
const tools = new Map()
for (const definition of createTools({ service: { config: normalizeConfig({}) }, llm: null, config: normalizeConfig({}) })) {
  tools.set(definition.name, definition)
}

test('the factory table builds the full tool set with valid definitions', async () => {
  // The count is the registry's, not a number typed here: a tool added to the
  // table is present, and a factory that stopped being listed is caught.
  assert.equal(tools.size, TOOL_FACTORIES.length)
  for (const definition of tools.values()) {
    assert.equal(typeof definition.name, 'string')
    assert.ok(definition.description.length > 20)
    assert.equal(typeof definition.parameters, 'object')
    assert.equal(definition.parameters.type, 'object')
    assert.ok(definition.output && definition.output.schema && typeof definition.output.render === 'function')
    assert.equal(typeof definition.execute, 'function')
    JSON.stringify(definition.parameters)
    validateNode(definition.parameters)
  }
  const expected = [
    'hypr_a11y',
    'hypr_act',
    'hypr_app',
    'hypr_bar',
    'hypr_browser',
    'hypr_capture',
    'hypr_clipboard',
    'hypr_config',
    'hypr_events',
    'hypr_exec',
    'hypr_help',
    'hypr_input',
    'hypr_keys',
    'hypr_layout',
    'hypr_lock',
    'hypr_look',
    'hypr_lua',
    'hypr_monitor',
    'hypr_overview',
    'hypr_pixel',
    'hypr_read',
    'hypr_state',
    'hypr_tray',
    'hypr_wait',
    'hypr_window',
    'hypr_workspace',
    'hypr_record',
    'hypr_bookmarks',
    'hypr_history',
    'hypr_firefox',
    'hypr_system',
    'hypr_snapshot',
    'hypr_devtools',
    'hypr_dom',
    'hypr_http',
    'hypr_camera',
    'hypr_audio',
    'hypr_send',
  ]
  assert.equal(tools.size, expected.length)
  for (const name of expected) assert.ok(tools.has(name), name + " is missing")
  for (const tool of tools.values()) {
    assert.equal(typeof tool.name, "string")
    assert.equal(typeof tool.execute, "function")
    assert.equal(typeof tool.parameters, "object")
  }
})

// apply() is the mount path, and it has its own gate: it refuses where no
// Hyprland instance is reachable. That gate is tested in host.test.mjs, so this
// test only runs where it can actually mount, and says why it skipped.
test('apply registers every factory it is given', { skip: hasHyprland() === false ? 'no Hyprland session in this environment' : false }, () => {
  const registered = new Map()
  const disposers = []
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    tools: { register: (definition) => { registered.set(definition.name, definition); return () => {} } },
    inject: () => ({ dispose: () => {} }),
    effect: (factory) => { const dispose = factory(); if (typeof dispose === 'function') disposers.push(dispose); return { dispose: () => {} } },
    attachments: undefined,
    llm: undefined,
  }
  apply(ctx, { viewer: { enabled: false } })
  assert.equal(registered.size, TOOL_FACTORIES.length)
  for (const definition of registered.values()) assert.equal(typeof definition.execute, 'function')
  for (const dispose of disposers) dispose()
})

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
function validateNode(node, path = 'parameters') {
  if (node === null || typeof node !== 'object') throw new Error(path + ' is not an object')
  if (node.type !== undefined && !TYPES.has(node.type)) throw new Error(path + ' has invalid type ' + node.type)
  if (node.properties !== undefined) {
    if (node.type !== 'object') throw new Error(path + ' has properties without type object')
    for (const [name, child] of Object.entries(node.properties)) validateNode(child, path + '.' + name)
  }
  if (node.items !== undefined) validateNode(node.items, path + '[]')
  if (node.oneOf !== undefined) node.oneOf.forEach((child, index) => validateNode(child, path + '.oneOf[' + index + ']'))
}
