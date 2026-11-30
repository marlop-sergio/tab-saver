// Archivo en marcadores de Chrome.
//
//   <Tab Saver>/                      (barra de marcadores u "Otros marcadores")
//     Ventanas/
//       <nombre · fecha>/             una carpeta por ventana archivada
//         ▶ Abrir ventana (Tab Saver)   marcador especial → abre la carpeta entera
//         …enlaces
//     <Temática>/                     pestañas sueltas archivadas (las más nuevas arriba)
//       ▶ Abrir todo (Tab Saver)
//       …enlaces
//
// Los marcadores se sincronizan con la cuenta de Chrome sin la cuota de 100 KB
// y siguen ahí aunque se desinstale la extensión. Los IDs de marcador son
// distintos en cada equipo, así que las carpetas se localizan por nombre y el
// marcador especial lleva un token único en la URL.

import { compile, getTopicsState, UNCLASSIFIED } from './topics.js';
import { getSettings } from './store.js';

export const OPEN_PAGE = 'src/open.html';
export const WINDOWS_FOLDER = 'Ventanas';
const SPECIAL_WIN = '▶ Abrir ventana (Tab Saver)';
const SPECIAL_TOPIC = '▶ Abrir todo (Tab Saver)';
const RECENT_MAX = 40;

export const openPageUrl = () => chrome.runtime.getURL(OPEN_PAGE);
export const isSpecial = (url) => !!url && url.startsWith(openPageUrl());
export const archivable = (url) => /^(https?|file|ftp):/i.test(url || '');
const token = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// ---------- carpetas ----------

async function baseFolders() {
  const [tree] = await chrome.bookmarks.getTree();
  const kids = tree.children || [];
  const pick = (type, idx) => {
    const c = kids.filter((k) => k.folderType === type);
    return (c.find((k) => k.syncing) || c[0] || kids[idx])?.id;
  };
  return { bar: pick('bookmarks-bar', 0), other: pick('other', 1) };
}

async function childFolders(parentId, title) {
  const kids = await chrome.bookmarks.getChildren(parentId).catch(() => []);
  return kids.filter((k) => !k.url && k.title === title);
}

/** Si la sincronización creó carpetas duplicadas con el mismo nombre, las fusiona. */
async function mergeInto(target, dupes) {
  for (const d of dupes) {
    for (const c of await chrome.bookmarks.getChildren(d.id)) {
      await chrome.bookmarks.move(c.id, { parentId: target.id }).catch(() => {});
    }
    await chrome.bookmarks.remove(d.id).catch(() => {});
  }
}

async function ensureFolder(parentId, title, index) {
  const found = await childFolders(parentId, title);
  if (found.length > 1) await mergeInto(found[0], found.slice(1));
  if (found[0]) return found[0];
  return chrome.bookmarks.create({ parentId, title, ...(index != null ? { index } : {}) });
}

/** Carpeta raíz del archivo (o null si no existe y create=false). */
export async function getRoot(create = true) {
  const { rootName, rootLocation } = await getSettings();
  const base = await baseFolders();
  const order = rootLocation === 'other' ? [base.other, base.bar] : [base.bar, base.other];
  const found = [];
  for (const p of order.filter(Boolean)) found.push(...(await childFolders(p, rootName)));
  if (found.length > 1) await mergeInto(found[0], found.slice(1));
  if (found[0]) return found[0];
  if (!create) return null;
  return chrome.bookmarks.create({ parentId: order[0], title: rootName });
}

async function ensureSpecial(folderId, title) {
  const kids = await chrome.bookmarks.getChildren(folderId);
  const specials = kids.filter((k) => isSpecial(k.url));
  if (specials.length > 1) for (const s of specials.slice(1)) await chrome.bookmarks.remove(s.id).catch(() => {});
  if (specials[0]) {
    if (specials[0].index !== 0) await chrome.bookmarks.move(specials[0].id, { parentId: folderId, index: 0 }).catch(() => {});
    return specials[0];
  }
  return chrome.bookmarks.create({ parentId: folderId, index: 0, title, url: `${openPageUrl()}#${token()}` });
}

async function topicFolder(root, topic) {
  const f = await ensureFolder(root.id, topic.name);
  await ensureSpecial(f.id, SPECIAL_TOPIC);
  return f;
}

// ---------- lectura ----------

const linksOf = (kids) => kids.filter((k) => k.url && !isSpecial(k.url));

/**
 * Estructura completa del archivo:
 * { root, windows: [{ folder, links }], topics: [{ folder, links }] }
 */
export async function readArchive() {
  const root = await getRoot(false);
  if (!root) return { root: null, windows: [], topics: [], loose: [] };
  const [sub] = await chrome.bookmarks.getSubTree(root.id);
  const windows = [];
  const topics = [];
  const loose = [];
  for (const node of sub.children || []) {
    if (node.url) {
      if (!isSpecial(node.url)) loose.push(node);
      continue;
    }
    if (node.title === WINDOWS_FOLDER) {
      for (const w of node.children || []) {
        if (!w.url) windows.push({ folder: w, links: linksOf(w.children || []), special: (w.children || []).find((k) => isSpecial(k.url)) });
      }
    } else {
      topics.push({ folder: node, links: linksOf(node.children || []), special: (node.children || []).find((k) => isSpecial(k.url)) });
    }
  }
  return { root, windows, topics, loose };
}

