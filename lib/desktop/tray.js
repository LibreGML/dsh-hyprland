/**
 * Tray items: the StatusNotifierItem icons a bar hosts, and their dbusmenu.
 *
 * A tray icon is not a window: a bar (waybar) hosts it and the application owns
 * the menu over DBus. A synthetic click on the icon reaches the bar's tray widget,
 * not the application, so the menu never opens — for a GTK/ayatana item it stays a
 * tooltip. That is a property of who renders the menu, not of the pointer, so the
 * menu is read and driven through the protocol that actually carries it:
 * org.kde.StatusNotifierItem for the items, com.canonical.dbusmenu for the menu
 * tree and the clicks.
 * @module dsh-hyprland/desktop/tray
 */
import { run } from "./act.js"
import { Code, fail } from "../core/errors.js"

/** The watcher that publishes every registered tray item. */
const WATCHERS = ["org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", "org.freedesktop.StatusNotifierWatcher", "/StatusNotifierWatcher"]

/** Run one busctl call and parse the JSON it prints. */
async function busctl(service, args, options = {}) {
  // The runner is injectable so a test can stand in for it without a bus: the
  // argument shape and the parsing are what this module owns.
  const runner = options.run ?? service.run ?? run
  const result = await runner("busctl", ["--user", "--json=short", ...args], { env: service.env, timeoutMs: options.timeoutMs ?? 8000 })
  if (!result.ok) {
    const text = String(result.stderr || result.stdout || "").trim()
    if (/not activatable|no such name|not provided by any/i.test(text)) fail(Code.WINDOW_NOT_FOUND, "Tray item is gone: " + text)
    fail(Code.INPUT_UNAVAILABLE, "busctl failed: " + (text || "no output"))
  }
  const text = result.stdout.trim()
  if (text === "") return null
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(Code.INPUT_UNAVAILABLE, "busctl returned unreadable JSON: " + String(error?.message ?? error))
  }
}

/** Split "/org/kde/StatusNotifierItem-123-1/StatusNotifierItem" into dest and path. */
export function splitItem(entry) {
  const text = String(entry ?? "")
  const slash = text.indexOf("/")
  if (slash <= 0) return null
  return { destination: text.slice(0, slash), path: text.slice(slash) }
}

/** Read one property, returning null when the item does not carry it. */
async function property(service, destination, path, iface, name, options = {}) {
  const runner = options.run ?? service.run ?? run
  const result = await runner("busctl", ["--user", "--json=short", "get-property", destination, path, iface, name], {
    env: service.env,
    timeoutMs: options.timeoutMs ?? 6000,
  })
  if (!result.ok) return null
  const text = result.stdout.trim()
  if (text === "") return null
  try {
    return JSON.parse(text)?.data ?? null
  } catch {
    return null
  }
}

/** Every tray item currently registered with the watcher. */
export async function listTrayItems(service, options = {}) {
  let registered = null
  for (let index = 0; index < WATCHERS.length; index += 2) {
    registered = await property(service, WATCHERS[index], WATCHERS[index + 1], "org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems", options)
    if (registered !== null) break
  }
  if (registered === null) {
    return { watcher: false, count: 0, items: [], note: "No StatusNotifierWatcher is running: no bar is hosting tray items, or none is registered." }
  }
  const entries = Array.isArray(registered) ? registered : []
  const items = []
  for (const entry of entries) {
    const item = splitItem(entry)
    if (!item) continue
    const [id, title, iconName, menu, status] = await Promise.all([
      property(service, item.destination, item.path, "org.kde.StatusNotifierItem", "Id", options),
      property(service, item.destination, item.path, "org.kde.StatusNotifierItem", "Title", options),
      property(service, item.destination, item.path, "org.kde.StatusNotifierItem", "IconName", options),
      property(service, item.destination, item.path, "org.kde.StatusNotifierItem", "Menu", options),
      property(service, item.destination, item.path, "org.kde.StatusNotifierItem", "Status", options),
    ])
    items.push({
      registered: String(entry),
      destination: item.destination,
      path: item.path,
      id: id ?? null,
      title: title ?? null,
      status: status ?? null,
      menu: menu ?? null,
      hasMenu: typeof menu === "string" && menu !== "" && menu !== "/NO_DBUSMENU",
      icon: typeof iconName === "string" && iconName !== "" ? iconName : null,
    })
  }
  return { watcher: true, count: items.length, items }
}

