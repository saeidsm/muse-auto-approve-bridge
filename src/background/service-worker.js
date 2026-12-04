/*
 * Muse Review — MV3 service worker.
 *
 *   - owns the audit log in chrome.storage.local
 *   - keeps the toolbar badge in sync
 *   - talks to the optional local bridge on 127.0.0.1 (long-poll for jobs,
 *     post back results and current page state)
 *
 * The worker sleeps between events, so the bridge is polled from a
 * chrome.alarms alarm rather than setInterval.
 */

importScripts('/src/common/config.js');

const ALARM_BRIDGE = 'mr-bridge-poll';
const ALARM_HOUSEKEEPING = 'mr-housekeeping';

let settings = MR.mergeSettings(null);
let settingsReady = MR.loadSettings((s) => {
  settings = s;
  void refreshBadge();
});

/* -------------------------------------------------------------------- *
 * Storage helpers
 * -------------------------------------------------------------------- */

function storageGet(keys) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(keys, (items) => resolve(items || {}));
    } catch (e) {
      resolve({});
    }
  });
}

function storageSet(obj) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set(obj, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (e) {
      resolve();
    }
  });
}

async function getLog() {
  const items = await storageGet(['log']);
  return Array.isArray(items.log) ? items.log : [];
}

async function appendLog(entry) {
  const limit = settings.logLimit || 5000;
  const log = await getLog();
  log.push(entry);

  /* Trim from the front; keep it cheap by trimming in chunks. */
  let trimmed = log;
  if (log.length > limit + 500) trimmed = log.slice(-limit);

  await storageSet({ log: trimmed });
  await refreshBadge();
  return entry;
}

async function clearLog() {
  await storageSet({ log: [] });
  await refreshBadge();
}

/* -------------------------------------------------------------------- *
 * Badge
 * -------------------------------------------------------------------- */

async function refreshBadge() {
  try {
    const items = await storageGet(['log', 'todayCount', 'todayKey']);
    const todayKey = new Date().toISOString().slice(0, 10);

    let count = 0;
    if (items.todayKey === todayKey) {
      count = Number(items.todayCount) || 0;
    } else {
      /* Roll over: recount from the log for the new day. */
      const log = Array.isArray(items.log) ? items.log : [];
      count = log.filter(
        (e) => e.type === 'approved' && String(e.iso || '').slice(0, 10) === todayKey
      ).length;
      await storageSet({ todayKey, todayCount: count });
    }

    const text = count > 0 ? (count > 999 ? '999+' : String(count)) : '';
    await chrome.action.setBadgeText({ text });

    if (!settings.enabled) {
      await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
    } else if (settings.dryRun) {
      await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
    } else {
      await chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
    }

    await chrome.action.setTitle({
      title:
        'Muse Review — ' +
        (!settings.enabled ? 'paused' : settings.dryRun ? 'dry run' : 'active') +
        (count ? ` · ${count} approved today` : '')
    });
  } catch (e) {
    /* badge failures are cosmetic */
  }
}

/* -------------------------------------------------------------------- *
 * Tabs
 * -------------------------------------------------------------------- */

const MUSE_URL_PATTERNS = ['https://muse.ai/*', 'https://*.muse.ai/*'];

async function findMuseTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: MUSE_URL_PATTERNS });
    return tabs.filter((t) => t.id != null);
  } catch (e) {
    return [];
  }
}

async function sendToMuseTab(message) {
  const tabs = await findMuseTabs();
  if (!tabs.length) return { ok: false, error: 'no_muse_tab_open' };

  /* Prefer the active tab, then the most recently accessed one. */
  tabs.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });

  for (const tab of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, message);
      if (res) return { ...res, tabId: tab.id };
    } catch (e) {
      /* content script not injected in this tab; try the next */
    }
  }
  return { ok: false, error: 'content_script_unreachable' };
}

/* -------------------------------------------------------------------- *
 * Bridge client
 * -------------------------------------------------------------------- */

function bridgeHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (settings.bridgeToken) headers['Authorization'] = `Bearer ${settings.bridgeToken}`;
  return headers;
}

async function bridgeFetch(path, options = {}) {
  if (!settings.bridgeEnabled || !settings.bridgeUrl) {
    return { ok: false, error: 'bridge_disabled' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(settings.bridgeUrl + path, {
      method: options.method || 'GET',
      headers: bridgeHeaders(),
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      cache: 'no-store'
    });

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = { raw: text };
    }

    if (!res.ok) {
      return { ok: false, error: `http_${res.status}`, data };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: String(e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || e) };
  } finally {
    clearTimeout(timeout);
  }
}

/* Commands the bridge is allowed to ask for. Anything else is refused so a
   compromised bridge cannot drive the page arbitrarily. */
const ALLOWED_BRIDGE_COMMANDS = new Set([
  'get_state',
  'open_review',
  'approve',
  'deny',
  'approve_next',
  'send_message',
  'get_transcript',
  'set_enabled'
]);

async function runBridgeJob(job) {
  const cmd = job && job.cmd;
  const params = (job && job.params) || {};

  if (!ALLOWED_BRIDGE_COMMANDS.has(cmd)) {
    return { ok: false, error: 'command_not_allowed:' + cmd };
  }

  if (cmd === 'set_enabled') {
    settings.enabled = !!params.value;
    MR.saveSettings({ enabled: settings.enabled });
    await sendToMuseTab({ type: 'MR_SETTINGS_UPDATED' });
    return { ok: true, enabled: settings.enabled };
  }

  const res = await sendToMuseTab({ type: 'MR_CMD', cmd, ...params, source: 'bridge' });

  if (res && res.ok && (cmd === 'approve' || cmd === 'approve_next' || cmd === 'deny')) {
    await appendLog({
      id: MR.uid(),
      ts: Date.now(),
      iso: new Date().toISOString(),
      type: cmd === 'deny' ? 'denied' : 'approved',
      source: 'bridge',
      reason: 'bridge_job',
      repo: params.repo || res.repo,
      full: res.repo,
      task: res.task,
      url: (await findMuseTabs())[0]?.url
    });
  }

  return res || { ok: false, error: 'no_response' };
}

async function pollBridge() {
  if (!settings.bridgeEnabled) return;

  const inbox = await bridgeFetch('/inbox?limit=5', { method: 'POST', body: {} });
  if (!inbox.ok) {
    await storageSet({
      bridgeStatus: { ok: false, error: inbox.error, at: Date.now() }
    });
    return;
  }

  const jobs = (inbox.data && inbox.data.jobs) || [];
  const results = [];

  for (const job of jobs) {
    let result;
    try {
      result = await runBridgeJob(job);
    } catch (e) {
      result = { ok: false, error: String((e && e.message) || e) };
    }
    results.push({ id: job.id, ...result });
  }

  if (results.length) {
    await bridgeFetch('/results', { method: 'POST', body: { results } });
  }

  /* Push the current page state so agents can read it back. */
  const state = await sendToMuseTab({ type: 'MR_CMD', cmd: 'get_state', source: 'bridge' });
  await bridgeFetch('/state', {
    method: 'POST',
    body: {
      ok: !!(state && state.ok),
      state: state || null,
      tabs: (await findMuseTabs()).length,
      at: Date.now()
    }
  });

  await storageSet({
    bridgeStatus: {
      ok: true,
      at: Date.now(),
      jobs: results.length,
      tabs: (await findMuseTabs()).length
    }
  });
}

/* -------------------------------------------------------------------- *
 * Alarms
 * -------------------------------------------------------------------- */