/** Carpeta a la que apunta un marcador especial (por la URL con token). */
export async function folderForSpecial(url) {
  const [bm] = await chrome.bookmarks.search({ url });
  if (!bm) return null;
  const [folder] = await chrome.bookmarks.get(bm.parentId);
  const kids = await chrome.bookmarks.getChildren(folder.id);
  const [parent] = folder.parentId ? await chrome.bookmarks.get(folder.parentId) : [null];
  return { folder, links: linksOf(kids), isWindow: parent?.title === WINDOWS_FOLDER };
}

export async function folderById(id) {
  const [folder] = await chrome.bookmarks.get(id);
  const kids = await chrome.bookmarks.getChildren(id);
  const [parent] = folder.parentId ? await chrome.bookmarks.get(folder.parentId) : [null];
  return { folder, links: linksOf(kids), isWindow: parent?.title === WINDOWS_FOLDER };
}

// ---------- miniaturas de lo archivado (locales) ----------

const thumbKey = (url) => `at:${url}`;

export async function getArchiveThumbs(urls) {
  if (!urls.length) return {};
  const items = await chrome.storage.local.get(urls.map(thumbKey));
  const out = {};
  for (const u of urls) if (items[thumbKey(u)]) out[u] = items[thumbKey(u)];
  return out;
}

/** Borra miniaturas de enlaces que ya no están en el archivo. */
export async function gcArchiveThumbs(keepUrls) {
  const keep = new Set(keepUrls);
  const all = typeof chrome.storage.local.getKeys === 'function'
    ? await chrome.storage.local.getKeys()
    : Object.keys(await chrome.storage.local.get(null));
  const drop = all.filter((k) => k.startsWith('at:') && !keep.has(k.slice(3)));
  if (drop.length) await chrome.storage.local.remove(drop);
}

// ---------- recientes y deshacer ----------

async function pushRecent(entries) {
  const { recentArchived = [] } = await chrome.storage.local.get('recentArchived');
  const urls = new Set(entries.map((e) => e.url));
  const next = [...entries, ...recentArchived.filter((r) => !urls.has(r.url))].slice(0, RECENT_MAX);
  await chrome.storage.local.set({ recentArchived: next });
}

export async function getRecent() {
  const { recentArchived = [] } = await chrome.storage.local.get('recentArchived');
  return recentArchived;
}

export async function dropRecent(urls) {
  const set = new Set(urls);
  const { recentArchived = [] } = await chrome.storage.local.get('recentArchived');
  await chrome.storage.local.set({ recentArchived: recentArchived.filter((r) => !set.has(r.url)) });
}

// ---------- archivar ----------

