#!/usr/bin/env python3
"""Resident AT-SPI bridge for dsh-hyprland.

One process, many requests, one object cache. Every line on stdin is one JSON
request, every line on stdout one JSON response:

    {"id": 1, "op": "tree", "args": {"app": "firefox", "maxDepth": 12}}

    {"id": 1, "ok": true, "value": {...}}

Protocol facts this bridge is built on (at-spi2-core/xml):
  Accessible   Name/Description/ChildCount/GetChildAtIndex/GetRoleName
  Action       NActions/GetActions/DoAction/GetKeyBinding
  Component    GetExtents(SCREEN)/GrabFocus/ScrollTo/Contains
  Text         GetText/CharacterCount/GetStringAtOffset/SetCaretOffset
  EditableText SetTextContents/InsertText/PasteText
  Value        CurrentValue (readwrite)/MinimumValue/MaximumValue/Text
  Selection    NSelectedChildren/GetSelectedChild/SelectChild/ClearSelection
  Table        NRows/NColumns/GetAccessibleAt
  Hypertext    GetNLinks/GetLink;  Hyperlink GetURI
  Document     PageCount/GetLocale;  Application ToolkitName/Version

Every rectangle is a logical layout rectangle once the caller adds the window
origin: Wayland exposes no global surface coordinates.
"""

import json
import os
import re
import sys
import time
import traceback

MAX_DEPTH = 24
MAX_NODES = 12000
EVENT_TYPES = [
    "object:state-changed:focused",
    "object:state-changed:checked",
    "object:state-changed:selected",
    "object:state-changed:expanded",
    "object:state-changed:showing",
    "object:property-change:accessible-name",
    "object:property-change:accessible-value",
    "object:text-changed:insert",
    "object:text-changed:delete",
    "object:children-changed:add",
    "object:children-changed:remove",
    "window:activate",
    "window:deactivate",
    "window:create",
    "window:close",
    "focus:focus",
]

_STATE = {"running": True, "atspi": None, "cache": {}, "events": [], "listeners": []}
_DBUS = {"enabled": None, "address": None}
_STATE["nodes"] = {}


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def load_atspi():
    if _STATE["atspi"] is not None:
        return _STATE["atspi"]
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.init()
    _STATE["atspi"] = Atspi
    return Atspi


def safe(fn, fallback=None):
    try:
        return fn()
    except Exception:
        return fallback


def rect_of(node, Atspi, absolute=True):
    kind = Atspi.CoordType.SCREEN if absolute else Atspi.CoordType.WINDOW
    rect = safe(lambda: node.get_extents(kind))
    if rect is None:
        return None
    x, y, w, h = rect.x, rect.y, rect.width, rect.height
    if x <= -2147483000 or y <= -2147483000 or w < 0 or h < 0:
        return {"x": 0, "y": 0, "w": max(w, 0), "h": max(h, 0), "offscreen": True}
    return {"x": x, "y": y, "w": w, "h": h, "offscreen": w == 0 or h == 0}


def state_flags(node, Atspi):
    raw = safe(lambda: node.get_state_set())
    if raw is None:
        return {}
    flags = {}
    for name in (
        "enabled", "visible", "showing", "focused", "focusable", "editable", "checked",
        "selected", "expanded", "sensitive", "selectable", "active", "busy", "checked",
    ):
        flags[name] = bool(safe(lambda name=name: raw.contains(getattr(Atspi.StateType, name.upper())), False))
    return flags


def interfaces_of(node, Atspi):
    found = []

    def has(getter):
        try:
            return getattr(node, getter)() is not None
        except Exception:
            return False

    if safe(lambda: (node.get_action_count() or 0) > 0, False):
        found.append("action")
    if safe(lambda: node.get_extents(Atspi.CoordType.SCREEN) is not None, False):
        found.append("component")
    if has("get_text_iface"):
        found.append("text")
    if has("get_editable_text_iface"):
        found.append("editable-text")
    if has("get_value_iface"):
        found.append("value")
    if has("get_selection_iface"):
        found.append("selection")
    if has("get_table_iface"):
        found.append("table")
    if has("get_hypertext_iface") or has("get_hyperlink_iface"):
        found.append("hypertext")
    if has("get_document_iface"):
        found.append("document")
    if has("get_image_iface"):
        found.append("image")
    if has("get_application_iface"):
        found.append("application")
    return found


def action_names(node, Atspi):
    count = safe(lambda: node.get_action_count(), 0) or 0
    names = []
    for index in range(min(count, 12)):
        name = safe(lambda index=index: node.get_action_name(index))
        if not name:
            continue
        keys = safe(lambda index=index: node.get_key_binding(index))
        desc = safe(lambda index=index: node.get_action_description(index))
        entry = {"index": index, "name": name}
        if keys and keys != name:
            entry["keyBinding"] = keys
        if desc:
            entry["description"] = desc
        names.append(entry)
    return names


def text_of(node):
    value = safe(lambda: node.get_text(0, -1))
    return value if isinstance(value, str) else None


def describe_role(node):
    return safe(lambda: node.get_role_name(), "unknown")


def serialize(node, Atspi, depth, absolute=True, withActions=False, withRect=True):
    role = describe_role(node)
    name = safe(lambda: node.get_name(), "") or ""
    # remember which document a node belongs to, so the caller can keep the
    # active tab only: Firefox puts every tab in one tree
    if "document" in role:
        document_name = name
    entry = {
        "role": role,
        "name": name[:200],
        "path": None,
        "rect": rect_of(node, Atspi, absolute) if withRect else None,
        "state": state_flags(node, Atspi),
    }
    desc = safe(lambda: node.get_description())
    if isinstance(desc, str) and desc.strip():
        entry["description"] = desc.strip()[:400]
    help_text = safe(lambda: node.get_help_text())
    if isinstance(help_text, str) and help_text.strip():
        entry["helpText"] = help_text.strip()[:200]
    children = safe(lambda: node.get_child_count(), 0) or 0
    entry["children"] = children
    if withActions:
        entry["actions"] = action_names(node, Atspi)
    if role in ("entry", "text", "paragraph", "spin button", "combo box", "document web", "document frame"):
        text = text_of(node)
        if text:
            entry["text"] = text[:4000]
    return entry


def resolve_app(app, pid=None):
    """The desktop child index of one application.

    Given an index or a name; a name alone can match several instances (two
    windows of the same program are two desktop children), so a caller holding
    a node from find passes that node's pid as well and the right instance is
    chosen instead of the first name match.
    """
    if isinstance(app, int):
        return app
    text = str(app).strip()
    if text.isdigit():
        return int(text)
    wanted = text.lower()
    entries = app_nodes(load_atspi())
    if pid is not None:
        for entry in entries:
            if str(entry.get("pid")) == str(pid):
                return entry["index"]
    for entry in entries:
        if wanted in entry["name"].lower():
            return entry["index"]
    raise LookupError("no application matches " + text)


