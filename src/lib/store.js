// Almacenamiento de sesiones.
//
// Metadatos + datos van a chrome.storage.sync (se sincronizan con la cuenta de
// Chrome). Como sync tiene límites duros (100 KB en total, 8 KB por clave,
// 512 claves), los datos se comprimen (deflate) y se trocean en claves de ~7 KB.
// Si una sesión no cabe, se guarda en chrome.storage.local y se marca "local".
//
// Claves:
//   m:<id>        metadatos de la sesión
//   d:<id>:<n>    trozo n del payload comprimido (base64)
//   shots:<id>    (solo local) miniaturas { "<ventana>:<pestaña>": dataURL }
//   live:<tabId>  (solo local) última captura de una pestaña abierta
//   settings, device  (solo local) ajustes de este equipo

export const SYNC_QUOTA = chrome.storage.sync.QUOTA_BYTES ?? 102400;
export const SYNC_MAX_ITEMS = chrome.storage.sync.MAX_ITEMS ?? 512;
const CHUNK = 7000;          // < QUOTA_BYTES_PER_ITEM (8192) contando clave y comillas
const SYNC_SAFETY = 0.95;    // deja margen para ajustes de otros equipos

export const DEFAULT_SETTINGS = {
  autoCapture: true,         // capturar miniatura al ver cada pestaña
  autosaveMinutes: 0,        // 0 = desactivado
  lazyRestore: false,        // descargar de memoria las pestañas restauradas
  includeDiscarded: false,   // "capturar todas" también recarga pestañas suspendidas
  preferSync: true,
  // --- ahorro de memoria y archivo (1.2) ---
  suspendAfterMinutes: 120,  // suspender pestañas sin usar (0 = nunca)
  archiveAfterDays: 0,       // archivar y cerrar pestañas sin usar (0 = nunca, solo aviso)
  staleDays: 3,              // a partir de cuántos días se avisa de pestañas viejas
  excludedDomains: ['mail.google.com', 'calendar.google.com', 'meet.google.com', 'web.whatsapp.com',
    'web.telegram.org', 'music.youtube.com', 'open.spotify.com'],
  removeOnReopen: true,      // al reabrir algo del archivo, sacarlo del archivo
  rootName: 'Tab Saver',     // carpeta de marcadores del archivo
  rootLocation: 'bar',       // 'bar' = barra de marcadores, 'other' = otros marcadores
  ogPreviews: true,          // usar la imagen de vista previa de la web si no hay miniatura
  warnOtherDevices: true,    // marcar pestañas abiertas también en otros equipos
  maxTabsPerWindow: 25,      // al ordenar por temáticas o reabrir, máximo de pestañas por ventana
};

const areaOf = (where) => (where === 'sync' ? chrome.storage.sync : chrome.storage.local);