function defaultWindowName(tabs, classify) {
  const counts = new Map();
  for (const t of tabs) {
    const tp = classify(t);
    if (tp) counts.set(tp.name, (counts.get(tp.name) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([n]) => n);
  const date = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date());
  return `${top.length ? top.join(' + ') : 'Ventana'} · ${date}`;
}

/** Evita que Chrome se cierre si archivamos todas las pestañas abiertas. */
async function keepBrowserAlive(closingIds) {
  const closing = new Set(closingIds);
  const all = await chrome.tabs.query({ windowType: 'normal' });
  if (all.every((t) => closing.has(t.id))) {
    const winId = all[0]?.windowId;
    await chrome.tabs.create({ windowId: winId, active: true }).catch(() => chrome.windows.create({}));
  }
}

/**
 * Archiva pestañas y las cierra.
 *  - asWindow: todas juntas en una carpeta de «Ventanas» (con el ▶ especial)
 *  - si no: cada una en la carpeta de su temática, sin duplicar URLs
 * Devuelve { count, skipped, folderTitle }.
 */
export async function archiveTabs(tabs, { asWindow = false, name = '', close = true, reason = 'manual' } = {}) {
  const own = chrome.runtime.getURL('');
  tabs = tabs.filter((t) => archivable(t.url) && !t.url.startsWith(own));
  if (!tabs.length) return { count: 0, skipped: 0 };

  const state = await getTopicsState();
  const classify = compile(state);
  const root = await getRoot(true);
  const created = [];
  let folderId = null;
  let folderTitle = null;
  let skipped = 0;

  if (asWindow) {
    const ventanas = await ensureFolder(root.id, WINDOWS_FOLDER, 0);
    folderTitle = name || defaultWindowName(tabs, classify);
    const f = await chrome.bookmarks.create({ parentId: ventanas.id, title: folderTitle, index: 0 });
    folderId = f.id;
    await ensureSpecial(f.id, SPECIAL_WIN);
    const seen = new Set();
    for (const t of tabs) {
      if (seen.has(t.url)) { skipped++; continue; }
      seen.add(t.url);
      const bm = await chrome.bookmarks.create({ parentId: f.id, title: t.title || t.url, url: t.url });
      created.push({ id: bm.id, url: t.url, title: t.title });
    }
  } else {
    const byTopic = new Map();
    for (const t of tabs) {
      const tp = classify(t) || UNCLASSIFIED;
      if (!byTopic.has(tp.name)) byTopic.set(tp.name, { topic: tp, tabs: [] });
      byTopic.get(tp.name).tabs.push(t);
    }
    for (const { topic, tabs: list } of byTopic.values()) {
      const f = await topicFolder(root, topic);
      const existing = new Set((await chrome.bookmarks.getChildren(f.id)).map((k) => k.url));
      for (const t of list) {
        if (existing.has(t.url)) { skipped++; continue; }
        existing.add(t.url);
        const bm = await chrome.bookmarks.create({ parentId: f.id, index: 1, title: t.title || t.url, url: t.url });
        created.push({ id: bm.id, url: t.url, title: t.title });
      }
    }
  }

  // Miniaturas: se copian las capturas en vivo de cada pestaña
  const liveKeys = tabs.map((t) => `live:${t.id}`);
  const live = await chrome.storage.local.get(liveKeys);
  const thumbs = {};
  for (const t of tabs) {
    const l = live[`live:${t.id}`];
    if (l && l.url === t.url) thumbs[thumbKey(t.url)] = l.img;
  }
  if (Object.keys(thumbs).length) await chrome.storage.local.set(thumbs);

  const now = Date.now();
  await pushRecent(tabs.map((t) => ({ url: t.url, title: t.title || t.url, ts: now })));
  await chrome.storage.local.set({
    lastArchive: {
      ts: now,
      reason,
      folderId,
      bookmarkIds: created.map((c) => c.id),
      tabs: tabs.map((t) => ({ url: t.url, windowId: t.windowId, index: t.index, pinned: !!t.pinned })),
    },
  });

  if (close) {
    const ids = tabs.map((t) => t.id).filter((id) => id != null);
    await keepBrowserAlive(ids);
    await chrome.tabs.remove(ids).catch(() => {});
  }
  return { count: tabs.length, skipped, folderTitle };
}

/** Deshace el último archivado: reabre las pestañas y quita los marcadores creados. */
export async function undoLastArchive() {
  const { lastArchive } = await chrome.storage.local.get('lastArchive');
  if (!lastArchive) throw new Error('No hay nada que deshacer.');
  const wins = new Set((await chrome.windows.getAll({ windowTypes: ['normal'] })).map((w) => w.id));
  let fallbackWin = null;
  for (const t of lastArchive.tabs) {
    let windowId = wins.has(t.windowId) ? t.windowId : fallbackWin;
    if (!windowId) {
      const w = await chrome.windows.create({ url: t.url, focused: true });
      fallbackWin = w.id;
      wins.add(w.id);
      continue;
    }
    await chrome.tabs.create({ windowId, url: t.url, index: t.index, pinned: t.pinned, active: false }).catch(() => {});
  }
  if (lastArchive.folderId) await chrome.bookmarks.removeTree(lastArchive.folderId).catch(() => {});
  else for (const id of lastArchive.bookmarkIds) await chrome.bookmarks.remove(id).catch(() => {});
  await dropRecent(lastArchive.tabs.map((t) => t.url));
  await chrome.storage.local.remove('lastArchive');
  return { count: lastArchive.tabs.length };
}

// ---------- sacar del archivo ----------

/** Quita del archivo los enlaces con esas URLs (en cualquier carpeta). */
export async function removeUrls(urls) {
  const { windows, topics, loose } = await readArchive();
  const set = new Set(urls);
  const nodes = [...windows.flatMap((w) => w.links), ...topics.flatMap((t) => t.links), ...loose];
  for (const n of nodes) if (set.has(n.url)) await chrome.bookmarks.remove(n.id).catch(() => {});
  // Carpetas de ventana vacías fuera
  for (const w of windows) {
    if (w.links.length && w.links.every((l) => set.has(l.url))) await chrome.bookmarks.removeTree(w.folder.id).catch(() => {});
  }
}

export async function removeBookmark(id) {
  await chrome.bookmarks.remove(id).catch(() => {});
}

export async function removeFolder(id) {
  await chrome.bookmarks.removeTree(id).catch(() => {});
}

/** Tras reasignar un dominio a otra temática, mueve sus enlaces sueltos a la carpeta nueva. */
export async function reclassifyDomain(domain) {
  const { root, topics } = await readArchive();
  if (!root) return 0;
  const state = await getTopicsState();
  const classify = compile(state);
  const hit = (u) => {
    try {
      const h = new URL(u).hostname.toLowerCase().replace(/^www\./, '');
      return h === domain || h.endsWith('.' + domain);
    } catch { return false; }
  };
  let moved = 0;
  for (const t of topics) {
    for (const l of t.links) {
      if (!hit(l.url)) continue;
      const tp = classify({ url: l.url, title: l.title }) || UNCLASSIFIED;
      if (tp.name === t.folder.title) continue;
      const f = await topicFolder(root, tp);
      await chrome.bookmarks.move(l.id, { parentId: f.id, index: 1 });
      moved++;
    }
  }
  return moved;
}