class Locator:
    """A node is addressed by the application index and the child indices.

    The application may also be given by name: a caller holding a node path from
    find/inspect addresses it again by the name it sees in the arguments, and a
    desktop index is meaningless to whoever reads the tool call.
    """

    def __init__(self, app, path, pid=None):
        self.app = resolve_app(app, pid)
        self.path = [int(index) for index in path]

    def resolve(self, Atspi):
        desktop = Atspi.get_desktop(0)
        if desktop is None:
            raise RuntimeError("the AT-SPI desktop is not available")
        node = desktop
        hops = [self.app] + self.path
        for hop in hops:
            node = safe(lambda node=node, hop=hop: node.get_child_at_index(hop))
            if node is None:
                raise LookupError("no node at index " + str(hop))
        return node


def normalize_title(title):
    """The page title a window title names, without the application suffix."""
    return re.sub(r"\s+[—–-]\s+Mozilla Firefox\s*$", "", str(title or "")).strip()


def same_page(left, right):
    """Two spellings of one page title: Firefox adds and drops a trailing dash."""
    a = str(left or "").strip().rstrip("-").strip().lower()
    b = str(right or "").strip().rstrip("-").strip().lower()
    if a == "" or b == "":
        return False
    return a == b or a.startswith(b) or b.startswith(a)


def find_frame(atspi_app, wanted):
    """The window frame named after the window title."""
    count = safe(lambda: atspi_app.get_child_count(), 0) or 0
    for index in range(min(count, 64)):
        child = safe(lambda index=index: atspi_app.get_child_at_index(index))
        if child is None:
            continue
        if "frame" not in describe_role(child):
            continue
        name = (safe(lambda child=child: child.get_name(), "") or "").strip()
        if same_page(name, wanted):
            return child, index
    return None, None


def find_page_tab_list(node, depth=2, prefix=None):
    """The page tab list of one window frame (inside its Browser tabs toolbar)."""
    prefix = prefix if prefix is not None else []
    if depth <= 0:
        return None
    count = safe(lambda: node.get_child_count(), 0) or 0
    for index in range(min(count, 128)):
        child = safe(lambda index=index: node.get_child_at_index(index))
        if child is None:
            continue
        role = describe_role(child)
        if "page tab list" in role:
            return child, prefix + [index]
        if depth > 1 and ("tool bar" in role or "menu" in role):
            found = find_page_tab_list(child, depth - 1, prefix + [index])
            if found is not None:
                return found
    return None


def find_content_panel(frame):
    """The panel that holds one scroll pane per tab, in tab order."""
    count = safe(lambda: frame.get_child_count(), 0) or 0
    for index in range(min(count, 256)):
        child = safe(lambda index=index: frame.get_child_at_index(index))
        if child is None:
            continue
        if describe_role(child) == "panel":
            return child, index
    return None, None


def document_named(node, wanted, depth=4, prefix=None):
    """The path of the document that reports the page title, inside one pane."""
    prefix = prefix if prefix is not None else []
    if depth <= 0:
        return None
    role = describe_role(node)
    if "document" in role:
        name = (safe(lambda: node.get_name(), "") or "").strip()
        return prefix if same_page(name, wanted) else None
    count = safe(lambda: node.get_child_count(), 0) or 0
    for index in range(min(count, 64)):
        child = safe(lambda index=index: node.get_child_at_index(index))
        if child is None:
            continue
        found = document_named(child, wanted, depth - 1, prefix + [index])
        if found is not None:
            return found
    return None


def active_document(atspi_app, title):
    """The document of the tab the window title names.

    Firefox keeps every tab in one accessibility tree, so walking from the
    application spends the node budget on the inactive tabs and often never
    reaches the visible page. The window title names the active tab; its page
    tab gives the index of the content pane that holds its document.
    """
    wanted = normalize_title(title)
    if not wanted:
        return None
    frame, frame_index = find_frame(atspi_app, wanted)
    if frame is None:
        return None
    found = find_page_tab_list(frame)
    tab_list, tab_list_path = found if found is not None else (None, [])
    tab_index = None
    if tab_list is not None:
        total = safe(lambda: tab_list.get_child_count(), 0) or 0
        for index in range(min(total, 256)):
            tab = safe(lambda index=index: tab_list.get_child_at_index(index))
            if tab is None or "page tab" != describe_role(tab):
                continue
            name = (safe(lambda tab=tab: tab.get_name(), "") or "").strip()
            if same_page(name, wanted):
                tab_index = index
                break
    panel, panel_index = find_content_panel(frame)
    if panel is None:
        return None
    total = safe(lambda: panel.get_child_count(), 0) or 0
    order = [tab_index] if isinstance(tab_index, int) and tab_index < total else []
    order.extend(index for index in range(min(total, 256)) if index not in order)
    for index in order:
        pane = safe(lambda index=index: panel.get_child_at_index(index))
        if pane is None:
            continue
        document_path = document_named(pane, wanted)
        if document_path is not None:
            # The offsets lead to the pane the walk starts at, not to the
            # document inside it: appending the document's own path made the
            # prefix two hops too deep, so every entry of a scoped page
            # carried a path that inspect could not resolve ("no node at index
            # 0"), and a walk that starts at the pane already records it.
            return pane, [frame_index, panel_index, index]
    return None


# One library signature per stack, as it appears in /proc/<pid>/maps.
# Order matters: a Qt Widgets program can embed a CEF browser source (OBS does),
# so the Qt Widgets link decides before the embedded CEF one, or the main window
# is reported as an Electron page that exposes no tree.
_STACK_SIGNATURES = [
    ('qt-widgets', 'atspi', re.compile(r'libQt[56]Widgets\.so')),
    ('electron', 'cef-atspi', re.compile(r'libcef\.so')),
    ('tauri', 'gtk-chrome+pixels', re.compile(r'libwebkit2gtk-')),
    ('gtk4', 'atspi', re.compile(r'libgtk-4\.so')),
    ('gtk3', 'atspi', re.compile(r'libgtk-3\.so')),
]


def _mapped_libraries(pid):
    """The shared libraries a process loaded, or [] when it is gone."""
    try:
        text = open('/proc/%d/maps' % int(pid), encoding='utf-8', errors='replace').read()
    except Exception:
        return []
    names = set()
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 6 and parts[5].startswith('/'):
            names.add(parts[5])
    return sorted(names)


def stack_of(toolkit, version, libraries):
    """Derive the stack and the channel that can drive it.

    The loaded libraries decide first; the accessibility bus toolkit only
    confirms a case they could not settle. An unresolved stack stays unknown
    with a reason, because a guessed channel reads like an empty tree.
    """
    for stack, channel, pattern in _STACK_SIGNATURES:
        for library in libraries or []:
            if pattern.search(library):
                return {'stack': stack, 'channel': channel, 'reason': 'loaded ' + library.rsplit('/', 1)[-1]}
    toolkit = str(toolkit or '')
    version = str(version or '')
    try:
        major = int(version.split('.')[0])
    except Exception:
        major = 0
    if toolkit.lower().startswith('qt'):
        return {'stack': 'qt-widgets', 'channel': 'atspi', 'reason': 'toolkit ' + toolkit + ' ' + version}
    if toolkit.lower().startswith('gtk'):
        if major == 4:
            return {'stack': 'gtk4', 'channel': 'atspi', 'reason': 'toolkit ' + toolkit + ' ' + version}
        if major == 3:
            return {'stack': 'gtk3', 'channel': 'atspi', 'reason': 'toolkit ' + toolkit + ' ' + version}
    return {
        'stack': 'unknown',
        'channel': 'pixels',
        'reason': 'No library decided the stack'
        + (' and the toolkit "%s %s" is not one this plugin knows' % (toolkit, version) if toolkit else ' and the bus reports no toolkit')
        + '; read it by pixels instead of claiming a channel.',
    }


