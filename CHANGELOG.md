# Changelog

All notable changes to Muse Review are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/).

## [1.0.1] — 2026-12-04

### Changed

- Removed the `scripting` permission. Nothing in the extension injects code:
  the review card is read by messaging the content script that already runs on
  muse.ai. Submitted for Web Store review under violation reference
  "Purple Potassium" (excessive permissions).
- Removed `activeTab`. It was never granted or relied on; `chrome.tabs.query`
  with a URL filter is satisfied by the existing `muse.ai` host permission.
- Removed the unused `http://localhost/*` host permission. The local bridge only
  ever talks to `127.0.0.1`.

## [1.0.0] — 2026-12-04

First release.

### Added

- Detection of the `a task needs review` banner on muse.ai, with automatic click
  on its **Review** button.
- Detection of the permission card
  `Allow Muse to perform this action on your GitHub account for X?`, parsing
  `Repository`, `Repository owner`, `File path` and `Action`.
- Automatic click on **Allow**, restricted to repositories on the user's
  allow-list and to the configured service (GitHub by default).
- Allow-list supporting bare repository names, `owner/repo` pinning and `*`
  wildcards, matched case-insensitively.
- Safety guards: duplicate-request cooldown, per-minute approval ceiling, Review
  button cooldown, dry-run mode, master switch, `Alt+Shift+M` shortcut.
- Audit log in `chrome.storage.local` with search, filters, and export to `.txt`
  (tab-separated) and `.json`.
- On-page status pill with pause and settings controls.
- Options page with a parser playground that runs the exact same parsing code as
  the content script, so a green result there means a green result on the page.
- Editable detection patterns, so a muse.ai copy change is a settings change
  rather than a code change.
- "Capture open review card" button that copies the live card markup to the
  clipboard for precise debugging.
- Optional local bridge: a stdlib-only Python HTTP server on `127.0.0.1` plus an
  MCP stdio server, letting Claude Desktop, ChatGPT or a shell script read the
  pending queue and hand work to the browser session.
