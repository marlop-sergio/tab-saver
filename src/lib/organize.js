// Ordenar las pestañas abiertas en ventanas por temática, con un máximo de
// pestañas por ventana, y archivar temáticas enteras.

import { compile, getTopicsState, UNCLASSIFIED } from './topics.js';
import { archiveTabs, archivable } from './archive.js';
import { getSettings } from './store.js';

const own = () => chrome.runtime.getURL('');
const movable = (t) => !t.pinned && !t.incognito && archivable(t.url) && !t.url.startsWith(own());
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const byDomain = (a, b) => hostOf(a.url).localeCompare(hostOf(b.url)) || (a.title || '').localeCompare(b.title || '');

async function context() {
  const [state, settings, wins] = await Promise.all([
    getTopicsState(),
    getSettings(),
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
  ]);
  return { state, classify: compile(state), max: Math.max(5, settings.maxTabsPerWindow || 25), wins };
}

/** Pestañas abiertas por temática: [{ topic, tabs, windows }] en el orden de las temáticas. */
export async function openTopics() {
  const { state, classify, wins } = await context();
  const map = new Map();
  for (const w of wins) {
    if (w.incognito) continue;
    for (const t of w.tabs) {
      if (!movable(t)) continue;
      const tp = classify(t) || UNCLASSIFIED;
      if (!map.has(tp.id)) map.set(tp.id, { topic: tp, tabs: [], windows: new Set() });
      const e = map.get(tp.id);
      e.tabs.push(t);
      e.windows.add(w.id);
    }
  }
  const pos = new Map(state.topics.map((t, i) => [t.id, i]));
  return [...map.values()]
    .map((e) => ({ ...e, windows: e.windows.size }))
    .sort((a, b) => (pos.get(a.topic.id) ?? 1e6) - (pos.get(b.topic.id) ?? 1e6));
}

/** Ventanas que ya son de una temática: todas sus pestañas movibles pertenecen a ella. */
function topicWindows(wins, classify, topic) {
  return wins.filter((w) => {
    if (w.incognito) return false;
    const ts = w.tabs.filter(movable);
    return ts.length > 0 && ts.every((t) => (classify(t) || UNCLASSIFIED).id === topic.id);
  });
}

async function regroup(windowId, topic, label) {
  if (!chrome.tabGroups) return;
  const tabs = (await chrome.tabs.query({ windowId })).filter(movable);
  if (!tabs.length) return;
  const gid = await chrome.tabs.group({ tabIds: tabs.map((t) => t.id), createProperties: { windowId } });
  await chrome.tabGroups.update(gid, { title: label, color: topic.color || 'grey', collapsed: false });
}

/**
 * Reparte las pestañas abiertas de una temática en ventanas de como mucho
 * `max` pestañas. Reutiliza las ventanas que ya son de esa temática.
 */
