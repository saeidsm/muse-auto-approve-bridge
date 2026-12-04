# Submitting Muse Review to the Chrome Web Store

Click-by-click. Everything you need is in this repository.

Time: about 40 minutes, plus 1–3 working days of Google review.

---

## 0. What you need before you start

| Item | Where it comes from | Status |
| --- | --- | --- |
| `muse-review.zip` | built from this repo (see step 1) | you build it |
| Store icon 128×128 | `icons/icon128.png` | ready |
| Promo tile 440×280 | `store/promo-440x280.png` | ready |
| Screenshots (1–5, 1280×800) | you capture after installing (step 2) | **you must do this** |
| Privacy policy URL | point at `PRIVACY.md` on GitHub | ready once repo is public |
| Listing copy | `store/LISTING.md` | ready |
| Developer account | $5 one-time, plus 2FA | **you must do this** |

Screenshots are the only asset that cannot be generated ahead of time: the store
requires them to show the real extension.

---

## 1. Build the upload package

The upload package must contain **only** what the extension needs. No markdown,
no Python, no store assets.

```bash
cd muse-review
rm -f ../muse-review.zip
zip -r ../muse-review.zip . \
  -x "*.md" -x "bridge/*" -x "native/*" -x "store/*" \
  -x ".gitignore" -x "LICENSE" -x "*__pycache__*" -x "*.pyc"
```

Expected contents (14 files):

```
manifest.json
icons/icon16.png  icon32.png  icon48.png  icon128.png
src/background/service-worker.js
src/common/config.js
src/content/content.js
src/options/options.css  options.html  options.js
src/popup/popup.css  popup.html  popup.js
```

Verify before uploading:

```bash
unzip -l ../muse-review.zip
```

If you see a `.md` file or a `.py` file, the `-x` patterns were not applied.
Google rejects packages that carry unrelated files less often than it rejects
broken manifests, but a clean package is the professional default.

---

## 2. Install locally and take screenshots first

Do not upload before you have run it. The reviewer will install it, and so
should you.

1. `chrome://extensions` → **Developer mode** on → **Load unpacked** → pick the
   `muse-review` folder.
2. Open `https://muse.ai/` in a tab and leave it open.
3. Settings → Allow-list → add your repository → **Save allow-list**.
4. Settings → Allow-list → **Load example** → **Parse**. It must say
   *“✓ Would click Allow on saeidsm/Raw-sam-memory”*.
5. Turn **Dry run** on, use muse.ai normally for a while, then check
   **Settings → Log** that every decision is one you would have made.
6. Turn **Dry run** off.

Now capture four screenshots at **1280×800** (or 640×400):

1. The muse.ai page with the review panel open and the status pill visible in the
   bottom-right corner.
2. Settings → Allow-list, with two repositories and a green parser result.
3. Settings → Log, with at least one `approved` and one `skipped` row.
4. The toolbar popup.

Windows: `Win + Shift + S`, then resize to exactly 1280×800. Chrome DevTools
device toolbar is an easier route: `F12` → toggle device toolbar → set 1280×800
→ the three-dot menu → **Capture screenshot**.

---

## 3. Create the developer account

1. Go to <https://chrome.google.com/webstore/devconsole>.
2. Sign in with the Google account that should own the extension — **not** a
   personal account you might lose access to.
3. Accept the developer agreement and pay the **one-time US$5** fee.
4. Turn on **2-Step Verification** for that Google account. Google blocks
   publishing without it, and you will only discover this at the last step.
5. Fill in the publisher name shown on the listing.

---

## 4. Create the item and upload

1. In the dashboard click **New item**.
2. Upload `muse-review.zip`.
3. Wait for the package to be processed. If it fails, the message names the file
   and the reason — usually a missing icon or an invalid manifest field.
4. The item is created as a **draft**. Nothing is public yet.

---

## 5. Fill in the Store listing tab

Open `store/LISTING.md` and copy from it. Field by field:

**Name** — `Muse Review`

**Short description** — the 106-character line in `LISTING.md`.

