// Sincronización con el Google Drive del propio usuario (carpeta oculta de la app).
//
//   session-<id>.json.gz   una por sesión          appProperties: kind=session, sid, updated
//   thumb-<hash>.jpg       miniatura por URL       appProperties: kind=thumb, h
//   backup-<día>.json.gz   copia diaria (7 días)   appProperties: kind=backup, day
//
// Sesiones: sincronización bidireccional con «estado base» (cloud.known = IDs
// que ya estaban sincronizados la última vez). Así se distingue «la he borrado
// aquí» (→ borrar en Drive) de «es nueva en otro equipo» (→ descargar).
// Conflictos: gana la versión con fecha de modificación más reciente.

import * as drive from './gdrive.js';
import * as store from './store.js';
import { getTopicsState, saveTopics } from './topics.js';
import { readArchive } from './archive.js';

const THUMBS_PER_RUN = 120;
const THUMB_GC_PER_RUN = 200;
const BACKUPS_KEPT = 7;
const Q = (kind) => `appProperties has { key='kind' and value='${kind}' }`;

export async function getCloud() {
  const { cloud } = await chrome.storage.local.get('cloud');
  return { connected: false, known: [], lastSync: 0, lastBackup: '', lastError: '', thumbs: true, ...(cloud || {}) };
}

async function setCloud(patch) {
  const c = await getCloud();
  await chrome.storage.local.set({ cloud: { ...c, ...patch } });
}

export async function status() {
  return { configured: await drive.isConfigured(), ...(await getCloud()) };
}

export async function connect() {
  await drive.ping(true);
  await setCloud({ connected: true, lastError: '' });
  return sync();
}

export async function disconnect() {
  await drive.revoke();
  await setCloud({ connected: false, known: [], lastError: '' });
  const all = typeof chrome.storage.local.getKeys === 'function'
    ? await chrome.storage.local.getKeys()
    : Object.keys(await chrome.storage.local.get(null));
  await chrome.storage.local.remove(['cloudThumbIndex', ...all.filter((k) => k.startsWith('ct:'))]);
}

export async function setThumbsEnabled(on) {
  await setCloud({ thumbs: !!on });
}

// ---------- sincronización ----------

let running = null;

/** Lanza (o se une a) una sincronización completa. */
export function sync() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  const c = await getCloud();
  if (!c.connected) return { skipped: true };
  try {
    const sessions = await syncSessions(c);
    const thumbs = c.thumbs ? await syncThumbs() : { uploaded: 0, removed: 0 };
    const backup = await maybeBackup(c);
    await setCloud({ lastSync: Date.now(), lastError: '' });
    return { ...sessions, thumbsUploaded: thumbs.uploaded, thumbsRemoved: thumbs.removed, backup };
  } catch (e) {
    await setCloud({ lastError: e.message });
    throw e;
  }
}

function sessionPayload(data) {
  return JSON.stringify({
    v: 1,
    id: data.id,
    name: data.name,
    created: data.created,
    updated: data.updated,
    device: data.device,
    deviceId: data.deviceId,
    auto: !!data.auto,
    thumbs: data.thumbs || 0,
    windows: store.pack(data.windows),
  });
}

async function uploadSession(meta, fileId = null) {
  const data = await store.loadSession(meta);
  return drive.upload({
    id: fileId,
    name: `session-${meta.id}.json.gz`,
    mimeType: 'application/gzip',
    body: await drive.gzip(sessionPayload({ ...data, updated: meta.updated || meta.created })),
    appProperties: { kind: 'session', sid: meta.id, updated: String(meta.updated || meta.created) },
  });
}

function restoreFromPayload(j) {
  return store.saveSession({
    id: j.id,
    name: j.name,
    created: j.created,
    updated: j.updated,
    device: j.device,
    deviceId: j.deviceId,
    auto: j.auto,
    thumbs: j.thumbs,
    windows: store.unpack(j.windows || []),
  }, { preferSync: false, keepUpdated: true });
}

