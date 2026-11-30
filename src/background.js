import * as store from './lib/store.js';
import * as cap from './lib/capture.js';
import { snapshot, restoreSession } from './lib/sessions.js';
import * as topics from './lib/topics.js';
import * as archive from './lib/archive.js';
import * as memory from './lib/memory.js';
import * as cloud from './lib/cloud.js';
import * as organize from './lib/organize.js';

let job = null; // { kind, label, done, total, cancelled }

const broadcast = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});
const publicJob = () => job && { kind: job.kind, label: job.label, done: job.done, total: job.total };

function onProgress() {
  const j = publicJob();
  broadcast({ type: 'progress', job: j });
  if (j?.total) {
    chrome.action.setBadgeBackgroundColor({ color: '#2f6fed' });
    chrome.action.setBadgeText({ text: `${Math.floor((j.done * 100) / j.total)}%` });
  }
}

async function flashBadge(text, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2500);
}

const defaultName = () =>
  new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());

async function saveNow({ name = '', captureAll = false, id = null, auto = false } = {}) {
  if (job) throw new Error('Ya hay una operación en curso.');
  job = { kind: 'save', label: captureAll ? 'Capturando pestañas' : 'Guardando', done: 0, total: 0, cancelled: false };
  onProgress();
  try {
    const settings = await store.getSettings();
    if (captureAll) await cap.captureAll({ includeDiscarded: settings.includeDiscarded, job, onProgress });
    job.label = 'Guardando';
    onProgress();

    const snap = await snapshot();
    const tabCount = snap.windows.reduce((n, w) => n + w.tabs.length, 0);
    if (!tabCount) throw new Error('No hay pestañas que guardar.');

    const dev = await store.getDevice();
    const existing = id ? (await store.listSessions()).find((s) => s.id === id) : null;

    // Miniaturas: las capturas vivas de cada pestaña; si se actualiza una
    // sesión existente, se reaprovechan las anteriores con la misma URL.
    const fallback = new Map();
    if (existing) {
      try {
        const [old, oldShots] = await Promise.all([store.loadSession(existing), store.getShots(existing.id)]);
        old.windows.forEach((w, wi) =>
          w.tabs.forEach((t, ti) => {
            const img = oldShots[`${wi}:${ti}`];
            if (img) fallback.set(t.url, img);
          }),
        );
      } catch {}
    }
    const live = await cap.getLiveMap(snap.windows.flatMap((w) => w.tabs.map((t) => t.tabId)));
    const shots = {};
    snap.windows.forEach((w, wi) =>
      w.tabs.forEach((t, ti) => {
        const l = live[t.tabId];
        const img = l && l.url === t.url ? l.img : fallback.get(t.url);
        if (img) shots[`${wi}:${ti}`] = img;
        delete t.tabId;
      }),
    );

    const sid = id || store.newId();
    const meta = await store.saveSession({
      id: sid,
      name: name || existing?.name || defaultName(),
      created: existing?.created || Date.now(),
      device: dev.deviceName,
      deviceId: dev.deviceId,
      auto,
      thumbs: Object.keys(shots).length,
      windows: snap.windows,
    });
    await store.setShots(sid, shots);
    cloudSoon();
    return meta;
  } finally {
    job = null;
    chrome.action.setBadgeText({ text: '' });
    broadcast({ type: 'progress', job: null });
  }
}

async function restore({ id, windowIndex = null, themed = false, topicId = null }) {
  const meta = (await store.listSessions()).find((s) => s.id === id);
  if (!meta) throw new Error('Sesión no encontrada.');
  const [session, settings, dev] = await Promise.all([store.loadSession(meta), store.getSettings(), store.getDevice()]);
  if (themed) {
    const state = await topics.getTopicsState();
    const win = topics.themedWindow(session.windows, topics.compile(state), state.topics, topicId);
    if (!win.tabs.length) throw new Error('No hay pestañas en esa temática.');
    const windows = organize.splitWindow(win, await organize.maxPerWindow());
    return restoreSession({ windows }, { lazy: settings.lazyRestore || windows.length > 1 });
  }
  return restoreSession(session, {
    windowIndex,
    lazy: settings.lazyRestore,
    useBounds: meta.deviceId === dev.deviceId,
  });
}

// ---------- agrupar pestañas abiertas por temática ----------

