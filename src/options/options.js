/* Muse Review — options page controller */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let settings = MR.mergeSettings(null);
  let logEntries = [];
  let liveTimer = null;

  /* ------------------------------------------------------------------ *
   * Messaging
   * ------------------------------------------------------------------ */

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

  async function save(patch, noteEl, message) {
    await send({ type: 'MR_SET_SETTINGS', patch });
    settings = MR.mergeSettings({ ...settings, ...patch });

    if (noteEl) {
      noteEl.classList.remove('err');
      noteEl.textContent = message || 'Saved';
      clearTimeout(noteEl.__t);
      noteEl.__t = setTimeout(() => (noteEl.textContent = ''), 2200);
    }
    return true;
  }

  function fail(noteEl, message) {
    if (!noteEl) return;
    noteEl.classList.add('err');
    noteEl.textContent = message;
    clearTimeout(noteEl.__t);
    noteEl.__t = setTimeout(() => (noteEl.textContent = ''), 4000);
  }

  /* ------------------------------------------------------------------ *
   * Tabs
   * ------------------------------------------------------------------ */

  const tabs = Array.from(document.querySelectorAll('.tab'));
  const panels = Array.from(document.querySelectorAll('.panel'));

  function showTab(name) {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    panels.forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
    try {
      history.replaceState(null, '', '#' + name);
    } catch (e) {
      /* ignore */
    }
    if (name === 'log') refreshLog();
    if (name === 'general') refreshLive();
    if (name === 'bridge') refreshBridgeStatus(true);
  }

  tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

  /* ------------------------------------------------------------------ *
   * Field plumbing
   * ------------------------------------------------------------------ */

  const BOOLEANS = ['enabled', 'autoReview', 'autoApprove', 'dryRun', 'showOverlay', 'debug', 'bridgeEnabled'];

  function fillForm() {
    BOOLEANS.forEach((key) => {
      const el = $(key);
      if (el) el.checked = !!settings[key];
    });

    $('enabledLabel').textContent = settings.enabled ? 'Enabled' : 'Paused';

    $('maxApprovalsPerMinute').value = settings.maxApprovalsPerMinute;
    $('fingerprintCooldownSec').value = Math.round(settings.fingerprintCooldownMs / 1000);
    $('reviewClickCooldownSec').value = Math.round(settings.reviewClickCooldownMs / 1000);
    $('allowOnlyService').value = settings.allowOnlyService;

    $('whitelist').value = MR.normalizeWhitelist(settings.whitelist).join('\n');
    renderWhitelistPreview();

    $('reviewBannerRegex').value = settings.reviewBannerRegex;
    $('reviewButtonText').value = settings.reviewButtonText;
    $('allowButtonText').value = settings.allowButtonText;
    $('denyButtonText').value = settings.denyButtonText;
    $('promptRegex').value = settings.promptRegex;

    $('pollIntervalMs').value = settings.pollIntervalMs;
    $('mutationDebounceMs').value = settings.mutationDebounceMs;
    $('logLimit').value = settings.logLimit;

    $('bridgeEnabled').checked = settings.bridgeEnabled;
    $('bridgeUrl').value = settings.bridgeUrl;
    $('bridgeToken').value = settings.bridgeToken;
    $('bridgePollSeconds').value = settings.bridgePollSeconds;

    $('version').textContent = MR.VERSION;
    $('footVersion').textContent = MR.VERSION;
  }

  /* Toggles save immediately — a settings page that needs a Save button for a
     switch is a small cruelty. */
  BOOLEANS.forEach((key) => {
    const el = $(key);
    if (!el) return;
    el.addEventListener('change', async () => {
      const patch = { [key]: el.checked };
      if (key === 'enabled') $('enabledLabel').textContent = el.checked ? 'Enabled' : 'Paused';
      await save(patch);
      if (key === 'bridgeEnabled') $('bridgeNote').textContent = 'Saved';
    });
  });

  /* ------------------------------------------------------------------ *
   * Safety limits
   * ------------------------------------------------------------------ */

  document.querySelectorAll('[data-panel="general"] input[type="number"]').forEach((input) => {
    input.addEventListener('change', async () => {
      const patch = {
        maxApprovalsPerMinute: MR.clampInt($('maxApprovalsPerMinute').value, 1, 120, 12),
        fingerprintCooldownMs:
          MR.clampInt($('fingerprintCooldownSec').value, 1, 3600, 15) * 1000,
        reviewClickCooldownMs:
          MR.clampInt($('reviewClickCooldownSec').value, 1, 600, 8) * 1000
      };
      await save(patch);
      fillForm();
    });
  });

  $('allowOnlyService').addEventListener('change', async () => {
    await save({ allowOnlyService: $('allowOnlyService').value.trim() });
  });

  /* ------------------------------------------------------------------ *
   * Allow-list
   * ------------------------------------------------------------------ */

  function renderWhitelistPreview() {
    const entries = MR.normalizeWhitelist($('whitelist').value);
    const box = $('whitelistPreview');
    box.textContent = '';
    if (!entries.length) {
      const span = document.createElement('span');
      span.className = 'chip dim';
      span.textContent = 'empty — auto-approve is off';
      box.appendChild(span);
      return;
    }
    entries.forEach((e) => {
      const span = document.createElement('span');
      span.className = 'chip';
      span.textContent = e;
      box.appendChild(span);
    });
  }

  $('whitelist').addEventListener('input', renderWhitelistPreview);

  $('saveWhitelist').addEventListener('click', async () => {
    const entries = MR.normalizeWhitelist($('whitelist').value);
    $('whitelist').value = entries.join('\n');
    await save({ whitelist: entries.join('\n') }, $('whitelistNote'), `Saved ${entries.length} entries`);
    renderWhitelistPreview();
  });

  /* ------------------------------------------------------------------ *
   * Parser playground
   * ------------------------------------------------------------------ */

  const EXAMPLE = [
    'Allow Muse to perform this action on your GitHub account for Agent Bus Mailbox Watch?',
    'Your assistant wants to create or update a file in a GitHub repository.',
    'This is for the scheduled task "Agent Bus Mailbox Watch".',
    'Action\tCreate or update a GitHub file',
    'Account\tsaeidsm',
    'Branch or ref\tmain',
    'Repository owner\tsaeidsm',
    'Repository\tRaw-sam-memory',
    'File path\tagent-bus/2026/12/04/20261204-083500-abcdef.json'
  ].join('\n');

  $('fillSample').addEventListener('click', () => {
    $('sample').value = EXAMPLE;
    runSample();
  });

  function row(label, value, mono) {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td');
    td1.textContent = label;
    const td2 = document.createElement('td');
    if (value === null || value === undefined || value === '') {
      td2.textContent = '—';
      td2.style.color = '#4d5563';
    } else if (mono) {
      const c = document.createElement('code');
      c.textContent = String(value);
      td2.appendChild(c);
    } else {
      td2.textContent = String(value);
    }
    tr.appendChild(td1);
    tr.appendChild(td2);
    return tr;
  }

  function runSample() {
    const box = $('sampleResult');
    box.textContent = '';

    const text = $('sample').value;
    if (!text.trim()) {
      const v = document.createElement('div');
      v.className = 'verdict neutral';
      v.textContent = 'Paste some text to parse.';
      box.appendChild(v);
      return;
    }

    const parsed = MR.parsePanelText(text, $('promptRegex').value || settings.promptRegex);
    const allowed = MR.isRepoAllowed(parsed, $('whitelist').value);
    const serviceOk =
      !$('allowOnlyService').value ||
      String(parsed.service || '') === String($('allowOnlyService').value).toLowerCase();

    const verdict = document.createElement('div');
    if (!parsed.ok) {
      verdict.className = 'verdict no';
      verdict.textContent = '✕ Could not read a permission prompt from this text';
    } else if (!serviceOk) {
      verdict.className = 'verdict no';
      verdict.textContent = `✕ Service “${parsed.service}” is filtered out — nothing would be clicked`;
    } else if (allowed) {
      verdict.className = 'verdict yes';
      verdict.textContent = `✓ Would click Allow on ${parsed.full}`;
    } else {
      verdict.className = 'verdict neutral';
      verdict.textContent = `— ${parsed.full} is not on the allow-list; left for you`;
    }
    box.appendChild(verdict);

    const table = document.createElement('table');
    table.appendChild(row('Parsed', parsed.ok ? 'yes' : 'no'));
    table.appendChild(row('Service', parsed.service, true));
    table.appendChild(row('Task', parsed.task));
    table.appendChild(row('Owner', parsed.owner, true));
    table.appendChild(row('Repository', parsed.repo, true));
    table.appendChild(row('owner/repo', parsed.full, true));
    table.appendChild(row('File path', parsed.filePath, true));
    table.appendChild(row('Action', parsed.action));
    table.appendChild(row('Whitelisted', allowed ? 'yes' : 'no'));
    table.appendChild(row('Matched prompt', parsed.promptText));
    box.appendChild(table);
  }

  $('runSample').addEventListener('click', runSample);
  $('sample').addEventListener('input', runSample);

  /* ------------------------------------------------------------------ *
   * Log
   * ------------------------------------------------------------------ */

  async function refreshLog() {
    const res = await send({ type: 'MR_GET_LOG', limit: 5000 });
    logEntries = (res && res.entries) || [];
    renderLog();
  }

  function renderLog() {
    const view = $('logView');
    const q = $('logSearch').value.trim().toLowerCase();
    const filter = $('logFilter').value;

    let items = logEntries;
    if (filter !== 'all') items = items.filter((e) => e.type === filter);
    if (q) {
      items = items.filter((e) =>
        [e.full, e.repo, e.task, e.reason, e.detail, e.service, e.filePath]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }

    $('logMeta').textContent = `${items.length} shown · ${logEntries.length} stored`;

    view.textContent = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'log-empty';
      empty.textContent = logEntries.length
        ? 'No entries match this filter.'
        : 'Nothing logged yet. Once a review card appears on muse.ai it will show up here.';
      view.appendChild(empty);
      return;
    }

    items
      .slice()
      .reverse()
      .slice(0, 800)
      .forEach((entry) => {
        const rowEl = document.createElement('div');
        rowEl.className = 'log-row';

        const when = document.createElement('span');
        when.className = 'when';
        when.textContent = String(entry.iso || '').replace('T', ' ').slice(0, 19);

        const kind = document.createElement('span');
        kind.className = 'kind ' + (entry.type || '');
        kind.textContent = entry.type || '?';

        const body = document.createElement('span');
        body.className = 'body';
        body.textContent = MR.formatLogLine(entry).split('\t').slice(2).join(' · ');

        rowEl.title = MR.formatLogLine(entry);
        rowEl.appendChild(when);
        rowEl.appendChild(kind);
        rowEl.appendChild(body);
        view.appendChild(rowEl);
      });
  }

  $('logSearch').addEventListener('input', renderLog);
  $('logFilter').addEventListener('change', renderLog);
  $('refreshLog').addEventListener('click', refreshLog);

  function download(filename, mime, text) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function stamp() {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  }

  $('exportTxt').addEventListener('click', async () => {
    await refreshLog();
    if (!logEntries.length) return fail($('logMeta'), 'Log is empty');

    const header = [
      '# Muse Review — audit log',
      '# exported: ' + new Date().toISOString(),
      '# entries: ' + logEntries.length,
      '# columns: timestamp <TAB> event <TAB> service <TAB> repository <TAB> source <TAB> extra...',
      ''
    ].join('\n');

    download(
      `muse-review-log-${stamp()}.txt`,
      'text/plain;charset=utf-8',
      header + logEntries.map(MR.formatLogLine).join('\n') + '\n'
    );
  });

  $('exportJson').addEventListener('click', async () => {
    await refreshLog();
    if (!logEntries.length) return fail($('logMeta'), 'Log is empty');

    download(
      `muse-review-log-${stamp()}.json`,
      'application/json',
      JSON.stringify(
        { app: 'Muse Review', version: MR.VERSION, exported: new Date().toISOString(), entries: logEntries },
        null,
        2
      )
    );
  });

  $('clearLog').addEventListener('click', async () => {
    if (!confirm('Delete every stored log entry? This cannot be undone.')) return;
    await send({ type: 'MR_CLEAR_LOG' });
    await refreshLog();
  });

  /* ------------------------------------------------------------------ *
   * Bridge
   * ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ *
   * Bridge — start / stop from this page
   * ------------------------------------------------------------------ */

  const REPO_URL = 'https://github.com/saeidsm/muse-auto-approve-bridge';

  function setBridgeUI(kind, title, sub) {
    $('bridgeDot').className = 'dot ' + (kind || '');
    $('bridgeStateText').textContent = title;
    $('bridgeStateSub').textContent = sub || '';
  }

  function showBridgeHelp(html) {
    const box = $('bridgeHelp');
    if (!html) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.textContent = '';
    const p = document.createElement('div');
    p.innerHTML = html;
    box.appendChild(p);
  }

  async function refreshBridgeStatus(quiet) {
    if (!quiet) setBridgeUI('busy', 'Checking…', '');

    const res = await send({ type: 'MR_NATIVE_STATUS' });
    const data = (res && res.data) || null;

    if (!res || !res.ok) {
      const err = String((res && res.error) || 'unknown');
      setBridgeUI('err', 'Native helper not reachable', err);
      showBridgeHelp(
        'The bridge is started by a small helper that has to be registered with Chrome once. ' +
          'Close this page and run <code>native/setup.bat</code> (Windows) or ' +
          '<code>python native/install_native.py</code>, then reload the extension. ' +
          `Full instructions: <a href="${REPO_URL}" target="_blank" rel="noopener">the repository</a>.`
      );
      $('bridgeStart').disabled = true;
      $('bridgeStop').disabled = true;
      return;
    }

    showBridgeHelp('');
    $('bridgeStart').disabled = false;
    $('bridgeStop').disabled = false;

    if (data && data.running) {
      const version = (data.health && data.health.version) || '?';
      setBridgeUI(
        'on',
        'Running',
        `${data.host}:${data.port} · pid ${data.pid || '?'} · v${version}`
      );
      $('bridgeStart').disabled = true;
    } else {
      setBridgeUI('off', 'Stopped', 'The bridge is not running.');
      $('bridgeStop').disabled = true;
    }

    if (data && data.token && !$('bridgeToken').value) {
      $('bridgeToken').value = data.token;
    }
  }

  $('bridgeRefresh').addEventListener('click', () => refreshBridgeStatus(false));

  $('bridgeStart').addEventListener('click', async () => {
    $('bridgeStart').disabled = true;
    $('bridgeStop').disabled = true;
    setBridgeUI('busy', 'Starting…', 'launching the local server');

    const res = await send({ type: 'MR_NATIVE_START' });
    const data = (res && res.data) || null;

    if (res && res.ok && data && data.ok) {
      if (data.token) $('bridgeToken').value = data.token;
      if (data.port) $('bridgeUrl').value = `http://${data.host || '127.0.0.1'}:${data.port}`;
      await save({ bridgeEnabled: true }, $('bridgeNote'), 'Bridge started');
      fillForm();
      await refreshBridgeStatus(true);
      $('bridgeStart').disabled = true;
      $('bridgeStop').disabled = false;
    } else {
      const err =
        (res && res.error) ||
        (data && data.error) ||
        (data && data.log_tail ? String(data.log_tail).split('\n').slice(-3).join(' ') : 'unknown');
      setBridgeUI('err', 'Failed to start', String(err).slice(0, 160));
      showBridgeHelp(
        'The helper ran but the server did not come up. Check that Python 3.9+ is installed, ' +
          `then look at the log file it prints. Details: <a href="${REPO_URL}" target="_blank" rel="noopener">the repository</a>.`
      );
      $('bridgeStart').disabled = false;
      $('bridgeStop').disabled = false;
    }
  });

  $('bridgeStop').addEventListener('click', async () => {
    $('bridgeStart').disabled = true;
    $('bridgeStop').disabled = true;
    setBridgeUI('busy', 'Stopping…', '');

    const res = await send({ type: 'MR_NATIVE_STOP' });
    if (res && res.ok) {
      setBridgeUI('off', 'Stopped', 'The bridge is no longer running.');
      $('bridgeStart').disabled = false;
      $('bridgeStop').disabled = true;
    } else {
      setBridgeUI('err', 'Stop failed', String((res && res.error) || 'unknown').slice(0, 160));
      $('bridgeStart').disabled = false;
      $('bridgeStop').disabled = false;
    }
  });

  $('saveBridge').addEventListener('click', async () => {
    const patch = {
      bridgeEnabled: $('bridgeEnabled').checked,
      bridgeUrl: $('bridgeUrl').value.trim().replace(/\/+$/, '') || MR.DEFAULTS.bridgeUrl,
      bridgeToken: $('bridgeToken').value.trim(),
      bridgePollSeconds: MR.clampInt($('bridgePollSeconds').value, 30, 3600, 30)
    };
    await save(patch, $('bridgeNote'), 'Saved');
    fillForm();
  });

  $('testBridge').addEventListener('click', async () => {
    $('bridgeNote').classList.remove('err');
    $('bridgeNote').textContent = 'Testing…';
    const res = await send({ type: 'MR_BRIDGE_TEST' });
    const status = res && res.status;
    if (status && status.ok) {
      $('bridgeNote').textContent = `Connected · ${new Date(status.at).toLocaleTimeString()}`;
    } else {
      fail($('bridgeNote'), `Not reachable (${(status && status.error) || 'unknown'})`);
    }
  });

  /* ------------------------------------------------------------------ *
   * Advanced
   * ------------------------------------------------------------------ */

  $('saveAdvanced').addEventListener('click', async () => {
    const patch = {
      reviewBannerRegex: $('reviewBannerRegex').value,
      reviewButtonText: $('reviewButtonText').value,
      allowButtonText: $('allowButtonText').value,
      denyButtonText: $('denyButtonText').value,
      promptRegex: $('promptRegex').value
    };

    /* Validate both regexes before saving — a broken pattern would silently
       disable detection on the page. */
    for (const key of ['reviewBannerRegex', 'promptRegex']) {
      try {
        new RegExp(patch[key]);
      } catch (e) {
        return fail($('advancedNote'), `Invalid regular expression in ${key}`);
      }
    }

    await save(patch, $('advancedNote'), 'Saved');
    runSample();
  });

  $('resetAdvanced').addEventListener('click', async () => {
    const patch = {
      reviewBannerRegex: MR.DEFAULTS.reviewBannerRegex,
      reviewButtonText: MR.DEFAULTS.reviewButtonText,
      allowButtonText: MR.DEFAULTS.allowButtonText,
      denyButtonText: MR.DEFAULTS.denyButtonText,
      promptRegex: MR.DEFAULTS.promptRegex
    };
    await save(patch, $('advancedNote'), 'Restored defaults');
    fillForm();
    runSample();
  });

  $('saveTiming').addEventListener('click', async () => {
    const patch = {
      pollIntervalMs: MR.clampInt($('pollIntervalMs').value, 1000, 600000, 3000),
      mutationDebounceMs: MR.clampInt($('mutationDebounceMs').value, 100, 10000, 500),
      logLimit: MR.clampInt($('logLimit').value, 100, 100000, 5000)
    };
    await save(patch, $('timingNote'), 'Saved');
    fillForm();
  });

  $('capturePanel').addEventListener('click', async () => {
    const note = $('captureNote');
    note.classList.remove('err');
    note.textContent = 'Capturing…';

    const res = await send({ type: 'MR_FORWARD_CMD', cmd: 'capture_panel' });
    if (!res || !res.ok) {
      return fail(note, `Nothing to capture (${(res && res.error) || 'no muse.ai tab'})`);
    }

    try {
      await navigator.clipboard.writeText(res.html);
      note.textContent = `Copied ${res.kind} markup (${res.html.length} chars) to clipboard`;
    } catch (e) {
      note.textContent = 'Captured, but clipboard write was blocked. See the console.';
      console.log(res.html);
    }
  });

  /* ------------------------------------------------------------------ *
   * Live status
   * ------------------------------------------------------------------ */

  async function refreshLive() {
    const box = $('liveStatus');
    const res = await send({ type: 'MR_FORWARD_CMD', cmd: 'get_state' });

    if (!res || !res.ok) {
      box.textContent = 'No muse.ai tab is open, or the content script has not loaded yet.';
      return;
    }

    box.textContent = '';

    const head = document.createElement('div');
    head.innerHTML = '';
    const strong = document.createElement('b');
    strong.textContent = res.enabled ? (res.dryRun ? 'Dry run' : 'Active') : 'Paused';
    head.appendChild(strong);
    head.appendChild(
      document.createTextNode(
        ` · ${res.bannerVisible ? 'review banner visible' : 'no banner'} · ${
          (res.prompts || []).length
        } card(s) on screen`
      )
    );
    box.appendChild(head);

    const prompts = res.prompts || [];
    if (prompts.length) {
      const ul = document.createElement('ul');
      prompts.forEach((p) => {
        const li = document.createElement('li');
        li.textContent = `${p.full || p.repo || '(unparsed)'} — ${
          p.whitelisted ? 'allowed' : 'not on allow-list'
        }${p.task ? ' · ' + p.task : ''}`;
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */

  async function boot() {
    const res = await send({ type: 'MR_GET_SETTINGS' });
    if (res && res.settings) settings = MR.mergeSettings(res.settings);

    fillForm();
    $('sample').value = EXAMPLE;
    runSample();

    const hash = (location.hash || '').replace('#', '');
    if (['general', 'allowlist', 'log', 'bridge', 'advanced'].includes(hash)) showTab(hash);
    else showTab('general');

    if (new URLSearchParams(location.search).get('welcome')) showTab('general');

    liveTimer = setInterval(() => {
      if (document.querySelector('[data-panel="general"]').classList.contains('active')) {
        refreshLive();
      }
    }, 3000);
    refreshLive();
  }

  boot();
})();