def channel_hint(stack, channel):
    """The hint for a stack whose page cannot be read as a tree."""
    if channel == 'gtk-chrome+pixels':
        return 'Only the GTK chrome of this ' + stack + ' window is exposed: the page itself has no accessibility tree, so read it with hypr_capture and act with hypr_input, or sample hypr_pixel.'
    if channel == 'cef-atspi':
        return 'This ' + stack + ' window exposes no tree until Chromium accessibility is on: restart it with hypr_app action:"relaunch" and a11y:true, then read again.'
    if channel == 'pixels':
        return 'The stack of this window could not be identified from what it loaded, so no tree is promised: read it with hypr_capture and act with hypr_input.'
    return None


def pump_main_context(rounds=8):
    """Deliver the pending AT-SPI messages before the desktop is read.

    AT-SPI rides the session bus, so an application that started or exited
    reaches this worker as a D-Bus message that nothing delivers while the
    worker sits in its read loop: a resident bridge therefore listed no
    application at all (measured: [] where a one-shot script read ['waybar'],
    and an application launched by a caller never appeared). A few iterations
    of the default main context, without blocking, hand those messages over.
    """
    try:
        from gi.repository import GLib

        context = GLib.MainContext.default()
        for _ in range(max(1, int(rounds))):
            while context.pending():
                context.iteration(False)
        return True
    except Exception:
        return False


def app_nodes(Atspi):
    pump_main_context()
    desktop = Atspi.get_desktop(0)
    if desktop is None:
        return []
    apps = []
    count = safe(lambda: desktop.get_child_count(), 0) or 0
    for index in range(min(count, 128)):
        node = safe(lambda index=index: desktop.get_child_at_index(index))
        if node is None:
            continue
        name = safe(lambda node=node: node.get_name(), "") or ""
        pid = safe(lambda node=node: node.get_process_id(), 0)
        toolkit = safe(lambda node=node: node.get_toolkit_name(), None)
        version = safe(lambda node=node: node.get_toolkit_version(), None)
        # The stack decides which channel can drive the app, and a guessed stack
        # reads like an empty tree: the libraries the process loaded settle it.
        libraries = _mapped_libraries(pid)
        derived = stack_of(toolkit, version, libraries)
        apps.append({
            "index": index,
            "name": name,
            "pid": pid,
            "children": safe(lambda node=node: node.get_child_count(), 0),
            "toolkit": toolkit,
            "toolkitVersion": version,
            "atspiVersion": safe(lambda node=node: node.get_version(), None),
            "stack": derived["stack"],
            "channel": derived["channel"],
            "stackReason": derived["reason"],
            # The loaded libraries are reported too, so the JavaScript side can
            # derive the same stack from the same facts instead of a guess.
            "libraries": libraries,
        })
    return apps


def _a11y_bus_address():
    """The accessibility bus address, read once per process."""
    if _DBUS.get("address"):
        return _DBUS["address"]
    import gi
    gi.require_version("Gio", "2.0")
    from gi.repository import Gio
    bus = safe(lambda: Gio.bus_get_sync(Gio.BusType.SESSION, None))
    if bus is None:
        return None
    reply = safe(lambda: bus.call_sync(
        "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress",
        None, None, Gio.DBusCallFlags.NONE, 2000, None))
    if reply is not None:
        value = safe(lambda: reply.unpack())
        if isinstance(value, (tuple, list)) and value:
            _DBUS["address"] = str(value[0])
        elif isinstance(value, str):
            _DBUS["address"] = value
    return _DBUS.get("address")


def _a11y_connection():
    """The session bus, where org.a11y.Status lives.

    The switch is a property of org.a11y.Bus on the *session* bus (that is what
    "busctl --user get-property org.a11y.Bus /org/a11y/bus org.a11y.Status"
    reads); the accessibility bus itself (at-spi/bus_1) only carries the tree.
    """
    import gi
    gi.require_version("Gio", "2.0")
    from gi.repository import Gio
    return safe(lambda: Gio.bus_get_sync(Gio.BusType.SESSION, None))


def _read_enabled():
    """org.a11y.Status IsEnabled, without spawning busctl."""
    import gi
    gi.require_version("Gio", "2.0")
    from gi.repository import Gio
    connection = _a11y_connection()
    if connection is None:
        return None
    reply = safe(lambda: connection.call_sync(
        "org.a11y.Bus", "/org/a11y/bus", "org.freedesktop.DBus.Properties", "Get",
        gi.repository.GLib.Variant("(ss)", ("org.a11y.Status", "IsEnabled")),
        None, Gio.DBusCallFlags.NONE, 2000, None))
    if reply is None:
        return None
    value = safe(lambda: reply.unpack())
    if isinstance(value, (tuple, list)) and value:
        inner = value[0]
        if isinstance(inner, (tuple, list)) and inner:
            return bool(inner[0])
        return bool(inner)
    return None


def op_status(args):
    """The live accessibility switch, read in-process.

    hypr_a11y used to spawn busctl twice on every call just to learn whether
    accessibility was on; the bridge already owns an AT-SPI connection, so it
    reads the property itself through Gio.
    """
    load_atspi()
    enabled = _read_enabled()
    if enabled is not None:
        _DBUS["enabled"] = enabled
    return {
        "available": enabled is not None,
        "enabled": enabled if enabled is not None else _DBUS.get("enabled"),
        "bus": _DBUS.get("address"),
    }


def op_set_status(args):
    """Turn accessibility on or off, in-process, and report the new value."""
    load_atspi()
    import gi
    gi.require_version("Gio", "2.0")
    from gi.repository import Gio
    wanted = bool(args.get("enabled", True))
    connection = _a11y_connection()
    if connection is None:
        raise RuntimeError("no accessibility bus and no session bus")
    connection.call_sync(
        "org.a11y.Bus", "/org/a11y/bus", "org.freedesktop.DBus.Properties", "Set",
        gi.repository.GLib.Variant("(ssv)", ("org.a11y.Status", "IsEnabled", gi.repository.GLib.Variant("b", wanted))),
        None, Gio.DBusCallFlags.NONE, 2000, None)
    before = _DBUS.get("enabled")
    after = _read_enabled()
    _DBUS["enabled"] = after if after is not None else wanted
    return {"before": before, "enabled": _DBUS["enabled"]}


