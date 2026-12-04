# Privacy Policy — Muse Review

Last updated: 2026-12-04

Muse Review is a browser extension that automates two confirmations on
`https://muse.ai` and keeps a local audit log of what it did.

## What the extension collects

**Nothing leaves your device.** The extension has no server, no account system,
no analytics, no telemetry and no advertising.

The only data it stores is kept locally, inside your browser profile, in
`chrome.storage`:

- Your settings (allow-list, toggles, limits, detection patterns).
- An audit log of decisions: timestamp, event type, service name, repository
  name, task name, file path and a short reason string. Optionally the text of
  the permission prompt that was approved.
- Today's approval count, used for the toolbar badge.

## What it does not collect

No browsing history. No page content beyond the review cards described above. No
keystrokes. No cookies. No credentials. No personal identifiers. No location. No
data about other sites — the extension's content script only runs on `muse.ai`.

## Network activity

The extension makes exactly one kind of network request, and only if you turn it
on: it polls a small server that **you** run yourself on `127.0.0.1` (the "local
bridge"). That traffic never leaves your machine and is disabled by default.

There is no other outbound request. The extension does not contact any domain
owned by its author.

## Third parties

None. No data is sold, rented, shared or transferred to anyone.

## Data retention and deletion

The log lives in `chrome.storage.local` and is capped by a size limit you set.
You can erase it at any time with **Settings → Log → Clear**, or by removing the
extension, which deletes all of its storage.

## The local bridge

If you enable the bridge, a Python server you start on your own machine can send
commands to the extension and read the current page state. That server listens on
loopback only, requires a bearer token, and is not reachable from the network. It
is off unless you turn it on.

## Children

The extension is not directed at children and collects no data from anyone.

## Changes

Any change to this policy will be published with a new version of the extension
and noted in `CHANGELOG.md`.

## Contact

Open an issue on the project repository.
