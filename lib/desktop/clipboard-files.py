#!/usr/bin/env python3
"""Hold a file list on the Wayland clipboard as a GTK4 Gdk.FileList.

Why this exists, next to wl-copy: wl-copy advertises text/uri-list AND
text/plain with the SAME bytes, and a chat client that reads text/plain (the
WeChat Linux client does) pastes the URI as WORDS instead of a file. A GNOME
file manager publishes a Gdk.FileList provider, and that is what a client
recognises as a file. Measured on this machine: after wl-copy the WeChat input
held "file:///tmp/..." as text, and only after this provider it held a file card.

The process stays alive on purpose: on Wayland the clipboard is served by the
process that owns it, so exiting here empties the clipboard. It reads one JSON
line ({"paths": [...]}), puts the list on the clipboard, prints SET and then
serves it until it is killed.

Usage: python3 clipboard-files.py < input.json
"""
import json
import os
import signal
import sys

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
from gi.repository import Gdk, Gio, GLib, Gtk


def main() -> int:
    line = sys.stdin.readline()
    if not line.strip():
        print("NO_INPUT", file=sys.stderr)
        return 2
    paths = json.loads(line).get("paths") or []
    if not paths:
        print("NO_PATHS", file=sys.stderr)
        return 2
    # Gtk.init() comes BEFORE Gdk.Display.open(): opening a display first is
    # what raised "gdk_display_open() was called before gtk_init()" (measured).
    Gtk.init()
    display = Gdk.Display.open(os.environ.get("WAYLAND_DISPLAY", "wayland-0"))
    if display is None:
        display = Gdk.Display.get_default()
    if display is None:
        print("NO_DISPLAY", file=sys.stderr)
        return 3
    files = [Gio.File.new_for_path(path) for path in paths]
    provider = Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_list(files))
    clipboard = display.get_clipboard()
    clipboard.set_content(provider)
    print("SET", flush=True)
    loop = GLib.MainLoop()
    signal.signal(signal.SIGTERM, lambda *_: loop.quit())
    signal.signal(signal.SIGINT, lambda *_: loop.quit())
    loop.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