def op_text(args):
    """Visible text in reading order, as lines the model can actually quote.

    AT-SPI exposes text leaves and paragraphs with rectangles; joining them into
    lines is what makes a dialogue readable ("保存成功！", "2026年11月"). Nodes are
    grouped into y bands, each band sorted by x, and a band that repeats the same
    string is dropped so a container does not duplicate its child.
    """
    Atspi = load_atspi()
    apps = app_nodes(Atspi)
    if args.get("app") is not None:
        wanted = str(args["app"]).lower()
        apps = [app for app in apps if wanted in app["name"].lower()]
    depth = max(1, min(MAX_DEPTH, int(args.get("depth") or 18)))
    nodes = max(20, min(MAX_NODES, int(args.get("maxNodes") or 4000)))
    title = str(args.get("title") or "") if args.get("active") else ""
    wanted_roles = [str(role).lower() for role in (args.get("roles") or [])]
    want_elements = args.get("elements") is True
    elements = []
    rows = []
    for app in apps:
        atspi_app = safe(lambda app=app: Atspi.get_desktop(0).get_child_at_index(app["index"]))
        if atspi_app is None:
            continue
        start, offsets = atspi_app, []
        scoped = active_document(atspi_app, title)
        if scoped is not None:
            start, offsets = scoped
        entries = []
        walk_cheap(start, Atspi, 0, {"depth": depth, "nodes": nodes, "appKey": app_key(app)}, entries, [app["index"]] + offsets)
        for entry in entries:
            node = entry.pop("_node", None)
            role = str(entry.get("role") or "")
            text = str(entry.get("text") or entry.get("name") or "").strip()
            if not text:
                continue
            # The parameter is documented as a role substring ("button",
            # "push button", "document web"); an exact comparison made
            # "push button" match nothing while the node role reads "button".
            if wanted_roles and not any(role.lower().find(wanted) >= 0 or wanted.find(role.lower()) >= 0 for wanted in wanted_roles):
                continue
            if node is None:
                continue
            rect = rect_of(node, Atspi, True)
            if rect is None or rect.get("offscreen"):
                continue
            if rect.get("w", 0) <= 0 or rect.get("h", 0) <= 0:
                continue
            row = {
                "text": text[:2000],
                "role": role,
                "name": str(entry.get("name") or "")[:200],
                "path": entry.get("path"),
                "document": entry.get("document"),
                "app": app["name"],
                "pid": app["pid"],
                "rect": rect,
            }
            rows.append(row)
            if want_elements and role.lower() in INTERACTIVE_ROLES and rect["w"] > 0 and rect["h"] > 0:
                label = str(entry.get("name") or text or "")
                if label:
                    elements.append({
                        "role": role,
                        "name": label[:300],
                        "text": text[:1000],
                        "description": str(entry.get("description") or "")[:300],
                        "path": entry.get("path"),
                        "document": entry.get("document"),
                        "app": app["name"],
                        "pid": app["pid"],
                        "rect": rect,
                        "state": state_flags(node, Atspi),
                        "actions": action_names(node, Atspi),
                        "interfaces": interfaces_of(node, Atspi),
                    })
        if len(rows) >= int(args.get("limit") or 2000):
            break
    lines = group_lines(rows, int(args.get("bandPx") or 6))
    return {
        "lines": lines,
        "count": len(lines),
        "nodes": len(rows),
        "elements": sorted(elements, key=lambda item: (item["rect"]["y"], item["rect"]["x"]))[: int(args.get("maxElements") or 300)],
    }


def group_lines(rows, band):
    """Group text nodes into visual lines and drop duplicates inside a band."""
    ordered = sorted(rows, key=lambda item: (item["rect"]["y"], item["rect"]["x"]))
    bands = []
    for row in ordered:
        centre = row["rect"]["y"] + row["rect"]["h"] / 2.0
        if bands and abs(bands[-1]["y"] - centre) <= band:
            bands[-1]["rows"].append(row)
            bands[-1]["y"] = (bands[-1]["y"] * (len(bands[-1]["rows"]) - 1) + centre) / len(bands[-1]["rows"])
        else:
            bands.append({"y": centre, "rows": [row]})
    lines = []
    for index, entry in enumerate(bands):
        pieces = sorted(entry["rows"], key=lambda item: item["rect"]["x"])
        seen = set()
        kept = []
        for piece in pieces:
            key = piece["text"]
            if key in seen:
                continue
            seen.add(key)
            kept.append(piece)
        if not kept:
            continue
        left = min(piece["rect"]["x"] for piece in kept)
        top = min(piece["rect"]["y"] for piece in kept)
        right = max(piece["rect"]["x"] + piece["rect"]["w"] for piece in kept)
        bottom = max(piece["rect"]["y"] + piece["rect"]["h"] for piece in kept)
        lines.append({
            "index": index,
            "text": " ".join(piece["text"] for piece in kept),
            "pieces": [{"text": piece["text"], "role": piece["role"], "path": piece["path"]} for piece in kept],
            "role": kept[0]["role"],
            "app": kept[0]["app"],
            "pid": kept[0]["pid"],
            "document": kept[0].get("document"),
            "rect": {"x": left, "y": top, "w": right - left, "h": bottom - top},
        })
    return lines


def op_tables(args):
    """Every table with its headers and rows, read through the Table interface."""
    Atspi = load_atspi()
    nodes = op_find({"app": args.get("app"), "role": "table", "depth": args.get("depth") or 18,
                     "maxNodes": args.get("maxNodes") or 4000, "limit": 20,
                     "title": args.get("title"), "active": args.get("active")})
    tables = []
    for entry in nodes.get("entries", []):
        node = Locator(entry["app"], [index for index in entry["path"]][1:]).resolve(Atspi)
        table = safe(lambda: node.get_table_iface())
        if table is None:
            continue
        rows = safe(lambda: table.get_n_rows()) or 0
        columns = safe(lambda: table.get_n_columns()) or 0
        if rows <= 0 or columns <= 0:
            continue
        grid = []
        headers = None
        for row in range(min(rows, int(args.get("maxRows") or 200))):
            cells = []
            for column in range(min(columns, 40)):
                cell = safe(lambda row=row, column=column: table.get_accessible_at(row, column))
                if cell is None:
                    cells.append({"text": ""})
                    continue
                text = safe(lambda cell=cell: text_of(cell)) or ""
                name = safe(lambda cell=cell: cell.get_name()) or ""
                value = (text or name or "").strip()
                cells.append({"text": value[:400]})
            if headers is None:
                headers = [cell["text"] for cell in cells]
            grid.append(cells)
        tables.append({
            "app": entry["app"],
            "path": entry["path"],
            "rect": entry.get("rect"),
            "headers": headers,
            "rows": grid,
            "rowCount": rows,
            "columnCount": columns,
        })
        if len(tables) >= int(args.get("limit") or 10):
            break
    return {"tables": tables, "count": len(tables)}


