// Vistas previas cuando no hay miniatura capturada: la imagen que la propia
// web publica para compartir (og:image / twitter:image). Se pide sin cookies
// (credentials: 'omit') y se guarda en caché local. YouTube se resuelve sin
// descargar la página.

const TTL_OK = 14 * 86_400_000;
const TTL_NONE = 3 * 86_400_000;
const MAX_BYTES = 350_000;
const PARALLEL = 4;

const mem = new Map();
const queue = [];
let active = 0;

function youtubeThumb(url) {
  try {
    const u = new URL(url);
    const h = u.hostname.replace(/^www\.|^m\./, '');
    let id = null;
    if (h === 'youtu.be') id = u.pathname.slice(1);
    else if (h === 'youtube.com' && u.pathname === '/watch') id = u.searchParams.get('v');
    else if (h === 'youtube.com' && u.pathname.startsWith('/shorts/')) id = u.pathname.split('/')[2];
    return id && /^[\w-]{6,}$/.test(id) ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
  } catch {
    return null;
  }
}

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

export function extractImage(html, baseUrl) {
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  const want = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'];
  const found = {};
  for (const m of metas) {
    const key = (m.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1]?.toLowerCase();
    const content = (m.match(/\bcontent\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (key && content && want.includes(key) && !found[key]) found[key] = decode(content.trim());
  }
  const raw = want.map((k) => found[k]).find(Boolean);
  if (!raw) return null;
  try {
    const abs = new URL(raw, baseUrl).toString();
    return /^https?:/i.test(abs) ? abs : null;
  } catch {
    return null;
  }
}

async function readLimited(res) {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, MAX_BYTES);
  const dec = new TextDecoder();
  let out = '';
  let total = 0;
  while (total < MAX_BYTES) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    out += dec.decode(value, { stream: true });
    if (/<\/head>/i.test(out)) break; // las meta van en <head>
  }
  reader.cancel().catch(() => {});
  return out;
}

async function fetchImage(url) {
  const yt = youtubeThumb(url);
  if (yt) return yt;
  if (!/^https?:/i.test(url)) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { credentials: 'omit', redirect: 'follow', signal: ctrl.signal, headers: { Accept: 'text/html' } });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('html')) return null;
    return extractImage(await readLimited(res), res.url || url);
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function pump() {
  while (active < PARALLEL && queue.length) {
    const { url, resolve } = queue.shift();
    active++;
    (async () => {
      const k = `og:${url}`;
      const cached = (await chrome.storage.local.get(k))[k];
      if (cached && Date.now() - cached.ts < (cached.img ? TTL_OK : TTL_NONE)) return cached.img;
      const img = await fetchImage(url);
      await chrome.storage.local.set({ [k]: { img, ts: Date.now() } });
      return img;
    })()
      .catch(() => null)
      .then((img) => { active--; resolve(img); pump(); });
  }
}

export function previewFor(url) {
  if (!mem.has(url)) mem.set(url, new Promise((resolve) => { queue.push({ url, resolve }); pump(); }));
  return mem.get(url);
}

// Fuente prioritaria opcional (las miniaturas reales guardadas en Google Drive)
let firstSource = null;
export function setFirstSource(fn) { firstSource = fn; }

function fill(box, src, cls) {
  if (!src || !box.isConnected) return;
  const el = new Image();
  el.alt = '';
  if (cls) el.className = cls;
  el.referrerPolicy = 'no-referrer';
  el.onload = () => box.replaceChildren(el);
  el.src = src;
}

// Carga perezosa: solo se buscan imágenes para las tarjetas visibles
const observer = typeof IntersectionObserver !== 'undefined'
  ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      observer.unobserve(e.target);
      const box = e.target;
      const url = box.dataset.url;
      const og = box.dataset.og === '1';
      Promise.resolve(firstSource ? firstSource(url).catch(() => null) : null).then((real) => {
        if (real) return fill(box, real, '');
        if (og) previewFor(url).then((img) => fill(box, img, 'og'));
      });
    }
  }, { rootMargin: '300px' })
  : null;

/** Rellena el contenedor al hacerse visible: miniatura de Drive y, si no, vista previa de la web. */
export function lazyPreview(box, url, { og = true } = {}) {
  if (!observer) return;
  box.dataset.url = url;
  box.dataset.og = og ? '1' : '0';
  observer.observe(box);
}
