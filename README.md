# Muse Review

A Chrome extension that watches [muse.ai](https://muse.ai) and takes two small,
narrow actions for you:

1. When the **“a task needs review”** banner appears above the message box, it
   clicks **Review** so the review panel opens.
2. When that panel asks
   *“Allow Muse to perform this action on your **GitHub** account for X?”*
   it clicks **Allow** — **only** if the repository named in the card is on your
   allow-list.

Everything else is left alone for you. Every decision is written to an
exportable audit log.

**Source and full documentation:** <https://github.com/saeidsm/muse-auto-approve-bridge>

**Publishing to the Chrome Web Store:** see [`store/SUBMIT.md`](store/SUBMIT.md).

---

## Why it is safe

The extension is deliberately narrow.

| Guard | Behaviour |
| --- | --- |
| Service filter | Only prompts naming **GitHub** are ever approved. A Gmail, Drive or Slack prompt is logged and skipped. |
| Allow-list | An empty allow-list means nothing is approved. A repository must match an entry, or nothing is clicked. |
| Owner pinning | `owner/repo` matches that exact owner. A bare `repo` matches that name under any owner. Wildcards (`shahrzad-*`, `saeidsm/*`) are supported. |
| Duplicate guard | The same request (service + repository + task + file path) is never approved twice within the cooldown window. |
| Rate limit | A hard ceiling of N approvals per minute (default 12) stops any runaway loop. |
| Dry run | Detects and logs everything, clicks nothing. Use this first. |
| Master switch | Toolbar popup, the on-page pill, or `Alt+Shift+M`. |

Nothing is sent anywhere. There is no analytics, no remote server, no account.

---

## Install (unpacked)

1. Download or clone this folder.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `muse-review` folder.
5. The settings page opens automatically. Pin the extension to the toolbar.

Then:

1. Open `https://muse.ai/` in a tab and leave it open.
2. In **Settings → Allow-list**, add the repositories you want approved, one per
   line. Save.
3. Turn on **Dry run** first. Let it run for a day. Open **Settings → Log** and
   confirm every decision is the one you would have made.
4. Turn **Dry run** off.

Optional: to run the local bridge from the extension page, do the one-time
`native/setup.bat` step described under *Local bridge* below.

---

## First-run checklist

- [ ] A muse.ai tab is open (the extension does nothing without one).
- [ ] The allow-list contains at least one repository.
- [ ] Dry run was on long enough to see real cards in the log.
- [ ] The on-page pill in the bottom-right corner says **Muse Review** (not
      *paused*, not *dry run*).
- [ ] **Settings → Allow-list → Parser playground** shows “Would click Allow” for
      a card you actually saw.

If the parser playground says *“Could not read a permission prompt”* for text you
copied from a real card, muse.ai has changed its wording. Fix it in
**Settings → Advanced** (the regexes are editable) or use **Capture open review
card** to send the markup for a precise fix.

---

## How detection works

muse.ai is a React app with hashed class names, so the extension never relies on
CSS selectors. It works from text:

1. Find a text node containing the prompt sentence.
2. Walk up to the nearest ancestor that also contains both an **Allow** and a
   **Deny** button. That ancestor is treated as the card.
3. Read `Repository`, `Repository owner` and `File path` from its rendered text.
4. Decide. Click only if the repository is allow-listed.

Because of that, a redesign does not break it unless the *words* change. If the
words change, the regexes in **Advanced** are the only thing to update.

---

## The audit log

Stored in `chrome.storage.local`, capped at 5,000 entries by default. Each entry
records the timestamp, the event, the service, the repository, the task name, the
file path and the reason.

**Settings → Log** shows it with search and filters. **Export .txt** writes a
tab-separated file:

```
2026-12-04T08:35:12.418Z	APPROVED	github	saeidsm/raw-sam-memory	src=auto	file=agent-bus/...	task="Agent Bus Mailbox Watch"
```

**Export .json** writes the full records.

---

## Local bridge — let other agents drive the tab

Optional. Off by default. This is what lets Claude Desktop, ChatGPT or a shell
script hand work to the browser session where muse.ai is open, and read the
result back.

```
browser tab (muse.ai)  ←→  extension  ←→  127.0.0.1:8787  ←→  MCP / HTTP clients
```

### 1. One-time setup (30 seconds)

A browser extension cannot open a listening socket, so a small helper is
registered with Chrome once. After that the button in the extension starts and
stops the server.

Windows — double-click:

```
native\setup.bat
```

macOS / Linux:

```bash
python3 native/install_native.py
```

Then reload the extension at `chrome://extensions`.

The manifest has no `key`, because the Web Store assigns one and a mismatched
key makes uploads fail. That means the extension ID is not derivable from the
source: take it from `chrome://extensions` and pass it explicitly.

Published builds have their own ID, so register both:

```bash
python native/install_native.py --extension-id <store-id>,<unpacked-id>
```

### 2. Start it from the extension

Open the toolbar popup and press **Start** — or **Settings → Local bridge →
Start**. The status dot turns green, the URL and token fill in by themselves.

The server runs detached, so it keeps running when Chrome closes. Press
**Stop** to shut it down.

### 3. Use it

```bash
python bridge/muse_bridge.py --status
python bridge/muse_bridge.py --call get_state
python bridge/muse_bridge.py --call approve --repo raw-sam-memory
python bridge/muse_bridge.py --call send_message --text "run the nightly report"
```

### 4. Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "muse-review": {
      "command": "python",
      "args": ["C:/path/to/muse-review/bridge/mcp_server.py"]
    }
  }
}
```

Restart Claude Desktop. It gains nine tools: `muse_status`,
`muse_pending_reviews`, `muse_open_review`, `muse_approve`, `muse_approve_next`,
`muse_deny`, `muse_send_message`, `muse_transcript`, `muse_log`.

### 5. ChatGPT and anything else that speaks HTTP

`POST http://127.0.0.1:8787/call` with
`Authorization: Bearer <token>` and
`{"cmd": "approve", "params": {"repo": "raw-sam-memory"}, "timeout": 30}`.