async function ensureAlarms() {
  try {
    await chrome.alarms.clear(ALARM_BRIDGE);
    if (settings.bridgeEnabled) {
      /* MV3 allows 30s periods from Chrome 120; fall back to 1 minute. */
      const minutes = Math.max(0.5, (settings.bridgePollSeconds || 30) / 60);
      try {
        await chrome.alarms.create(ALARM_BRIDGE, { periodInMinutes: minutes });
      } catch (e) {
        await chrome.alarms.create(ALARM_BRIDGE, { periodInMinutes: 1 });
      }
    }
  } catch (e) {
    /* ignore */
  }

  try {
    await chrome.alarms.create(ALARM_HOUSEKEEPING, { periodInMinutes: 60 });
  } catch (e) {
    /* ignore */
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_BRIDGE) {
    pollBridge().catch(() => {});
  } else if (alarm.name === ALARM_HOUSEKEEPING) {
    refreshBadge().catch(() => {});
  }
});

/* -------------------------------------------------------------------- *
 * Native Messaging — lets the settings page start the bridge
 * -------------------------------------------------------------------- */

const NATIVE_HOST = 'com.museai.review';

/*
 * Talk to the native host that ships in native/muse_host.py.
 *
 * Chrome starts the host process on connect and kills it on disconnect, so
 * each call is a short-lived round trip. The host spawns the actual HTTP
 * server detached, which is what lets the bridge outlive this worker.
 */
function nativeCall(cmd, args = {}, timeoutMs = 25000) {
  return new Promise((resolve) => {
    let port;
    try {
      port = chrome.runtime.connectNative(NATIVE_HOST);
    } catch (e) {
      resolve({ ok: false, error: 'native_host_unavailable', detail: String((e && e.message) || e) });
      return;
    }

    let settled = false;
    const requestId = Math.floor(Math.random() * 1e9);

    const timer = setTimeout(() => finish({ ok: false, error: 'native_timeout' }), timeoutMs);

    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        port.disconnect();
      } catch (e) {
        /* already gone */
      }
      resolve(result);
    }

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.id !== undefined && msg.id !== requestId) return;
      finish(msg);
    });

    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError;
      finish({
        ok: false,
        error: err ? 'native_host_error: ' + err.message : 'native_host_closed',
        hint:
          'Run native/setup.bat (Windows) or native/install_native.py once, then reload the extension.'
      });
    });

    try {
      port.postMessage({ id: requestId, cmd, args });
    } catch (e) {
      finish({ ok: false, error: 'native_post_failed', detail: String((e && e.message) || e) });
    }
  });
}

async function bridgeStart() {
  const port = Number(settings.bridgeUrl ? new URL(settings.bridgeUrl).port : 0) || 8787;
  const res = await nativeCall('start', { port });

  if (!res || !res.ok || !res.data || res.data.ok === false) {
    return res;
  }

  const data = res.data;
  const patch = {
    bridgeEnabled: true,
    bridgeUrl: `http://${data.host || '127.0.0.1'}:${data.port}`,
    bridgeToken: data.token || settings.bridgeToken
  };
  MR.saveSettings(patch, async () => {
    settings = MR.mergeSettings({ ...settings, ...patch });
    await ensureAlarms();
    await refreshBadge();
  });

  return { ok: true, data };
}

async function bridgeStop() {
  return nativeCall('stop', {});
}

async function bridgeStatus() {
  const port = Number(settings.bridgeUrl ? new URL(settings.bridgeUrl).port : 0) || 8787;
  const res = await nativeCall('status', { port }, 12000);

  if (res && res.ok && res.data && res.data.token && !settings.bridgeToken) {
    MR.saveSettings({ bridgeToken: res.data.token });
    settings.bridgeToken = res.data.token;
  }
  return res;
}

