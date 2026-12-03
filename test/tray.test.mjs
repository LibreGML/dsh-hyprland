import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clickTrayMenu,
  flattenMenu,
  listTrayItems,
  readTrayMenu,
  splitItem,
  unwrapVariant,
} from '../lib/desktop/tray.js'

// ---------------------------------------------------------------- pure helpers

test('a registered name splits into a bus name and an object path', () => {
  assert.deepEqual(splitItem(':1.83/StatusNotifierItem'), { destination: ':1.83', path: '/StatusNotifierItem' })
  assert.deepEqual(splitItem('org.kde.StatusNotifierItem-1-1/StatusNotifierItem'), {
    destination: 'org.kde.StatusNotifierItem-1-1',
    path: '/StatusNotifierItem',
  })
})

test('a registered name without a path is not a tray item', () => {
  assert.equal(splitItem('no-slash-here'), null)
  assert.equal(splitItem('/leading-slash-only'), null)
  assert.equal(splitItem(''), null)
  assert.equal(splitItem(null), null)
})

test('a variant unwraps to its data and a plain value passes through', () => {
  assert.equal(unwrapVariant({ type: 's', data: 'Title' }), 'Title')
  assert.equal(unwrapVariant({ type: 'b', data: true }), true)
  assert.equal(unwrapVariant(42), 42)
  assert.equal(unwrapVariant(null), null)
  assert.equal(unwrapVariant('plain'), 'plain')
})

test('a nested variant unwraps more than one layer', () => {
  assert.equal(unwrapVariant({ type: 'v', data: { type: 's', data: 'deep' } }), 'deep')
})

test('an array is not a variant wrapper', () => {
  const list = [1, 2, 3]
  assert.equal(unwrapVariant(list), list)
})

test('a flat menu becomes one entry per node', () => {
  const entries = flattenMenu([0, {}, [{ type: '(ia{sv}av)', data: [1, { label: { type: 's', data: 'Dashboard' } }, []] }]], 0, [])
  assert.deepEqual(entries.map((entry) => [entry.label, entry.depth]), [['Dashboard', 1]])
})

test('a child node keeps its wrapper and its depth', () => {
  const child = { type: '(ia{sv}av)', data: [2, { label: { type: 's', data: 'Rule Mode' } }, []] }
  const entries = flattenMenu([0, {}, [child]], 0, [])
  assert.deepEqual(entries.map((entry) => [entry.label, entry.depth]), [['Rule Mode', 1]])
})

test('a nested submenu is flattened with growing depth', () => {
  const deep = { type: '(ia{sv}av)', data: [3, { label: { type: 's', data: '节点' } }, []] }
  const mid = { type: '(ia{sv}av)', data: [2, { label: { type: 's', data: '选择节点' } }, [deep]] }
  const entries = flattenMenu([0, {}, [mid]], 0, [])
  assert.deepEqual(entries.map((entry) => [entry.label, entry.depth]), [
    ['选择节点', 1],
    ['节点', 2],
  ])
})

test('a separator is dropped, not listed as an entry', () => {
  const separator = { type: '(ia{sv}av)', data: [2, { type: { type: 's', data: 'separator' } }, []] }
  const label = { type: '(ia{sv}av)', data: [3, { label: { type: 's', data: 'Profiles' } }, []] }
  const entries = flattenMenu([0, {}, [separator, label]], 0, [])
  assert.deepEqual(entries.map((entry) => entry.label), ['Profiles'])
})

test('an explicitly hidden node is dropped', () => {
  const hidden = { type: '(ia{sv}av)', data: [2, { label: { type: 's', data: 'Gone' }, visible: { type: 'b', data: false } }, []] }
  const shown = { type: '(ia{sv}av)', data: [3, { label: { type: 's', data: 'Shown' } }, []] }
  const entries = flattenMenu([0, {}, [hidden, shown]], 0, [])
  assert.deepEqual(entries.map((entry) => entry.label), ['Shown'])
})

test('the root node is not itself an entry', () => {
  const child = { type: '(ia{sv}av)', data: [9, { label: { type: 's', data: 'Dashboard' } }, []] }
  const entries = flattenMenu([0, { 'children-display': { type: 's', data: 'submenu' } }, [child]], 0, [])
  assert.deepEqual(entries.map((entry) => entry.label), ['Dashboard'])
})