async function keysOf(area) {
  if (typeof area.getKeys === 'function') return area.getKeys();
  return Object.keys(await area.get(null));
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---------- base64 / compresión ----------

export function bytesToB64(bytes) {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(s);
}

function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function compress(str) {
  const stream = new Blob([str]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return bytesToB64(new Uint8Array(await new Response(stream).arrayBuffer()));
}

async function decompress(b64) {
  const stream = new Blob([b64ToBytes(b64)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

// ---------- formato compacto ----------

export function pack(windows) {
  return windows.map((w) => {
    const o = {
      s: w.state || 'normal',
      t: w.tabs.map((t) => {
        const x = { u: t.url };
        if (t.title && t.title !== t.url) x.n = String(t.title).slice(0, 200);
        if (t.pinned) x.p = 1;
        if (t.active) x.a = 1;
        if (Number.isInteger(t.group) && t.group >= 0) x.g = t.group;
        return x;
      }),
    };
    if (w.focused) o.f = 1;
    if (w.incognito) o.i = 1;
    if (w.bounds) o.b = [w.bounds.left, w.bounds.top, w.bounds.width, w.bounds.height];
    if (w.groups?.length) o.g = w.groups.map((g) => [g.title || '', g.color || 'grey', g.collapsed ? 1 : 0]);
    return o;
  });
}

export function unpack(arr) {
  return arr.map((o) => ({
    state: o.s || 'normal',
    focused: !!o.f,
    incognito: !!o.i,
    bounds: o.b ? { left: o.b[0], top: o.b[1], width: o.b[2], height: o.b[3] } : null,
    groups: (o.g || []).map(([title, color, collapsed]) => ({ title, color, collapsed: !!collapsed })),
    tabs: (o.t || []).map((x) => ({
      url: x.u,
      title: x.n || x.u,
      pinned: !!x.p,
      active: !!x.a,
      group: Number.isInteger(x.g) ? x.g : -1,
    })),
  }));
}

const itemBytes = (k, v) => k.length + JSON.stringify(v).length;

// ---------- sesiones ----------

export async function listSessions() {
  const byId = new Map();
  for (const where of ['local', 'sync']) {           // sync sobrescribe a local si hay duplicado
    const area = areaOf(where);
    const keys = (await keysOf(area)).filter((k) => k.startsWith('m:'));
    if (!keys.length) continue;
    const items = await area.get(keys);
    for (const k of keys) if (items[k]) byId.set(items[k].id, { ...items[k], where });
  }
  return [...byId.values()].sort((a, b) => (b.updated || b.created) - (a.updated || a.created));
}

export async function loadSession(meta) {
  const area = areaOf(meta.where);
  const keys = Array.from({ length: meta.chunks }, (_, i) => `d:${meta.id}:${i}`);
  const items = await area.get(keys);
  const parts = keys.map((k) => items[k]);
  if (parts.some((p) => typeof p !== 'string')) {
    throw new Error('Datos incompletos: puede que la sincronización aún no haya terminado.');
  }
  let windows;
  try {
    windows = unpack(JSON.parse(await decompress(parts.join(''))));
  } catch {
    throw new Error('No se pudo leer la sesión (datos a medio sincronizar o dañados).');
  }
  return { ...meta, windows };
}

async function purge(id, where) {
  const area = areaOf(where);
  const keys = (await keysOf(area)).filter((k) => k === `m:${id}` || k.startsWith(`d:${id}:`));
  if (keys.length) await area.remove(keys);
}

async function removeExtraChunks(id, where, count) {
  const area = areaOf(where);
  const prefix = `d:${id}:`;
  const extra = (await keysOf(area)).filter(
    (k) => k.startsWith(prefix) && Number(k.slice(prefix.length)) >= count,
  );
  if (extra.length) await area.remove(extra);
}

/**
 * Guarda (o sobrescribe) una sesión. Intenta sync; si no cabe, local.
 * session: { id, name, created, device, deviceId, auto, thumbs, windows: [...] }
 * Devuelve los metadatos con `where`.
 */
export async function saveSession(session, { preferSync, keepUpdated = false } = {}) {
  if (preferSync === undefined) {
    // Con Google Drive conectado, las sesiones van por Drive y no gastan la cuota de sync
    const [{ preferSync: pref }, { cloud }] = await Promise.all([getSettings(), chrome.storage.local.get('cloud')]);
    preferSync = pref && !cloud?.connected;
  }
  const { id } = session;
  const payload = await compress(JSON.stringify(pack(session.windows)));
  const parts = [];
  for (let i = 0; i < payload.length; i += CHUNK) parts.push(payload.slice(i, i + CHUNK));
  if (!parts.length) parts.push('');

  const meta = {
    id,
    name: session.name || 'Sesión',
    created: session.created || Date.now(),
    updated: keepUpdated && session.updated ? session.updated : Date.now(),
    device: session.device || '',
    deviceId: session.deviceId || '',
    auto: !!session.auto,
    windows: session.windows.length,
    tabs: session.windows.reduce((n, w) => n + w.tabs.length, 0),
    thumbs: session.thumbs || 0,
    chunks: parts.length,
  };
  const items = { [`m:${id}`]: meta };
  parts.forEach((p, i) => (items[`d:${id}:${i}`] = p));

  let where = 'local';
  const evicted = [];
  if (preferSync) {
    try {
      const need = Object.entries(items).reduce((s, [k, v]) => s + itemBytes(k, v), 0);
      const fits = async () => {
        const syncKeys = await keysOf(chrome.storage.sync);
        const own = syncKeys.filter((k) => k === `m:${id}` || k.startsWith(`d:${id}:`));
        const inUse = await chrome.storage.sync.getBytesInUse(null);
        const ownBytes = own.length ? await chrome.storage.sync.getBytesInUse(own) : 0;
        return syncKeys.length - own.length + Object.keys(items).length <= SYNC_MAX_ITEMS
          && inUse - ownBytes + need <= SYNC_QUOTA * SYNC_SAFETY;
      };
      let ok = await fits();
      // Si no cabe, se hace sitio pasando a local las sesiones sincronizadas
      // más antiguas (primero los autoguardados): la más nueva es la que
      // interesa tener en los otros equipos.
      if (!ok && need <= SYNC_QUOTA * SYNC_SAFETY * 0.9) {
        const olds = (await listSessions())
          .filter((s) => s.where === 'sync' && s.id !== id)
          .sort((a, b) => Number(b.auto) - Number(a.auto) || (a.updated || a.created) - (b.updated || b.created));
        for (const m of olds) {
          await moveToLocal(m);
          evicted.push(m.name);
          if ((ok = await fits())) break;
        }
      }
      if (ok) {
        await chrome.storage.sync.set(items);
        where = 'sync';
      }
    } catch (e) {
      console.warn('[tab-saver] sync falló, se guarda en local:', e);
    }
  }
  if (where === 'local') await chrome.storage.local.set(items);

  await purge(id, where === 'sync' ? 'local' : 'sync');
  await removeExtraChunks(id, where, parts.length);
  return { ...meta, where, evicted };
}

/** Pasa una sesión de sync a local (para liberar cuota). */
async function moveToLocal(meta) {
  const keys = [`m:${meta.id}`, ...Array.from({ length: meta.chunks }, (_, i) => `d:${meta.id}:${i}`)];
  const items = await chrome.storage.sync.get(keys);
  if (Object.keys(items).length !== keys.length) return; // incompleta: se deja como está
  await chrome.storage.local.set(items);
  await chrome.storage.sync.remove(keys);
}

export async function renameSession(meta, name) {
  const area = areaOf(meta.where);
  const k = `m:${meta.id}`;
  const cur = (await area.get(k))[k];
  if (!cur) throw new Error('Sesión no encontrada');
  await area.set({ [k]: { ...cur, name: name.trim() || cur.name, updated: Date.now() } });
}

export async function deleteSession(meta) {
  await purge(meta.id, 'sync');
  await purge(meta.id, 'local');
  await chrome.storage.local.remove(`shots:${meta.id}`);
}

// ---------- miniaturas ----------

export async function getShots(id) {
  const k = `shots:${id}`;
  return (await chrome.storage.local.get(k))[k] || {};
}

export async function setShots(id, shots) {
  const k = `shots:${id}`;
  if (Object.keys(shots).length) await chrome.storage.local.set({ [k]: shots });
  else await chrome.storage.local.remove(k);
}

export async function clearThumbnails() {
  const keys = (await keysOf(chrome.storage.local)).filter((k) => k.startsWith('shots:') || k.startsWith('live:'));
  if (keys.length) await chrome.storage.local.remove(keys);
}

/** Borra miniaturas de sesiones que ya no existen (p. ej. borradas desde otro equipo). */
export async function cleanupOrphans(sessions) {
  const ids = new Set(sessions.map((s) => s.id));
  const orphans = (await keysOf(chrome.storage.local)).filter(
    (k) => k.startsWith('shots:') && !ids.has(k.slice(6)),
  );
  if (orphans.length) await chrome.storage.local.remove(orphans);
}

// ---------- ajustes y equipo ----------

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

export async function setSettings(patch) {
  const cur = await getSettings();
  await chrome.storage.local.set({ settings: { ...cur, ...patch } });
}

export async function getDevice() {
  const { device } = await chrome.storage.local.get('device');
  if (device?.deviceId) return device;
  const raw = globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || 'Equipo';
  const deviceName = raw.replace(/^MacIntel$/, 'macOS').replace(/^Win32$/, 'Windows');
  const d = { deviceId: Math.random().toString(36).slice(2, 10), deviceName };
  await chrome.storage.local.set({ device: d });
  return d;
}

export async function setDeviceName(name) {
  const d = await getDevice();
  await chrome.storage.local.set({ device: { ...d, deviceName: name.trim() || d.deviceName } });
}

export async function usage() {
  const [syncBytes, localBytes] = await Promise.all([
    chrome.storage.sync.getBytesInUse(null),
    chrome.storage.local.getBytesInUse(null),
  ]);
  return { syncBytes, syncQuota: SYNC_QUOTA, localBytes };
}
