// Miniaturas de pestañas.
//
// Chrome solo permite capturar la pestaña VISIBLE de una ventana
// (tabs.captureVisibleTab), y como mucho 2 veces por segundo. Por eso:
//  - Modo automático: cada vez que miras una pestaña y termina de cargar,
//    se guarda una miniatura en local (live:<tabId>).
//  - Modo "capturar todas": activa cada pestaña una a una, la captura y
//    vuelve a dejar activa la que tenías.

import { bytesToB64, getSettings } from './store.js';

const THUMB_W = 400;
const MAX_RATIO = 0.625;      // recorta a 16:10 desde arriba
const MIN_GAP_MS = 560;       // límite de Chrome: 2 capturas/segundo
const FRESH_MS = 120_000;     // en "capturar todas", no repetir capturas recientes

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCapture = 0;
let chain = Promise.resolve();
let busy = false;

export function isCapturable(url = '') {
  return /^(https?|file|ftp):/i.test(url) || url.startsWith(chrome.runtime.getURL(''));
}

async function downscale(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const srcH = Math.min(bmp.height, Math.round(bmp.width * MAX_RATIO));
  const w = Math.min(THUMB_W, bmp.width);
  const h = Math.round((srcH * w) / bmp.width);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, bmp.width, srcH, 0, 0, w, h);
  bmp.close();
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
  return 'data:image/jpeg;base64,' + bytesToB64(new Uint8Array(await out.arrayBuffer()));
}

/** Captura la pestaña visible de una ventana, respetando el límite de frecuencia. */
export function captureWindow(windowId) {
  const p = chain.then(async () => {
    const wait = MIN_GAP_MS - (Date.now() - lastCapture);
    if (wait > 0) await sleep(wait);
    lastCapture = Date.now();
    const raw = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 82 });
    return downscale(raw);
  });
  chain = p.catch(() => {});
  return p;
}

async function storeLive(tabId, url, img) {
  await chrome.storage.local.set({ [`live:${tabId}`]: { url, img, ts: Date.now() } });
}

async function getLive(tabId) {
  const k = `live:${tabId}`;
  return (await chrome.storage.local.get(k))[k] || null;
}

export async function getLiveMap(tabIds) {
  if (!tabIds.length) return {};
  const items = await chrome.storage.local.get(tabIds.map((id) => `live:${id}`));
  const out = {};
  for (const id of tabIds) if (items[`live:${id}`]) out[id] = items[`live:${id}`];
  return out;
}

export async function dropLive(tabId) {
  await chrome.storage.local.remove(`live:${tabId}`);
}

export async function clearLive() {
  const all = typeof chrome.storage.local.getKeys === 'function'
    ? await chrome.storage.local.getKeys()
    : Object.keys(await chrome.storage.local.get(null));
  const keys = all.filter((k) => k.startsWith('live:'));
  if (keys.length) await chrome.storage.local.remove(keys);
}

async function captureActive(tabId, windowId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.active || tab.windowId !== windowId || tab.status !== 'complete' || !isCapturable(tab.url)) return;
  const win = await chrome.windows.get(windowId).catch(() => null);
  if (!win || win.state === 'minimized') return;
  const prev = await getLive(tabId);
  if (prev && prev.url === tab.url && Date.now() - prev.ts < 30_000) return;
  const img = await captureWindow(windowId).catch(() => null);
  if (!img) return;
  const after = await chrome.tabs.get(tabId).catch(() => null);
  if (!after?.active || after.url !== tab.url) return; // cambió mientras capturábamos
  await storeLive(tabId, tab.url, img);
}

// --- modo automático ---
const timers = new Map();

export function scheduleAuto(tabId, windowId, delay = 700) {
  if (busy) return;
  clearTimeout(timers.get(windowId));
  timers.set(
    windowId,
    setTimeout(async () => {
      timers.delete(windowId);
      if (busy) return;
      const { autoCapture } = await getSettings();
      if (autoCapture) await captureActive(tabId, windowId).catch(() => {});
    }, delay),
  );
}

function waitForComplete(tabId, timeout) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(t);
      resolve();
    };
    const onUpd = (id, info) => id === tabId && info.status === 'complete' && finish();
    const t = setTimeout(finish, timeout);
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs.get(tabId).then((tab) => tab.status === 'complete' && finish(), finish);
  });
}

/**
 * Activa y captura todas las pestañas capturables de todas las ventanas.
 * job: { done, total, cancelled } (se muta para informar del progreso).
 */
export async function captureAll({ includeDiscarded = false, job, onProgress = () => {} }) {
  busy = true;
  const origFocus = await chrome.windows.getLastFocused().catch(() => null);
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const live = await getLiveMap(wins.flatMap((w) => w.tabs.map((t) => t.id)));

  const plan = wins
    .filter((w) => w.state !== 'minimized')
    .map((w) => ({
      win: w,
      tabs: w.tabs.filter((t) => {
        if (!isCapturable(t.url)) return false;
        if (t.discarded && !includeDiscarded) return false;
        const l = live[t.id];
        return !(l && l.url === t.url && Date.now() - l.ts < FRESH_MS);
      }),
    }))
    .filter((p) => p.tabs.length);

  job.total = plan.reduce((n, p) => n + p.tabs.length, 0);
  job.done = 0;
  onProgress(job);

  try {
    for (const { win, tabs } of plan) {
      if (job.cancelled) break;
      const original = win.tabs.find((t) => t.active);
      await chrome.windows.update(win.id, { focused: true }).catch(() => {});
      for (const t of tabs) {
        if (job.cancelled) break;
        try {
          await chrome.tabs.update(t.id, { active: true });
          await waitForComplete(t.id, 6000);
          await sleep(350); // deja pintar la página
          const img = await captureWindow(win.id);
          const cur = await chrome.tabs.get(t.id);
          if (img && cur.active) await storeLive(t.id, cur.url, img);
        } catch (e) {
          console.warn('[tab-saver] no se pudo capturar', t.url, e?.message);
        }
        job.done++;
        onProgress(job);
      }
      if (original) await chrome.tabs.update(original.id, { active: true }).catch(() => {});
    }
  } finally {
    if (origFocus) await chrome.windows.update(origFocus.id, { focused: true }).catch(() => {});
    busy = false;
  }
}
