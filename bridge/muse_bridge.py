#!/usr/bin/env python3
"""
Muse Review — local bridge.

A tiny HTTP server on 127.0.0.1 that lets other agents (Claude Desktop via
the bundled MCP server, ChatGPT via its Actions/tools, or a plain shell
script) hand work to the browser session where muse.ai is open, and read the
result back.

The Chrome extension polls this server; nothing is ever exposed to the
network beyond loopback.

Endpoints (all require  Authorization: Bearer <token>  except /health):

    GET  /health                 -> {ok, version, uptime}
    POST /call                   -> enqueue one command and block for the result
    POST /jobs                   -> enqueue one or more commands, do not wait
    POST /inbox                  -> (extension) claim pending jobs
    POST /results                -> (extension) report job results
    POST /state                  -> (extension) push current page state
    GET  /state                  -> latest page state
    GET  /log?limit=50           -> recent results
    GET  /queue                  -> pending / claimed jobs

Run:

    python muse_bridge.py                 # 127.0.0.1:8787
    python muse_bridge.py --port 9000
    python muse_bridge.py --print-token    # show the shared token

Command line use:

    python muse_bridge.py --call get_state
    python muse_bridge.py --call approve --repo raw-sam-memory
    python muse_bridge.py --call send_message --text "run the nightly report"
    python muse_bridge.py --call get_transcript --limit 20

Stdlib only. No dependencies.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

VERSION = "1.0.0"
DEFAULT_PORT = 8787
DEFAULT_HOST = "127.0.0.1"

STATE_DIR = Path(os.environ.get("MUSE_REVIEW_HOME", Path.home() / ".muse-review"))
TOKEN_FILE = STATE_DIR / "bridge_token.txt"
PID_FILE = STATE_DIR / "bridge.pid"
LOG_FILE = STATE_DIR / "bridge.log"
PORT_FILE = STATE_DIR / "bridge.port"

JOB_LEASE_SECONDS = 90          # how long the extension owns a claimed job
JOB_MAX_AGE_SECONDS = 30 * 60   # drop jobs nobody ever picked up
MAX_LOG = 500


# --------------------------------------------------------------------------
# Token
# --------------------------------------------------------------------------

def ensure_token() -> str:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    if TOKEN_FILE.exists():
        token = TOKEN_FILE.read_text(encoding="utf-8").strip()
        if token:
            return token
    token = secrets.token_urlsafe(24)
    TOKEN_FILE.write_text(token + "\n", encoding="utf-8")
    try:
        os.chmod(TOKEN_FILE, 0o600)
    except OSError:
        pass
    return token


# --------------------------------------------------------------------------
# Daemon control
#
# The extension page cannot listen on a port, so it asks the Native Messaging
# host to start this file as a detached background process. Everything below
# is what makes "start / stop / status" possible without a terminal.
# --------------------------------------------------------------------------

def _read_pid() -> Optional[int]:
    try:
        return int(PID_FILE.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            out = subprocess.check_output(
                ["tasklist", "/FI", f"PID eq {pid}", "/NH"], text=True, stderr=subprocess.DEVNULL
            )
            return str(pid) in out
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def probe(host: str, port: int, timeout: float = 1.5) -> Dict[str, Any]:
    """Is a bridge answering on this port?"""
    try:
        with urllib.request.urlopen(f"http://{host}:{port}/health", timeout=timeout) as res:
            data = json.loads(res.read().decode("utf-8") or "{}")
            return {"running": bool(data.get("ok")), **data}
    except Exception:
        return {"running": False}


def running_port() -> Optional[int]:
    try:
        return int(PORT_FILE.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def start_daemon(host: str, port: int) -> Dict[str, Any]:
    """Start the server detached from the caller and return its status."""
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    ensure_token()

    alive = probe(host, port)
    if alive.get("running"):
        PORT_FILE.write_text(str(port), encoding="utf-8")
        return {"ok": True, "already_running": True, "host": host, "port": port, "token": ensure_token()}

    pid = _read_pid()
    if pid and _pid_alive(pid):
        # A stale process from a different port: stop it before starting anew.
        stop_daemon()

    cmd = [sys.executable, "-u", os.path.abspath(__file__), "--serve",
           "--host", host, "--port", str(port), "--quiet"]

    log = open(LOG_FILE, "ab")
    try:
        kwargs: Dict[str, Any] = {"stdin": subprocess.DEVNULL, "stdout": log, "stderr": log, "close_fds": True}
        if os.name == "nt":
            DETACHED_PROCESS = 0x00000008
            CREATE_NEW_PROCESS_GROUP = 0x00000200
            kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        else:
            kwargs["start_new_session"] = True
        proc = subprocess.Popen(cmd, **kwargs)
    finally:
        log.close()

    PID_FILE.write_text(str(proc.pid), encoding="utf-8")
    PORT_FILE.write_text(str(port), encoding="utf-8")

    # Give the socket a moment to bind.
    deadline = time.time() + 8
    while time.time() < deadline:
        if probe(host, port).get("running"):
            return {"ok": True, "started": True, "pid": proc.pid, "host": host, "port": port,
                    "token": ensure_token(), "log": str(LOG_FILE)}
        if proc.poll() is not None:
            break
        time.sleep(0.15)

    tail = ""
    try:
        tail = LOG_FILE.read_text(encoding="utf-8", errors="replace")[-1200:]
    except OSError:
        pass
    return {"ok": False, "error": "bridge_failed_to_start", "pid": proc.pid, "log_tail": tail}


def stop_daemon() -> Dict[str, Any]:
    pid = _read_pid()
    if not pid or not _pid_alive(pid):
        try:
            PID_FILE.unlink()
        except OSError:
            pass
        return {"ok": True, "stopped": False, "reason": "not_running"}

    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        else:
            os.kill(pid, 15)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"kill_failed: {exc}"}

    for _ in range(40):
        if not _pid_alive(pid):
            break
        time.sleep(0.1)

    try:
        PID_FILE.unlink()
    except OSError:
        pass
    return {"ok": True, "stopped": True, "pid": pid}


def bridge_status(host: Optional[str] = None, port: Optional[int] = None) -> Dict[str, Any]:
    host = host or DEFAULT_HOST
    port = port or running_port() or DEFAULT_PORT
    health = probe(host, port)
    pid = _read_pid()
    return {
        "ok": True,
        "running": bool(health.get("running")),
        "host": host,
        "port": port,
        "pid": pid,
        "pid_alive": bool(pid and _pid_alive(pid)),
        "health": health,
        "token": ensure_token() if health.get("running") else None,
        "log": str(LOG_FILE),
    }


# --------------------------------------------------------------------------
# In-memory queue
# --------------------------------------------------------------------------

class Job:
    __slots__ = ("id", "cmd", "params", "created", "claimed", "status", "result", "event")

    def __init__(self, cmd: str, params: Dict[str, Any]) -> None:
        self.id = secrets.token_hex(8)
        self.cmd = cmd
        self.params = params or {}
        self.created = time.time()
        self.claimed: Optional[float] = None
        self.status = "pending"
        self.result: Optional[Dict[str, Any]] = None
        self.event = threading.Event()

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "cmd": self.cmd,
            "params": self.params,
            "created": self.created,
            "claimed": self.claimed,
            "status": self.status,
            "result": self.result,
        }


class Bridge:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.jobs: Dict[str, Job] = {}
        self.order: List[str] = []
        self.log: List[Dict[str, Any]] = []
        self.state: Dict[str, Any] = {"ok": False, "reason": "extension has not reported yet"}
        self.state_at: float = 0.0
        self.started = time.time()

    # -- producer -------------------------------------------------------
    def enqueue(self, cmd: str, params: Optional[Dict[str, Any]] = None) -> Job:
        job = Job(cmd, params or {})
        with self.lock:
            self.jobs[job.id] = job
            self.order.append(job.id)
            self._gc()
        return job

    def wait(self, job: Job, timeout: float) -> Dict[str, Any]:
        job.event.wait(timeout)
        with self.lock:
            if job.result is not None:
                return job.result
            status = job.status

        if status == "claimed":
            return {
                "ok": False,
                "error": "timeout_extension_did_not_answer",
                "hint": "The extension picked the command up but did not report a result in time. "
                        "The muse.ai tab may be closed, asleep, or the content script reloaded.",
                "job": job.to_dict(),
            }

        return {
            "ok": False,
            "error": "timeout_no_extension_polled",
            "hint": "Nothing claimed the command. Enable the bridge in the extension settings, "
                    "paste the token, and keep a muse.ai tab open.",
            "job": job.to_dict(),
        }

    # -- consumer (the extension) ---------------------------------------
    def claim(self, limit: int) -> List[Dict[str, Any]]:
        now = time.time()
        out: List[Dict[str, Any]] = []
        with self.lock:
            for job_id in self.order:
                job = self.jobs.get(job_id)
                if job is None or job.status == "done":
                    continue
                if job.status == "claimed" and job.claimed and now - job.claimed < JOB_LEASE_SECONDS:
                    continue
                job.status = "claimed"
                job.claimed = now
                out.append(job.to_dict())
                if len(out) >= limit:
                    break
        return out

    def complete(self, results: List[Dict[str, Any]]) -> int:
        done = 0
        with self.lock:
            for item in results:
                job_id = item.get("id")
                job = self.jobs.get(job_id)
                if job is None:
                    continue
                job.status = "done"
                job.result = item
                done += 1
                self.log.append({"at": time.time(), "job": job.cmd, "params": job.params, "result": item})
                if len(self.log) > MAX_LOG:
                    del self.log[: len(self.log) - MAX_LOG]
                job.event.set()
        return done

    def set_state(self, payload: Dict[str, Any]) -> None:
        with self.lock:
            self.state = payload
            self.state_at = time.time()

    def get_state(self) -> Dict[str, Any]:
        with self.lock:
            return {
                "ok": True,
                "extension_state": self.state,
                "extension_state_age_seconds": (
                    round(time.time() - self.state_at, 1) if self.state_at else None
                ),
                "queue": {
                    "pending": sum(1 for j in self.jobs.values() if j.status == "pending"),
                    "claimed": sum(1 for j in self.jobs.values() if j.status == "claimed"),
                },
                "uptime": round(time.time() - self.started, 1),
            }

    def _gc(self) -> None:
        now = time.time()
        keep: List[str] = []
        for job_id in self.order:
            job = self.jobs.get(job_id)
            if job is None:
                continue
            if job.status == "done" and now - job.created > 600:
                del self.jobs[job_id]
                continue
            if job.status != "done" and now - job.created > JOB_MAX_AGE_SECONDS:
                del self.jobs[job_id]
                continue
            keep.append(job_id)
        self.order = keep


BRIDGE = Bridge()


# --------------------------------------------------------------------------
# HTTP handler
# --------------------------------------------------------------------------

ALLOWED_ORIGIN_SUFFIXES = ("muse.ai",)


class Handler(BaseHTTPRequestHandler):
    server_version = f"MuseReviewBridge/{VERSION}"
    protocol_version = "HTTP/1.1"

    token: str = ""
    quiet: bool = False

    # -- helpers --------------------------------------------------------
    def log_message(self, fmt: str, *args: Any) -> None:
        if not self.quiet:
            sys.stderr.write("[bridge] %s\n" % (fmt % args))

    def _cors(self) -> None:
        origin = self.headers.get("Origin", "")
        if origin and any(origin.endswith(s) or s in origin for s in ALLOWED_ORIGIN_SUFFIXES):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        elif not origin:
            pass
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")

    def _json(self, code: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _authorized(self) -> bool:
        header = self.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return False
        return secrets.compare_digest(header[7:].strip(), self.token)

    def _read_json(self) -> Dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return {}
        if length <= 0:
            return {}
        if length > 4 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    def _query(self) -> Dict[str, str]:
        if "?" not in self.path:
            return {}
        out: Dict[str, str] = {}
        for pair in self.path.split("?", 1)[1].split("&"):
            if "=" in pair:
                k, v = pair.split("=", 1)
                out[k] = v
        return out

    def _path(self) -> str:
        return self.path.split("?", 1)[0].rstrip("/") or "/"

    # -- verbs ----------------------------------------------------------
    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = self._path()

        if path == "/health":
            return self._json(
                200,
                {"ok": True, "version": VERSION, "uptime": round(time.time() - BRIDGE.started, 1)},
            )

        if not self._authorized():
            return self._json(401, {"ok": False, "error": "unauthorized"})

        if path == "/state":
            return self._json(200, BRIDGE.get_state())

        if path == "/log":
            try:
                limit = int(self._query().get("limit", "50"))
            except ValueError:
                limit = 50
            limit = max(1, min(MAX_LOG, limit))
            with BRIDGE.lock:
                items = list(BRIDGE.log)[-limit:]
            return self._json(200, {"ok": True, "count": len(items), "entries": items})

        if path == "/queue":
            with BRIDGE.lock:
                jobs = [j.to_dict() for j in BRIDGE.jobs.values() if j.status != "done"]
            return self._json(200, {"ok": True, "jobs": jobs})

        return self._json(404, {"ok": False, "error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        path = self._path()

        if not self._authorized():
            return self._json(401, {"ok": False, "error": "unauthorized"})

        body = self._read_json()

        if path == "/inbox":
            try:
                limit = int(body.get("limit", 5))
            except (TypeError, ValueError):
                limit = 5
            jobs = BRIDGE.claim(max(1, min(20, limit)))
            return self._json(200, {"ok": True, "jobs": jobs})

        if path == "/results":
            results = body.get("results")
            if not isinstance(results, list):
                return self._json(400, {"ok": False, "error": "results_must_be_a_list"})
            return self._json(200, {"ok": True, "completed": BRIDGE.complete(results)})

        if path == "/state":
            BRIDGE.set_state(body)
            return self._json(200, {"ok": True})

        if path == "/jobs":
            items = body.get("jobs")
            if items is None and body.get("cmd"):
                items = [body]
            if not isinstance(items, list) or not items:
                return self._json(400, {"ok": False, "error": "nothing_to_enqueue"})
            created = []
            for item in items[:20]:
                if not isinstance(item, dict) or not item.get("cmd"):
                    continue
                job = BRIDGE.enqueue(str(item["cmd"]), item.get("params") or {})
                created.append({"id": job.id, "cmd": job.cmd})
            return self._json(200, {"ok": True, "jobs": created})

        if path == "/call":
            cmd = str(body.get("cmd") or "").strip()
            if not cmd:
                return self._json(400, {"ok": False, "error": "cmd_required"})
            try:
                timeout = float(body.get("timeout", 45))
            except (TypeError, ValueError):
                timeout = 45.0
            timeout = max(1.0, min(300.0, timeout))

            job = BRIDGE.enqueue(cmd, body.get("params") or {})
            result = BRIDGE.wait(job, timeout)
            result.setdefault("job_id", job.id)
            result.setdefault("cmd", cmd)
            return self._json(200, result)

        return self._json(404, {"ok": False, "error": "not_found"})


# --------------------------------------------------------------------------
# Client used by the CLI and the MCP server
# --------------------------------------------------------------------------

class Client:
    def __init__(self, base: str, token: str, timeout: float = 60.0) -> None:
        self.base = base.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _request(self, method: str, path: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        url = self.base + path
        data = None
        headers = {"Authorization": f"Bearer {self.token}"}
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                return json.loads(res.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as exc:
            try:
                return json.loads(exc.read().decode("utf-8") or "{}")
            except Exception:
                return {"ok": False, "error": f"http_{exc.code}"}
        except urllib.error.URLError as exc:
            return {"ok": False, "error": f"bridge_unreachable: {exc.reason}"}
        except (TimeoutError, OSError) as exc:
            return {"ok": False, "error": f"bridge_error: {exc}"}

    def call(self, cmd: str, params: Optional[Dict[str, Any]] = None, timeout: float = 45.0) -> Dict[str, Any]:
        return self._request("POST", "/call", {"cmd": cmd, "params": params or {}, "timeout": timeout})

    def state(self) -> Dict[str, Any]:
        return self._request("GET", "/state")

    def log(self, limit: int = 50) -> Dict[str, Any]:
        return self._request("GET", f"/log?limit={limit}")

    def health(self) -> Dict[str, Any]:
        return self._request("GET", "/health")


# --------------------------------------------------------------------------
# Entry point
# --------------------------------------------------------------------------

def run_server(host: str, port: int, quiet: bool) -> None:
    token = ensure_token()
    Handler.token = token
    Handler.quiet = quiet

    httpd = ThreadingHTTPServer((host, port), Handler)
    httpd.daemon_threads = True

    print(f"Muse Review bridge {VERSION}")
    print(f"  listening : http://{host}:{port}")
    print(f"  token     : {token}")
    print(f"  token file: {TOKEN_FILE}")
    print("  Paste the token into the extension's Local bridge settings.")
    print("  Ctrl+C to stop.")
    sys.stdout.flush()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping.")
    finally:
        httpd.server_close()


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Muse Review local bridge")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--quiet", action="store_true", help="do not log every request")
    parser.add_argument("--print-token", action="store_true", help="print the shared token and exit")

    parser.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--daemon", action="store_true", help="start the bridge in the background and return")
    parser.add_argument("--stop", action="store_true", help="stop a background bridge")
    parser.add_argument("--status-json", action="store_true", help="print bridge status as JSON")

    parser.add_argument("--call", metavar="CMD", help="send one command and print the result")
    parser.add_argument("--params", default="{}", help="JSON object of parameters for --call")
    parser.add_argument("--repo", help="shortcut for --call approve --repo X")
    parser.add_argument("--text", help="shortcut for --call send_message --text ...")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--timeout", type=float, default=45.0)
    parser.add_argument("--status", action="store_true", help="print bridge + page state")
    parser.add_argument("--logs", action="store_true", help="print recent results")

    args = parser.parse_args(argv)

    if args.print_token:
        print(ensure_token())
        return 0

    if args.status_json:
        print(json.dumps(bridge_status(args.host, args.port), indent=2, ensure_ascii=False))
        return 0

    if args.stop:
        print(json.dumps(stop_daemon(), indent=2, ensure_ascii=False))
        return 0

    if args.daemon:
        print(json.dumps(start_daemon(args.host, args.port), indent=2, ensure_ascii=False))
        return 0

    base = f"http://{args.host}:{args.port}"
    client = Client(base, ensure_token(), timeout=args.timeout + 15)

    if args.status:
        print(json.dumps(client.state(), indent=2, ensure_ascii=False))
        return 0

    if args.logs:
        print(json.dumps(client.log(args.limit or 50), indent=2, ensure_ascii=False))
        return 0

    if args.call:
        params: Dict[str, Any] = {}
        try:
            params = json.loads(args.params or "{}")
        except ValueError:
            print("--params must be valid JSON", file=sys.stderr)
            return 2
        if args.repo:
            params["repo"] = args.repo
        if args.text:
            params["text"] = args.text
        if args.limit is not None:
            params["limit"] = args.limit

        print(json.dumps(client.call(args.call, params, args.timeout), indent=2, ensure_ascii=False))
        return 0

    run_server(args.host, args.port, args.quiet)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