const MIN_GROUP = 2; // una temática con una sola pestaña no se agrupa

/** ¿Es un grupo creado por Tab Saver? «3D» o «3D 2/7». */
const topicOfGroup = (names, title) => {
  if (names.has(title)) return title;
  const m = /^(.*) \d+\/\d+$/.exec(title || '');
  return m && names.has(m[1]) ? m[1] : null;
};

async function groupOpenTabs() {
  if (!chrome.tabGroups) throw new Error('Este navegador no admite grupos de pestañas.');
  const state = await topics.getTopicsState();
  const classify = topics.compile(state);
  const names = new Set(state.topics.map((t) => t.name));
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  let grouped = 0;
  let groups = 0;

  for (const w of wins) {
    const existing = await chrome.tabGroups.query({ windowId: w.id });
    const ourGroups = existing.filter((g) => topicOfGroup(names, g.title));
    const ours = new Map(ourGroups.filter((g) => names.has(g.title)).map((g) => [g.title, g.id]));
    const ourIds = new Set(ourGroups.map((g) => g.id));
    // Solo se tocan pestañas sueltas o que ya estaban en un grupo de temática;
    // los grupos que hayas hecho tú a mano se respetan.
    const candidates = w.tabs.filter((t) => !t.pinned && (t.groupId === -1 || ourIds.has(t.groupId)));
    const buckets = topics.bucketize(candidates, classify, state.topics);
    const toUngroup = [];

    for (const b of buckets) {
      const ids = b.items.map((t) => t.id);
      if (b.topic.id === topics.UNCLASSIFIED.id || ids.length < MIN_GROUP) {
        toUngroup.push(...b.items.filter((t) => t.groupId !== -1).map((t) => t.id));
        continue;
      }
      const gid = ours.get(b.topic.name);
      const res = gid != null
        ? await chrome.tabs.group({ tabIds: ids, groupId: gid })
        : await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: w.id } });
      await chrome.tabGroups.update(res, { title: b.topic.name, color: b.topic.color });
      await chrome.tabGroups.move(res, { index: -1 }); // en el orden de las temáticas, al final
      grouped += ids.length;
      groups++;
    }
    if (toUngroup.length) await chrome.tabs.ungroup(toUngroup).catch(() => {});
  }
  return { grouped, groups };
}

async function ungroupTopics() {
  const names = new Set((await topics.getTopics()).map((t) => t.name));
  const gs = (await chrome.tabGroups.query({})).filter((g) => topicOfGroup(names, g.title));
  let n = 0;
  for (const g of gs) {
    const tabs = await chrome.tabs.query({ groupId: g.id });
    if (tabs.length) await chrome.tabs.ungroup(tabs.map((t) => t.id)).catch(() => {});
    n += tabs.length;
  }
  return { ungrouped: n };
}

// ---------- archivo ----------

async function archiveWindow(windowId, name) {
  const tabs = await chrome.tabs.query({ windowId });
  const r = await archive.archiveTabs(tabs, { asWindow: true, name });
  if (!r.count) throw new Error('No hay pestañas archivables en esta ventana.');
  return r;
}

async function archiveStale() {
  const s = await store.getSettings();
  const days = s.archiveAfterDays || s.staleDays || 3;
  const tabs = await memory.staleTabs(days);
  if (!tabs.length) return { count: 0, skipped: 0 };
  return archive.archiveTabs(tabs, { reason: 'viejas' });
}

/** Abre una carpeta del archivo como ventana (agrupada por temáticas, sin cargar todo). */
async function openArchiveFolder(info) {
  if (!info) throw new Error('No encuentro esa carpeta del archivo (¿se ha borrado o movido?).');
  if (!info.links.length) throw new Error('Esa carpeta está vacía.');
  const state = await topics.getTopicsState();
  const win = topics.themedWindow([{ tabs: info.links.map((l) => ({ url: l.url, title: l.title })) }],
    topics.compile(state), state.topics);
  const r = await restoreSession({ windows: organize.splitWindow(win, await organize.maxPerWindow()) }, { lazy: true });
  const { removeOnReopen } = await store.getSettings();
  if (removeOnReopen) {
    if (info.isWindow) await archive.removeFolder(info.folder.id);
    else for (const l of info.links) await archive.removeBookmark(l.id);
    await archive.dropRecent(info.links.map((l) => l.url));
  }
  return r;
}