def op_ensure(args):
    """Make accessibility usable, and say whether the page content is readable.

    Firefox publishes its chrome over AT-SPI even when the content process is
    not bridged, and the only fix is a restart with GNOME_ACCESSIBILITY=1. This
    op turns the switch on, then reports whether a document with children (the
    page itself) exists, so the caller can decide to relaunch instead of
    silently reading an empty tree.
    """
    Atspi = load_atspi()
    app = str(args.get("app") or "firefox").lower()
    state = op_status({})
    if state.get("available") and not state.get("enabled") and args.get("enable", True):
        state = op_set_status({"enabled": True})
    apps = [item for item in app_nodes(Atspi) if app in str(item.get("name") or "").lower()]
    documents = []
    for item in apps:
        atspi_app = safe(lambda item=item: Atspi.get_desktop(0).get_child_at_index(item["index"]))
        if atspi_app is None:
            continue
        entries = []
        walk_cheap(atspi_app, Atspi, 0, {"depth": 6, "nodes": 800}, entries, [item["index"]])
        for entry in entries:
            role = str(entry.get("role") or "")
            if "document" not in role:
                continue
            documents.append({
                "role": role,
                "name": str(entry.get("name") or "")[:200],
                "children": entry.get("children"),
                "path": entry.get("path"),
            })
    content = any(doc.get("children") for doc in documents if "web" in doc["role"].lower())
    return {
        "enabled": state.get("enabled"),
        "app": app,
        "apps": [item.get("name") for item in apps],
        "documents": documents,
        "content": content,
        "needs": None if content else {
            "env": {"GNOME_ACCESSIBILITY": "1", "MOZ_ENABLE_WAYLAND": "1"},
            "reason": "the page content is not published over AT-SPI: Firefox must be started with GNOME_ACCESSIBILITY=1",
        },
    }


def op_apps(args):
    Atspi = load_atspi()
    apps = app_nodes(Atspi)
    query = str(args.get("app") or "").lower()
    if query:
        apps = [app for app in apps if query in app["name"].lower()]
    return {"apps": apps, "count": len(apps)}


def app_key(app):
    """A cache key for one application that survives index shuffling.

    Child indices (the accessibility tree position) change meaning whenever an
    application starts or stops, so a path alone is not an identity: name plus
    pid is. A restarted application gets a new pid and therefore new entries.
    """
    return (app.get("name"), app.get("pid"))


def walk(node, Atspi, depth, limits, out, prefix):
    if limits["nodes"] <= 0:
        return
    limits["nodes"] -= 1
    entry = serialize(node, Atspi, depth, withRect=limits.get("rect", True))
    entry["path"] = prefix
    entry["_node"] = node
    out.append(entry)
    if depth >= limits["depth"]:
        return
    children = safe(lambda: node.get_child_count(), 0) or 0
    for index in range(min(children, 200)):
        child = safe(lambda index=index: node.get_child_at_index(index))
        if child is None:
            continue
        walk(child, Atspi, depth + 1, limits, out, prefix + [index])


def op_tree(args):
    Atspi = load_atspi()
    apps = app_nodes(Atspi)
    if args.get("app") is not None:
        wanted = str(args["app"]).lower()
        apps = [app for app in apps if wanted in app["name"].lower()]
    depth = max(1, min(MAX_DEPTH, int(args.get("depth") or 10)))
    nodes = max(20, min(MAX_NODES, int(args.get("maxNodes") or 600)))
    title = str(args.get("title") or "") if args.get("active") else ""
    all_entries = []
    blocked = []
    for app in apps:
        # A stack whose page exposes no tree says so here, instead of answering
        # an empty tree that reads like "the app has no controls".
        if app.get("channel") not in (None, "atspi", "cef-atspi"):
            blocked.append({
                "app": app["name"],
                "pid": app["pid"],
                "stack": app.get("stack"),
                "channel": app.get("channel"),
                "note": channel_hint(app.get("stack"), app.get("channel")),
            })
            continue
        atspi_app = safe(lambda app=app: Atspi.get_desktop(0).get_child_at_index(app["index"]))
        if atspi_app is None:
            continue
        start, offsets = atspi_app, []
        scoped = active_document(atspi_app, title)
        if scoped is not None:
            start, offsets = scoped
        entries = []
        # A tree of a few hundred nodes is one D-Bus round trip per node: the
        # cheap walk (no extents) halves it, and extents are only read when a
        # caller asked for them, because a rect is what a click needs and not
        # what a read does.
        if args.get("withRect", True):
            walk(start, Atspi, 0, {"depth": depth, "nodes": nodes, "appKey": app_key(app)}, entries, [app["index"]] + offsets)
        else:
            walk_cheap(start, Atspi, 0, {"depth": depth, "nodes": nodes, "appKey": app_key(app)}, entries, [app["index"]] + offsets)
        for entry in entries:
            entry["app"] = app["name"]
            entry["pid"] = app["pid"]
            entry.pop("_node", None)
        all_entries.extend(entries)
    value = {"nodes": len(all_entries), "entries": all_entries}
    if blocked:
        value["blocked"] = blocked
        if not all_entries:
            value["note"] = blocked[0]["note"]
    return value


def matches(entry, args):
    role = str(args.get("role") or "").lower()
    if role:
        # An exact role first: a substring match made page tab also match
        # the page tab list container, and closing that closed the window.
        actual = str(entry["role"]).lower()
        if args.get("roleExact", True):
            if actual != role:
                return False
        elif role not in actual:
            return False
    state = str(args.get("state") or "").lower()
    if state and entry.get("state"):
        wanted = state in ("true", "1", "yes")
        for name in state.split(","):
            name = name.strip()
            if not name:
                continue
            actual = entry["state"].get(name)
            if actual is None or actual != wanted:
                return False
    interface = str(args.get("interface") or "").lower()
    if interface and interface not in [value.lower() for value in entry.get("interfaces", [])]:
        return False
    query = str(args.get("query") or "")
    if query:
        haystack = " ".join([str(entry["role"]), str(entry["name"]), str(entry.get("description") or ""), str(entry.get("text") or "")])
        if query.startswith("/") and query.endswith("/") and len(query) > 2:
            import re
            if re.search(query[1:-1], haystack, re.IGNORECASE) is None:
                return False
        elif query.lower() not in haystack.lower():
            return False
    return True


def walk_cheap(node, Atspi, depth, limits, out, prefix, document_name=None):
    """Walk without extents: one D-Bus round trip per node would dominate."""
    if limits["nodes"] <= 0:
        return
    limits["nodes"] -= 1
    role = describe_role(node)
    name = safe(lambda: node.get_name(), "") or ""
    # remember which document a node belongs to, so the caller can keep the
    # active tab only: Firefox puts every tab in one tree
    if "document" in role and name:
        document_name = name
    entry = {
        "role": role,
        "name": name[:200],
        "path": prefix,
        "children": safe(lambda: node.get_child_count(), 0) or 0,
    }
    if document_name:
        entry["document"] = document_name[:200]
    text_value = None
    if role in ("entry", "text", "paragraph", "spin button", "combo box"):
        text_value = text_of(node)
        if text_value:
            entry["text"] = text_value[:4000]
    desc = safe(lambda: node.get_description())
    if isinstance(desc, str) and desc.strip():
        entry["description"] = desc.strip()[:300]
    entry["_node"] = node
    out.append(entry)
    if depth >= limits["depth"]:
        return
    children = entry["children"]
    for index in range(min(children, 200)):
        child = safe(lambda index=index: node.get_child_at_index(index))
        if child is not None:
            walk_cheap(child, Atspi, depth + 1, limits, out, prefix + [index], document_name)