export async function organizeTopic(topicId, ctx = null) {
  const { classify, max, wins, state } = ctx || (await context());
  const topic = topicId === UNCLASSIFIED.id ? UNCLASSIFIED : state.topics.find((t) => t.id === topicId);
  if (!topic) throw new Error('Temática no encontrada.');

  let targets = topicWindows(wins, classify, topic);
  let targetIds = new Set(targets.map((w) => w.id));
  const loose = wins
    .filter((w) => !w.incognito && !targetIds.has(w.id))
    .flatMap((w) => w.tabs.filter((t) => movable(t) && (classify(t) || UNCLASSIFIED).id === topic.id));

  // Compactar: si hay más ventanas de la temática de las necesarias, se vacían
  // las más pequeñas (sus pestañas se recolocan en las demás).
  const size = (w) => w.tabs.filter(movable).length;
  const total = loose.length + targets.reduce((n, w) => n + size(w), 0);
  const ideal = Math.ceil(total / max);
  if (targets.length > ideal) {
    targets = targets.slice().sort((a, b) => size(b) - size(a));
    for (const w of targets.slice(ideal)) loose.push(...w.tabs.filter(movable));
    targets = targets.slice(0, ideal);
    targetIds = new Set(targets.map((w) => w.id));
  }
  // Ventanas de la temática que se pasan del máximo: el sobrante se recoloca
  const keep = new Map();
  for (const w of targets) {
    const ts = w.tabs.filter(movable);
    if (ts.length > max) loose.push(...ts.slice(max));
    keep.set(w.id, Math.min(ts.length, max));
  }
  loose.sort(byDomain);

  // 1) Rellenar las ventanas de la temática que tengan hueco
  let moved = 0;
  const slots = targets.map((w) => ({ id: w.id, free: max - keep.get(w.id) }));
  for (const s of slots) {
    if (!loose.length || s.free <= 0) continue;
    const batch = loose.splice(0, s.free);
    await chrome.tabs.move(batch.map((t) => t.id), { windowId: s.id, index: -1 });
    moved += batch.length;
  }
  // 2) Ventanas nuevas para el resto
  const created = [];
  while (loose.length) {
    const batch = loose.splice(0, max);
    const w = await chrome.windows.create({ tabId: batch[0].id, focused: false, state: 'normal' });
    if (batch.length > 1) await chrome.tabs.move(batch.slice(1).map((t) => t.id), { windowId: w.id, index: -1 });
    created.push(w.id);
    moved += batch.length;
  }

  // 3) Un grupo de color por ventana: «3D 1/7»…  (ordenadas por web)
  const all = [...targets.map((w) => w.id), ...created];
  for (let i = 0; i < all.length; i++) {
    const id = all[i];
    const tabs = (await chrome.tabs.query({ windowId: id })).filter(movable);
    if (tabs.some((t) => t.groupId > -1)) await chrome.tabs.ungroup(tabs.filter((t) => t.groupId > -1).map((t) => t.id)).catch(() => {});
    const sorted = tabs.slice().sort(byDomain);
    const firstIdx = Math.min(...tabs.map((t) => t.index));
    await chrome.tabs.move(sorted.map((t) => t.id), { index: firstIdx }).catch(() => {});
    if (topic.id !== UNCLASSIFIED.id) {
      await regroup(id, topic, all.length > 1 ? `${topic.name} ${i + 1}/${all.length}` : topic.name).catch(() => {});
    }
  }
  return { topic: topic.name, moved, windows: all.length, created: created.length };
}

/** Ordena todas las temáticas (las pestañas sin clasificar se quedan donde están). */
export async function organizeAll() {
  const list = await openTopics();
  const out = [];
  for (const e of list) {
    if (e.topic.id === UNCLASSIFIED.id) continue;
    out.push(await organizeTopic(e.topic.id, await context())); // contexto fresco: las ventanas cambian
  }
  return {
    topics: out.length,
    moved: out.reduce((n, r) => n + r.moved, 0),
    windows: out.reduce((n, r) => n + r.windows, 0),
  };
}

/** Archiva (y cierra) todas las pestañas abiertas de una temática. */
export async function archiveTopic(topicId) {
  const list = await openTopics();
  const e = list.find((x) => x.topic.id === topicId);
  if (!e?.tabs.length) return { count: 0, skipped: 0 };
  return archiveTabs(e.tabs, { reason: `temática ${e.topic.name}` });
}

/**
 * Parte una ventana (con grupos) en varias de como mucho `max` pestañas.
 * Los grupos que quedan partidos se renombran «3D 1/4», «3D 2/4»…
 */
export function splitWindow(win, max) {
  if (win.tabs.length <= max) return [win];
  const chunks = [];
  for (let i = 0; i < win.tabs.length; i += max) chunks.push(win.tabs.slice(i, i + max));
  // en cuántos trozos aparece cada grupo
  const parts = new Map();
  chunks.forEach((c) => new Set(c.map((t) => t.group).filter((g) => g >= 0)).forEach((g) => parts.set(g, (parts.get(g) || 0) + 1)));
  const seen = new Map();
  return chunks.map((c, ci) => {
    const groups = [];
    const remap = new Map();
    for (const t of c) {
      if (t.group < 0 || remap.has(t.group)) continue;
      const g = win.groups[t.group];
      const n = (seen.get(t.group) || 0) + 1;
      seen.set(t.group, n);
      remap.set(t.group, groups.length);
      groups.push({ ...g, title: parts.get(t.group) > 1 ? `${g.title} ${n}/${parts.get(t.group)}` : g.title });
    }
    const tabs = c.map((t, i) => ({ ...t, active: i === 0, group: t.group >= 0 ? remap.get(t.group) : -1 }));
    return { ...win, focused: ci === 0, bounds: null, groups, tabs };
  });
}

export async function maxPerWindow() {
  return Math.max(5, (await getSettings()).maxTabsPerWindow || 25);
}
