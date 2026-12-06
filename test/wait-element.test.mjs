/**
 * Element-level waits: the decision, the polling, and the two bugs it fixes.
 *
 * A scripted bridge answers every request, so the whole wait is deterministic:
 * the cases cover a control that appears, one that becomes enabled, one that
 * changes state, one that disappears, one whose value changes, a re-render that
 * moves a node, an abort, and an unknown mode.
 *
 * The two regression cases are the shape the text wait had: a control that was
 * on screen the whole time (so "appeared" is not "changed"), and a value that
 * happened to be drawn somewhere else on screen while the field held the old one.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { waitElement } from '../lib/a11y/actions.js'
import { describeElement, matchesWhich, stateSignature, valueText, WHICH } from '../lib/a11y/element-match.js'

/** One element as the bridge serializes it. */
function element(overrides = {}) {
  return {
    role: 'push button',
    name: 'Save',
    rect: { x: 0, y: 0, w: 40, h: 20 },
    state: { enabled: true, visible: true, showing: true, focused: false, checked: false, expanded: false },
    path: [1, 2, 3],
    ...overrides,
  }
}

/** A service whose only real field is the timeout the wait reads. */
const service = { config: { a11y: { timeoutMs: 400 } }, env: {} }

/**
 * A bridge that answers from a script.
 *
 * `find` answers a list of entries and `inspect` answers one entry: the last
 * answer of each repeats, so a script only has to describe the change. An
 * Error in the script throws instead of answering, which is what a node that
 * was re-rendered or removed does.
 */
function scripted({ find = [[]], inspect = [] } = {}) {
  const calls = { find: 0, inspect: 0 }
  const orders = { find: [], inspect: [] }
  return {
    calls,
    orders,
    async request(op, payload) {
      if (op === 'find') {
        const index = Math.min(calls.find, find.length - 1)
        calls.find += 1
        orders.find.push(payload)
        const answer = find[index]
        if (answer instanceof Error) throw answer
        return { entries: Array.isArray(answer) ? answer : answer === null ? [] : [answer] }
      }
      if (op === 'inspect') {
        const index = Math.min(calls.inspect, inspect.length - 1)
        calls.inspect += 1
        orders.inspect.push(payload)
        const answer = inspect[index]
        if (answer instanceof Error) throw answer
        if (answer === null) throw new Error('the node is gone')
        return { entry: answer }
      }
      throw new Error('unexpected op ' + op)
    },
  }
}

test('every mode decides on the element state, not on the screen', () => {
  const on = element()
  const off = element({ state: { enabled: false, checked: false, focused: false, expanded: false, visible: false, showing: false } })
  assert.equal(matchesWhich(on, 'appear'), true)
  assert.equal(matchesWhich(null, 'appear'), false)
  assert.equal(matchesWhich(null, 'disappear'), true)
  assert.equal(matchesWhich(on, 'disappear'), false)
  assert.equal(matchesWhich(on, 'enabled'), true)
  assert.equal(matchesWhich(off, 'disabled'), true)
  assert.equal(matchesWhich(on, 'disabled'), false)
  assert.equal(matchesWhich(element({ state: { checked: true } }), 'checked'), true)
  assert.equal(matchesWhich(on, 'unchecked'), true)
  assert.equal(matchesWhich(element({ state: { checked: true } }), 'unchecked'), false)
  assert.equal(matchesWhich(element({ state: { focused: true } }), 'focused'), true)
  assert.equal(matchesWhich(on, 'unfocused'), true)
  assert.equal(matchesWhich(element({ state: { expanded: true } }), 'expanded'), true)
  assert.equal(matchesWhich(on, 'collapsed'), true)
  assert.equal(matchesWhich(on, 'visible'), true)
  assert.equal(matchesWhich(off, 'hidden'), true)
  assert.equal(matchesWhich(on, 'hidden'), false)
  // A missing element is not "unchecked": answering true for it made a wait
  // return before the control had ever been found.
  assert.equal(matchesWhich(null, 'unchecked'), false)
  assert.equal(matchesWhich(null, 'enabled'), false)
  assert.equal(matchesWhich(null, 'disabled'), false)
  assert.equal(matchesWhich(null, 'hidden'), false)
})

