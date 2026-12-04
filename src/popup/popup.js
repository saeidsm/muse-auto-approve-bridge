/* Muse Review — popup controller */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const el = {
    enabled: $('enabled'),
    statusDot: $('statusDot'),
    statusText: $('statusText'),
    modePill: $('modePill'),
    pendingBlock: $('pendingBlock'),
    pendingCount: $('pendingCount'),
    pendingList: $('pendingList'),
    chips: $('chips'),
    addForm: $('addForm'),
    addInput: $('addInput'),
    feed: $('feed'),
    openOptions: $('openOptions'),
    exportBtn: $('exportBtn'),
    openMuse: $('openMuse'),
    whitelistHint: $('whitelistHint'),
    bridgeDot: $('bridgeDot'),
    bridgeText: $('bridgeText'),
    bridgeToggle: $('bridgeToggle'),
    bridgeHint: $('bridgeHint')
  };

  let settings = MR.mergeSettings(null);
  let state = null;
  let log = [];

  /* ---------------- messaging ---------------- */

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          void chrome.runtime.lastError;
          resolve(res || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function forward(cmd, params) {
    return send({ type: 'MR_FORWARD_CMD', cmd, params: params || {}, source: 'popup' });
  }

  /* ---------------- render ---------------- */

  function setStatus(kind, text) {
    el.statusDot.className = 'dot ' + (kind || '');
    el.statusText.textContent = text;
  }

  function renderStatus() {
    el.enabled.checked = !!settings.enabled;

    el.modePill.hidden = !settings.dryRun;
    el.modePill.textContent = 'dry run';

    if (!settings.enabled) {
      setStatus('off', 'Paused');
      return;
    }
    if (!state || !state.ok) {
      setStatus('warn', 'Open muse.ai to start watching');
      return;
    }
    if (settings.dryRun) {
      setStatus('warn', 'Dry run — detecting, not clicking');
      return;
    }
    const pending = (state.prompts || []).length;
    if (pending) {
      setStatus('warn', `${pending} request${pending > 1 ? 's' : ''} waiting for review`);
      return;
    }
    setStatus('on', 'Watching muse.ai');
  }

  function renderPending() {
    const prompts = (state && state.prompts) || [];
    el.pendingBlock.hidden = prompts.length === 0;
    el.pendingCount.textContent = prompts.length ? `(${prompts.length})` : '';
    el.pendingList.textContent = '';

    prompts.forEach((p) => {
      const li = document.createElement('li');

      const repo = document.createElement('div');
      repo.className = 'repo';

      const name = document.createElement('span');
      name.textContent = p.full || p.repo || '(unparsed)';
      repo.appendChild(name);

      const tag = document.createElement('span');
      tag.className = 'tag ' + (p.whitelisted ? 'ok' : 'no');
      tag.textContent = p.whitelisted ? 'allowed' : 'skipped';
      repo.appendChild(tag);

      const task = document.createElement('div');
      task.className = 'task';
      task.textContent = p.task || p.action || '—';

      li.appendChild(repo);
      li.appendChild(task);
      el.pendingList.appendChild(li);
    });
  }

  function renderChips() {
    const entries = MR.normalizeWhitelist(settings.whitelist);
    el.chips.textContent = '';

    if (!entries.length) {
      const empty = document.createElement('span');
      empty.className = 'chip empty';
      empty.textContent = 'No repositories allowed yet';
      el.chips.appendChild(empty);
      el.whitelistHint.textContent =
        'Auto-approve stays off until you add a repository. Nothing is clicked meanwhile.';
      return;
    }

    el.whitelistHint.textContent =
      'An entry without “/” matches that repo name under any owner. Wildcards like shahrzad-* work too.';

    entries.forEach((entry) => {
      const chip = document.createElement('span');
      chip.className = 'chip';

      const label = document.createElement('span');
      label.textContent = entry;
      chip.appendChild(label);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.title = 'Remove';
      remove.textContent = '×';
      remove.addEventListener('click', () => removeEntry(entry));
      chip.appendChild(remove);

      el.chips.appendChild(chip);
    });
  }

  function formatTime(ts) {
    try {
      return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return '';
    }
  }

  function describe(entry) {
    switch (entry.type) {
      case 'approved':
        return ['Approved ', entry.full || entry.repo || '—'];
      case 'denied':
        return ['Denied ', entry.full || entry.repo || '—'];
      case 'review_clicked':
        return ['Clicked Review', ''];
      case 'skipped':
        return ['Skipped: ', entry.reason || '—'];
      case 'dry_run':
        return ['Would act: ', entry.reason || '—'];
      case 'error':
        return ['Error: ', entry.reason || '—'];
      case 'message_sent':
        return ['Message sent', ''];
      case 'paused':
        return ['Paused', ''];
      case 'resumed':
        return ['Resumed', ''];
      default:
        return [entry.type || 'event', ''];
    }
  }

  function renderFeed() {
    el.feed.textContent = '';

    const items = log.slice(-8).reverse();
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Nothing yet.';
      el.feed.appendChild(li);
      return;
    }

    items.forEach((entry) => {
      const li = document.createElement('li');

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = formatTime(entry.ts);

      const what = document.createElement('span');
      what.className = 'what';

      const parts = describe(entry);
      const strong = document.createElement('b');
      strong.textContent = parts[0];
      what.appendChild(strong);
      if (parts[1]) what.appendChild(document.createTextNode(parts[1]));

      li.appendChild(time);
      li.appendChild(what);
      li.title = MR.formatLogLine(entry);
      el.feed.appendChild(li);
    });
  }

  function renderAll() {
    renderStatus();
    renderPending();
    renderChips();
    renderFeed();
  }

  /* ---------------- actions ---------------- */

  async function saveWhitelist(entries) {
    settings.whitelist = entries.join('\n');
    await send({ type: 'MR_SET_SETTINGS', patch: { whitelist: settings.whitelist } });
    renderChips();
    refresh();
  }

  function removeEntry(entry) {
    const entries = MR.normalizeWhitelist(settings.whitelist).filter((e) => e !== entry);
    saveWhitelist(entries);
  }

  el.addForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = el.addInput.value.trim();
    if (!raw) return;

    const entries = MR.normalizeWhitelist(settings.whitelist);
    const added = MR.normalizeWhitelist(raw);

    added.forEach((entry) => {
      if (!entries.includes(entry)) entries.push(entry);
    });

    el.addInput.value = '';
    saveWhitelist(entries);
  });

  el.enabled.addEventListener('change', async () => {
    settings.enabled = el.enabled.checked;
    await send({ type: 'MR_SET_SETTINGS', patch: { enabled: settings.enabled } });
    renderStatus();
    setTimeout(refresh, 250);
  });

  el.openOptions.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  el.openMuse.addEventListener('click', async () => {
    const res = await send({ type: 'MR_FORWARD_CMD', cmd: 'get_state' });
    if (res && res.ok) {
      chrome.tabs.query({ url: ['https://muse.ai/*', 'https://*.muse.ai/*'] }, (tabs) => {
        if (tabs && tabs.length) chrome.tabs.update(tabs[0].id, { active: true });
        else chrome.tabs.create({ url: 'https://muse.ai/' });
      });
    } else {
      chrome.tabs.create({ url: 'https://muse.ai/' });
    }
    window.close();
  });

  el.exportBtn.addEventListener('click', async () => {
    const res = await send({ type: 'MR_GET_LOG', limit: 100000 });
    const entries = (res && res.entries) || [];
    if (!entries.length) {
      el.exportBtn.textContent = 'Log is empty';
      setTimeout(() => (el.exportBtn.textContent = 'Export log'), 1400);
      return;
    }

    const header = [
      '# Muse Review audit log',
      '# exported: ' + new Date().toISOString(),
      '# entries: ' + entries.length,
      '# columns: timestamp \t event \t service \t repository \t source \t extra...',
      ''
    ].join('\n');

    const body = entries.map(MR.formatLogLine).join('\n');
    const blob = new Blob([header + body + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const a = document.createElement('a');
    a.href = url;
    a.download = `muse-review-log-${stamp}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  });

  /* ---------------- bridge ---------------- */

  let bridgeRunning = false;

  function renderBridge(kind, text) {
    el.bridgeDot.className = 'dot ' + (kind || '');
    el.bridgeText.textContent = text;
  }

  async function refreshBridge() {
    const res = await send({ type: 'MR_NATIVE_STATUS' });

    if (!res || !res.ok) {
      bridgeRunning = false;
      renderBridge('err', 'Helper not installed');
      el.bridgeToggle.textContent = 'Setup';
      el.bridgeToggle.classList.remove('stop');
      el.bridgeHint.textContent =
        'Run native/setup.bat once, then reload the extension.';
      return;
    }

    const data = res.data || {};
    bridgeRunning = !!data.running;

    if (bridgeRunning) {
      renderBridge('on', `Bridge running · ${data.host}:${data.port}`);
      el.bridgeToggle.textContent = 'Stop';
      el.bridgeToggle.classList.add('stop');
      el.bridgeHint.textContent = 'Claude Desktop and other agents can reach this tab.';
    } else {
      renderBridge('off', 'Bridge stopped');
      el.bridgeToggle.textContent = 'Start';
      el.bridgeToggle.classList.remove('stop');
      el.bridgeHint.textContent = 'Lets Claude Desktop and other agents hand work to this tab.';
    }
  }

  el.bridgeToggle.addEventListener('click', async () => {
    el.bridgeToggle.disabled = true;

    if (!bridgeRunning && el.bridgeToggle.textContent === 'Setup') {
      chrome.runtime.openOptionsPage();
      window.close();
      return;
    }

    if (bridgeRunning) {
      renderBridge('busy', 'Stopping…');
      const res = await send({ type: 'MR_NATIVE_STOP' });
      if (!res || !res.ok) renderBridge('err', 'Stop failed');
    } else {
      renderBridge('busy', 'Starting…');
      const res = await send({ type: 'MR_NATIVE_START' });
      if (!res || !res.ok || !res.data || res.data.ok === false) {
        renderBridge('err', 'Start failed');
      }
    }

    el.bridgeToggle.disabled = false;
    await refreshBridge();
  });

  /* ---------------- data ---------------- */

  async function refresh() {
    const [stateRes, logRes] = await Promise.all([
      forward('get_state'),
      send({ type: 'MR_GET_LOG', limit: 40 })
    ]);

    state = stateRes && stateRes.ok ? stateRes : null;
    log = (logRes && logRes.entries) || [];
    renderAll();
  }

  async function boot() {
    const res = await send({ type: 'MR_GET_SETTINGS' });
    if (res && res.settings) settings = MR.mergeSettings(res.settings);

    renderAll();
    await refresh();
    await refreshBridge();

    /* Keep the popup live while it is open. */
    setInterval(refresh, 2500);
    setInterval(refreshBridge, 5000);
  }

  boot();
})();
