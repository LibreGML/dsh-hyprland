import test from 'node:test'
import assert from 'node:assert/strict'
import { CHANNEL, STACK, channelHint, channelReadsTree, stackOf } from '../lib/core/app-stack.js'

// A loaded library decides the stack, and Qt Widgets decides before an embedded
// CEF page: OBS links libcef.so for its browser source, yet its window is Qt.
test('a Qt Widgets window that embeds CEF stays Qt Widgets', () => {
  const derived = stackOf({ toolkit: 'Qt', toolkitVersion: '6.12.1', libraries: ['/usr/lib/libQt6Widgets.so.6', '/usr/lib/libcef.so'] })
  assert.equal(derived.stack, STACK.QT_WIDGETS)
  assert.equal(derived.channel, CHANNEL.ATSPI)
  assert.match(derived.reason, /libQt6Widgets\.so/)
})

test('a CEF window without Qt Widgets is Electron', () => {
  const derived = stackOf({ toolkit: 'Qt', toolkitVersion: '6.12.1', libraries: ['/opt/app/libcef.so', '/usr/lib/libQt6Core.so'] })
  assert.equal(derived.stack, STACK.ELECTRON)
  assert.equal(derived.channel, CHANNEL.CEF_ATSPI)
  assert.equal(channelReadsTree(derived.channel), true)
})

test('a WebKitGTK window is Tauri and only its chrome is exposed', () => {
  const derived = stackOf({ toolkit: 'gtk', toolkitVersion: '3.24.52', libraries: ['/usr/lib/libwebkit2gtk-4.1.so.0'] })
  assert.equal(derived.stack, STACK.TAURI)
  assert.equal(derived.channel, CHANNEL.GTK_CHROME_PIXELS)
  assert.equal(channelReadsTree(derived.channel), false)
  assert.match(channelHint(derived.stack, derived.channel), /page itself has no accessibility tree/)
})

test('GTK4 and GTK3 are told apart by the library', () => {
  assert.equal(stackOf({ toolkit: 'GTK', libraries: ['/usr/lib/libgtk-4.so.1'] }).stack, STACK.GTK4)
  assert.equal(stackOf({ toolkit: 'gtk', libraries: ['/usr/lib/libgtk-3.so.0'] }).stack, STACK.GTK3)
})

test('a Qt version decides when the loaded libraries could not', () => {
  const derived = stackOf({ toolkit: 'Qt', toolkitVersion: '5.12.12', libraries: [] })
  assert.equal(derived.stack, STACK.QT_WIDGETS)
  assert.equal(derived.channel, CHANNEL.ATSPI)
  assert.match(derived.reason, /toolkit Qt 5\.12\.12/)
})

test('a GTK version decides when the loaded libraries could not', () => {
  assert.equal(stackOf({ toolkit: 'GTK', toolkitVersion: '4.24.2', libraries: [] }).stack, STACK.GTK4)
  assert.equal(stackOf({ toolkit: 'gtk', toolkitVersion: '3.24.52', libraries: [] }).stack, STACK.GTK3)
})

test('an unknown stack is reported as unknown, never guessed', () => {
  const derived = stackOf({ toolkit: 'Gecko', toolkitVersion: '161', libraries: [] })
  assert.equal(derived.stack, STACK.UNKNOWN)
  assert.equal(derived.channel, CHANNEL.PIXELS)
  assert.match(derived.reason, /Gecko 161/)
  assert.match(channelHint(derived.stack, derived.channel), /could not be identified/)
})

test('a window with nothing to read is unknown without a toolkit claim', () => {
  const derived = stackOf({ libraries: [] })
  assert.equal(derived.stack, STACK.UNKNOWN)
  assert.match(derived.reason, /bus reports no toolkit/)
})

test('an AT-SPI and a CEF channel read a tree, a chrome-only one does not', () => {
  assert.equal(channelReadsTree(CHANNEL.ATSPI), true)
  assert.equal(channelReadsTree(CHANNEL.CEF_ATSPI), true)
  assert.equal(channelReadsTree(CHANNEL.GTK_CHROME_PIXELS), false)
  assert.equal(channelReadsTree(CHANNEL.PIXELS), false)
})

test('the hint for a CEF stack names the relaunch, and AT-SPI has none', () => {
  const cef = channelHint(STACK.ELECTRON, CHANNEL.CEF_ATSPI)
  assert.match(cef, /hypr_app action:"relaunch" and a11y:true/)
  assert.equal(channelHint(STACK.QT_WIDGETS, CHANNEL.ATSPI), null)
  assert.equal(channelHint(STACK.GTK3, CHANNEL.ATSPI), null)
})