async function downloadSession(file) {
  const j = JSON.parse(await drive.gunzip(await drive.download(file.id)));
  return restoreFromPayload(j);
}

async function syncSessions(c) {
  // Remotas (si hubiera duplicadas de la misma sesión, se queda la más nueva)
  const remote = new Map();
  for (const f of await drive.list(Q('session'))) {
    const sid = f.appProperties?.sid;
    if (!sid) continue;
    const prev = remote.get(sid);
    if (prev && Number(prev.appProperties.updated) >= Number(f.appProperties.updated)) {
      await drive.remove(f.id);
      continue;
    }
    if (prev) await drive.remove(prev.id);
    remote.set(sid, f);
  }

  const local = new Map((await store.listSessions()).map((s) => [s.id, s]));
  const known = new Set(c.known);
  const r = { uploaded: 0, downloaded: 0, deletedHere: 0, deletedThere: 0 };

  for (const [sid, l] of local) {
    const f = remote.get(sid);
    if (!f) {
      if (known.has(sid)) { await store.deleteSession(l); r.deletedHere++; } // se borró en otro equipo
      else { await uploadSession(l); r.uploaded++; }                           // nueva aquí
      continue;
    }
    const ru = Number(f.appProperties.updated || 0);
    const lu = l.updated || l.created;
    if (lu > ru) { await uploadSession(l, f.id); r.uploaded++; }
    else if (ru > lu) { await downloadSession(f); r.downloaded++; }
  }
  for (const [sid, f] of remote) {
    if (local.has(sid)) continue;
    if (known.has(sid)) { await drive.remove(f.id); r.deletedThere++; } // se borró aquí
    else { await downloadSession(f); r.downloaded++; }                   // nueva en otro equipo
  }

  const ids = (await store.listSessions()).map((s) => s.id);
  await setCloud({ known: ids });
  return r;
}

// ---------- miniaturas ----------

/** URLs con miniatura local: las de las sesiones y las del archivo. */
async function localThumbs() {
  const out = new Map(); // url → dataURL
  for (const meta of await store.listSessions()) {
    const shots = await store.getShots(meta.id);
    if (!Object.keys(shots).length) continue;
    let data;
    try { data = await store.loadSession(meta); } catch { continue; }
    data.windows.forEach((w, wi) => w.tabs.forEach((t, ti) => {
      const img = shots[`${wi}:${ti}`];
      if (img && !out.has(t.url)) out.set(t.url, img);
    }));
  }
  const all = typeof chrome.storage.local.getKeys === 'function'
    ? await chrome.storage.local.getKeys()
    : Object.keys(await chrome.storage.local.get(null));
  const at = all.filter((k) => k.startsWith('at:'));
  if (at.length) {
    const items = await chrome.storage.local.get(at);
    for (const k of at) if (!out.has(k.slice(3))) out.set(k.slice(3), items[k]);
  }
  return out;
}

/** Todas las URLs que pueden necesitar miniatura (sesiones + archivo). */
async function referencedUrls() {
  const urls = new Set();
  for (const meta of await store.listSessions()) {
    try { (await store.loadSession(meta)).windows.forEach((w) => w.tabs.forEach((t) => urls.add(t.url))); } catch {}
  }
  try {
    const a = await readArchive();
    for (const l of [...a.windows.flatMap((w) => w.links), ...a.topics.flatMap((t) => t.links), ...a.loose]) urls.add(l.url);
  } catch {}
  return urls;
}

async function pool(items, n, fn) {
  const q = items.slice();
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
}