test('a value and a name are matched on the element itself, ignoring case', () => {
  const field = element({ role: 'entry', name: 'Search', value: { text: 'Hello World', current: 0 }, text: 'Hello World' })
  assert.equal(valueText(field), 'Hello World')
  assert.equal(matchesWhich(field, 'value', 'hello'), true)
  assert.equal(matchesWhich(field, 'value', 'goodbye'), false)
  assert.equal(matchesWhich(field, 'name', 'sea'), true)
  assert.equal(matchesWhich(field, 'name', 'SEARCH'), true)
  assert.equal(matchesWhich(field, 'name', 'nothing'), false)
  // An empty needle is refused: an empty filter matches everything, which is
  // a wait that returns instantly and verifies nothing.
  assert.equal(matchesWhich(field, 'value', ''), false)
  assert.equal(matchesWhich(field, 'name', ''), false)
  assert.equal(matchesWhich(field, 'value', '   '), false)
})

test('a spin button value is read from the value interface', () => {
  const spin = element({ role: 'spin button', state: {}, value: { current: 42.5, minimum: 0, maximum: 100, text: '42.5' } })
  assert.equal(valueText(spin), '42.5')
  assert.equal(matchesWhich(spin, 'value', '42'), true)
})

test('the state signature ignores the order of the flags', () => {
  const left = stateSignature({ state: { enabled: true, checked: false } })
  const right = stateSignature({ state: { checked: false, enabled: true } })
  assert.equal(left, right)
  assert.notEqual(left, stateSignature({ state: { enabled: false, checked: false } }))
  assert.equal(stateSignature(null), '')
})

test('a described element carries its identity and nothing from the bridge', () => {
  const described = describeElement(element({ extra: 'not serialized' }))
  assert.equal(described.role, 'push button')
  assert.equal(described.name, 'Save')
  assert.deepEqual(described.path, [1, 2, 3])
  assert.equal(described.state.enabled, true)
  assert.equal('extra' in described, false)
  assert.equal(describeElement(null), null)
})