### Bridge commands

| Command | Params | Effect |
| --- | --- | --- |
| `get_state` | — | Pending reviews, banner visibility, enabled/dry-run flags |
| `open_review` | — | Clicks the Review button of the banner |
| `approve` | `repo?` | Clicks Allow on the matching card |
| `approve_next` | — | Clicks Allow on the next allow-listed card |
| `deny` | `repo?` | Clicks Deny on the matching card |
| `send_message` | `text` | Types into the Muse composer and sends |
| `get_transcript` | `limit?` | Best-effort scrape of the conversation |
| `set_enabled` | `value` | Pauses or resumes the extension |

`approve_next` is the safe one to give an agent: it can only ever approve what
you already put on the allow-list.

---

## Permissions, and why each exists

| Permission | Why |
| --- | --- |
| `storage` | Settings and the audit log. |
| `alarms` | Polling the local bridge while the service worker sleeps. |
| `nativeMessaging` | Lets the settings page start and stop the local bridge. The host is registered for this one extension ID only. |
| `host_permissions: muse.ai` | The extension only runs there. It is also what lets `chrome.tabs.query({url})` find the user's muse.ai tabs, so no `tabs` permission is requested. |
| `host_permissions: 127.0.0.1` | The optional local bridge. Unused unless you enable it. |

No `tabs`, no `webRequest`, no `cookies`, no `scripting`, no `activeTab`,
no `localhost`, no `<all_urls>`. Reading the review card is done by messaging the content script
that is already running on muse.ai, never by injecting code into the page.

---

## Troubleshooting

**Nothing happens on muse.ai.**
Check the pill in the bottom-right corner. If it is missing, reload the tab. If
it says *paused*, turn the extension on.

**The banner is clicked but Allow never is.**
The repository is probably not on the allow-list, or `Repository` could not be
read. Open **Settings → Log** and look for `skipped` entries with
`repo_not_whitelisted` or `unparsed_prompt`.

**Wrong repository names.**
Paste the card text into **Settings → Allow-list → Parser playground**. It runs
the exact same parser as the page and shows every field it extracted.

**It approves something you did not want.**
Turn the master switch off immediately, then check the allow-list. A bare entry
like `my-repo` matches that repository name under *any* owner; use
`owner/my-repo` to pin it.

---

## Development

```
muse-review/
├── manifest.json
├── icons/
├── src/
│   ├── common/config.js          settings, allow-list matching, the card parser
│   ├── content/content.js        detection, clicking, on-page pill
│   ├── background/service-worker.js  log, badge, bridge polling
│   ├── popup/                    toolbar UI
│   └── options/                  settings, log viewer, parser playground
├── bridge/
│   ├── muse_bridge.py            local HTTP server (stdlib only)
│   └── mcp_server.py             MCP stdio server for Claude Desktop (stdlib only)
└── native/
    ├── muse_host.py              Native Messaging host (start/stop control)
    ├── install_native.py         registers the host with Chrome
    └── setup.bat                 one-click installer for Windows
```

`src/common/config.js` holds the parser and the allow-list matcher, and is
loaded by the content script, the service worker, the popup and the options page.
That is deliberate: the playground and the page can never disagree.

No build step. Edit, then reload the extension.

---

## License

MIT. See `LICENSE`.
