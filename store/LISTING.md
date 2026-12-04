# Chrome Web Store submission pack

Copy-paste answers for the developer console. Everything here matches
`manifest.json` and `PRIVACY.md`.

---

## Name

```
Muse Review
```

## Short description (132 characters max)

```
Auto-approves whitelisted GitHub requests on muse.ai, clicks Review, and keeps an exportable audit log.
```

Length: 106 characters.

## Category

Primary: **Productivity**
Secondary: **Developer Tools**

## Language

English

---

## Detailed description

```
Muse Review removes the two confirmations that break your flow on muse.ai — and nothing else.

WHAT IT DOES

1. When the "a task needs review" banner appears above the message box, it clicks Review so the panel opens.

2. When the panel asks "Allow Muse to perform this action on your GitHub account for X?", it clicks Allow — but only if the repository named in that card is on your allow-list.

Every other request is left untouched for you to approve by hand, exactly as before.

WHAT MAKES IT SAFE

• Service filter — only GitHub prompts are ever approved. A Gmail, Drive or Slack prompt is logged and skipped.
• Allow-list — an empty list means nothing is approved. Ever.
• Owner pinning — "owner/repo" matches that exact owner; a bare "repo" matches that name under any owner; wildcards work too.
• Duplicate guard — the same request is never approved twice inside the cooldown window.
• Rate limit — a hard ceiling on approvals per minute stops any runaway loop.
• Dry run — detects and logs everything, clicks nothing. Turn this on first.
• Master switch — toolbar popup, the on-page pill, or Alt+Shift+M.

AUDIT LOG

Every decision is recorded locally: timestamp, event, service, repository, task name, file path and reason. Search and filter it in the options page, or export it as tab-separated .txt for a spreadsheet, or as .json.

FOR POWER USERS

An optional local bridge (a small Python server you run yourself on 127.0.0.1) lets Claude Desktop, ChatGPT or a shell script read the pending queue and hand work to the browser session — open a review, approve a pre-approved repository, send a message to Muse. Off by default.

PRIVACY

No analytics. No accounts. No servers. No network requests of any kind unless you switch the local bridge on, and then only to your own machine. Everything the extension stores lives in your browser profile and can be cleared from the options page.

This extension is not affiliated with, endorsed by, or connected to muse.ai.
```

---

## Single purpose statement

```
Muse Review has one purpose: to confirm the two specific prompts that muse.ai shows to the user — the "a task needs review" banner and the GitHub repository permission card — automatically, but only for repositories the user has pre-approved.
```

---

## Permission justifications

The console asks for a justification per permission. Use these verbatim.

**`storage`**
> Stores the user's settings and the local audit log of decisions. Nothing is transmitted off the device.

**`alarms`**
> Used only when the user enables the optional local bridge: it schedules the periodic poll of the user's own loopback server while the extension's service worker is asleep. No alarm is created when the bridge is off.

**`nativeMessaging`**
> Lets the settings page start and stop the optional local bridge with a button. A browser extension cannot open a listening socket, so a small helper is registered with Chrome once by the user (native/install_native.py). The helper is registered for this extension's ID only and does nothing unless the user presses Start.

**`scripting` and `activeTab`**
> Used only from the options page, when the user clicks "Capture open review card", to read the markup of the review card currently displayed on the active muse.ai tab. This exists so the user can repair detection without editing code.

**Host permission `https://muse.ai/*` and `https://*.muse.ai/*`**
> The extension's entire function is to detect and confirm prompts on muse.ai. Its content script runs nowhere else.

**Host permission `http://127.0.0.1/*` and `http://localhost/*`**
> Supports the optional local bridge: a server the user starts on their own machine. The extension only ever connects to loopback. Disabled by default; no request is made unless the user turns the bridge on and supplies its token.

**Remote code**
> None. The extension loads no remote scripts, no eval, and no third-party libraries. `content_security_policy.extension_pages` is locked to `script-src 'self'`.

**Data usage disclosure**
> The extension collects no user data. It does not sell, transfer or use data for any purpose beyond its single purpose, and does not use it to determine creditworthiness or for lending.

---

## Privacy policy

Publish `PRIVACY.md` at a public URL (GitHub Pages or a raw GitHub link both
work) and paste that URL into the console.

---

## Assets to attach

| Asset | Size | Status |
| --- | --- | --- |
| Store icon | 128×128 | `icons/icon128.png` — ready |
| Screenshots | 1280×800 or 640×400 | **capture after install** — see below |
| Small promo tile | 440×280 | `store/promo-440x280.png` — ready |
| Marquee promo tile | 1400×560 | optional, not included |

Screenshots must show the real extension. Capture these four, at 1280×800:

1. The muse.ai page with the on-page pill visible and the review panel open.
2. Settings → Allow-list, with a couple of repositories and the parser playground showing a green "Would click Allow".
3. Settings → Log, with a few approved and skipped rows visible.
4. The toolbar popup.

---

## Reviewer notes

Paste this into the "Notes for the reviewer" field:

```
This extension automates two confirmation clicks on https://muse.ai, a video/AI workspace site, for users who already use it.

To test without an account: the extension does nothing on any other domain, so a reviewer without a muse.ai account will see no page activity. The options page is fully functional standalone — open Settings → Allow-list → "Load example" and press Parse to exercise the parser, which runs the same code the content script uses.

The optional local bridge (host permission 127.0.0.1) is off by default and requires the user to run a Python server they start themselves; it is documented in README.md under "Local bridge". It exists so the user's own tooling can read the pending queue.

No remote code is loaded. No data leaves the device.
```

---

## Repository

Public source and documentation:
<https://github.com/saeidsm/muse-auto-approve-bridge>

---

## Known review risk

`host_permissions` for `127.0.0.1` is the item most likely to draw a question.
The justification above is accurate and complete. If the submission is rejected
solely on that basis, ship a second package with the bridge removed:

1. Delete `host_permissions` entries for `127.0.0.1` and `localhost`.
2. Delete `bridge/`.
3. Set `bridgeEnabled: false` permanently and remove the **Local bridge** tab.

Everything else is unchanged, and the store build keeps the entire core feature
set.