test('a toggle carries its checked state and a plain entry does not', () => {
  const on = { type: '(ia{sv}av)', data: [2, { label: { type: 's', data: 'Rule Mode' }, 'toggle-state': { type: 'i', data: 1 } }, []] }
  const off = { type: '(ia{sv}av)', data: [3, { label: { type: 's', data: 'Global Mode' }, 'toggle-state': { type: 'i', data: 0 } }, []] }
  const plain = { type: '(ia{sv}av)', data: [4, { label: { type: 's', data: 'Profiles' } }, []] }
  const entries = flattenMenu([0, {}, [on, off, plain]], 0, [])
  assert.equal(entries[0].checked, true)
  assert.equal(entries[1].checked, false)
  assert.equal('checked' in entries[2], false)
})

test('a disabled entry is listed and marked disabled', () => {
  const off = { type: '(ia{sv}av)', data: [2, { label: { type: 's', data: 'Off' }, enabled: { type: 'b', data: false } }, []] }
  const entries = flattenMenu([0, {}, [off]], 0, [])
  assert.equal(entries[0].enabled, false)
})

test('a node that is not a menu list produces no entries', () => {
  assert.deepEqual(flattenMenu(4, 0, []), [])
  assert.deepEqual(flattenMenu(null, 0, []), [])
  assert.deepEqual(flattenMenu([], 0, []), [])
  assert.deepEqual(flattenMenu({ type: '(ia{sv}av)', data: 4 }, 0, []), [])
})

test('a label in a plain string property is still read', () => {
  const entries = flattenMenu([0, {}, [{ type: '(ia{sv}av)', data: [2, { label: 'Plain' }, []] }]], 0, [])
  assert.deepEqual(entries.map((entry) => entry.label), ['Plain'])
})

// -------------------------------------------------------- an injected busctl

/**
 * A busctl stand-in, so the tests cover the arguments this module builds and the
 * reply it parses without spawning a process: the runner is injectable for that.
 */
function fakeRunner(scenario) {
  const calls = []
  const runner = async (command, args) => {
    calls.push(args)
    assert.equal(command, 'busctl')
    const rest = args.slice(2)
    if (rest[0] === 'get-property') {
      const name = rest[rest.length - 1]
      if (!(name in scenario.properties)) return { ok: false, stdout: '', stderr: 'No such property' }
      return { ok: true, stdout: JSON.stringify({ type: 's', data: scenario.properties[name] }), stderr: '' }
    }
    const method = rest[rest.indexOf('--') + 4]
    if (!(method in scenario.methods)) return { ok: false, stdout: '', stderr: 'No such method' }
    return { ok: true, stdout: JSON.stringify(scenario.methods[method]), stderr: '' }
  }
  return { runner, calls }
}

const service = (runner) => ({ env: {}, config: {}, run: runner })

const ENTRY = (id, label, extra = {}) => ({
  type: '(ia{sv}av)',
  data: [id, { label: { type: 's', data: label }, ...extra }, []],
})

// ------------------------------------------------------------------- status

test('no watcher is reported, not an empty tray', async () => {
  const { runner } = fakeRunner({ properties: {}, methods: {} })
  const items = await listTrayItems(service(runner), {})
  assert.equal(items.watcher, false)
  assert.equal(items.count, 0)
  assert.match(items.note, /No StatusNotifierWatcher/)
})

test('the freedesktop watcher name is tried when the KDE one answers nothing', async () => {
  const calls = []
  const runner = async (command, args) => {
    calls.push(args)
    const name = args.slice(2)[args.slice(2).length - 1]
    // The KDE watcher answers nothing here; the freedesktop one carries it.
    // The watcher name is the destination (rest[1]); the interface argument is
    // always org.kde.StatusNotifierWatcher, so matching on it would never tell
    // the two watchers apart.
    const registered = args.slice(2)[1] === 'org.kde.StatusNotifierWatcher' ? undefined : [':1.9/A']
    if (registered === undefined) return { ok: false, stdout: '', stderr: 'No such property' }
    return { ok: true, stdout: JSON.stringify({ type: 's', data: registered }), stderr: '' }
  }
  const items = await listTrayItems(service(runner), {})
  assert.equal(items.watcher, true)
  assert.equal(items.count, 1)
  // The first two reads ask the two watcher names; the rest read the item.
  assert.ok(calls.length >= 2)
  assert.match(calls[0].join(' '), /get-property org\.kde\.StatusNotifierWatcher /)
  assert.match(calls[1].join(' '), /get-property org\.freedesktop\.StatusNotifierWatcher /)
})