async function syncThumbs() {
  const index = {};
  for (const f of await drive.list(Q('thumb'))) if (f.appProperties?.h) index[f.appProperties.h] = f.id;

  // Subir las que faltan (por tandas, para no eternizar cada sincronización)
  const mine = await localThumbs();
  const pending = [];
  for (const [url, img] of mine) {
    const h = await drive.hashUrl(url);
    if (!index[h]) pending.push({ h, img });
  }
  let uploaded = 0;
  await pool(pending.slice(0, THUMBS_PER_RUN), 3, async ({ h, img }) => {
    try {
      const f = await drive.upload({
        name: `thumb-${h}.jpg`, mimeType: 'image/jpeg', body: await drive.dataUrlToBlob(img), appProperties: { kind: 'thumb', h },
      });
      index[h] = f.id;
      uploaded++;
    } catch (e) {
      if (e instanceof drive.AuthError) throw e;
    }
  });

  // Borrar las que ya no usa nada (ni sesiones ni archivo, que están sincronizados)
  const refs = new Set();
  for (const u of await referencedUrls()) refs.add(await drive.hashUrl(u));
  const orphans = Object.keys(index).filter((h) => !refs.has(h)).slice(0, THUMB_GC_PER_RUN);
  await pool(orphans, 3, async (h) => { await drive.remove(index[h]); delete index[h]; });

  await chrome.storage.local.set({ cloudThumbIndex: { map: index, ts: Date.now() } });
  return { uploaded, removed: orphans.length };
}

const inflight = new Map();

/** Miniatura de Drive para una URL (con caché local), o null. Se usa desde el gestor. */
export async function getThumb(url) {
  const c = await getCloud();
  if (!c.connected || !c.thumbs) return null;
  const h = await drive.hashUrl(url);
  const k = `ct:${h}`;
  const cached = (await chrome.storage.local.get(k))[k];
  if (cached) return cached;
  const { cloudThumbIndex } = await chrome.storage.local.get('cloudThumbIndex');
  const id = cloudThumbIndex?.map?.[h];
  if (!id) return null;
  if (!inflight.has(h)) {
    inflight.set(h, (async () => {
      const img = await drive.blobToDataUrl(await drive.download(id));
      await chrome.storage.local.set({ [k]: img });
      return img;
    })().finally(() => inflight.delete(h)));
  }
  return inflight.get(h);
}

// ---------- copias de seguridad ----------

const today = () => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short' }).format(new Date()); // AAAA-MM-DD

async function maybeBackup(c) {
  const day = today();
  if (c.lastBackup === day) return null;
  const sessions = [];
  for (const meta of await store.listSessions()) {
    try { sessions.push(JSON.parse(sessionPayload({ ...(await store.loadSession(meta)), updated: meta.updated }))); } catch {}
  }
  const t = await getTopicsState();
  const dev = await store.getDevice();
  const body = JSON.stringify({ v: 1, day, device: dev.deviceName, sessions, topics: t.topics, ignore: t.ignore });
  const existing = (await drive.list(Q('backup'))).sort((a, b) => (b.appProperties.day || '').localeCompare(a.appProperties.day || ''));
  const same = existing.find((f) => f.appProperties.day === day);
  await drive.upload({
    id: same?.id || null,
    name: `backup-${day}.json.gz`, mimeType: 'application/gzip', body: await drive.gzip(body),
    appProperties: { kind: 'backup', day },
  });
  const keep = new Set([day, ...existing.map((f) => f.appProperties.day)].slice(0, BACKUPS_KEPT));
  for (const f of existing) if (!keep.has(f.appProperties.day)) await drive.remove(f.id);
  await setCloud({ lastBackup: day });
  return day;
}

export async function listBackups() {
  return (await drive.list(Q('backup')))
    .map((f) => ({ id: f.id, day: f.appProperties.day, size: Number(f.size || 0) }))
    .sort((a, b) => b.day.localeCompare(a.day));
}

/** Restaura una copia: sesiones (sustituye las del mismo ID) y temáticas. */
export async function restoreBackup(id) {
  const j = JSON.parse(await drive.gunzip(await drive.download(id)));
  let n = 0;
  for (const s of j.sessions || []) {
    await restoreFromPayload({ ...s, updated: Date.now() }); // más nuevas → se subirán en la próxima sincronización
    n++;
  }
  if (Array.isArray(j.topics) && j.topics.length) await saveTopics(j.topics, j.ignore || []);
  return { sessions: n, topics: (j.topics || []).length, day: j.day };
}