/**
 * Unwrap one value out of its GVariant JSON wrapper.
 *
 * busctl prints a variant argument as {"type": "...", "data": value}, and a
 * dbusmenu child node inside "av" keeps that wrapper. Reading the wrapper as a
 * node made every submenu and every entry disappear.
 * @param {unknown} value
 */
export function unwrapVariant(value) {
  let current = value
  for (let depth = 0; depth < 4; depth += 1) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return current
    if (typeof current.type !== "string" || !("data" in current)) return current
    current = current.data
  }
  return current
}

/** Flatten one dbusmenu node into the entries a caller can act on. */
export function flattenMenu(node, depth = 0, output = []) {
  const plain = unwrapVariant(node)
  if (!Array.isArray(plain) || plain.length < 3) return output
  const [id, rawProperties, rawChildren] = plain
  const properties = unwrapVariant(rawProperties) ?? {}
  const children = unwrapVariant(rawChildren)
  const props = properties && typeof properties === "object" && !Array.isArray(properties) ? properties : {}
  const label = unwrapVariant(props.label) ?? ""
  const enabled = unwrapVariant(props.enabled)
  const visible = unwrapVariant(props.visible)
  const type = unwrapVariant(props.type) ?? "standard"
  const toggle = unwrapVariant(props["toggle-state"])
  const isSeparator = String(type) === "separator"
  // The root node (id 0) is the menu itself: it carries no label and is not an
  // entry a caller could pick.
  if (!isSeparator && visible !== false && !(Number(id) === 0 && String(label) === "")) {
    output.push({
      id: Number(id),
      label: String(label),
      depth,
      type: String(type),
      enabled: enabled !== false,
      ...(toggle !== null && toggle !== undefined ? { checked: Number(toggle) === 1 } : {}),
      childCount: Array.isArray(children) ? children.length : 0,
    })
  }
  if (Array.isArray(children)) {
    for (const child of children) flattenMenu(child, depth + 1, output)
  }
  return output
}

/** Find the dbusmenu object path of one tray item. */
async function menuPath(service, selector, options = {}) {
  const items = await listTrayItems(service, options)
  if (!items.watcher) fail(Code.INPUT_UNAVAILABLE, items.note ?? "No tray items are registered.")
  const wanted = String(selector ?? "").trim().toLowerCase()
  const match = items.items.find(
    (item) =>
      wanted === "" ||
      wanted === "active" && item.status === "Active" ||
      String(item.title ?? "").toLowerCase().includes(wanted) ||
      String(item.id ?? "").toLowerCase().includes(wanted) ||
      item.registered.toLowerCase().includes(wanted),
  )
  if (!match) {
    fail(
      Code.WINDOW_NOT_FOUND,
      "No tray item matched \"" + String(selector) + "\". Known items: " +
        (items.items.map((item) => String(item.title ?? item.id ?? item.registered)).join(", ") || "none") + ".",
    )
  }
  if (!match.hasMenu) fail(Code.NOT_SUPPORTED, 'Tray item "' + String(match.title ?? match.id) + '" exposes no dbusmenu.')
  return { item: match, path: match.menu }
}