async function reopenUrls(urls) {
  for (const url of urls) await chrome.tabs.create({ url, active: urls.length === 1 });
  const { removeOnReopen } = await store.getSettings();
  if (removeOnReopen) await archive.removeUrls(urls);
  await archive.dropRecent(urls);
  return { opened: urls.length };
}

async function closeTabs(tabs) {
  const ids = tabs.map((t) => t.id);
  if (ids.length) await chrome.tabs.remove(ids).catch(() => {});
  return { closed: ids.length };
}

async function popupStats() {
  const s = await store.getSettings();
  const days = s.archiveAfterDays || s.staleDays || 3;
  const [tabs, stale, dups, other, locked, recent, { lastArchive }] = await Promise.all([
    chrome.tabs.query({ windowType: 'normal' }),
    memory.staleTabs(days),
    memory.duplicateTabs(),
    s.warnOtherDevices ? memory.tabsAlsoOnOtherDevices() : [],
    memory.getLocked(),
    archive.getRecent(),
    chrome.storage.local.get('lastArchive'),
  ]);
  const [cur] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return {
    tabs: tabs.length,
    discarded: tabs.filter((t) => t.discarded).length,
    stale: stale.length,
    staleDays: days,
    dups: dups.length,
    other: other.length,
    otherDevices: [...new Set(other.flatMap((o) => o.devices.map((d) => d.device)))],
    currentLocked: !!cur && locked.has(cur.url),
    currentUrl: cur?.url || '',
    currentWindowId: cur?.windowId,
    recent: recent.slice(0, 8),
    lastArchive: lastArchive ? { ts: lastArchive.ts, count: lastArchive.tabs.length, reason: lastArchive.reason } : null,
    settings: { suspendAfterMinutes: s.suspendAfterMinutes, archiveAfterDays: s.archiveAfterDays },
  };
}

// ---------- mantenimiento periódico ----------

async function housekeeping() {
  if (job) return;
  const s = await store.getSettings();
  if (s.archiveAfterDays > 0) {
    const tabs = await memory.staleTabs(s.archiveAfterDays);
    if (tabs.length) {
      const r = await archive.archiveTabs(tabs, { reason: 'automático' });
      if (r.count) flashBadge(`-${r.count}`, '#2f6fed');
    }
  }
  if (s.suspendAfterMinutes > 0) await memory.suspendIdle(s.suspendAfterMinutes);
}

// ---------- menú contextual ----------

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    const contexts = ['page', 'action'];
    chrome.contextMenus.create({ id: 'ts-archive-tab', title: 'Archivar esta pestaña', contexts });
    chrome.contextMenus.create({ id: 'ts-archive-window', title: 'Archivar esta ventana', contexts });
    chrome.contextMenus.create({ id: 'ts-lock', title: 'No archivar nunca esta página (activar/desactivar)', contexts });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (!tab) return;
    if (info.menuItemId === 'ts-archive-tab') {
      const r = await archive.archiveTabs([tab], { reason: 'manual' });
      flashBadge(r.count ? '✓' : '!', r.count ? '#1f9d55' : '#d23c3c');
    } else if (info.menuItemId === 'ts-archive-window') {
      await archiveWindow(tab.windowId);
      flashBadge('✓', '#1f9d55');
    } else if (info.menuItemId === 'ts-lock') {
      const on = await memory.toggleLock(tab.url);
      flashBadge(on ? '🔒' : '🔓', '#5f6368');
    }
  } catch (e) {
    console.warn('[tab-saver]', e);
    flashBadge('!', '#d23c3c');
  }
});

// ---------- Google Drive ----------

let cloudTimer;
/** Sincroniza con Drive al poco de un cambio (si está conectado). */
function cloudSoon(delay = 4000) {
  clearTimeout(cloudTimer);
  cloudTimer = setTimeout(() => cloud.sync().catch((e) => console.warn('[tab-saver] Drive', e?.message)), delay);
}

// ---------- autoguardado y alarmas ----------