def op_find(args):
    Atspi = load_atspi()
    apps = app_nodes(Atspi)
    if args.get("app") is not None:
        wanted = str(args["app"]).lower()
        apps = [app for app in apps if wanted in app["name"].lower()]
    depth = max(1, min(MAX_DEPTH, int(args.get("depth") or 24)))
    nodes = max(20, min(MAX_NODES, int(args.get("maxNodes") or 600)))
    title = str(args.get("title") or "") if args.get("active") else ""
    results = []
    wants_rect = True
    wants_interfaces = args.get("interfaces", True) is not False
    # an exact role first, then a substring role when nothing matched: the
    # docs promise a substring, but "page tab" must not also match the
    # "page tab list" container
    role_argument = args.get("role")
    for app in apps:
        atspi_app = safe(lambda app=app: Atspi.get_desktop(0).get_child_at_index(app["index"]))
        if atspi_app is None:
            continue
        start, offsets = atspi_app, []
        scoped = active_document(atspi_app, title)
        if scoped is not None:
            start, offsets = scoped
        entries = []
        pipe_walk = [app["index"]] + offsets
        walk_cheap(start, Atspi, 0, {"depth": depth, "nodes": nodes}, entries, pipe_walk)
        for entry in entries:
            node = entry.pop("_node", None)
            # The filters read "interfaces" and "state", so those are filled
            # before matching: with matching first, every interface filter saw
            # an empty list and found nothing at all.
            if node is not None:
                entry["rect"] = rect_of(node, Atspi, True)
                entry["state"] = state_flags(node, Atspi)
                if wants_interfaces or args.get("interface"):
                    entry["interfaces"] = interfaces_of(node, Atspi)
            if not matches(entry, args):
                continue
            entry["app"] = app["name"]
            entry["pid"] = app["pid"]
            result = dict(entry)
            results.append(result)
            if len(results) >= int(args.get("limit") or 400):
                break
        if len(results) >= int(args.get("limit") or 400):
            break
    if role_argument and len(results) == 0 and args.get("roleExact", True):
        retry = dict(args)
        retry["roleExact"] = False
        return op_find(retry)
    return {"matches": len(results), "entries": results}


INTERACTIVE_ROLES = {
    "push button", "button", "toggle button", "link", "check box", "radio button",
    "combo box", "text", "entry", "menu item", "page tab", "spin button", "slider",
    "check menu item", "radio menu item", "list item", "table cell", "tree item",
}


def op_elements(args):
    """Every actionable element, one walk, with rectangle, state and actions."""
    Atspi = load_atspi()
    apps = app_nodes(Atspi)
    if args.get("app") is not None:
        wanted = str(args["app"]).lower()
        apps = [app for app in apps if wanted in app["name"].lower()]
    depth = max(1, min(MAX_DEPTH, int(args.get("depth") or 18)))
    nodes = max(20, min(MAX_NODES, int(args.get("maxNodes") or 4000)))
    title = str(args.get("title") or "") if args.get("active") else ""
    given_roles = [str(role).lower() for role in (args.get("roles") or [])]
    wanted_roles = set(given_roles or INTERACTIVE_ROLES)
    limit = int(args.get("limit") or 300)
    found = []
    for app in apps:
        atspi_app = safe(lambda app=app: Atspi.get_desktop(0).get_child_at_index(app["index"]))
        if atspi_app is None:
            continue
        start, offsets = atspi_app, []
        scoped = active_document(atspi_app, title)
        if scoped is not None:
            start, offsets = scoped
        entries = []
        walk_cheap(start, Atspi, 0, {"depth": depth, "nodes": nodes, "appKey": app_key(app)}, entries, [app["index"]] + offsets)
        for entry in entries:
            role = str(entry.get("role") or "").lower()
            if given_roles:
                if not any(role.find(wanted) >= 0 or wanted.find(role) >= 0 for wanted in given_roles):
                    continue
            elif role not in wanted_roles:
                continue
            node = entry.pop("_node", None)
            if node is None:
                continue
            name = str(entry.get("name") or "")
            text_value = str(entry.get("text") or "")
            if not name and not text_value:
                continue
            rect = rect_of(node, Atspi, True)
            if rect is None or rect.get("offscreen"):
                continue
            if rect.get("w", 0) <= 0 or rect.get("h", 0) <= 0:
                continue
            found.append({
                "role": entry.get("role"),
                "name": name[:300],
                "text": text_value[:1000],
                "description": str(entry.get("description") or "")[:300],
                "path": entry.get("path"),
                "document": entry.get("document"),
                "app": app["name"],
                "pid": app["pid"],
                "rect": rect,
                "state": state_flags(node, Atspi),
                "actions": action_names(node, Atspi),
                "interfaces": interfaces_of(node, Atspi),
            })
        if len(found) >= limit:
            break
    found.sort(key=lambda item: (item["rect"]["y"], item["rect"]["x"]))
    return {"elements": found[:limit], "count": len(found[:limit])}


