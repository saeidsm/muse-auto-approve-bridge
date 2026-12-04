#!/usr/bin/env python3
"""
Muse Review — MCP server (stdio).

Bridges an MCP client (Claude Desktop, Claude Code, or any MCP host) to the
Muse Review browser extension through muse_bridge.py. Start the bridge first:

    python muse_bridge.py

Then register this server, e.g. in claude_desktop_config.json:

    {
      "mcpServers": {
        "muse-review": {
          "command": "python",
          "args": ["C:/path/to/muse-review/bridge/mcp_server.py"]
        }
      }
    }

Tools exposed:
    muse_status              bridge + page state, pending queue size
    muse_pending_reviews     the review cards currently on screen
    muse_open_review         click the Review button of the "needs review" banner
    muse_approve             click Allow on a card (optionally by repository)
    muse_approve_next        click Allow on the next allow-listed card
    muse_deny                click Deny on a card
    muse_send_message        type a message into the Muse composer and send it
    muse_transcript          best-effort scrape of the conversation
    muse_log                 recent bridge results

Stdlib only. No dependencies.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any, Dict, List, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from muse_bridge import (  # noqa: E402
    DEFAULT_HOST,
    DEFAULT_PORT,
    Client,
    bridge_status,
    ensure_token,
    start_daemon,
)

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "muse-review"
SERVER_VERSION = "1.0.0"

BRIDGE_URL = os.environ.get("MUSE_REVIEW_BRIDGE_URL", "http://127.0.0.1:8787")


def client(timeout: float = 60.0) -> Client:
    return Client(BRIDGE_URL, ensure_token(), timeout=timeout)


# --------------------------------------------------------------------------
# Tool definitions
# --------------------------------------------------------------------------

TOOLS: List[Dict[str, Any]] = [
    {
        "name": "muse_status",
        "description": (
            "Report whether the Muse Review bridge and the browser extension are alive, "
            "how many commands are queued, and how old the last page report is. "
            "Call this first to check that a muse.ai tab is open and the extension is enabled."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "muse_pending_reviews",
        "description": (
            "List the permission requests currently shown on muse.ai: service, repository, "
            "task name and whether each one is on the user's auto-approve allow-list. "
            "Returns an empty list when nothing is waiting."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "muse_open_review",
        "description": (
            "Click the 'Review' button of the 'a task needs review' banner so the review "
            "panel opens. This approves nothing by itself."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "muse_approve",
        "description": (
            "Click 'Allow' on the review card matching the given repository "
            "(or on the only visible card when no repository is given). "
            "Use this only for repositories the user has explicitly approved."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {
                    "type": "string",
                    "description": "Repository name, 'repo' or 'owner/repo'. Case-insensitive.",
                }
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "muse_approve_next",
        "description": (
            "Click 'Allow' on the next visible review card whose repository is already on "
            "the user's allow-list. Never approves anything the user has not pre-approved."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "muse_deny",
        "description": "Click 'Deny' on the review card matching the given repository.",
        "inputSchema": {
            "type": "object",
            "properties": {"repo": {"type": "string", "description": "Repository name or owner/repo."}},
            "additionalProperties": False,
        },
    },
    {
        "name": "muse_send_message",
        "description": (
            "Type a message into the Muse chat composer on muse.ai and send it. "
            "Use this to hand a task to the Muse agent from another assistant."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"text": {"type": "string", "description": "The message to send."}},
            "required": ["text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "muse_transcript",
        "description": (
            "Best-effort scrape of the most recent messages in the open Muse conversation. "
            "Approximate: muse.ai does not publish stable markup, so this returns whatever "
            "message-like elements it can find."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 30}
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "muse_log",
        "description": "Recent bridge results: which commands ran, when, and what came back.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 30}
            },
            "additionalProperties": False,
        },
    },
]


# --------------------------------------------------------------------------
# Tool implementations
# --------------------------------------------------------------------------

def _text(payload: Any) -> Dict[str, Any]:
    return {"content": [{"type": "text", "text": json.dumps(payload, indent=2, ensure_ascii=False, default=str)}]}


def _error(message: str) -> Dict[str, Any]:
    return {"content": [{"type": "text", "text": message}], "isError": True}


def call_tool(name: str, args: Dict[str, Any]) -> Dict[str, Any]:
    c = client()

    try:
        if name == "muse_status":
            health = c.health()
            if not health.get("ok"):
                return _error(
                    "The Muse Review bridge is not running. Start it with: python muse_bridge.py"
                )
            state = c.state()
            return _text(state)

        if name == "muse_pending_reviews":
            res = c.call("get_state", {}, timeout=20)
            if not res.get("ok"):
                return _error(
                    "Could not reach the extension: "
                    + str(res.get("error"))
                    + ". Make sure a muse.ai tab is open and the bridge is enabled in the extension settings."
                )
            prompts = res.get("prompts") or []
            return _text(
                {
                    "count": len(prompts),
                    "banner_visible": res.get("bannerVisible"),
                    "enabled": res.get("enabled"),
                    "dry_run": res.get("dryRun"),
                    "prompts": prompts,
                }
            )

        if name == "muse_open_review":
            return _text(c.call("open_review", {}, timeout=20))

        if name == "muse_approve":
            params = {}
            if args.get("repo"):
                params["repo"] = args["repo"]
            return _text(c.call("approve", params, timeout=25))

        if name == "muse_approve_next":
            return _text(c.call("approve_next", {}, timeout=25))

        if name == "muse_deny":
            params = {}
            if args.get("repo"):
                params["repo"] = args["repo"]
            return _text(c.call("deny", params, timeout=25))

        if name == "muse_send_message":
            text = str(args.get("text") or "").strip()
            if not text:
                return _error("text is required")
            return _text(c.call("send_message", {"text": text}, timeout=30))

        if name == "muse_transcript":
            limit = int(args.get("limit") or 30)
            return _text(c.call("get_transcript", {"limit": limit}, timeout=25))

        if name == "muse_log":
            limit = int(args.get("limit") or 30)
            return _text(c.log(limit))

        return _error(f"Unknown tool: {name}")

    except Exception as exc:  # noqa: BLE001 - the MCP host must always get an answer
        return _error(f"{type(exc).__name__}: {exc}")


# --------------------------------------------------------------------------
# JSON-RPC over stdio
# --------------------------------------------------------------------------

def respond(msg_id: Any, result: Any) -> None:
    _write({"jsonrpc": "2.0", "id": msg_id, "result": result})


def respond_error(msg_id: Any, code: int, message: str) -> None:
    _write({"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}})


def _write(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def handle(message: Dict[str, Any]) -> None:
    method = message.get("method")
    msg_id = message.get("id")

    # Notifications carry no id and expect no reply.
    if msg_id is None and method:
        return

    if method == "initialize":
        respond(
            msg_id,
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        )
        return

    if method == "tools/list":
        respond(msg_id, {"tools": TOOLS})
        return

    if method == "tools/call":
        params = message.get("params") or {}
        name = params.get("name")
        args = params.get("arguments") or {}
        if not isinstance(args, dict):
            args = {}
        respond(msg_id, call_tool(str(name), args))
        return

    if method == "ping":
        respond(msg_id, {})
        return

    respond_error(msg_id, -32601, f"Method not found: {method}")


def ensure_bridge_running() -> None:
    """Bring the bridge up on demand.

    Claude Desktop launches MCP servers itself, so if the user has not pressed
    Start in the extension there is nothing to talk to. Starting it here means
    adding the MCP server is the only setup step needed on the agent side.
    """
    try:
        if bridge_status(DEFAULT_HOST, DEFAULT_PORT).get("running"):
            return
        start_daemon(DEFAULT_HOST, DEFAULT_PORT)
    except Exception:  # noqa: BLE001 - never block the MCP handshake
        pass


def main() -> int:
    ensure_bridge_running()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if not isinstance(message, dict):
            continue
        try:
            handle(message)
        except Exception as exc:  # noqa: BLE001 - never die on one bad message
            if message.get("id") is not None:
                respond_error(message["id"], -32603, f"{type(exc).__name__}: {exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
