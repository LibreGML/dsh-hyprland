#!/usr/bin/env python3
"""AT-SPI reader for dsh-hyprland.

Reads one JSON request from stdin and prints one JSON document on stdout.

The accessibility tree is the only precise, text-level description of what an
application shows. GTK/Qt expose it over AT-SPI once accessibility is enabled
for that application (GTK_MODULES=gail:atk-bridge, QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1,
or the desktop toolkit-accessibility flag). Extents are WINDOW-RELATIVE: Wayland
has no global surface coordinates, so the caller adds the window/layer origin
from the compositor.
"""

import json
import sys

MAX_DEPTH_DEFAULT = 12
MAX_NODES_DEFAULT = 400


def emit(payload):
    json.dump(payload, sys.stdout, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.flush()


def load_atspi():
    try:
        import gi

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi

        Atspi.init()
        return Atspi
    except Exception as error:  # noqa: BLE001
        emit({"ok": False, "code": "A11Y_UNAVAILABLE", "error": "PyGObject Atspi typelib is not usable: {}".format(error)})
        sys.exit(0)


def safe(fn, fallback=None):
    try:
        return fn()
    except Exception:  # noqa: BLE001
        return fallback


def extents(node, Atspi):
    rect = safe(lambda: node.get_extents(Atspi.CoordType.SCREEN))
    if rect is None:
        return None
    x, y, w, h = rect.x, rect.y, rect.width, rect.height
    if x <= -2147483000 or y <= -2147483000 or w <= 0 or h <= 0:
        return {"x": x, "y": y, "w": max(w, 0), "h": max(h, 0), "offscreen": True}
    return {"x": x, "y": y, "w": w, "h": h}


def states(node, Atspi):
    raw = safe(lambda: node.get_state_set())
    if raw is None:
        return {}
    out = {}
    for name, state in (
        ("enabled", Atspi.StateType.ENABLED),
        ("visible", Atspi.StateType.VISIBLE),
        ("showing", Atspi.StateType.SHOWING),
        ("focused", Atspi.StateType.FOCUSED),
        ("focusable", Atspi.StateType.FOCUSABLE),
        ("editable", Atspi.StateType.EDITABLE),
        ("checked", Atspi.StateType.CHECKED),
        ("selected", Atspi.StateType.SELECTED),
        ("expanded", Atspi.StateType.EXPANDED),
        ("sensitive", Atspi.StateType.SENSITIVE),
    ):
        out[name] = bool(safe(lambda s=state: raw.contains(s), False))
    return out


def action_names(node):
    count = safe(lambda: node.get_action_count(), 0) or 0
    names = []
    for index in range(min(count, 8)):
        name = safe(lambda i=index: node.get_action_name(i))
        if name:
            entry = name
            keys = safe(lambda i=index: node.get_key_binding(i))
            if keys and keys != name:
                entry = name + " (" + keys + ")"
            names.append(entry)
    return names


def text_of(node):
    value = safe(lambda: node.get_text(0, -1))
    return value[:2000] if isinstance(value, str) else None


def description_of(node):
    value = safe(lambda: node.get_description())
    if isinstance(value, str) and value.strip():
        return value.strip()[:400]
    return None


def walk(node, Atspi, depth, limits, out):
    if limits["nodes"] <= 0:
        return
    limits["nodes"] -= 1
    role = safe(lambda: node.get_role_name(), "unknown")
    name = safe(lambda: node.get_name(), "") or ""
    rect = extents(node, Atspi)
    state = states(node, Atspi)
    entry = {"i": len(out), "depth": depth, "role": role, "name": name[:200], "rect": rect, "state": state}
    desc = description_of(node)
    if desc:
        entry["description"] = desc
    if role in ("push button", "toggle button", "menu item", "check box", "radio button", "tab", "link",
                "entry", "text", "label", "spin button", "combo box", "slider", "list item", "tree item"):
        entry["actions"] = action_names(node)
        if role in ("entry", "spin button", "combo box"):
            text = text_of(node)
            if text:
                entry["text"] = text
    if rect and not rect.get("offscreen"):
        entry["_node"] = node
        out.append(entry)
    if depth >= limits["depth"]:
        return
    count = safe(lambda: node.get_child_count(), 0) or 0
    for index in range(min(count, 64)):
        child = safe(lambda i=index: node.get_child_at_index(i))
        if child is not None:
            walk(child, Atspi, depth + 1, limits, out)


def app_tree(app, Atspi, limits):
    frames = []
    count = safe(lambda: app.get_child_count(), 0) or 0
    for index in range(min(count, 8)):
        frame = safe(lambda i=index: app.get_child_at_index(i))
        if frame is None:
            continue
        rect = extents(frame, Atspi)
        title = safe(lambda: frame.get_name(), "") or ""
        elements = []
        walk(frame, Atspi, 0, limits, elements)
        frames.append({"title": title[:200], "rect": rect, "elements": elements})
    return frames


def matches(entry, query, role_filter):
    if role_filter and role_filter.lower() not in (entry.get("role") or "").lower():
        return False
    if not query:
        return True
    haystack = " ".join([str(entry.get("role") or ""), str(entry.get("name") or ""), str(entry.get("text") or ""),
                         str(entry.get("description") or "")]).lower()
    if query.startswith("/") and query.endswith("/") and len(query) > 2:
        import re

        return re.search(query[1:-1], haystack, re.IGNORECASE) is not None
    return query.lower() in haystack


def clean(value):
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if k != "_node"}
    if isinstance(value, list):
        return [clean(item) for item in value]
    return value