test('an element that appears is reported once it is there', async () => {
  const bridge = scripted({ find: [[], [element()]] })
  const result = await waitElement(service, { role: 'push button', query: 'Save' }, { which: 'appear', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.equal(result.which, 'appear')
  assert.equal(result.rounds, 2)
  assert.equal(result.element.name, 'Save')
})

test('a control that is already there is not waited for', async () => {
  const bridge = scripted({ find: [[element()]] })
  const result = await waitElement(service, { role: 'push button' }, { which: 'enabled', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.equal(result.rounds, 1)
})

test('a control that becomes enabled is reported with its state', async () => {
  const bridge = scripted({
    find: [[element({ state: { enabled: false } })]],
    inspect: [element({ state: { enabled: false } }), element({ state: { enabled: true } })],
  })
  const result = await waitElement(service, { role: 'push button', query: 'Save' }, { which: 'enabled', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.equal(result.element.state.enabled, true)
})

test('a known element is re-read by its path instead of walking the tree again', async () => {
  const bridge = scripted({
    find: [[element({ state: { enabled: false } })]],
    inspect: [element({ state: { enabled: false } }), element({ state: { enabled: true } })],
  })
  const result = await waitElement(service, { role: 'push button', query: 'Save' }, { which: 'enabled', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  // One tree walk, then one inspect per round: a poll that walked the tree on
  // every round is what made a wait on a large application slow.
  assert.equal(bridge.calls.find, 1)
  assert.ok(bridge.calls.inspect >= 2)
  assert.deepEqual(bridge.orders.inspect[0].path, [2, 3])
})

test('a re-rendered node is found again, not waited on a dead path', async () => {
  const bridge = scripted({
    // The node is re-rendered: the path it had is gone, and the fresh walk
    // finds the new one, which is focused this time.
    find: [[], [element({ state: { focused: false } })], [element({ state: { focused: true } })]],
    inspect: [new Error('the node is gone')],
  })
  const result = await waitElement(service, { role: 'push button', query: 'Save' }, { which: 'focused', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  // The inspect failed once, so the next round walks the tree again.
  assert.ok(bridge.calls.find >= 2)
})

test('a state change is reported with what changed', async () => {
  const bridge = scripted({
    find: [[element({ state: { checked: false } })]],
    inspect: [element({ state: { checked: false } }), element({ state: { checked: true } })],
  })
  const result = await waitElement(service, { role: 'check box', query: 'Save' }, { which: 'state', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.equal(result.which, 'state')
  assert.equal(result.before.checked, false)
  assert.equal(result.after.checked, true)
})

test('a control that is on screen but unchanged is not a state change', async () => {
  // This is the bug the text wait had: "state" was answered as "appeared", so
  // a control that had not changed at all was reported as changed.
  const steady = element({ state: { checked: false } })
  const bridge = scripted({ find: [[steady]], inspect: [steady] })
  const result = await waitElement(service, { role: 'check box', query: 'Save' }, { which: 'state', bridge, timeoutMs: 200, intervalMs: 1 })
  assert.equal(result.matched, false)
  assert.equal(result.which, 'state')
  assert.ok(result.rounds >= 2)
})

test('a control that disappears is reported', async () => {
  const bridge = scripted({ find: [[element()]], inspect: [new Error('gone')] })
  const result = await waitElement(service, { role: 'push button' }, { which: 'disappear', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  assert.equal(result.which, 'disappear')
  assert.equal(result.element, null)
})

test('a value that the field reads back is matched on the field', async () => {
  const bridge = scripted({
    find: [[element({ role: 'entry', name: 'Search', value: { text: '' } })]],
    inspect: [
      element({ role: 'entry', name: 'Search', value: { text: '' } }),
      element({ role: 'entry', name: 'Search', value: { text: 'hyprland' } }),
    ],
  })
  const result = await waitElement(service, { role: 'entry', query: 'Search' }, { which: 'value', expected: 'hyprland', bridge, timeoutMs: 2000, intervalMs: 1 })
  assert.equal(result.matched, true)
  // A described element carries its value as text, so a caller reads the
  // value it matched instead of reaching into the bridge's shape.
  assert.equal(result.element.value, 'hyprland')
})

test('a value that never changes times out instead of matching the screen', async () => {
  const empty = element({ role: 'entry', name: 'Search', value: { text: '' } })
  const bridge = scripted({ find: [[empty]], inspect: [empty] })
  const result = await waitElement(service, { role: 'entry', query: 'Search' }, { which: 'value', expected: 'hyprland', bridge, timeoutMs: 200, intervalMs: 1 })
  assert.equal(result.matched, false)
  assert.equal(result.expected, 'hyprland')
})

test('a sampling interval is validated, not clamped', async () => {
  // "intervalMs": -5 was silently raised to 40 ms and the wait then ran its
  // whole timeout: the caller asked for a cadence the server cannot honour, and
  // clamping it is the silent default this plugin refuses elsewhere.
  // The decision is a verdict, not a throw: this function answers every
  // failure as one, and the tool layer turns the error into a refusal.
  const negative = await waitElement(service, { role: 'push button' }, { which: 'appear', bridge: scripted({ find: [[]] }), timeoutMs: 200, intervalMs: -5 })
  assert.match(negative.error, /positive whole number/)
  assert.equal(negative.matched, false)
  const text = await waitElement(service, { role: 'push button' }, { which: 'appear', bridge: scripted({ find: [[]] }), timeoutMs: 200, intervalMs: 'fast' })
  assert.match(text.error, /positive whole number/)
  // A fraction is refused too: a cadence of 1.5 ms is not a whole number of
  // milliseconds, and rounding it would be the silent clamp again.
  const fraction = await waitElement(service, { role: 'push button' }, { which: 'appear', bridge: scripted({ find: [[]] }), timeoutMs: 200, intervalMs: 1.5 })
  assert.match(fraction.error, /positive whole number/)
  // Zero keeps the documented default, so the wait still runs.
  const zero = await waitElement(service, { role: 'push button' }, { which: 'appear', bridge: scripted({ find: [[]] }), timeoutMs: 150, intervalMs: 0 })
  assert.equal(zero.matched, false)
})

test('an unknown mode is refused instead of answering false', async () => {
  const bridge = scripted({ find: [[element()]] })
  const result = await waitElement(service, {}, { which: 'sometime', bridge, timeoutMs: 100 })
  assert.equal(result.matched, false)
  assert.match(result.error, /unknown element wait/)
  assert.equal(bridge.calls.find, 0)
})

test('an abort ends the wait without leaving a timer', async () => {
  const controller = new AbortController()
  const bridge = scripted({ find: [[]] })
  const timer = setTimeout(() => controller.abort(), 30)
  await assert.rejects(
    async () => waitElement(service, { role: 'push button' }, { which: 'appear', bridge, timeoutMs: 5000, intervalMs: 60, signal: controller.signal }),
    /aborted/,
  )
  clearTimeout(timer)
})

test('a wait that never matches answers the last element it saw', async () => {
  const bridge = scripted({ find: [[element({ state: { enabled: false } })]] })
  const result = await waitElement(service, { role: 'push button' }, { which: 'enabled', bridge, timeoutMs: 150, intervalMs: 1 })
  assert.equal(result.matched, false)
  assert.equal(result.element.state.enabled, false)
  assert.ok(result.rounds >= 1)
  assert.ok(result.elapsedMs >= 100)
})

test('every mode has a decision, so the enum and the predicate cannot drift', () => {
  for (const which of WHICH) {
    const result = matchesWhich(element(), which, 'Save')
    assert.equal(typeof result, 'boolean', which + ' is not a decision')
  }
})
