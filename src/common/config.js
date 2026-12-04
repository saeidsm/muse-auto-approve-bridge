/*
 * Muse Review — shared configuration and helpers.
 *
 * Loaded as a plain script in four places (no ES modules, so content
 * scripts and the MV3 service worker can share it):
 *   - content_scripts[0].js[0]
 *   - importScripts() from the service worker
 *   - <script> tag in popup.html and options.html
 *
 * Everything hangs off the single global `MR` so re-loading is harmless.
 */
var MR = (function () {
  'use strict';

  var VERSION = '1.0.1';

  /* ------------------------------------------------------------------ *
   * Defaults
   * ------------------------------------------------------------------ */

  var DEFAULTS = {
    /* master switches */
    enabled: true,
    dryRun: false, // detect + log, never click
    autoReview: true, // click the "Review" button of the "a task needs review" banner
    autoApprove: true, // click "Allow" for whitelisted GitHub repositories

    /* allow-list: one entry per line. "repo" or "owner/repo" or globs like
       "shahrzad-*" / "saeidsm/*". Case-insensitive. */
    whitelist: 'raw-sam-memory',

    /* Only approve prompts whose service matches this. Anything else is
       logged and left alone. Empty string disables the check (not advised). */
    allowOnlyService: 'github',

    /* detection / timing */
    pollIntervalMs: 3000, // fallback sweep; a MutationObserver does the real work
    mutationDebounceMs: 500,
    reviewClickCooldownMs: 8000, // don't hammer the Review button

    /* safety limits */
    maxApprovalsPerMinute: 12,
    fingerprintCooldownMs: 15000, // same prompt is never approved twice inside this window

    /* matching patterns (editable in Options → Advanced) */
    reviewBannerRegex: 'a\\s+task\\s+needs\\s+review',
    reviewButtonText: 'Review',
    allowButtonText: 'Allow',
    denyButtonText: 'Deny',
    promptRegex:
      'Allow\\s+Muse\\s+to\\s+perform\\s+this\\s+action\\s+on\\s+your\\s+([A-Za-z0-9 ._-]+?)\\s+account\\s+for\\s+(.+?)\\?',

    /* UI */
    showOverlay: true,
    debug: false,

    /* log */
    logLimit: 5000,

    /* local bridge (Claude Desktop / ChatGPT / scripts) */
    bridgeEnabled: false,
    bridgeUrl: 'http://127.0.0.1:8787',
    bridgeToken: '',
    bridgePollSeconds: 30
  };

  /* Settings that live in chrome.storage.sync (small, portable). */
  var SYNC_KEYS = [
    'enabled',
    'dryRun',
    'autoReview',
    'autoApprove',
    'whitelist',
    'allowOnlyService',
    'pollIntervalMs',
    'mutationDebounceMs',
    'reviewClickCooldownMs',
    'maxApprovalsPerMinute',
    'fingerprintCooldownMs',
    'reviewBannerRegex',
    'reviewButtonText',
    'allowButtonText',
    'denyButtonText',
    'promptRegex',
    'showOverlay',
    'debug',
    'logLimit',
    'bridgeEnabled',
    'bridgeUrl',
    'bridgeToken',
    'bridgePollSeconds'
  ];

  /* ------------------------------------------------------------------ *
   * Small utilities
   * ------------------------------------------------------------------ */

  function uid() {
    return (
      Date.now().toString(36) +
      '-' +
      Math.random().toString(36).slice(2, 10)
    );
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function clampInt(value, min, max, fallback) {
    var n = parseInt(value, 10);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  /* Turn a whitelist entry into an anchored regex. `*` matches anything. */
  function globToRegExp(pattern) {
    var parts = String(pattern)
      .split('*')
      .map(escapeRegExp)
      .join('.*');
    return new RegExp('^' + parts + '$', 'i');
  }

  /* Accepts a newline/comma separated string or an array. Returns a clean
     array of lowercase entries. Strips URLs and .git suffixes people paste. */
  function normalizeWhitelist(input) {
    if (!input) return [];
    var raw = Array.isArray(input) ? input : String(input).split(/[\r\n,;]+/);
    var out = [];
    var seen = Object.create(null);

    for (var i = 0; i < raw.length; i++) {
      var e = String(raw[i] || '').trim();
      if (!e || e.charAt(0) === '#') continue;
      e = e
        .replace(/^https?:\/\/[^/]+\//i, '') // full GitHub URL -> owner/repo
        .replace(/\.git$/i, '')
        .replace(/\/+$/, '')
        .replace(/^\/+/, '')
        .toLowerCase();
      if (!e) continue;
      if (seen[e]) continue;
      seen[e] = true;
      out.push(e);
    }
    return out;
  }

  /*
   * Decide whether a parsed repository is on the allow-list.
   *
   *   repo   "raw-sam-memory"
   *   owner  "saeidsm"
   *   full   "saeidsm/raw-sam-memory"
   *
   * An entry without "/" matches the repository name for any owner.
   * An entry with "/" matches against owner/repo.
   */
  function isRepoAllowed(parsed, whitelist) {
    var entries = normalizeWhitelist(whitelist);
    if (!entries.length) return false;

    var repo = String((parsed && parsed.repo) || '').toLowerCase();
    var owner = String((parsed && parsed.owner) || '').toLowerCase();
    var full = String((parsed && parsed.full) || '').toLowerCase();
    if (!full && repo) full = owner ? owner + '/' + repo : repo;
    if (!repo && !full) return false;

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var target = entry.indexOf('/') === -1 ? repo : full;
      if (!target) continue;
      if (globToRegExp(entry).test(target)) return true;
    }
    return false;
  }

  /* Merge whatever is in storage over DEFAULTS, with sane coercion. */
  function mergeSettings(stored) {
    var s = {};
    for (var k in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) s[k] = DEFAULTS[k];
    }
    if (stored && typeof stored === 'object') {
      for (var key in stored) {
        if (!Object.prototype.hasOwnProperty.call(stored, key)) continue;
        if (stored[key] === undefined || stored[key] === null) continue;
        s[key] = stored[key];
      }
    }

    s.enabled = !!s.enabled;
    s.dryRun = !!s.dryRun;
    s.autoReview = !!s.autoReview;
    s.autoApprove = !!s.autoApprove;
    s.showOverlay = !!s.showOverlay;
    s.debug = !!s.debug;
    s.bridgeEnabled = !!s.bridgeEnabled;

    s.pollIntervalMs = clampInt(s.pollIntervalMs, 1000, 600000, 3000);
    s.mutationDebounceMs = clampInt(s.mutationDebounceMs, 100, 10000, 500);
    s.reviewClickCooldownMs = clampInt(s.reviewClickCooldownMs, 1000, 600000, 8000);
    s.maxApprovalsPerMinute = clampInt(s.maxApprovalsPerMinute, 1, 120, 12);
    s.fingerprintCooldownMs = clampInt(s.fingerprintCooldownMs, 1000, 3600000, 15000);
    s.logLimit = clampInt(s.logLimit, 100, 100000, 5000);
    s.bridgePollSeconds = clampInt(s.bridgePollSeconds, 30, 3600, 30);

    s.whitelist = String(s.whitelist == null ? '' : s.whitelist);
    s.allowOnlyService = String(s.allowOnlyService == null ? '' : s.allowOnlyService).trim();
    s.reviewBannerRegex = String(s.reviewBannerRegex || DEFAULTS.reviewBannerRegex);
    s.reviewButtonText = String(s.reviewButtonText || DEFAULTS.reviewButtonText);
    s.allowButtonText = String(s.allowButtonText || DEFAULTS.allowButtonText);
    s.denyButtonText = String(s.denyButtonText || DEFAULTS.denyButtonText);
    s.promptRegex = String(s.promptRegex || DEFAULTS.promptRegex);
    s.bridgeUrl = String(s.bridgeUrl || DEFAULTS.bridgeUrl).replace(/\/+$/, '');

    /*
     * The manifest asks for `http://127.0.0.1/*` only — no `localhost`.
     * Narrow permissions are a Web Store requirement, so a user who types
     * "localhost" would get an opaque CORS failure instead of a connection.
     * Rewrite it rather than letting that happen silently.
     */
    s.bridgeUrl = s.bridgeUrl.replace(
      /^(https?:\/\/)localhost(?=[:\/]|$)/i,
      '$1127.0.0.1'
    );

    s.bridgeToken = String(s.bridgeToken || '');

    return s;
  }

  /* Read settings from chrome.storage.sync, falling back to local. */
  function loadSettings(callback) {
    var done = false;
    function finish(items) {
      if (done) return;
      done = true;
      callback(mergeSettings(items));
    }
    try {
      chrome.storage.sync.get(null, function (items) {
        if (chrome.runtime.lastError || !items || !Object.keys(items).length) {
          chrome.storage.local.get(SYNC_KEYS, function (local) {
            finish(local || {});
          });
        } else {
          finish(items);
        }
      });
    } catch (e) {
      finish({});
    }
  }

  /* Persist a settings patch to both sync and local (local is the reliable
     mirror when sync is unavailable / over quota). */
  function saveSettings(patch, callback) {
    var out = {};
    for (var k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      if (SYNC_KEYS.indexOf(k) === -1) continue;
      out[k] = patch[k];
    }
    var pending = 2;
    function tick() {
      pending -= 1;
      if (pending <= 0 && callback) callback();
    }
    try {
      chrome.storage.local.set(out, tick);
    } catch (e) {
      tick();
    }
    try {
      chrome.storage.sync.set(out, function () {
        // ignore "sync quota" errors; local already has the value
        void chrome.runtime.lastError;
        tick();
      });
    } catch (e) {
      tick();
    }
  }

  /* ------------------------------------------------------------------ *
   * Review-card parser
   * ------------------------------------------------------------------ */

  function squash(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  /*
   * Parse the visible text of a muse.ai review card.
   *
   * Real-world text (taken from a live screenshot) looks like:
   *
   *   Allow Muse to perform this action on your GitHub account for
   *   Agent Bus Mailbox Watch?
   *   Your assistant wants to create or update a file in a GitHub repository.
   *   This is for the scheduled task "Agent Bus Mailbox Watch".
   *   Action            Create or update a GitHub file
   *   Account           saeidsm
   *   Branch or ref     main
   *   Repository owner  saeidsm
   *   Repository        Raw-sam-memory
   *   File path         agent-bus/2026/12/04/20261...
   *
   * The layout may render labels and values on separate lines or side by
   * side, so every pattern uses \s+ which covers both.
   */
  function parsePanelText(rawText, promptPattern) {
    var original = String(rawText || '').replace(/\r/g, '');
    var text = original;

    var result = {
      ok: false,
      service: null,
      task: null,
      owner: null,
      repo: null,
      full: null,
      filePath: null,
      action: null,
      promptText: null,
      text: original
    };

    var re;
    try {
      re = new RegExp(promptPattern || DEFAULTS.promptRegex, 'i');
    } catch (e) {
      re = new RegExp(DEFAULTS.promptRegex, 'i');
    }

    var pm = text.match(re);
    if (!pm) return result;

    result.service = squash(pm[1]).toLowerCase() || null;
    result.task = squash(pm[2]) || null;
    result.promptText = squash(pm[0]);

    /*
     * "Repository owner" must be consumed and removed BEFORE the plain
     * "Repository" pattern runs. Otherwise, in markup where the label and the
     * value are adjacent without whitespace (textContent joins siblings with
     * nothing), "Repository owner saeidsm" is read as a repository called
     * "ownersaeidsm". That is exactly the kind of silent wrong answer this
     * extension must never produce.
     */
    var ownerMatch = text.match(/Repository\s*owner\s*:?\s*([A-Za-z0-9._-]{1,100})/i);
    if (ownerMatch) {
      result.owner = squash(ownerMatch[1]).replace(/[.,;]$/, '');
      text =
        text.slice(0, ownerMatch.index) +
        '\u0000OWNER\u0000' +
        text.slice(ownerMatch.index + ownerMatch[0].length);
    }

    var repoMatch = text.match(
      /Repository\s*:?\s*([A-Za-z0-9._-]{1,100}(?:\/[A-Za-z0-9._-]{1,100})?)/
    );

    if (repoMatch) {
      var value = squash(repoMatch[1]).replace(/[.,;]$/, '');
      if (value && value.toLowerCase() !== 'owner') {
        if (value.indexOf('/') !== -1) {
          var bits = value.split('/').filter(Boolean);
          if (bits.length >= 2) {
            if (!result.owner) result.owner = bits[0];
            result.repo = bits[bits.length - 1];
            result.full = bits[0] + '/' + bits[bits.length - 1];
          }
        } else {
          result.repo = value;
        }
      }
    }

    if (result.repo && !result.full) {
      result.full = result.owner ? result.owner + '/' + result.repo : result.repo;
    }

    var fileMatch = text.match(/File\s*path\s*:?\s*([A-Za-z0-9._\/-]{1,400})/i);
    if (fileMatch) result.filePath = squash(fileMatch[1]).replace(/[.,;]$/, '');

    var actionMatch = text.match(/Action\s*:?\s*([^\n]{3,80})/i);
    if (actionMatch) result.action = squash(actionMatch[1]);

    result.ok = !!(result.service && (result.repo || result.full));
    return result;
  }

  /* Human-readable one-line summary of a log entry. Used by .txt export. */
  function formatLogLine(e) {
    var when = e.iso || new Date(e.ts || Date.now()).toISOString();
    var fields = [
      when,
      String(e.type || '').toUpperCase(),
      e.service || '-',
      e.full || e.repo || '-',
      'src=' + (e.source || 'auto')
    ];
    if (e.filePath) fields.push('file=' + e.filePath);
    if (e.task) fields.push('task=' + JSON.stringify(String(e.task)));
    if (e.reason) fields.push('reason=' + e.reason);
    if (e.detail) fields.push('detail=' + JSON.stringify(String(e.detail)));
    return fields.join('\t');
  }

  return {
    VERSION: VERSION,
    DEFAULTS: DEFAULTS,
    SYNC_KEYS: SYNC_KEYS,
    uid: uid,
    escapeRegExp: escapeRegExp,
    clampInt: clampInt,
    globToRegExp: globToRegExp,
    normalizeWhitelist: normalizeWhitelist,
    isRepoAllowed: isRepoAllowed,
    mergeSettings: mergeSettings,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    formatLogLine: formatLogLine,
    parsePanelText: parsePanelText,
    squash: squash
  };
})();