def main():
    try:
        request = json.loads(sys.stdin.read() or "{}")
    except Exception as error:  # noqa: BLE001
        emit({"ok": False, "code": "INVALID_ARGUMENT", "error": str(error)})
        return

    Atspi = load_atspi()
    action = request.get("action") or "tree"
    app_filter = (request.get("app") or "").strip().lower()
    query = request.get("query")
    role_filter = request.get("role")
    depth = max(1, min(40, int(request.get("depth") or MAX_DEPTH_DEFAULT)))
    max_nodes = max(20, min(5000, int(request.get("maxNodes") or MAX_NODES_DEFAULT)))

    desktop = Atspi.get_desktop(0)
    if desktop is None:
        emit({"ok": False, "code": "A11Y_UNAVAILABLE", "error": "AT-SPI desktop is not available."})
        return

    apps = []
    total = safe(lambda: desktop.get_child_count(), 0) or 0
    for index in range(min(total, 128)):
        app = safe(lambda i=index: desktop.get_child_at_index(i))
        if app is None:
            continue
        name = (safe(lambda: app.get_name(), "") or "").strip()
        pid = safe(lambda: app.get_process_id(), 0)
        if app_filter and app_filter not in name.lower():
            continue
        frames = app_tree(app, Atspi, {"depth": depth, "nodes": max_nodes})
        if frames:
            apps.append({"name": name, "pid": pid, "frames": frames})

    if action == "find":
        results = []
        for app in apps:
            for frame in app["frames"]:
                for element in frame["elements"]:
                    if matches(element, query, role_filter):
                        results.append({"app": app["name"], "pid": app["pid"], "frame": frame["title"],
                                        "frameRect": frame["rect"], "element": element})
        emit({"ok": True, "action": "find", "count": len(results), "results": clean(results[:200])})
        return

    if action == "invoke":
        flat = []
        for app in apps:
            for frame in app["frames"]:
                for element in frame["elements"]:
                    if matches(element, query, role_filter):
                        flat.append((app, frame, element))
        if not flat:
            emit({"ok": False, "code": "NOT_FOUND", "error": "No accessible element matched."})
            return
        index = int(request.get("index") or 0)
        app, frame, element = flat[min(max(index, 0), len(flat) - 1)]
        node = element.get("_node")
        count = safe(lambda: node.get_action_count(), 0) or 0
        if count <= 0:
            emit({"ok": False, "code": "INVALID_ARGUMENT", "error": "The matched element exposes no accessibility action."})
            return
        wanted = (request.get("action_name") or "click").lower()
        chosen = 0
        for i in range(count):
            name = safe(lambda i=i: node.get_action_name(i)) or ""
            if name.lower() == wanted:
                chosen = i
                break
        result = safe(lambda: node.do_action(chosen))
        emit({"ok": True, "action": "invoke", "app": app["name"], "frame": frame["title"], "element": clean(element), "actionName": safe(lambda: node.get_action_name(chosen)), "invoked": bool(result)})
        return

    if action == "set-text":
        flat = []
        for app in apps:
            for frame in app["frames"]:
                for element in frame["elements"]:
                    if matches(element, query, role_filter):
                        flat.append((app, frame, element))
        if not flat:
            emit({"ok": False, "code": "NOT_FOUND", "error": "No accessible element matched."})
            return
        index = int(request.get("index") or 0)
        app, frame, element = flat[min(max(index, 0), len(flat) - 1)]
        node = element.get("_node")
        iface = safe(lambda: node.get_editable_text_iface()) if node is not None else None
        if iface is None:
            text_iface = safe(lambda: node.get_text_iface()) if node is not None else None
            if text_iface is None:
                emit({"ok": False, "code": "INVALID_ARGUMENT", "error": "The matched element is not editable."})
                return
            safe(lambda: text_iface.set_text(0, request.get("text") or ""))
            emit({"ok": True, "action": "set-text", "app": app["name"], "frame": frame["title"], "via": "text_iface"})
            return
        value = request.get("text") or ""
        safe(lambda: iface.set_text_contents(value))
        emit({"ok": True, "action": "set-text", "app": app["name"], "frame": frame["title"], "length": len(value)})
        return

    if action == "status":
        emit({"ok": True, "action": "status",
              "apps": [{"name": app["name"], "pid": app["pid"], "frames": len(app["frames"])} for app in apps]})
        return

    emit({"ok": True, "action": "tree", "apps": clean(apps)})


if __name__ == "__main__":
    main()