test('every registered item is listed with its menu and status', async () => {
  const { runner } = fakeRunner({
    properties: {
      RegisteredStatusNotifierItems: [':1.9/StatusNotifierItem', ':1.10/org/ayatana/Item'],
      Id: 'tray-app',
      Title: 'Clash',
      Status: 'Active',
      Menu: '/Menu',
      IconName: '/run/icon.png',
    },
    methods: {},
  })
  const items = await listTrayItems(service(runner), {})
  assert.equal(items.watcher, true)
  assert.equal(items.count, 2)
  assert.deepEqual(items.items[0], {
    registered: ':1.9/StatusNotifierItem',
    destination: ':1.9',
    path: '/StatusNotifierItem',
    id: 'tray-app',
    title: 'Clash',
    status: 'Active',
    menu: '/Menu',
    hasMenu: true,
    icon: '/run/icon.png',
  })
  assert.equal(items.items[1].destination, ':1.10')
  assert.equal(items.items[1].path, '/org/ayatana/Item')
})

test('an item that exposes no dbusmenu answers hasMenu:false', async () => {
  for (const menu of ['/NO_DBUSMENU', '', null]) {
    const { runner } = fakeRunner({
      properties: { RegisteredStatusNotifierItems: [':1.9/A'], Menu: menu, Title: 'Plain' },
      methods: {},
    })
    const items = await listTrayItems(service(runner), {})
    assert.equal(items.items[0].hasMenu, false, 'menu ' + JSON.stringify(menu))
  }
})

test('a registered name that carries no path is skipped', async () => {
  const { runner } = fakeRunner({
    properties: { RegisteredStatusNotifierItems: ['no-path', '/only-path'], Title: 'Clash' },
    methods: {},
  })
  const items = await listTrayItems(service(runner), {})
  assert.equal(items.count, 0)
})

// --------------------------------------------------------------------- menu

test('the menu root is the second element of GetLayout, past the revision', async () => {
  const { runner, calls } = fakeRunner({
    properties: { RegisteredStatusNotifierItems: [':1.9/A'], Title: 'Clash', Menu: '/Menu' },
    methods: { GetLayout: { type: 'u(ia{sv}av)', data: [77, [0, {}, [ENTRY(189, 'Dashboard')]]] } },
  })
  const menu = await readTrayMenu(service(runner), 'clash', {})
  assert.equal(menu.menu, '/Menu')
  assert.deepEqual(menu.entries.map((entry) => entry.label), ['Dashboard'])
  const call = calls.find((args) => args.includes('GetLayout'))
  assert.deepEqual(call.slice(call.indexOf('GetLayout')), ['GetLayout', 'iias', '0', '-1', '0'])
})

test('a menu whose root is missing is refused, not reported empty', async () => {
  const { runner } = fakeRunner({
    properties: { RegisteredStatusNotifierItems: [':1.9/A'], Title: 'Clash', Menu: '/Menu' },
    methods: { GetLayout: { type: 'u(ia{sv}av)', data: [] } },
  })
  await assert.rejects(() => readTrayMenu(service(runner), 'clash', {}), /answered no menu tree/)
})

test('an item without a menu cannot be read', async () => {
  const { runner } = fakeRunner({
    properties: { RegisteredStatusNotifierItems: [':1.9/A'], Title: 'Plain' },
    methods: {},
  })
  await assert.rejects(() => readTrayMenu(service(runner), 'plain', {}), /exposes no dbusmenu/)
})

test('an unknown item names the items that do exist', async () => {
  const { runner } = fakeRunner({
    properties: { RegisteredStatusNotifierItems: [':1.9/A'], Title: 'Clash', Menu: '/Menu' },
    methods: {},
  })
  await assert.rejects(() => readTrayMenu(service(runner), 'chat', {}), /No tray item matched "chat"\. Known items: Clash/)
})

test('an item is selected by title, item id or registered name', async () => {
  for (const selector of ['clash', 'tray-app', ':1.9/StatusNotifierItem', 'Clash']) {
    const { runner } = fakeRunner({
      properties: { RegisteredStatusNotifierItems: [':1.9/StatusNotifierItem'], Title: 'Clash', Id: 'tray-app', Menu: '/Menu' },
      methods: { GetLayout: { type: 'u(ia{sv}av)', data: [1, [0, {}, [ENTRY(2, 'Dashboard')]]] } },
    })
    const menu = await readTrayMenu(service(runner), selector, {})
    assert.equal(menu.count, 1, 'selector ' + selector)
  }
})