**Detailed description** — the block in `LISTING.md` under “Detailed description”.
Paste it as plain text; the console renders line breaks but not markdown.

**Category** — Productivity. Secondary: Developer Tools.

**Language** — English.

**Store icon** — `icons/icon128.png`.

**Screenshots** — the four you captured. Drag them in order; the first is the
one people see.

**Small promo tile** — `store/promo-440x280.png`. Optional but it makes the
listing look finished.

**Official URL / homepage** — `https://github.com/saeidsm/muse-auto-approve-bridge`

---

## 6. Privacy practices tab

This tab decides whether the submission survives review. Answer exactly:

**Single purpose** — copy the statement from `LISTING.md`.

**Permission justifications** — one box per permission. Copy each justification
from the “Permission justifications” section of `LISTING.md`. There is one for
`storage`, `alarms`, `nativeMessaging`, `scripting`/`activeTab`, and both host
permissions.

**Are you using remote code?** — **No.** The extension loads no remote scripts
and no third-party libraries. `content_security_policy.extension_pages` is locked
to `script-src 'self'`.

**Data usage** — tick **none** of the data-type checkboxes. Then confirm the
three certifications (no sale of data, no use unrelated to the single purpose,
no use for creditworthiness). This matches `PRIVACY.md`.

**Privacy policy URL** —
`https://github.com/saeidsm/muse-auto-approve-bridge/blob/main/PRIVACY.md`

---

## 7. Distribution tab

- **Visibility**: Public.
- **Regions**: all.
- **Pricing**: free.

---

## 8. Reviewer notes — do not skip this

Paste the “Reviewer notes” block from `store/LISTING.md` into the notes field.

This matters because a reviewer without a muse.ai account will see a completely
inert extension. Without the note, “does nothing” reads as “broken” or “suspicious”
and the submission bounces. The note tells them the options page is fully
functional standalone and how to exercise the parser.

---

## 9. Submit

Click **Submit for review**. Status becomes *Pending review*.

Review normally takes 1–3 working days. You get an email either way.

If it is rejected, the email names the policy and the field. The most likely
cause here is the `127.0.0.1` host permission, because the extension talks to a
server the user runs themselves. The justification in `LISTING.md` is accurate
and complete — reply with it first. If that still fails, see “Fallback” below.

---

## 10. After approval

1. The listing goes live at
   `https://chromewebstore.google.com/detail/<your-id>`.
2. **Copy the extension ID** from the dashboard. For this item it is
   `dmodcjkgdkajnoacnakkdjkejdeegohp`. It differs from your unpacked copy, which
   gets an ID derived from its folder path.
3. Register the Native Messaging host for both IDs so the bridge can be started
   from either build:

   ```bash
   python native/install_native.py --extension-id dmodcjkgdkajnoacnakkdjkejdeegohp,<unpacked-id>
   ```

   Get `<unpacked-id>` from `chrome://extensions` on the Muse Review card. Both
   end up in `allowed_origins`. Without this the bridge works in your unpacked
   copy but not in the published one — a confusing failure worth avoiding.
4. Add the store link to the top of `README.md`.

---

## Updates

For every future release:

1. Bump `version` in `manifest.json` (and `VERSION` in `src/common/config.js`,
   plus `CHANGELOG.md`).
2. Rebuild the zip with the command in step 1.
3. Dashboard → your item → **Package** → **Upload new package**.
4. **Submit for review** again.

The extension ID never changes, so the Native Messaging registration and any
existing user settings survive the update.

---

## Fallback: publishing without the bridge

If review fails solely because of the `127.0.0.1` host permission, ship a
store-only build. The core feature set is unchanged:

1. Delete from `manifest.json`: the two `127.0.0.1` / `localhost` entries in
   `host_permissions`, and `nativeMessaging` from `permissions`.
2. Delete `bridge/` and `native/` from the package.
3. In `src/common/config.js` set `bridgeEnabled: false` as a constant and remove
   the **Local bridge** tab from `src/options/options.html` and the bridge block
   from `src/popup/popup.html`.

Keep that build in a branch, not on `main`, so the full version stays the source
of truth.
