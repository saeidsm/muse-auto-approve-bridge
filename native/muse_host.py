#!/usr/bin/env python3
"""
Muse Review — Native Messaging host.

This is what lets the extension's own settings page start and stop the local
bridge. A Chrome extension cannot open a listening socket, so the page asks
this host instead; the host spawns `muse_bridge.py` as a detached background
process and reports back.

Chrome starts this process when the extension calls
`chrome.runtime.connectNative("com.museai.review")` and kills it when the port
closes. That is why the actual server is spawned *detached*: it must outlive
this process.

Wire format (Chrome Native Messaging): a 4-byte little-endian length prefix
followed by that many bytes of UTF-8 JSON. Nothing else may be written to
stdout — a stray print would corrupt the protocol, so stdout is redirected to
stderr for the duration of the run.

Requests:
    {"id": 1, "cmd": "start",  "args": {"port": 8787}}
    {"id": 2, "cmd": "stop"}
    {"id": 3, "cmd": "status", "args": {"port": 8787}}
    {"id": 4, "cmd": "token"}
    {"id": 5, "cmd": "ping"}

Responses:
    {"id": 1, "ok": true, "data": {...}}
    {"id": 1, "ok": false, "error": "..."}
"""

from __future__ import annotations

import json
import os
import struct
import sys
import traceback
from pathlib import Path
from typing import Any, Dict

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "bridge"))

DEFAULT_PORT = 8787
DEFAULT_HOST = "127.0.0.1"


def read_message() -> Dict[str, Any] | None:
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    (length,) = struct.unpack("<I", raw_len)
    if length == 0 or length > 64 * 1024 * 1024:
        return None
    body = sys.stdin.buffer.read(length)
    if len(body) < length:
        return None
    try:
        data = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return data if isinstance(data, dict) else None


def write_message(payload: Dict[str, Any]) -> None:
    body = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(body)))
    sys.stdout.buffer.write(body)
    sys.stdout.buffer.flush()


def handle(request: Dict[str, Any]) -> Dict[str, Any]:
    import muse_bridge as bridge  # imported late so import errors are reportable

    req_id = request.get("id")
    cmd = str(request.get("cmd") or "").strip()
    args = request.get("args") or {}
    if not isinstance(args, dict):
        args = {}

    host = str(args.get("host") or DEFAULT_HOST)
    try:
        port = int(args.get("port") or bridge.running_port() or DEFAULT_PORT)
    except (TypeError, ValueError):
        port = DEFAULT_PORT

    if cmd == "ping":
        return {"id": req_id, "ok": True, "data": {"pong": True, "version": bridge.VERSION}}

    if cmd == "status":
        return {"id": req_id, "ok": True, "data": bridge.bridge_status(host, port)}

    if cmd == "start":
        return {"id": req_id, "ok": True, "data": bridge.start_daemon(host, port)}

    if cmd == "stop":
        return {"id": req_id, "ok": True, "data": bridge.stop_daemon()}

    if cmd == "token":
        return {"id": req_id, "ok": True, "data": {"token": bridge.ensure_token()}}

    return {"id": req_id, "ok": False, "error": f"unknown_command: {cmd}"}


def main() -> int:
    # Protect the protocol: anything printed by an imported module or a
    # traceback must not land on the JSON stream.
    protocol_out = sys.stdout.buffer
    sys.stdout = sys.stderr

    while True:
        request = read_message()
        if request is None:
            break

        try:
            response = handle(request)
        except Exception as exc:  # noqa: BLE001 - always answer the extension
            response = {
                "id": request.get("id"),
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "traceback": traceback.format_exc()[-2000:],
            }

        body = json.dumps(response, ensure_ascii=False, default=str).encode("utf-8")
        protocol_out.write(struct.pack("<I", len(body)))
        protocol_out.write(body)
        protocol_out.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
