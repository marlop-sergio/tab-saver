// Ahorro de memoria: suspender, detectar pestañas viejas y duplicadas,
// bloqueo de páginas y pestañas abiertas en otros equipos.

import { getSettings } from './store.js';
import { archivable } from './archive.js';

const MIN = 60_000;
const DAY = 86_400_000;

// ---------- bloqueo («no archivar nunca») ----------

export async function getLocked() {
  const { locked = [] } = await chrome.storage.local.get('locked');
  return new Set(locked);
}

export async function toggleLock(url) {
  const set = await getLocked();
  const on = !set.has(url);
  if (on) set.add(url); else set.delete(url);
  await chrome.storage.local.set({ locked: [...set].slice(-1000) });
  return on;
}

// ---------- reglas ----------

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

export function makeGuard(settings, locked) {
  const ex = (settings.excludedDomains || []).map((d) => d.toLowerCase().replace(/^www\./, '')).filter(Boolean);
  const own = chrome.runtime.getURL('');
  return (t) => {
    if (t.active || t.pinned || t.audible || t.incognito) return false;
    if (!archivable(t.url) || t.url.startsWith(own)) return false;
    if (locked.has(t.url)) return false;
    const h = hostOf(t.url);
    if (ex.some((d) => h === d || h.endsWith('.' + d))) return false;
    return true;
  };
}

const idleMs = (t, now) => (t.lastAccessed ? now - t.lastAccessed : 0);

/** Pestañas sin usar desde hace más de `days` días (respetando exclusiones). */
export async function staleTabs(days) {
  const [settings, locked, tabs] = await Promise.all([
    getSettings(), getLocked(), chrome.tabs.query({ windowType: 'normal' }),
  ]);
  const ok = makeGuard(settings, locked);
  const now = Date.now();
  return tabs.filter((t) => ok(t) && t.lastAccessed && idleMs(t, now) > days * DAY);
}

/** Suspende pestañas inactivas. minutes = 0 → todas las que se puedan (botón manual). */
export async function suspendIdle(minutes) {
  const [settings, tabs] = await Promise.all([getSettings(), chrome.tabs.query({ windowType: 'normal' })]);
  const ok = makeGuard(settings, new Set()); // el bloqueo es para archivar, no para suspender
  const now = Date.now();
  let n = 0;
  for (const t of tabs) {
    if (t.discarded || t.autoDiscardable === false || !ok(t)) continue;
    if (minutes && !(t.lastAccessed && idleMs(t, now) > minutes * MIN)) continue;
    if (t.status === 'loading' && minutes) continue;
    try { await chrome.tabs.discard(t.id); n++; } catch {}
  }
  return n;
}

// ---------- duplicadas ----------

const normUrl = (u) => (u || '').replace(/#.*$/, '');

/** Grupos de pestañas con la misma URL: se queda la activa o la usada más recientemente. */
export async function duplicateTabs() {
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  const groups = new Map();
  for (const t of tabs) {
    if (!archivable(t.url) || t.pinned) continue;
    const k = normUrl(t.url);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const toClose = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
    toClose.push(...list.slice(1));
  }
  return toClose;
}

// ---------- otros equipos ----------

/**
 * URLs abiertas en tus otros equipos (requiere tener activada la sincronización
 * de pestañas abiertas / historial en Chrome). Devuelve Map url → [{ device, modified }].
 */
export async function otherDevicesTabs() {
  const out = new Map();
  if (!chrome.sessions?.getDevices) return out;
  const devices = await chrome.sessions.getDevices({ maxResults: 25 }).catch(() => []);
  for (const d of devices) {
    for (const s of d.sessions || []) {
      for (const t of s.window?.tabs || (s.tab ? [s.tab] : [])) {
        const k = normUrl(t.url);
        if (!archivable(k)) continue;
        if (!out.has(k)) out.set(k, []);
        const list = out.get(k);
        if (!list.some((x) => x.device === d.deviceName)) list.push({ device: d.deviceName, modified: (s.lastModified || 0) * 1000 });
      }
    }
  }
  return out;
}

export async function tabsAlsoOnOtherDevices() {
  const [other, tabs] = await Promise.all([otherDevicesTabs(), chrome.tabs.query({ windowType: 'normal' })]);
  return tabs
    .filter((t) => !t.active && !t.pinned && other.has(normUrl(t.url)))
    .map((t) => ({ tab: t, devices: other.get(normUrl(t.url)) }));
}

export { normUrl };