/** Read the menu tree of one tray item. */
export async function readTrayMenu(service, selector, options = {}) {
  const { item, path } = await menuPath(service, selector, options)
  const layout = await busctl(service, ["call", "--", item.destination, path, "com.canonical.dbusmenu", "GetLayout", "iias", "0", "-1", "0"], options)
  // GetLayout answers (revision, root): the first element is the revision
  // counter, not the menu. Reading data[0] as the root made every menu empty.
  const root = Array.isArray(layout?.data) ? layout.data[1] ?? null : null
  if (root === null) fail(Code.NOT_SUPPORTED, "Tray item \"" + String(item.title ?? item.id) + "\" answered no menu tree.")
  const entries = flattenMenu(root, 0, [])
  return {
    item: { title: item.title, id: item.id, destination: item.destination },
    menu: path,
    count: entries.length,
    entries,
    note: "Entries are the application's own menu: click one by id with action \"click\", which is what clicking the icon's menu item does.",
  }
}

/** Trigger one entry of a tray item's menu. */
export async function clickTrayMenu(service, selector, target, options = {}) {
  const { item, path } = await menuPath(service, selector, options)
  const menu = await readTrayMenu(service, selector, options)
  // A dbusmenu rebuilds its ids on every GetLayout: a caller that read the menu
  // and then acted on an id is fine, but an id remembered between calls goes
  // stale. A label is matched case-insensitively (and, failing that, as a
  // substring) so a caller can name the entry it means instead.
  const wanted = typeof target === "object" && target !== null ? target : { id: target }
  const byLabel = typeof wanted.label === "string" && wanted.label.trim() !== ""
  const label = byLabel ? wanted.label.trim().toLowerCase() : ""
  const entry = byLabel
    ? menu.entries.find((candidate) => candidate.label.toLowerCase() === label) ??
      menu.entries.find((candidate) => candidate.label.toLowerCase().includes(label))
    : menu.entries.find((candidate) => candidate.id === Number(wanted.id))
  if (!entry) {
    const known = menu.entries.filter((candidate) => candidate.childCount === 0).slice(0, 20).map((candidate) => candidate.label)
    fail(
      Code.INVALID_ARGUMENT,
      // The selector is optional (omitted uses the first item), so naming it
      // showed "Menu "undefined"" instead of the item that was searched.
      "Menu \"" + String(item?.title ?? item?.id ?? selector ?? "first") + "\" has no entry " +
        (byLabel ? "labelled \"" + String(wanted.label) + "\"" : "with id " + String(wanted.id)) +
        ". Read the menu again first (" + (known.length > 0 ? known.map((text) => JSON.stringify(text)).join(", ") : "no leaf entries") + ").",
    )
  }
  if (entry.enabled === false) fail(Code.NOT_SUPPORTED, 'Menu entry "' + entry.label + '" is disabled.')
  if (service.config.dryRun) return { dryRun: true, would: { item: item.title, id: entry.id, label: entry.label } }
  // Event(id, eventId, data, timestamp): the data argument is a variant, so it
  // carries its own type prefix. Passing a bare "0" made busctl reject the whole
  // call with "Invalid argument" before it reached the application.
  const result = await busctl(
    service,
    ["call", "--", item.destination, path, "com.canonical.dbusmenu", "Event", "isvu", String(entry.id), "clicked", "i", "0", "0"],
    options,
  )
  return {
    item: item.title,
    id: entry.id,
    label: entry.label,
    clicked: true,
    ...(result === null ? {} : { reply: result }),
  }
}

/** Read one tray item's menu without resolving a selector, for a global "what is there". */
export async function readAllTrayMenus(service, options = {}) {
  const items = await listTrayItems(service, options)
  if (!items.watcher) return { watcher: false, items: [] }
  const menus = []
  for (const item of items.items) {
    if (!item.hasMenu) {
      menus.push({ item: item.title ?? item.id, menu: null, count: 0, entries: [] })
      continue
    }
    const menu = await readTrayMenu(service, item.registered, options).catch(() => null)
    menus.push({ item: item.title ?? item.id, menu: item.menu, count: menu?.count ?? 0, entries: menu?.entries ?? [] })
  }
  return { watcher: true, items: menus }
}