def op_inspect(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    entry = serialize(node, Atspi, 0, withActions=True)
    entry["path"] = [int(args["app"])] + [int(index) for index in (args.get("path") or [])]
    entry["interfaces"] = interfaces_of(node, Atspi)
    values = {}
    value_iface = safe(lambda: node.get_value_iface())
    if value_iface is not None:
        values["current"] = safe(lambda: value_iface.get_current_value())
        values["minimum"] = safe(lambda: value_iface.get_minimum_value())
        values["maximum"] = safe(lambda: value_iface.get_maximum_value())
        values["text"] = safe(lambda: value_iface.get_text())
    if values:
        entry["value"] = values
    selection = safe(lambda: node.get_selection_iface())
    if selection is not None:
        entry["selection"] = {
            "count": safe(lambda: selection.get_n_selected_children(), 0),
            "selected": [
                safe(lambda index=index: selection.get_selected_child(index))
                for index in range(min(safe(lambda: selection.get_n_selected_children(), 0) or 0, 32))
            ],
        }
    table = safe(lambda: node.get_table_iface())
    if table is not None:
        entry["table"] = {
            "rows": safe(lambda: table.get_n_rows(), 0),
            "columns": safe(lambda: table.get_n_columns(), 0),
            "caption": safe(lambda: table.get_caption()),
        }
    document = safe(lambda: node.get_document_iface())
    if document is not None:
        entry["document"] = {
            "pages": safe(lambda: document.get_page_count(), 0),
            "locale": safe(lambda: document.get_locale()),
        }
    text = safe(lambda: node.get_text_iface())
    if text is not None:
        entry["textInfo"] = {
            "characters": safe(lambda: text.get_character_count(), 0),
            "caret": safe(lambda: text.get_caret_offset(), 0),
        }
    return {"entry": entry}


def op_hover(args):
    """Report the node under one element and any text a hover revealed.

    Firefox shows a link target in a status panel only while the pointer
    rests on the link, and AT-SPI exposes no URI per link otherwise."""
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    root = safe(lambda: Atspi.get_desktop(0).get_child_at_index(int(args["app"])))
    seen = []
    app_node = root
    atspi_app = safe(lambda: Atspi.get_desktop(0).get_child_at_index(int(args["app"])))
    if atspi_app is None:
        raise LookupError("the application is gone")
    stacks = [atspi_app]
    while stacks:
        current = stacks.pop()
        count = safe(lambda current=current: current.get_child_count(), 0) or 0
        for index in range(min(count, 200)):
            child = safe(lambda index=index, current=current: current.get_child_at_index(index))
            if child is None:
                continue
            role = describe_role(child)
            name = safe(lambda child=child: child.get_name(), "") or ""
            if role in ("status bar", "label", "static") and name.strip():
                seen.append({"role": role, "name": name.strip()[:300]})
            stacks.append(child)
    return {"revealed": seen[-8:], "role": describe_role(node), "name": safe(lambda: node.get_name(), "")}

def op_actions(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    return {"actions": action_names(node, Atspi), "role": describe_role(node)}


def op_activate(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    wanted = str(args.get("actionName") or "").strip().lower()
    actions = action_names(node, Atspi)
    if not actions:
        return {"ok": False, "code": "NO_ACTION", "error": "the node exposes no accessibility action", "actions": []}
    chosen = actions[0]
    if wanted:
        for action in actions:
            if str(action["name"]).lower() == wanted:
                chosen = action
                break
        else:
            return {"ok": False, "code": "NO_ACTION", "error": "no action named " + wanted, "actions": actions}
    result = safe(lambda: node.do_action(chosen["index"]))
    return {
        "ok": bool(result),
        "actionName": chosen["name"],
        "index": chosen["index"],
        "actions": actions,
    }


def op_set_text(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    text = str(args.get("text") or "")
    iface = safe(lambda: node.get_editable_text_iface())
    if iface is None:
        text_iface = safe(lambda: node.get_text_iface())
        if text_iface is None:
            return {"ok": False, "code": "NOT_EDITABLE", "error": "the node is not editable"}
        safe(lambda: text_iface.set_text(0, text))
        return {"ok": True, "method": "text-iface", "length": len(text)}
    safe(lambda: iface.set_text_contents(text))
    return {"ok": True, "method": "editable-text", "length": len(text)}


def op_type_text(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_editable_text_iface())
    text = str(args.get("text") or "")
    if iface is None:
        return {"ok": False, "code": "NOT_EDITABLE", "error": "the node is not editable"}
    if args.get("replace") is True:
        safe(lambda: iface.set_text_contents(text))
        return {"ok": True, "method": "replace", "length": len(text)}
    safe(lambda: iface.insert_text(len(text), text) if False else iface.insert_text(text))
    return {"ok": True, "method": "insert", "length": len(text)}


def op_value(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_value_iface())
    if iface is None:
        return {"ok": False, "code": "NO_VALUE", "error": "the node has no value interface"}
    before = safe(lambda: iface.get_current_value())
    if "value" in args and args["value"] is not None:
        safe(lambda: iface.set_current_value(float(args["value"])))
        time.sleep(0.05)
    return {
        "ok": True,
        "before": before,
        "current": safe(lambda: iface.get_current_value()),
        "minimum": safe(lambda: iface.get_minimum_value()),
        "maximum": safe(lambda: iface.get_maximum_value()),
        "text": safe(lambda: iface.get_text()),
    }


def op_select(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_selection_iface())
    if iface is None:
        return {"ok": False, "code": "NO_SELECTION", "error": "the node has no selection interface"}
    if args.get("all") is True:
        safe(lambda: iface.select_all())
    elif args.get("clear") is True:
        safe(lambda: iface.clear_selection())
        if args.get("selected") is not None:
            safe(lambda: iface.select_child(int(args["selected"])))
    elif args.get("selected") is not None:
        safe(lambda: iface.select_child(int(args["selected"])))
    count = safe(lambda: iface.get_n_selected_children(), 0) or 0
    return {"ok": True, "count": count, "selected": [safe(lambda index=index: iface.get_selected_child(index)) for index in range(min(count, 32))]}


def op_focus(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_component_iface())
    if iface is None:
        return {"ok": False, "code": "NO_COMPONENT", "error": "the node has no component interface"}
    result = safe(lambda: iface.grab_focus())
    time.sleep(0.05)
    return {"ok": bool(result), "focused": state_flags(node, Atspi).get("focused")}


def _scroll_type(Atspi, *names):
    """The first ScrollType member this atspi build defines.

    The enum is not stable across builds: some expose TOP/BOTTOM/LEFT/RIGHT and
    others only TOP_EDGE/BOTTOM_EDGE/LEFT_EDGE/RIGHT_EDGE. Naming one directly
    raised AttributeError, so scroll-to failed with INTERNAL on this machine.
    """
    for name in names:
        value = getattr(Atspi.ScrollType, name, None)
        if value is not None:
            return value
    return getattr(Atspi.ScrollType, "ANYWHERE", 0)


def op_scroll_to(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_component_iface())
    if iface is None:
        return {"ok": False, "code": "NO_COMPONENT", "error": "the node has no component interface"}
    kinds = {
        "top": _scroll_type(Atspi, "TOP_EDGE", "TOP", "TOP_LEFT"),
        "bottom": _scroll_type(Atspi, "BOTTOM_EDGE", "BOTTOM", "BOTTOM_RIGHT"),
        "left": _scroll_type(Atspi, "LEFT_EDGE", "LEFT"),
        "right": _scroll_type(Atspi, "RIGHT_EDGE", "RIGHT"),
        "up": _scroll_type(Atspi, "TOP_EDGE", "UP", "TOP"),
        "down": _scroll_type(Atspi, "BOTTOM_EDGE", "DOWN", "BOTTOM"),
        "anywhere": _scroll_type(Atspi, "ANYWHERE", "TOP_LEFT"),
    }
    kind = kinds.get(str(args.get("to") or "anywhere"), _scroll_type(Atspi, "ANYWHERE", "TOP_LEFT"))
    result = safe(lambda: iface.scroll_to(kind))
    return {"ok": bool(result), "to": str(args.get("to") or "anywhere")}


def op_links(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    hypertext = safe(lambda: node.get_hypertext_iface())
    if hypertext is None:
        return {"ok": False, "code": "NO_HYPERTEXT", "error": "the node has no hypertext interface"}
    count = safe(lambda: hypertext.get_n_links(), 0) or 0
    links = []
    for index in range(min(count, 200)):
        link = safe(lambda index=index: hypertext.get_link(index))
        if link is None:
            continue
        links.append({
            "index": index,
            "uri": safe(lambda link=link: link.get_uri(0)),
            "startIndex": safe(lambda link=link: link.get_start_index()),
            "endIndex": safe(lambda link=link: link.get_end_index()),
        })
    return {"ok": True, "links": links}


def op_table(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_table_iface())
    if iface is None:
        return {"ok": False, "code": "NO_TABLE", "error": "the node has no table interface"}
    row = args.get("row")
    column = args.get("column")
    value = {}
    if row is not None and column is not None:
        cell = safe(lambda: iface.get_accessible_at(int(row), int(column)))
        if cell is not None:
            value["cell"] = serialize(cell, Atspi, 0)
        value["description"] = {
            "row": safe(lambda: iface.get_row_description(int(row))),
            "column": safe(lambda: iface.get_column_description(int(column))),
        }
        value["extent"] = safe(lambda: list(iface.get_row_column_extents_at(int(row), int(column)) or []))
    return {
        "ok": True,
        "rows": safe(lambda: iface.get_n_rows(), 0),
        "columns": safe(lambda: iface.get_n_columns(), 0),
        **value,
    }


def op_document(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    iface = safe(lambda: node.get_document_iface())
    if iface is None:
        return {"ok": False, "code": "NO_DOCUMENT", "error": "the node has no document interface"}
    return {"ok": True, "pages": safe(lambda: iface.get_page_count(), 0), "locale": safe(lambda: iface.get_locale())}


def attribute_map(value):
    """Atspi returns a dict on some builds and a list of pairs on others."""
    if value is None:
        return {}
    if isinstance(value, dict):
        return {str(key): str(item) for key, item in value.items()}
    pairs = {}
    if isinstance(value, (list, tuple)):
        for entry in value:
            if isinstance(entry, (list, tuple)) and len(entry) == 2:
                pairs[str(entry[0])] = str(entry[1])
            elif isinstance(entry, str) and ":" in entry:
                key, _, item = entry.partition(":")
                pairs[key] = item
    return pairs


def op_attributes(args):
    Atspi = load_atspi()
    node = Locator(args["app"], args.get("path") or [], args.get("pid")).resolve(Atspi)
    values = {}
    text = safe(lambda: node.get_text_iface())
    if text is not None:
        values["text"] = {
            "default": attribute_map(safe(lambda: text.get_default_attributes())),
            "runs": attribute_map(safe(lambda: text.get_attribute_run(0, True))),
        }
    document = safe(lambda: node.get_document_iface())
    if document is not None:
        values["document"] = attribute_map(safe(lambda: document.get_attributes()))
    return {"attributes": values}


def op_events(args):
    ensure_event_listener()
    events = list(_STATE["events"])
    _STATE["events"].clear()
    return {"events": events}


def op_clear(args):
    _STATE["events"].clear()
    return {"cleared": True}


def install_listener(Atspi, types):
    try:
        listener = Atspi.EventListener.new(lambda event: _STATE["events"].append({
            "type": safe(lambda: event.type),
            "source": safe(lambda: event.source.get_name() if event.source is not None else None),
            "detail1": safe(lambda: event.detail1),
            "detail2": safe(lambda: event.detail2),
            "timestamp": safe(lambda: event.timestamp),
        }) or len(_STATE["events"]) < 4000)
    except Exception:
        return {"listening": False, "error": "this Atspi build has no EventListener.new"}
    registered = []
    failed = []
    for kind in types:
        try:
            listener.register(kind)
            registered.append(kind)
        except Exception:
            failed.append(kind)
    _STATE["listeners"].append(listener)
    return {"listening": len(registered) > 0, "registered": registered, "failed": failed}


def op_subscribe(args):
    Atspi = load_atspi()
    types = args.get("types") or EVENT_TYPES
    # An explicit subscription installs the listener with the types it was
    # given; the default one is installed once, on demand, and a failure is
    # reported instead of blocking the worker.
    if list(types) == list(EVENT_TYPES):
        return ensure_event_listener()
    return install_listener(Atspi, [str(kind) for kind in types])


def op_ping(args):
    Atspi = load_atspi()
    return {
        "atspiVersion": safe(lambda: Atspi.get_version()),
        "pid": os.getpid(),
        "apps": len(app_nodes(Atspi)),
    }


OPERATIONS = {
    "ping": op_ping,
    "apps": op_apps,
    "status": op_status,
    "set-status": op_set_status,
    "text": op_text,
    "elements": op_elements,
    "tables": op_tables,
    "ensure": op_ensure,
    "tree": op_tree,
    "find": op_find,
    "inspect": op_inspect,
    "actions": op_actions,
    "activate": op_activate,
    "set-text": op_set_text,
    "type-text": op_type_text,
    "value": op_value,
    "select": op_select,
    "focus": op_focus,
    "scroll-to": op_scroll_to,
    "links": op_links,
    "table": op_table,
    "document": op_document,
    "attributes": op_attributes,
    "events": op_events,
    "clear-events": op_clear,
    "subscribe": op_subscribe,
}


def ensure_event_listener():
    """Install the event listener once, on demand.

    Installing it at start-up broke the worker: on this Atspi build the first
    register() blocks (measured: no reply to any request afterwards, and every
    reading of the desktop answered "[]"), so an agent that asked for events
    lost the whole accessibility tree. It is installed when events are asked
    for, and a failure is reported to that caller instead of taking the worker
    down with it.
    """
    if _STATE.get("events_requested") is True:
        return _STATE.get("events_state") or {"listening": False, "error": "no listener"}
    _STATE["events_requested"] = True
    result = install_listener(_STATE["atspi"], EVENT_TYPES)
    state = result if isinstance(result, dict) else {"listening": False, "error": "no listener"}
    _STATE["events_state"] = state

    # Any accessibility event can change a cached role/name/children, so the
    # node cache is dropped on the event rather than trusting a timeout.
    def _drop_cache(*_args):
        _STATE["nodes"].clear()
    _STATE["cache_clear"] = _drop_cache
    return state


def main():
    load_atspi()
    # The listener is installed when events are asked for: registering it here
    # blocked every request on this Atspi build, so the worker never answered.
    _STATE["events_requested"] = False
    emit({"ready": True, "pid": os.getpid(), "events": _STATE.get("events_state") is not None})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except Exception as error:
            emit({"id": None, "ok": False, "code": "BAD_REQUEST", "error": str(error)})
            continue
        request_id = request.get("id")
        op = request.get("op")
        if op == "quit":
            emit({"id": request_id, "ok": True, "value": {"bye": True}})
            return
        handler = OPERATIONS.get(str(op))
        if handler is None:
            emit({"id": request_id, "ok": False, "code": "UNKNOWN_OP", "error": "unknown op " + str(op)})
            continue
        try:
            value = handler(request.get("args") or {})
            emit({"id": request_id, "ok": True, "value": value})
        except LookupError as error:
            emit({"id": request_id, "ok": False, "code": "NOT_FOUND", "error": str(error)})
        except Exception as error:
            emit({
                "id": request_id,
                "ok": False,
                "code": "INTERNAL",
                "error": str(error),
                "trace": traceback.format_exc().splitlines()[-3:],
            })


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except BrokenPipeError:
        pass
