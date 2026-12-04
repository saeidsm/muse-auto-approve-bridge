/*
 * Muse Review — content script (runs on https://muse.ai/*)
 *
 * Responsibilities
 *   1. Find the "a task needs review  [Review]" banner and click Review.
 *   2. Find the side panel that says
 *        "Allow Muse to perform this action on your GitHub account for X?"
 *      parse the Repository / Repository owner / File path fields, and click
 *      "Allow" only when the repository is on the user's allow-list.
 *   3. Never touch anything else. Everything is logged.
 *   4. Serve commands coming from the popup / options page / local bridge.
 *
 * The page is a React app whose class names are hashed and change without
 * notice, so detection is text-driven and DOM-shape-agnostic: we locate a
 * piece of text, walk up until we find the nearest ancestor that also holds
 * the buttons we expect, and treat that ancestor as "the panel".
 */
(function () {
  'use strict';

  if (window.__MUSE_REVIEW_LOADED__) return;
  window.__MUSE_REVIEW_LOADED__ = true;

  var MRX = window.MR;
  if (!MRX) {
    console.error('[Muse Review] config.js did not load; aborting.');
    return;
  }

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */

  var S = MRX.mergeSettings(null);
  var ready = false;

  var handledFingerprints = Object.create(null); // fingerprint -> last attempt ts
  var approvalTimes = []; // timestamps of real Allow clicks, for the rate limiter
  var lastReviewClickAt = 0;
  var lastPanelSeenAt = 0;

  var stats = { approved: 0, skipped: 0, reviewClicks: 0, errors: 0 };
  var recentEvents = []; // last few events, shown in the overlay + popup

  var tickTimer = null;
  var debounceTimer = null;
  var dirty = true;
  var lastPollAt = 0;
  var polling = false;

  var overlayHost = null;
  var overlayRoot = null;

  var LOG_SEND_FAILURES = 0;

  /* ------------------------------------------------------------------ *
   * Logging
   * ------------------------------------------------------------------ */

  function log(entry) {
    var e = {
      id: MRX.uid(),
      ts: Date.now(),
      iso: new Date().toISOString(),
      url: location.href,
      title: document.title,
      source: entry.source || 'auto'
    };
    for (var k in entry) {
      if (Object.prototype.hasOwnProperty.call(entry, k)) e[k] = entry[k];
    }

    recentEvents.push(e);
    if (recentEvents.length > 12) recentEvents.shift();

    if (e.type === 'approved') stats.approved++;
    else if (e.type === 'review_clicked') stats.reviewClicks++;
    else if (e.type === 'error') stats.errors++;
    else stats.skipped++;

    if (S.debug) {
      console.info('[Muse Review]', e.type, e.full || e.repo || '', e.reason || '');
    }

    try {
      var p = chrome.runtime.sendMessage({ type: 'MR_LOG', entry: e });
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          LOG_SEND_FAILURES++;
        });
      }
    } catch (err) {
      LOG_SEND_FAILURES++;
    }

    renderOverlay();
    return e;
  }

  /* ------------------------------------------------------------------ *
   * DOM helpers
   * ------------------------------------------------------------------ */

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (typeof el.getBoundingClientRect !== 'function') return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    var cs = window.getComputedStyle(el);
    if (!cs) return false;
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (cs.opacity === '0') return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    return true;
  }

  /* Text owned directly by this element (not its descendants). */
  function ownText(el) {
    var out = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3) out += n.nodeValue;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function squash(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  /* innerText is what the user sees, but it is empty for detached or
     not-yet-laid-out elements. Fall back to textContent so detection keeps
     working while the app is still rendering. */
  function vtext(el) {
    if (!el) return '';
    var t = '';
    try {
      t = el.innerText;
    } catch (e) {
      t = '';
    }
    if (!t) {
      try {
        t = el.textContent;
      } catch (e) {
        t = '';
      }
    }
    return String(t == null ? '' : t);
  }

  /*
   * An innerText-like rendering built from the DOM tree.
   *
   * textContent joins sibling elements with nothing, so a two-column card
   * becomes "Repository owner" + "saeidsm" + "Repository" + "Raw-sam-memory"
   * with no separators at all — unparseable. innerText would insert breaks,
   * but it is empty for elements that are not laid out yet. This walks the
   * tree and inserts a newline around every block-level box, which is what
   * both layouts need.
   */
  function structuredText(root) {
    if (!root) return '';
    var parts = [];
    var budget = 200000;

    (function walk(node, depth) {
      if (depth > 40 || budget <= 0) return;
      var children = node.childNodes;
      for (var i = 0; i < children.length; i++) {
        var c = children[i];

        if (c.nodeType === 3) {
          var v = c.nodeValue;
          if (v) {
            parts.push(v);
            budget -= v.length;
          }
          continue;
        }

        if (c.nodeType !== 1) continue;

        var tag = c.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
        if (tag === 'BR') {
          parts.push('\n');
          continue;
        }

        var block = true;
        try {
          var cs = window.getComputedStyle(c);
          if (cs && cs.display) {
            block = /^(block|flex|grid|list-item|table|table-row|table-cell|table-caption|flow-root)$/.test(
              cs.display
            );
          }
        } catch (e) {
          block = true;
        }

        if (block) parts.push('\n');
        walk(c, depth + 1);
        if (block) parts.push('\n');
      }
    })(root, 0);

    return parts.join('');
  }

  var CLICKABLE_SELECTOR = [
    'button',
    'a',
    'input[type="button"]',
    'input[type="submit"]',
    '[role="button"]',
    '[role="menuitem"]',
    '[tabindex]',
    '[class*="btn"]',
    '[class*="Btn"]',
    '[class*="button"]',
    '[class*="Button"]'
  ].join(',');

  /*
   * Find the element the user would consider "the button labelled <label>".
   * Strategy: prefer real interactive elements whose text or aria-label is
   * exactly the label; otherwise fall back to any element whose *own* text is
   * exactly the label and which sits inside something clickable.
   */
  function findClickableByText(label, scope) {
    scope = scope || document;
    var wanted = squash(label).toLowerCase();
    if (!wanted) return null;

    var nodes, i, el, txt, aria;

    try {
      nodes = scope.querySelectorAll(CLICKABLE_SELECTOR);
    } catch (e) {
      nodes = [];
    }

    for (i = 0; i < nodes.length; i++) {
      el = nodes[i];
      txt = squash(vtext(el) || el.value || '').toLowerCase();
      aria = squash(el.getAttribute('aria-label') || '').toLowerCase();
      if (txt === wanted || aria === wanted) {
        if (isVisible(el)) return el;
      }
    }

    /* Fallback: elements that render the label but are not marked as buttons. */
    try {
      nodes = scope.querySelectorAll('div,span,p,strong,b');
    } catch (e) {
      nodes = [];
    }
    for (i = 0; i < nodes.length; i++) {
      el = nodes[i];
      if (squash(ownText(el)).toLowerCase() !== wanted) continue;
      if (!isVisible(el)) continue;
      var p = el;
      var depth = 0;
      while (p && depth < 5 && p !== document.body) {
        var cs = window.getComputedStyle(p);
        if (
          (cs && cs.cursor === 'pointer') ||
          p.getAttribute('role') === 'button' ||
          p.tagName === 'BUTTON' ||
          p.tagName === 'A'
        ) {
          return p;
        }
        p = p.parentElement;
        depth++;
      }
      return el;
    }

    return null;
  }

  /* Dispatch a full pointer/mouse sequence so React, Vue and plain listeners
     all see it. Falls back to .click(). */
  function realClick(el) {
    if (!el) return false;
    try {
      el.scrollIntoView({ block: 'center', inline: 'center' });
    } catch (e) {
      /* ignore */
    }
    var r;
    try {
      r = el.getBoundingClientRect();
    } catch (e) {
      r = { left: 0, top: 0, width: 0, height: 0 };
    }
    var x = Math.round(r.left + r.width / 2) || 0;
    var y = Math.round(r.top + r.height / 2) || 0;
    var base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons: 1
    };

    var dispatched = false;

    try {
      if (typeof window.PointerEvent === 'function') {
        el.dispatchEvent(
          new PointerEvent('pointerdown', Object.assign({ pointerId: 1, isPrimary: true }, base))
        );
      }
      el.dispatchEvent(new MouseEvent('mousedown', base));
      if (typeof window.PointerEvent === 'function') {
        el.dispatchEvent(
          new PointerEvent('pointerup', Object.assign({ pointerId: 1, isPrimary: true, buttons: 0 }, base))
        );
      }
      el.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, base, { buttons: 0 })));
      el.dispatchEvent(new MouseEvent('click', Object.assign({}, base, { buttons: 0 })));
      dispatched = true;
    } catch (e) {
      dispatched = false;
    }

    /*
     * Fall back to the native .click() only when dispatching failed.
     *
     * Never do both: el.click() fires a second click event, so a React handler
     * would run twice and an "Allow" button would be pressed twice. One press
     * per decision is the whole point of the cooldown logic above it.
     */
    if (!dispatched) {
      try {
        el.click();
      } catch (e2) {
        return false;
      }
    }

    return true;
  }

  /* ------------------------------------------------------------------ *
   * Text-node search
   * ------------------------------------------------------------------ */

  /* Returns the parent elements of every text node matching `re`, but only
     after a cheap document-wide pre-check so we do not walk the whole tree
     on every tick. */
  function findTextParents(re) {
    var body = document.body;
    if (!body) return [];

    var text;
    try {
      text = body.textContent || '';
    } catch (e) {
      return [];
    }
    re.lastIndex = 0;
    if (!re.test(text)) return [];

    var out = [];
    var seen = typeof Set === 'function' ? new Set() : null;
    var walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, null);
    var node;
    var guard = 0;

    while ((node = walker.nextNode())) {
      if (++guard > 60000) break; // safety valve on pathological pages
      var value = node.nodeValue;
      if (!value || value.length < 12) continue;
      re.lastIndex = 0;
      if (!re.test(value)) continue;
      var parent = node.parentElement;
      if (!parent) continue;
      if (seen) {
        if (seen.has(parent)) continue;
        seen.add(parent);
      }
      out.push(parent);
      if (out.length >= 20) break;
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Panel discovery
   * ------------------------------------------------------------------ */

  /*
   * From a node that contains the prompt sentence, walk up until we reach the
   * smallest ancestor that also contains both an Allow and a Deny button.
   * That ancestor is the review card.
   */
  function findPanelAncestor(startEl) {
    var el = startEl;
    var depth = 0;
    while (el && depth < 16) {
      if (el === document.body || el === document.documentElement) return null;

      var text = '';
      try {
        text = el.textContent || '';
      } catch (e) {
        text = '';
      }

      /* Cheap gate before running two querySelectorAll sweeps. */
      if (
        text.length < 4000 &&
        text.toLowerCase().indexOf(squash(S.allowButtonText).toLowerCase()) !== -1 &&
        text.toLowerCase().indexOf(squash(S.denyButtonText).toLowerCase()) !== -1
      ) {
        var allow = findClickableByText(S.allowButtonText, el);
        var deny = findClickableByText(S.denyButtonText, el);
        if (allow && deny) {
          return { panel: el, allow: allow, deny: deny };
        }
      }

      el = el.parentElement;
      depth++;
    }
    return null;
  }

  function promptRegExp() {
    try {
      return new RegExp(S.promptRegex, 'i');
    } catch (e) {
      return new RegExp(MRX.DEFAULTS.promptRegex, 'i');
    }
  }

  /*
   * Parse the text of a review card. The implementation lives in config.js so
   * the Options page can run exactly the same code against pasted text.
   */
  function parsePanelText(rawText) {
    return MRX.parsePanelText(rawText, S.promptRegex);
  }

  /* All review cards currently on screen. */
  function findPrompts() {
    var re = promptRegExp();
    var anchors = findTextParents(re);
    var out = [];
    var seenPanels = typeof Set === 'function' ? new Set() : null;

    for (var i = 0; i < anchors.length; i++) {
      var found = findPanelAncestor(anchors[i]);
      if (!found) continue;
      if (seenPanels) {
        if (seenPanels.has(found.panel)) continue;
        seenPanels.add(found.panel);
      }
      out.push(found);
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * The "a task needs review" banner
   * ------------------------------------------------------------------ */

  function bannerRegExp() {
    try {
      return new RegExp(S.reviewBannerRegex, 'i');
    } catch (e) {
      return new RegExp(MRX.DEFAULTS.reviewBannerRegex, 'i');
    }
  }

  /*
   * Returns { anchor, button } when the banner and its Review button are both
   * on screen. The button must live in the same small subtree as the banner
   * text, so we never grab an unrelated "Review" link elsewhere on the page.
   */
  function findReviewBanner() {
    var anchors = findTextParents(bannerRegExp());

    for (var i = 0; i < anchors.length; i++) {
      var el = anchors[i];
      var depth = 0;

      while (el && depth < 10) {
        if (el === document.body || el === document.documentElement) break;

        var text = '';
        try {
          text = el.textContent || '';
        } catch (e) {
          text = '';
        }

        if (text.length < 2000) {
          var button = findClickableByText(S.reviewButtonText, el);
          if (button && isVisible(button)) {
            return { anchor: el, button: button };
          }
        }

        el = el.parentElement;
        depth++;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Decision + action
   * ------------------------------------------------------------------ */

  function fingerprintOf(parsed) {
    return [
      parsed.service || '',
      (parsed.full || parsed.repo || '').toLowerCase(),
      parsed.task || '',
      parsed.filePath || ''
    ].join('|');
  }

  function approvalsInLastMinute() {
    var cutoff = Date.now() - 60000;
    while (approvalTimes.length && approvalTimes[0] < cutoff) approvalTimes.shift();
    return approvalTimes.length;
  }

  function serviceAllowed(parsed) {
    if (!S.allowOnlyService) return true;
    return String(parsed.service || '').toLowerCase() === String(S.allowOnlyService).toLowerCase();
  }

  /* Decide what to do with one review card, and do it. */
  function handlePrompt(found) {
    var panel = found.panel;
    lastPanelSeenAt = Date.now();

    var parsed = parsePanelText(structuredText(panel));
    var base = {
      service: parsed.service,
      owner: parsed.owner,
      repo: parsed.repo,
      full: parsed.full,
      task: parsed.task,
      filePath: parsed.filePath,
      action: parsed.action,
      promptText: parsed.promptText
    };

    if (!parsed.ok) {
      log(Object.assign({ type: 'skipped', reason: 'unparsed_prompt' }, base));
      return;
    }

    if (!serviceAllowed(parsed)) {
      log(
        Object.assign(
          { type: 'skipped', reason: 'service_not_allowed:' + (parsed.service || 'unknown') },
          base
        )
      );
      return;
    }

    var allowed = MRX.isRepoAllowed(parsed, S.whitelist);

    if (!allowed) {
      log(Object.assign({ type: 'skipped', reason: 'repo_not_whitelisted' }, base));
      return;
    }

    if (!S.autoApprove) {
      log(Object.assign({ type: 'skipped', reason: 'auto_approve_disabled' }, base));
      return;
    }

    var fp = fingerprintOf(parsed);
    var now = Date.now();
    var lastTry = handledFingerprints[fp] || 0;
    if (now - lastTry < S.fingerprintCooldownMs) return; // already handled recently

    if (approvalsInLastMinute() >= S.maxApprovalsPerMinute) {
      log(Object.assign({ type: 'skipped', reason: 'rate_limited' }, base));
      return;
    }

    if (S.dryRun) {
      handledFingerprints[fp] = now;
      log(Object.assign({ type: 'dry_run', reason: 'would_approve' }, base));
      return;
    }

    var allowButton = found.allow || findClickableByText(S.allowButtonText, panel);
    if (!allowButton) {
      log(Object.assign({ type: 'error', reason: 'allow_button_missing' }, base));
      return;
    }

    handledFingerprints[fp] = now;
    approvalTimes.push(now);

    var clicked = realClick(allowButton);

    if (clicked) {
      log(Object.assign({ type: 'approved', reason: 'whitelisted' }, base));
      /* The card usually closes and the next queued request appears in the
         same place. Sweep again shortly so a burst is handled back-to-back. */
      scheduleTick(700);
      scheduleTick(1800);
    } else {
      log(Object.assign({ type: 'error', reason: 'allow_click_failed' }, base));
    }
  }

  function handleReviewBanner(banner) {
    if (!S.autoReview) return;
    if (Date.now() - lastReviewClickAt < S.reviewClickCooldownMs) return;

    if (S.dryRun) {
      lastReviewClickAt = Date.now();
      log({ type: 'dry_run', reason: 'would_click_review', detail: 'a task needs review' });
      return;
    }

    lastReviewClickAt = Date.now();
    var clicked = realClick(banner.button);
    if (clicked) {
      log({ type: 'review_clicked', reason: 'banner_visible', detail: 'a task needs review' });
      scheduleTick(900);
      scheduleTick(2200);
    } else {
      log({ type: 'error', reason: 'review_click_failed' });
    }
  }

  /* ------------------------------------------------------------------ *
   * Main loop
   * ------------------------------------------------------------------ */

  function tick(force) {
    if (!ready) return;
    if (!S.enabled) return;

    var now = Date.now();
    if (!force && !dirty && now - lastPollAt < S.pollIntervalMs) return;
    dirty = false;
    lastPollAt = now;

    if (!document.body) return;

    try {
      var prompts = findPrompts();

      if (prompts.length) {
        /* A review card is open. Decide on each one, but do not click Review
           again: the panel is already showing something. */
        for (var i = 0; i < prompts.length; i++) {
          handlePrompt(prompts[i]);
        }
        return;
      }

      /* No card on screen — is there a queued task waiting to be reviewed? */
      if (now - lastPanelSeenAt < 4000) return; // panel just closed; let it settle

      var banner = findReviewBanner();
      if (banner) handleReviewBanner(banner);
    } catch (err) {
      log({ type: 'error', reason: 'tick_exception', detail: String(err && err.message) });
    }
  }

  function scheduleTick(delay) {
    if (tickTimer) return;
    tickTimer = setTimeout(function () {
      tickTimer = null;
      dirty = true;
      tick(true);
    }, delay || 400);
  }

  function onMutations() {
    dirty = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () {
      debounceTimer = null;
      tick(false);
    }, S.mutationDebounceMs);
  }

  var observer = null;
  function startObserver() {
    if (observer) observer.disconnect();
    if (!document.body) return;
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'aria-hidden', 'hidden']
    });
  }

  /* ------------------------------------------------------------------ *
   * Overlay pill
   * ------------------------------------------------------------------ */

  var OVERLAY_CSS = [
    ':host{all:initial}',
    '.pill{display:flex;align-items:center;gap:8px;font:600 12px/1.2 ui-sans-serif,system-ui,',
    '-apple-system,"Segoe UI",Roboto,sans-serif;color:#e8eaed;background:#16181d;',
    'border:1px solid #2b2f38;border-radius:999px;padding:7px 10px 7px 12px;',
    'box-shadow:0 6px 22px rgba(0,0,0,.45);user-select:none;cursor:default;',
    'backdrop-filter:blur(8px)}',
    '.dot{width:8px;height:8px;border-radius:50%;background:#22c55e;flex:0 0 auto}',
    '.dot.off{background:#6b7280}',
    '.dot.dry{background:#f59e0b}',
    '.label{white-space:nowrap;letter-spacing:.01em}',
    '.count{color:#9aa4b2;font-weight:500;white-space:nowrap}',
    '.sep{width:1px;height:14px;background:#2b2f38;flex:0 0 auto}',
    'button{all:unset;display:inline-flex;align-items:center;justify-content:center;',
    'width:20px;height:20px;border-radius:6px;cursor:pointer;color:#9aa4b2;',
    'font:600 12px/1 ui-sans-serif,system-ui,sans-serif}',
    'button:hover{background:#242832;color:#e8eaed}'
  ].join('');

  function ensureOverlay() {
    if (!S.showOverlay) {
      if (overlayHost && overlayHost.parentNode) overlayHost.parentNode.removeChild(overlayHost);
      overlayHost = null;
      overlayRoot = null;
      return;
    }
    if (overlayHost && overlayHost.isConnected) return;

    overlayHost = document.createElement('div');
    overlayHost.id = 'muse-review-overlay';
    overlayHost.style.cssText =
      'position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:auto;';
    overlayRoot = overlayHost.attachShadow({ mode: 'open' });

    var style = document.createElement('style');
    style.textContent = OVERLAY_CSS;

    var pill = document.createElement('div');
    pill.className = 'pill';

    var dot = document.createElement('span');
    dot.className = 'dot';

    var label = document.createElement('span');
    label.className = 'label';

    var count = document.createElement('span');
    count.className = 'count';

    var sep = document.createElement('span');
    sep.className = 'sep';

    var toggle = document.createElement('button');
    toggle.title = 'Pause / resume Muse Review';
    toggle.textContent = '⏸';

    var open = document.createElement('button');
    open.title = 'Open settings';
    open.textContent = '⚙';

    pill.appendChild(dot);
    pill.appendChild(label);
    pill.appendChild(count);
    pill.appendChild(sep);
    pill.appendChild(toggle);
    pill.appendChild(open);

    overlayRoot.appendChild(style);
    overlayRoot.appendChild(pill);

    toggle.addEventListener('click', function (ev) {
      ev.stopPropagation();
      setEnabled(!S.enabled, 'overlay');
    });
    open.addEventListener('click', function (ev) {
      ev.stopPropagation();
      try {
        chrome.runtime.sendMessage({ type: 'MR_OPEN_OPTIONS' });
      } catch (e) {
        /* ignore */
      }
    });

    (document.body || document.documentElement).appendChild(overlayHost);
    renderOverlay();
  }

  function renderOverlay() {
    if (!S.showOverlay) {
      ensureOverlay();
      return;
    }
    if (!overlayRoot) ensureOverlay();
    if (!overlayRoot) return;

    var dot = overlayRoot.querySelector('.dot');
    var label = overlayRoot.querySelector('.label');
    var count = overlayRoot.querySelector('.count');
    var toggle = overlayRoot.querySelector('button');

    if (!dot || !label || !count) return;

    dot.className = 'dot' + (!S.enabled ? ' off' : S.dryRun ? ' dry' : '');
    label.textContent = !S.enabled ? 'Muse Review · paused' : S.dryRun ? 'Muse Review · dry run' : 'Muse Review';
    count.textContent = stats.approved ? stats.approved + ' approved' : '';
    if (toggle) toggle.textContent = S.enabled ? '⏸' : '▶';
  }

  /* ------------------------------------------------------------------ *
   * Commands from the popup / options page / bridge
   * ------------------------------------------------------------------ */

  function setEnabled(value, source) {
    S.enabled = !!value;
    MRX.saveSettings({ enabled: S.enabled });
    renderOverlay();
    log({
      type: S.enabled ? 'resumed' : 'paused',
      reason: 'user_toggle',
      source: source || 'popup'
    });
    if (S.enabled) scheduleTick(300);
    return S.enabled;
  }

  function getState() {
    var prompts = [];
    try {
      prompts = findPrompts().map(function (f) {
        var p = parsePanelText(structuredText(f.panel));
        var allowed = MRX.isRepoAllowed(p, S.whitelist);
        return {
          service: p.service,
          owner: p.owner,
          repo: p.repo,
          full: p.full,
          task: p.task,
          filePath: p.filePath,
          action: p.action,
          promptText: p.promptText,
          whitelisted: allowed,
          parsed: p.ok
        };
      });
    } catch (e) {
      /* ignore */
    }

    var banner = null;
    try {
      banner = !!findReviewBanner();
    } catch (e) {
      banner = null;
    }

    return {
      ok: true,
      version: MRX.VERSION,
      url: location.href,
      title: document.title,
      at: Date.now(),
      enabled: S.enabled,
      dryRun: S.dryRun,
      autoReview: S.autoReview,
      autoApprove: S.autoApprove,
      whitelist: MRX.normalizeWhitelist(S.whitelist),
      prompts: prompts,
      bannerVisible: banner,
      stats: stats,
      recent: recentEvents.slice(-8)
    };
  }

  /* Find the chat composer (bottom of the conversation). */
  function findComposer() {
    var selectors = [
      'textarea',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"]',
      '[role="textbox"]',
      'div[data-lexical-editor="true"]'
    ];
    for (var i = 0; i < selectors.length; i++) {
      var list;
      try {
        list = document.querySelectorAll(selectors[i]);
      } catch (e) {
        continue;
      }
      for (var j = list.length - 1; j >= 0; j--) {
        var el = list[j];
        if (!isVisible(el)) continue;
        if (el.disabled || el.readOnly) continue;
        var rect = el.getBoundingClientRect();
        /* The composer lives in the lower half of the viewport. */
        if (rect.top > window.innerHeight * 0.45) return el;
      }
    }
    /* Last resort: the last visible textarea anywhere. */
    var all = document.querySelectorAll('textarea');
    for (var k = all.length - 1; k >= 0; k--) {
      if (isVisible(all[k])) return all[k];
    }
    return null;
  }

  function setComposerText(el, text) {
    el.focus();

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var setter = Object.getOwnPropertyDescriptor(proto, 'value');
      if (setter && setter.set) setter.set.call(el, text);
      else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    if (el.isContentEditable) {
      try {
        var range = document.createRange();
        range.selectNodeContents(el);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (e) {
        /* ignore */
      }
      var ok = false;
      try {
        ok = document.execCommand('insertText', false, text);
      } catch (e) {
        ok = false;
      }
      if (!ok) {
        el.textContent = text;
        el.dispatchEvent(
          new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text })
        );
      }
      return true;
    }

    return false;
  }

  function pressEnter(el) {
    var opts = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
  }

  function sendMessage(text) {
    var composer = findComposer();
    if (!composer) return { ok: false, error: 'composer_not_found' };
    if (!setComposerText(composer, String(text))) {
      return { ok: false, error: 'composer_not_writable' };
    }

    /* Prefer an explicit send button when one is next to the composer. */
    var sendBtn = null;
    var scope = composer.parentElement;
    var depth = 0;
    while (scope && depth < 5) {
      var cands = scope.querySelectorAll('button,[role="button"]');
      var SEND_LABEL = /^(send|send message|send now|submit|reply)$/;
      for (var i = 0; i < cands.length; i++) {
        /* Test the accessible name and the visible text separately. Joining
           them first turns a button with both into "send send", which matches
           nothing. */
        var aria = squash(cands[i].getAttribute('aria-label') || '').toLowerCase();
        var label = squash(vtext(cands[i])).toLowerCase();
        if ((SEND_LABEL.test(aria) || SEND_LABEL.test(label)) && isVisible(cands[i])) {
          sendBtn = cands[i];
          break;
        }
      }
      if (sendBtn) break;
      scope = scope.parentElement;
      depth++;
    }

    if (sendBtn) realClick(sendBtn);
    else pressEnter(composer);

    log({ type: 'message_sent', source: 'bridge', detail: String(text).slice(0, 200) });
    return { ok: true, via: sendBtn ? 'button' : 'enter' };
  }

  /* Best-effort transcript scrape. muse.ai's markup is not public, so this
     looks for the usual suspects and de-duplicates. */
  function getTranscript(limit) {
    limit = MRX.clampInt(limit, 1, 200, 30);
    var selectors = [
      '[data-message-id]',
      '[data-testid*="message" i]',
      '[class*="message" i]',
      '[class*="Message" i]',
      '[class*="bubble" i]',
      '[class*="Bubble" i]'
    ];
    var items = [];
    var seen = typeof Set === 'function' ? new Set() : null;

    for (var i = 0; i < selectors.length && items.length < limit * 4; i++) {
      var list;
      try {
        list = document.querySelectorAll(selectors[i]);
      } catch (e) {
        continue;
      }
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (!isVisible(el)) continue;
        var t = squash(vtext(el));
        if (!t || t.length < 2) continue;
        if (seen) {
          if (seen.has(t)) continue;
          seen.add(t);
        }
        items.push({
          text: t.slice(0, 4000),
          ts: el.getAttribute('data-timestamp') || el.getAttribute('data-ts') || null
        });
      }
    }

    return { ok: true, count: items.length, messages: items.slice(-limit), approximate: true };
  }

  function handleCommand(msg) {
    var cmd = msg.cmd;

    if (cmd === 'get_state') return getState();

    if (cmd === 'set_enabled') {
      return { ok: true, enabled: setEnabled(!!msg.value, msg.source || 'bridge') };
    }

    if (cmd === 'open_review') {
      var banner = findReviewBanner();
      if (!banner) return { ok: false, error: 'no_review_banner' };
      if (S.dryRun) return { ok: false, error: 'dry_run_enabled' };
      realClick(banner.button);
      lastReviewClickAt = Date.now();
      log({ type: 'review_clicked', reason: 'manual_command', source: msg.source || 'bridge' });
      return { ok: true };
    }

    if (cmd === 'approve' || cmd === 'deny' || cmd === 'approve_next') {
      var prompts = findPrompts();
      if (!prompts.length) return { ok: false, error: 'no_prompt_visible' };

      var wantRepo = String(msg.repo || '').toLowerCase();
      var chosen = null;

      for (var i = 0; i < prompts.length; i++) {
        var parsed = parsePanelText(structuredText(prompts[i].panel));
        if (!parsed.ok) continue;
        if (cmd === 'approve_next') {
          if (MRX.isRepoAllowed(parsed, S.whitelist)) {
            chosen = { found: prompts[i], parsed: parsed };
            break;
          }
        } else if (
          !wantRepo ||
          (parsed.full || '').toLowerCase() === wantRepo ||
          (parsed.repo || '').toLowerCase() === wantRepo
        ) {
          chosen = { found: prompts[i], parsed: parsed };
          break;
        }
      }

      if (!chosen) return { ok: false, error: 'matching_prompt_not_found' };

      var target =
        cmd === 'deny'
          ? chosen.found.deny || findClickableByText(S.denyButtonText, chosen.found.panel)
          : chosen.found.allow || findClickableByText(S.allowButtonText, chosen.found.panel);

      if (!target) return { ok: false, error: 'button_not_found' };

      realClick(target);
      handledFingerprints[fingerprintOf(chosen.parsed)] = Date.now();

      log({
        type: cmd === 'deny' ? 'denied' : 'approved',
        source: msg.source || 'bridge',
        reason: 'manual_command',
        service: chosen.parsed.service,
        owner: chosen.parsed.owner,
        repo: chosen.parsed.repo,
        full: chosen.parsed.full,
        task: chosen.parsed.task,
        filePath: chosen.parsed.filePath,
        promptText: chosen.parsed.promptText
      });

      scheduleTick(800);
      return { ok: true, repo: chosen.parsed.full, task: chosen.parsed.task };
    }

    if (cmd === 'send_message') {
      return sendMessage(msg.text);
    }

    if (cmd === 'get_transcript') {
      return getTranscript(msg.limit);
    }

    if (cmd === 'capture_panel') {
      var ps = findPrompts();
      if (ps.length) {
        return { ok: true, kind: 'prompt', html: ps[0].panel.outerHTML.slice(0, 200000) };
      }
      var b = findReviewBanner();
      if (b) {
        return { ok: true, kind: 'banner', html: b.anchor.outerHTML.slice(0, 200000) };
      }
      return { ok: false, error: 'nothing_to_capture' };
    }

    return { ok: false, error: 'unknown_command:' + cmd };
  }

  /* ------------------------------------------------------------------ *
   * Messaging
   * ------------------------------------------------------------------ */

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'MR_CMD') {
      var out;
      try {
        out = handleCommand(msg);
      } catch (e) {
        out = { ok: false, error: 'exception:' + String(e && e.message) };
      }
      sendResponse(out);
      return true;
    }

    if (msg.type === 'MR_PING') {
      sendResponse({ ok: true, ready: ready, version: MRX.VERSION, at: Date.now() });
      return true;
    }

    if (msg.type === 'MR_SETTINGS_UPDATED') {
      loadSettings();
      sendResponse({ ok: true });
      return true;
    }
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'sync' && area !== 'local') return;
    var touched = false;
    for (var k in changes) {
      if (Object.prototype.hasOwnProperty.call(changes, k) && MRX.SYNC_KEYS.indexOf(k) !== -1) {
        touched = true;
        break;
      }
    }
    if (touched) loadSettings();
  });

  function loadSettings() {
    MRX.loadSettings(function (settings) {
      S = settings;
      ready = true;
      ensureOverlay();
      renderOverlay();
      scheduleTick(200);
    });
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */

  function boot() {
    loadSettings();
    startObserver();

    /* Fallback sweep in case the observer misses something (background tab
       timer throttling, iframes, virtual scrolling). */
    setInterval(function () {
      if (!S.enabled) return;
      dirty = true;
      tick(true);
    }, Math.max(1000, S.pollIntervalMs));

    /* Re-attach the observer if the app replaces document.body wholesale. */
    setInterval(function () {
      if (!observer || !document.body) return;
      try {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'aria-hidden', 'hidden']
        });
      } catch (e) {
        /* ignore */
      }
      if (S.showOverlay && (!overlayHost || !overlayHost.isConnected)) ensureOverlay();
    }, 15000);

    setTimeout(function () {
      dirty = true;
      tick(true);
    }, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  /* Expose a tiny surface for debugging from the page console. */
  window.__museReview = {
    state: getState,
    parse: parsePanelText,
    tick: function () {
      dirty = true;
      tick(true);
    },
    isRepoAllowed: function (repo, owner) {
      return MRX.isRepoAllowed({ repo: repo, owner: owner }, S.whitelist);
    }
  };
})();