// -------------------------------------------------------------------- click

function clickScenario(extraEntry) {
  const entries = [ENTRY(189, 'Dashboard'), ENTRY(190, 'Profiles'), ENTRY(191, 'Rule Mode', { 'toggle-state': { type: 'i', data: 1 } })]
  if (extraEntry) entries.push(extraEntry)
  return fakeRunner({
    properties: { RegisteredStatusNotifierItems: [':1.9/A'], Title: 'Clash', Menu: '/Menu' },
    methods: {
      GetLayout: { type: 'u(ia{sv}av)', data: [55, [0, {}, entries]] },
      Event: { type: '()', data: null },
    },
  })
}

test('a click names its entry by label and sends the variant arguments', async () => {
  const { runner, calls } = clickScenario()
  const value = await clickTrayMenu(service(runner), 'clash', { label: 'Rule Mode' }, {})
  assert.equal(value.id, 191)
  assert.equal(value.label, 'Rule Mode')
  assert.equal(value.item, 'Clash')
  assert.equal(value.clicked, true)
  const call = calls.find((args) => args.includes('Event'))
  assert.deepEqual(call.slice(call.indexOf('Event')), ['Event', 'isvu', '191', 'clicked', 'i', '0', '0'])
})

test('a label is matched case-insensitively and then as a substring', async () => {
  for (const label of ['rule mode', 'RULE', 'Rule']) {
    const { runner } = clickScenario()
    const value = await clickTrayMenu(service(runner), 'clash', { label }, {})
    assert.equal(value.id, 191, 'label ' + label)
  }
})

test('a click can use an id from the menu it just read', async () => {
  const { runner } = clickScenario()
  const value = await clickTrayMenu(service(runner), 'clash', { id: 190 }, {})
  assert.equal(value.label, 'Profiles')
})

test('an unknown label is refused with the labels that exist', async () => {
  const { runner } = clickScenario()
  await assert.rejects(
    () => clickTrayMenu(service(runner), 'clash', { label: 'zzz' }, {}),
    /has no entry labelled "zzz"\. Read the menu again first \("Dashboard", "Profiles", "Rule Mode"\)/,
  )
})

test('an unknown id is refused with the labels that exist', async () => {
  const { runner } = clickScenario()
  await assert.rejects(() => clickTrayMenu(service(runner), 'clash', { id: 999 }, {}), /has no entry with id 999/)
})

test('a disabled entry is refused and nothing is clicked', async () => {
  const disabled = ENTRY(192, 'Off', { enabled: { type: 'b', data: false } })
  const { runner, calls } = clickScenario(disabled)
  await assert.rejects(() => clickTrayMenu(service(runner), 'clash', { label: 'Off' }, {}), /is disabled/)
  assert.equal(calls.some((args) => args.includes('Event')), false)
})

test('a click under dryRun reports what it would click and sends nothing', async () => {
  const { runner, calls } = clickScenario()
  const value = await clickTrayMenu(
    { env: {}, config: { dryRun: true }, run: runner },
    'clash',
    { label: 'Profiles' },
    {},
  )
  assert.deepEqual(value, { dryRun: true, would: { item: 'Clash', id: 190, label: 'Profiles' } })
  assert.equal(calls.some((args) => args.includes('Event')), false)
})

test('a busctl failure that names no usable text is reported as unavailable', async () => {
  const { runner } = fakeRunner({
    properties: { RegisteredStatusNotifierItems: [':1.9/A'], Title: 'Clash', Menu: '/Menu' },
    methods: {},
  })
  await assert.rejects(() => readTrayMenu(service(runner), 'clash', {}), /busctl failed: No such method/)
})

test('an item that disappears before the menu read names the failure', async () => {
  // The watcher still lists it, then the menu read finds it gone.
  const runner = async (command, args) => {
    if (args.slice(2)[0] === 'get-property') {
      const name = args[args.length - 1]
      const value = name === 'Menu' ? '/Menu' : name === 'Title' ? 'Gone' : [':1.9/A']
      return { ok: true, stdout: JSON.stringify({ type: 's', data: value }), stderr: '' }
    }
    return { ok: false, stdout: '', stderr: 'The name is not activatable' }
  }
  await assert.rejects(() => readTrayMenu(service(runner), 'gone', {}), /Tray item is gone/)
})