/* -------------------------------------------------------------------- *
 * Messages from content script / popup / options
 * -------------------------------------------------------------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'MR_LOG': {
      appendLog(msg.entry)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    case 'MR_OPEN_OPTIONS': {
      chrome.runtime.openOptionsPage();
      sendResponse({ ok: true });
      return true;
    }

    case 'MR_GET_SETTINGS': {
      sendResponse({ ok: true, settings });
      return true;
    }

    case 'MR_SET_SETTINGS': {
      const patch = msg.patch || {};
      MR.saveSettings(patch, async () => {
        settings = MR.mergeSettings({ ...settings, ...patch });
        await ensureAlarms();
        await refreshBadge();
        await sendToMuseTab({ type: 'MR_SETTINGS_UPDATED' });
        sendResponse({ ok: true, settings });
      });
      return true;
    }

    case 'MR_GET_LOG': {
      getLog()
        .then((log) => {
          const limit = MR.clampInt(msg.limit, 1, 100000, 500);
          sendResponse({ ok: true, total: log.length, entries: log.slice(-limit) });
        })
        .catch(() => sendResponse({ ok: false, entries: [] }));
      return true;
    }

    case 'MR_CLEAR_LOG': {
      clearLog()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    case 'MR_FORWARD_CMD': {
      sendToMuseTab({ type: 'MR_CMD', cmd: msg.cmd, ...(msg.params || {}), source: msg.source || 'popup' })
        .then(sendResponse)
        .catch((e) => sendResponse({ ok: false, error: String(e && e.message) }));
      return true;
    }

    case 'MR_BRIDGE_TEST': {
      pollBridge()
        .then(() => storageGet(['bridgeStatus']))
        .then((items) => sendResponse({ ok: true, status: items.bridgeStatus || null }))
        .catch((e) => sendResponse({ ok: false, error: String(e && e.message) }));
      return true;
    }

    case 'MR_POLL_BRIDGE_NOW': {
      pollBridge()
        .then(() => storageGet(['bridgeStatus']))
        .then((items) => sendResponse({ ok: true, status: items.bridgeStatus || null }))
        .catch((e) => sendResponse({ ok: false, error: String(e && e.message) }));
      return true;
    }

    case 'MR_NATIVE_START': {
      bridgeStart()
        .then((res) => sendResponse(res || { ok: false, error: 'no_response' }))
        .catch((e) => sendResponse({ ok: false, error: String(e && e.message) }));
      return true;
    }

    case 'MR_NATIVE_STOP': {
      bridgeStop()
        .then((res) => sendResponse(res || { ok: false, error: 'no_response' }))
        .catch((e) => sendResponse({ ok: false, error: String(e && e.message) }));
      return true;
    }

    case 'MR_NATIVE_STATUS': {
      bridgeStatus()
        .then((res) => sendResponse(res || { ok: false, error: 'no_response' }))
        .catch((e) => sendResponse({ ok: false, error: String(e && e.message) }));
      return true;
    }

    default:
      return;
  }
});

/* -------------------------------------------------------------------- *
 * Lifecycle
 * -------------------------------------------------------------------- */

chrome.runtime.onInstalled.addListener(async (details) => {
  const items = await storageGet(['installedAt']);
  if (!items.installedAt) await storageSet({ installedAt: Date.now() });

  await ensureAlarms();
  await refreshBadge();

  if (details.reason === 'install') {
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html?welcome=1') });
    } catch (e) {
      /* ignore */
    }
  }
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarms().catch(() => {});
  refreshBadge().catch(() => {});
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-enabled') return;
  settings.enabled = !settings.enabled;
  MR.saveSettings({ enabled: settings.enabled });
  await sendToMuseTab({ type: 'MR_SETTINGS_UPDATED' });
  await refreshBadge();
});

/* Keep local settings authoritative when sync pushes a change from another
   device. */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  let touched = false;
  for (const key of Object.keys(changes)) {
    if (MR.SYNC_KEYS.includes(key)) {
      touched = true;
      break;
    }
  }
  if (!touched) return;

  MR.loadSettings((s) => {
    const wasBridge = settings.bridgeEnabled;
    settings = s;
    refreshBadge().catch(() => {});
    if (wasBridge !== settings.bridgeEnabled) ensureAlarms().catch(() => {});
  });
});

/* Boot */
ensureAlarms().catch(() => {});
refreshBadge().catch(() => {});