async function setupAlarm() {
  const { autosaveMinutes } = await store.getSettings();
  await chrome.alarms.clear('autosave');
  if (autosaveMinutes > 0) {
    await chrome.alarms.create('autosave', { periodInMinutes: autosaveMinutes, delayInMinutes: autosaveMinutes });
  }
  if (!(await chrome.alarms.get('housekeeping'))) {
    await chrome.alarms.create('housekeeping', { periodInMinutes: 5, delayInMinutes: 1 });
  }
  if (!(await chrome.alarms.get('cloudsync'))) {
    await chrome.alarms.create('cloudsync', { periodInMinutes: 15, delayInMinutes: 2 });
  }
}

async function autoSave() {
  const dev = await store.getDevice();
  await saveNow({ id: `auto-${dev.deviceId}`, name: `Autoguardado · ${dev.deviceName}`, auto: true });
}

// ---------- eventos ----------

chrome.runtime.onInstalled.addListener(() => { cap.clearLive(); setupAlarm(); setupMenus(); });
chrome.runtime.onStartup.addListener(() => { cap.clearLive(); setupAlarm(); });

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'autosave' && !job) autoSave().catch((e) => console.warn('[tab-saver] autoguardado', e));
  if (a.name === 'housekeeping') housekeeping().catch((e) => console.warn('[tab-saver] mantenimiento', e));
  if (a.name === 'cloudsync') cloud.sync().catch((e) => console.warn('[tab-saver] Drive', e?.message));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) setupAlarm();
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => cap.scheduleAuto(tabId, windowId));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' && tab.active) cap.scheduleAuto(tabId, tab.windowId);
});
chrome.tabs.onRemoved.addListener((tabId) => cap.dropLive(tabId));
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const [tab] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
  if (tab) cap.scheduleAuto(tab.id, windowId);
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'group-topics') {
    groupOpenTabs().then(() => flashBadge('✓', '#1f9d55'), () => flashBadge('!', '#d23c3c'));
    return;
  }
  if (command !== 'save-session') return;
  try {
    const meta = await saveNow();
    flashBadge(meta.where === 'sync' ? '✓' : 'L', '#1f9d55');
  } catch (e) {
    console.warn(e);
    flashBadge('!', '#d23c3c');
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  const handlers = {
    save: () => saveNow(msg),
    restore: () => restore(msg),
    groupTopics: () => groupOpenTabs(),
    ungroupTopics: () => ungroupTopics(),
    stats: () => popupStats(),
    archiveWindow: () => archiveWindow(msg.windowId, msg.name),
    archiveStale: () => archiveStale(),
    undoArchive: () => archive.undoLastArchive(),
    suspendNow: () => memory.suspendIdle(0).then((n) => ({ suspended: n })),
    closeDuplicates: () => memory.duplicateTabs().then(closeTabs),
    closeOnOther: () => memory.tabsAlsoOnOtherDevices().then((l) => closeTabs(l.map((x) => x.tab))),
    toggleLock: () => memory.toggleLock(msg.url).then((on) => ({ locked: on })),
    reopen: () => reopenUrls(msg.urls),
    openSpecial: () => archive.folderForSpecial(msg.url).then(openArchiveFolder),
    openFolder: () => archive.folderById(msg.folderId).then(openArchiveFolder),
    openTopics: () => organize.openTopics().then((l) => l.map((e) => ({
      id: e.topic.id, name: e.topic.name, color: e.topic.color, count: e.tabs.length, windows: e.windows,
    }))),
    organizeTopic: () => organize.organizeTopic(msg.topicId),
    organizeAll: () => organize.organizeAll(),
    archiveTopic: () => organize.archiveTopic(msg.topicId),
    cloudStatus: () => cloud.status(),
    cloudConnect: () => cloud.connect(),
    cloudDisconnect: () => cloud.disconnect(),
    cloudSync: () => cloud.sync(),
    cloudSoon: () => { cloudSoon(1500); return true; },
    cloudThumbs: () => cloud.setThumbsEnabled(msg.on),
    cloudBackups: () => cloud.listBackups(),
    cloudRestore: () => cloud.restoreBackup(msg.id).then((r) => { cloudSoon(1000); return r; }),
    cancel: () => { if (job) job.cancelled = true; return true; },
    job: () => publicJob(),
  };
  const fn = handlers[msg?.type];
  if (!fn) return;
  Promise.resolve()
    .then(fn)
    .then(
      (result) => sendResponse({ ok: true, result }),
      (e) => sendResponse({ ok: false, error: e?.message || String(e) }),
    );
  return true;
});
