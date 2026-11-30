import * as store from './lib/store.js';
import {
  $, h, send, fmtDate, fmtBytes, plural, host, favicon, toast, whereBadge, GROUP_COLORS,
} from './lib/ui.js';
import * as topics from './lib/topics.js';
import * as archive from './lib/archive.js';
import { lazyPreview, setFirstSource } from './lib/preview.js';
import * as cloud from './lib/cloud.js';
import { otherDevicesTabs, normUrl } from './lib/memory.js';

const ARCHIVE = '__archive';
const initialHash = decodeURIComponent(location.hash.slice(1));
let sessions = [];
let selected = initialHash && initialHash !== 'topics' ? initialHash : ARCHIVE;
let settings = { ...store.DEFAULT_SETTINGS };
let archiveCount = null;
let driveOn = false;
let query = '';
let renderToken = 0;
const cache = new Map(); // id -> { updated, session }

let view = 'windows';
try { if (localStorage.getItem('view') === 'topics') view = 'topics'; } catch {}
let tstate = { topics: [], ignore: [] };
let classify = () => null;
async function loadTopics() {
  tstate = await topics.getTopicsState();
  classify = topics.compile(tstate);
}
const topicColor = (t) => (t ? GROUP_COLORS[t.color] || GROUP_COLORS.grey : 'var(--muted)');

async function getData(meta) {
  const c = cache.get(meta.id);
  if (c && c.updated === meta.updated && c.where === meta.where) return c.session;
  const session = await store.loadSession(meta);
  cache.set(meta.id, { updated: meta.updated, where: meta.where, session });
  return session;
}

const matches = (t, q) => !q || (t.title || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q);

// ---------- lista ----------

async function loadSessions() {
  sessions = await store.listSessions();
  store.cleanupOrphans(sessions).catch(() => {});
  if (selected !== ARCHIVE && !sessions.find((s) => s.id === selected)) selected = ARCHIVE;
  await renderList();
  renderDetail();
  renderUsage();
}

async function renderList() {
  const q = query.toLowerCase();
  const rows = [];
  for (const s of sessions) {
    let hits = 0;
    if (q) {
      const nameHit = s.name.toLowerCase().includes(q) || (s.device || '').toLowerCase().includes(q);
      try {
        const data = await getData(s);
        hits = data.windows.reduce((n, w) => n + w.tabs.filter((t) => matches(t, q)).length, 0);
      } catch {}
      if (!nameHit && !hits) continue;
    }
    rows.push(
      h('li', {
        class: 's-item' + (s.id === selected ? ' sel' : ''),
        onclick: () => select(s.id),
      },
        h('div', { class: 's-top' },
          h('span', { class: 's-name' }, s.name),
          s.auto ? h('span', { class: 'badge auto' }, 'Auto') : null,
          whereBadge(s.where)),
        h('div', { class: 's-meta' },
          `${fmtDate(s.updated || s.created)} · ${s.tabs} pest. · ${s.windows} vent.`),
        s.device ? h('div', { class: 's-meta' }, s.device) : null,
        hits ? h('div', { class: 's-hits' }, plural(hits, 'coincidencia', 'coincidencias')) : null,
      ),
    );
  }
  $('#sessions').replaceChildren(
    ...(rows.length ? rows : [h('li', { class: 's-meta', style: 'padding:10px' }, q ? 'Sin resultados.' : 'No hay sesiones.')]),
  );
  renderNav();
}

function renderNav() {
  $('#nav').replaceChildren(
    h('li', { class: 's-item archive' + (selected === ARCHIVE ? ' sel' : ''), onclick: () => select(ARCHIVE) },
      h('div', { class: 's-top' }, h('span', { class: 's-name' }, 'Archivo')),
      h('div', { class: 's-meta' },
        archiveCount == null ? 'En tus marcadores, sincronizado'
          : `${plural(archiveCount.links, 'enlace', 'enlaces')} · ${plural(archiveCount.windows, 'ventana', 'ventanas')}`)),
  );
}

function select(id) {
  selected = id;
  history.replaceState(null, '', '#' + id);
  for (const li of document.querySelectorAll('.s-item')) li.classList.remove('sel');
  renderList();
  renderDetail();
}

async function renderUsage() {
  const u = await store.usage();
  const pct = Math.min(100, (u.syncBytes / u.syncQuota) * 100);
  $('#usageSync').textContent = `${fmtBytes(u.syncBytes)} / ${fmtBytes(u.syncQuota)}`;
  $('#usageBar').style.width = pct + '%';
  $('#usageMeter').classList.toggle('hot', pct > 80);
  $('#usageLocal').textContent = fmtBytes(u.localBytes);
  const st = await send('cloudStatus').catch(() => null);
  const el = $('#usageDrive');
  if (!st?.connected) el.textContent = 'No conectado';
  else if (st.lastError) { el.textContent = 'Error'; el.title = st.lastError; }
  else el.textContent = st.lastSync ? `Sincronizado ${new Intl.RelativeTimeFormat('es', { numeric: 'auto' }).format(-Math.round((Date.now() - st.lastSync) / 60000), 'minute')}` : 'Conectado';
}

// ---------- temática de cada pestaña ----------

function topicChip(t) {
  const topic = classify(t);
  return h('button', {
    class: 'tchip' + (topic ? '' : ' none'),
    style: topic ? `--tc:${topicColor(topic)}` : null,
    title: 'Cambiar la temática de este dominio',
    onclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTopicMenu(e.currentTarget, t);
    },
  }, topic ? topic.name : 'Sin clasificar');
}

let menuOpenedAt = 0;
function closeMenu() {
  $('#menu').hidden = true;
}
const closeMenuOnScroll = () => { if (Date.now() - menuOpenedAt > 250) closeMenu(); };

function openTopicMenu(anchor, tab) {
  const menu = $('#menu');
  const domain = topics.domainOf(tab.url);
  if (!domain) return toast('Esta pestaña no tiene un dominio que clasificar', 'error');
  const cur = classify(tab);
  const pick = async (id, name) => {
    closeMenu();
    try {
      await topics.assignDomain(domain, id);
      const moved = await archive.reclassifyDomain(domain).catch(() => 0);
      toast(`${domain} → ${name}${moved ? ` · ${plural(moved, 'enlace movido', 'enlaces movidos')} en el archivo` : ''}`);
      await loadTopics();
      renderDetail();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  menu.replaceChildren(
    h('div', { class: 'menu-title' }, `Todas las pestañas de ${domain} van a…`),
    ...tstate.topics.map((tp) =>
      h('button', { class: cur?.id === tp.id ? 'cur' : null, onclick: () => pick(tp.id, tp.name) },
        h('span', { class: 'dot', style: `--tc:${topicColor(tp)}` }), tp.name)),
    h('button', { class: cur ? null : 'cur', onclick: () => pick(null, 'Sin clasificar') },
      h('span', { class: 'dot', style: '--tc:var(--muted)' }), 'Sin clasificar'),
  );
  menu.hidden = false;
  menuOpenedAt = Date.now();
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - mw - 8)) + 'px';
  menu.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
}

document.addEventListener('click', (e) => { if (!$('#menu').contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
window.addEventListener('scroll', closeMenuOnScroll, true);
window.addEventListener('resize', closeMenu);

// ---------- ventanas y pestañas que siguen abiertas ----------

// Una sesión guardada no conserva los IDs de Chrome (cambian al reiniciar),
// así que se busca la ventana abierta cuyas URLs más se parecen a la guardada.
let live = { windows: [], byUrl: new Map(), other: new Map() };
const MATCH_MIN = 0.4; // índice de Jaccard mínimo para considerar que es "la misma" ventana

async function refreshLive() {
  const [wins, other] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }).catch(() => []),
    settings.warnOtherDevices ? otherDevicesTabs().catch(() => new Map()) : new Map(),
  ]);
  const byUrl = new Map();
  for (const w of wins) for (const t of w.tabs) if (t.url && !byUrl.has(t.url)) byUrl.set(t.url, t);
  live = { windows: wins, byUrl, other };
}

/** Indicadores comunes de una tarjeta: abierta aquí / abierta en otro equipo. */
function liveDots(url) {
  const openTab = live.byUrl.get(url);
  const other = live.other.get(normUrl(url));
  return [
    openTab ? h('span', { class: 'open-dot', title: 'Abierta ahora en este equipo' }) : null,
    other ? h('span', { class: 'other-dot', title: 'Abierta también en: ' + other.map((o) => o.device).join(', ') }) : null,
  ];
}

function thumbBox(url, img) {
  if (img) return h('div', { class: 'thumb' }, h('img', { src: img, alt: '', loading: 'lazy' }));
  const box = h('div', { class: 'thumb' }, h('div', { class: 'ph' }, h('img', { src: favicon(url, 64), alt: '' })));
  if (settings.ogPreviews || driveOn) lazyPreview(box, url, { og: settings.ogPreviews });
  return box;
}

/** Devuelve, para cada ventana guardada, la ventana abierta equivalente (o null). */
function matchWindows(saved) {
  const openSets = live.windows.map((w) => new Set(w.tabs.map((t) => t.url)));
  const pairs = [];
  saved.forEach((w, si) => {
    const s = new Set(w.tabs.map((t) => t.url));
    openSets.forEach((o, oi) => {
      let inter = 0;
      for (const u of s) if (o.has(u)) inter++;
      const score = inter / (s.size + o.size - inter || 1);
      if (score >= MATCH_MIN) pairs.push({ si, oi, score });
    });
  });
  pairs.sort((a, b) => b.score - a.score);
  const out = saved.map(() => null);
  const used = new Set();
  for (const p of pairs) {
    if (out[p.si] || used.has(p.oi)) continue;
    out[p.si] = live.windows[p.oi];
    used.add(p.oi);
  }
  return out;
}

async function focusWindow(win) {
  try {
    await chrome.windows.update(win.id, { focused: true, ...(win.state === 'minimized' ? { state: 'normal' } : {}) });
  } catch {
    toast('Esa ventana ya no está abierta', 'error');
    await refreshLive();
    renderDetail();
  }
}

async function focusTab(tab) {
  try {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return true;
  } catch {
    return false;
  }
}

// Al volver al gestor desde otra ventana, se recalcula qué sigue abierto
let liveTimer;
const onBack = () => {
  if (document.visibilityState !== 'visible') return;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => refreshLive().then(renderDetail), 150);
};
document.addEventListener('visibilitychange', onBack);
window.addEventListener('focus', onBack);

// ---------- detalle ----------

function tabCard(t, w, wi, ti, img) {
  const g = t.group >= 0 ? w.groups[t.group] : null;
  const openTab = live.byUrl.get(t.url);
  return h('a', {
    class: 'card' + (t.active ? ' active' : '') + (g ? ' grouped' : ''),
    href: t.url,
    title: `${t.title}\n${t.url}` + (openTab ? '\n\nYa está abierta: clic para ir a ella · Ctrl+clic para abrir otra' : ''),
    style: g ? `--gc:${GROUP_COLORS[g.color] || GROUP_COLORS.grey}` : null,
    onclick: async (e) => {
      e.preventDefault();
      const background = e.ctrlKey || e.metaKey;
      if (openTab && !background && (await focusTab(openTab))) return;
      chrome.tabs.create({ url: t.url, active: !background }).catch((err) => toast(err.message, 'error'));
    },
  },
    thumbBox(t.url, img),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-title' },
        h('img', { class: 'fav', src: favicon(t.url, 32), alt: '' }),
        h('span', {}, t.title || t.url)),
      h('div', { class: 'card-meta' },
        topicChip(t),
        g ? h('span', { class: 'gchip' }, g.title || 'Grupo') : null,
        t.pinned ? h('span', { class: 'pin' }, '📌') : null,
        h('span', { class: 'host' }, host(t.url)),
        ...liveDots(t.url))),
  );
}

// ---------- archivo ----------

const ago = (ts) => {
  const d = Math.floor((Date.now() - ts) / 86_400_000);
  if (d < 1) return 'hoy';
  if (d === 1) return 'ayer';
  if (d < 30) return `hace ${d} d`;
  return fmtDate(ts).split(',')[0];
};

function archiveCard(bm, img) {
  const t = { url: bm.url, title: bm.title };
  const openTab = live.byUrl.get(bm.url);
  return h('a', {
    class: 'card',
    href: bm.url,
    title: `${bm.title}\n${bm.url}\n\nClic: reabrir${settings.removeOnReopen ? ' (y sacar del archivo)' : ''} · Ctrl+clic: abrir sin sacarlo`,
    onclick: async (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return chrome.tabs.create({ url: bm.url, active: false });
      if (openTab && (await focusTab(openTab))) return;
      send('reopen', { urls: [bm.url] }).catch((err) => toast(err.message, 'error'));
    },
  },
    h('button', {
      class: 'del', title: 'Quitar del archivo', 'aria-label': 'Quitar del archivo',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); archive.removeBookmark(bm.id); },
    }, '×'),
    thumbBox(bm.url, img),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-title' },
        h('img', { class: 'fav', src: favicon(bm.url, 32), alt: '' }),
        h('span', {}, bm.title || bm.url)),
      h('div', { class: 'card-meta' },
        topicChip(t),
        h('span', { class: 'host' }, host(bm.url)),
        h('span', { class: 'when', title: fmtDate(bm.dateAdded) }, ago(bm.dateAdded)),
        ...liveDots(bm.url))),
  );
}

async function openFolder(folderId, n, btn) {
  if (n > 40 && !confirm(`¿Abrir ${n} pestañas? Se abren suspendidas (sin cargar) para no saturar la memoria.`)) return;
  btn.disabled = true;
  try {
    const r = await send('openFolder', { folderId });
    toast(`Abiertas ${r.opened} pestañas${settings.removeOnReopen ? ' · sacadas del archivo' : ''}`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function renderArchive(token) {
  const detail = $('#detail');
  const [data] = await Promise.all([archive.readArchive(), refreshLive()]);
  if (token !== renderToken) return;
  const all = [...data.windows.flatMap((w) => w.links), ...data.topics.flatMap((t) => t.links), ...data.loose];
  archiveCount = { links: all.length, windows: data.windows.length };
  renderNav();

  if (!data.root || !all.length) {
    detail.replaceChildren(
      h('div', { class: 'empty' },
        h('h2', {}, 'El archivo está vacío'),
        h('p', {}, 'Archiva una ventana desde el popup (o con clic derecho → «Archivar esta ventana»), o pulsa «Archivar viejas». Lo verás aquí y en tus marcadores, en la carpeta «' + settings.rootName + '», sincronizado con tus otros equipos.')),
    );
    return;
  }

  const thumbs = await archive.getArchiveThumbs(all.map((l) => l.url));
  if (!query) archive.gcArchiveThumbs(all.map((l) => l.url)).catch(() => {});
  if (token !== renderToken) return;
  const q = query.toLowerCase();
  const m = (l) => matches({ url: l.url, title: l.title }, q);

  const head = h('div', { class: 'd-head' },
    h('div', { class: 'd-title' },
      h('h1', { class: 'name-input', style: 'border:0;margin:0' }, 'Archivo'),
      h('div', { class: 'd-meta' },
        h('span', { class: 'badge sync', title: 'Se guarda en marcadores de Chrome y se sincroniza con tu cuenta' }, '☁ Marcadores'),
        h('span', {}, `${plural(all.length, 'enlace', 'enlaces')} · ${plural(data.windows.length, 'ventana archivada', 'ventanas archivadas')}`),
        h('span', {}, `· carpeta «${data.root.title}»`))),
    h('div', { class: 'd-actions' },
      h('button', { class: 'btn', onclick: () => chrome.tabs.create({ url: `chrome://bookmarks/?id=${data.root.id}` }) }, 'Ver en marcadores')),
  );

  const sections = [];
  const wins = data.windows.filter((w) => !q || w.folder.title.toLowerCase().includes(q) || w.links.some(m));
  if (wins.length) {
    sections.push(h('h2', { class: 'group-title' }, 'Ventanas archivadas'));
    for (const w of wins) {
      const links = q && !w.folder.title.toLowerCase().includes(q) ? w.links.filter(m) : w.links;
      sections.push(foldSection({
        key: `aw:${w.folder.title}`, label: w.folder.title, count: links.length,
        head: h('header', { class: 'win-head' },
          h('h3', {}, w.folder.title),
          h('span', { class: 'muted' }, `${plural(w.links.length, 'pestaña', 'pestañas')} · ${ago(w.folder.dateAdded)}`),
          h('button', { class: 'btn small primary', onclick: (e) => openFolder(w.folder.id, w.links.length, e.currentTarget) }, 'Abrir ventana'),
          h('button', {
            class: 'btn small danger', style: 'margin-left:0',
            onclick: () => confirm(`¿Eliminar «${w.folder.title}» del archivo? Se borrará también en tus otros equipos.`) && archive.removeFolder(w.folder.id),
          }, 'Eliminar')),
        cards: () => links.map((l) => archiveCard(l, thumbs[l.url])),
      }));
    }
  }

  const pos = new Map(tstate.topics.map((t, i) => [t.name, i]));
  const tfolders = data.topics
    .filter((t) => t.links.some(m))
    .sort((a, b) => (pos.get(a.folder.title) ?? 1e6) - (pos.get(b.folder.title) ?? 1e6));
  if (tfolders.length) {
    sections.push(h('h2', { class: 'group-title' }, 'Por temática'));
    for (const t of tfolders) {
      const topic = tstate.topics.find((x) => x.name === t.folder.title);
      const links = t.links.filter(m);
      sections.push(foldSection({
        key: `topic:${t.folder.title}`, label: t.folder.title, count: links.length, color: topicColor(topic),
        head: h('header', { class: 'win-head topic-head', style: `--tc:${topicColor(topic)}` },
          h('h3', {}, h('span', { class: 'dot' }), t.folder.title),
          h('span', { class: 'muted' }, plural(t.links.length, 'enlace', 'enlaces')),
          h('button', { class: 'btn small', onclick: (e) => openFolder(t.folder.id, t.links.length, e.currentTarget) }, 'Abrir todo')),
        cards: () => links.map((l) => archiveCard(l, thumbs[l.url])),
      }));
    }
  }

  const loose = data.loose.filter(m);
  if (loose.length) {
    sections.push(foldSection({
      key: 'aloose', label: 'Sueltos', count: loose.length,
      head: h('header', { class: 'win-head' }, h('h3', {}, 'Sueltos en la carpeta')),
      cards: () => loose.map((l) => archiveCard(l, thumbs[l.url])),
    }));
  }
  if (!sections.length) sections.push(h('div', { class: 'empty' }, h('p', {}, 'Nada en el archivo coincide con la búsqueda.')));
  const nav = enhanceSections(sections);
  detail.replaceChildren(head, ...(nav ? [nav] : []), ...sections);
}

// ---------- secciones plegables y navegador ----------

let collapsed = new Set();
try { collapsed = new Set(JSON.parse(localStorage.getItem('collapsed') || '[]')); } catch {}
const saveCollapsed = () => {
  try { localStorage.setItem('collapsed', JSON.stringify([...collapsed].slice(-500))); } catch {}
};

/** Sección plegable; las tarjetas se generan solo al desplegarla. */
function foldSection({ key, label, count, color, head, cards }) {
  const grid = h('div', { class: 'grid' });
  const sec = h('section', {
    class: 'window', 'data-key': key, 'data-label': label, 'data-count': String(count), 'data-color': color || null,
  }, head, grid);
  sec._fill = () => {
    if (sec._filled) return;
    grid.replaceChildren(...cards());
    sec._filled = true;
  };
  if (!collapsed.has(key)) sec._fill();
  return sec;
}

function setCollapsed(sec, on) {
  if (!on) sec._fill?.();
  sec.classList.toggle('collapsed', on);
  sec.querySelector('.chev')?.setAttribute('aria-expanded', String(!on));
  if (on) collapsed.add(sec.dataset.key); else collapsed.delete(sec.dataset.key);
}

let navObserver = null;

/** Añade el plegado a las secciones y devuelve la barra de navegación (o null). */
function enhanceSections(list) {
  const secs = list.filter((s) => s?.dataset?.key);
  for (const sec of secs) {
    const head = sec.querySelector('.win-head');
    const chev = h('button', { class: 'chev', 'aria-label': 'Plegar o desplegar', 'aria-expanded': 'true' }, '▾');
    head.prepend(chev);
    head.classList.add('foldable');
    head.addEventListener('click', (e) => {
      const btn = e.target.closest('button, a, input');
      if (btn && btn !== chev) return; // los botones de la cabecera hacen lo suyo
      setCollapsed(sec, !sec.classList.contains('collapsed'));
      saveCollapsed();
    });
    if (collapsed.has(sec.dataset.key)) setCollapsed(sec, true);
  }
  navObserver?.disconnect();
  if (secs.length < 2) return null;

  const chips = secs.map((sec) =>
    h('button', {
      class: 'nchip', title: `Ir a «${sec.dataset.label}»`,
      style: sec.dataset.color ? `--tc:${sec.dataset.color}` : null,
      onclick: () => {
        setCollapsed(sec, false);
        saveCollapsed();
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    },
      sec.dataset.color ? h('span', { class: 'dot' }) : null,
      h('span', { class: 'nlabel' }, sec.dataset.label),
      h('span', { class: 'ncount' }, sec.dataset.count)));

  const all = (on) => { for (const s of secs) setCollapsed(s, on); saveCollapsed(); };
  const nav = h('nav', { class: 'tnav', 'aria-label': 'Ir a una sección' },
    h('div', { class: 'tnav-chips' }, ...chips),
    h('div', { class: 'tnav-actions' },
      h('button', { class: 'btn small ghost', title: 'Plegar todas las secciones', onclick: () => all(true) }, 'Plegar todo'),
      h('button', { class: 'btn small ghost', title: 'Desplegar todas las secciones', onclick: () => all(false) }, 'Desplegar todo')));

  // Resalta en la barra la sección que estás viendo
  navObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const i = secs.indexOf(en.target);
      chips.forEach((c, j) => c.classList.toggle('on', j === i));
    }
  }, { rootMargin: '-150px 0px -65% 0px' });
  secs.forEach((s) => navObserver.observe(s));
  return nav;
}

// Refresco cuando cambian los marcadores (también los que llegan de otros equipos)
let bmTimer;
const onBookmarks = () => {
  clearTimeout(bmTimer);
  bmTimer = setTimeout(() => { if (selected === ARCHIVE) renderDetail(); else archiveCount = null; }, 400);
};
for (const ev of ['onCreated', 'onRemoved', 'onChanged', 'onMoved']) chrome.bookmarks?.[ev]?.addListener(onBookmarks);

async function renderDetail() {
  const token = ++renderToken;
  const detail = $('#detail');
  document.querySelector('.seg').hidden = selected === ARCHIVE;
  if (selected === ARCHIVE) return renderArchive(token);
  const meta = sessions.find((s) => s.id === selected);
  if (!meta) {
    detail.replaceChildren(
      h('div', { class: 'empty' },
        h('h2', {}, 'Sin sesiones todavía'),
        h('p', {}, 'Guarda tus pestañas con el botón «Guardar ahora» o con Alt+Mayús+S.')),
    );
    return;
  }

  let session, shots;
  try {
    [session, shots] = await Promise.all([getData(meta), store.getShots(meta.id), refreshLive()]);
  } catch (e) {
    if (token !== renderToken) return;
    detail.replaceChildren(h('div', { class: 'error' }, e.message));
    return;
  }
  if (token !== renderToken) return;

  const q = query.toLowerCase();
  const nameInput = h('input', {
    class: 'name-input', value: meta.name, maxlength: '80', 'aria-label': 'Nombre de la sesión',
    onkeydown: (e) => e.key === 'Enter' && e.currentTarget.blur(),
    onchange: async (e) => {
      try { await store.renameSession(meta, e.target.value); send('cloudSoon').catch(() => {}); } catch (err) { toast(err.message, 'error'); }
    },
  });

  const head = h('div', { class: 'd-head' },
    h('div', { class: 'd-title' },
      nameInput,
      h('div', { class: 'd-meta' },
        whereBadge(meta.where),
        h('span', {}, fmtDate(meta.updated || meta.created)),
        meta.device ? h('span', {}, '· ' + meta.device) : null,
        h('span', {}, `· ${plural(meta.windows, 'ventana', 'ventanas')} · ${plural(meta.tabs, 'pestaña', 'pestañas')}`),
        h('span', {}, `· ${Object.keys(shots).length} miniaturas`))),
    h('div', { class: 'd-actions' },
      view === 'topics'
        ? h('button', {
          class: 'btn primary',
          title: 'Una sola ventana, con un grupo de Chrome por temática y sin duplicados',
          onclick: (e) => restoreThemed(meta, null, e.currentTarget),
        }, 'Restaurar por temáticas')
        : h('button', { class: 'btn primary', onclick: (e) => restore(meta, null, e.currentTarget) }, 'Restaurar todo'),
      h('button', { class: 'btn', onclick: (e) => update(meta, e.currentTarget), title: 'Sustituye el contenido por las pestañas abiertas ahora' }, 'Actualizar con lo abierto'),
      h('button', { class: 'btn', onclick: () => copyLinks(session) }, 'Copiar enlaces'),
      h('button', { class: 'btn', onclick: () => exportSessions([meta]) }, 'Exportar'),
      h('button', { class: 'btn danger', onclick: () => remove(meta) }, 'Eliminar')),
  );

  const notices = [];
  if (meta.where === 'local') {
    notices.push(h('div', { class: 'notice' },
      'Esta sesión solo está en este equipo: no cabía en la cuota de sincronización de Chrome (100 KB en total).'));
  }
  if (!Object.keys(shots).length && meta.thumbs) {
    notices.push(h('div', { class: 'notice' }, 'Las miniaturas se quedan en el equipo donde se guardó la sesión; aquí solo se ven los iconos.'));
  }

  const openWins = view === 'topics' ? [] : matchWindows(session.windows);
  const sections = view === 'topics' ? topicSections(meta, session, shots, q) : session.windows.map((w, wi) => {
    const tabs = w.tabs.map((t, ti) => ({ t, ti })).filter(({ t }) => matches(t, q));
    if (q && !tabs.length) return null;
    const ow = openWins[wi];
    return foldSection({
      key: `win:${meta.id}:${wi}`, label: `V${wi + 1}`, count: tabs.length,
      head: h('header', { class: 'win-head' },
        ow
          ? h('button', {
            class: 'win-title open',
            title: `Ir a esta ventana (abierta ahora con ${plural(ow.tabs.length, 'pestaña', 'pestañas')})`,
            onclick: () => focusWindow(ow),
          }, h('h3', {}, `Ventana ${wi + 1}`), h('span', { class: 'badge open' }, '● Abierta · ir'))
          : h('h3', { title: 'Esta ventana ya no está abierta' }, `Ventana ${wi + 1}`),
        h('span', { class: 'muted' },
          `${plural(w.tabs.length, 'pestaña', 'pestañas')}${w.groups.length ? ` · ${plural(w.groups.length, 'grupo', 'grupos')}` : ''}${w.incognito ? ' · incógnito' : ''}`),
        session.windows.length > 1 || ow
          ? h('button', {
            class: 'btn small',
            title: ow ? 'Abre una copia nueva aunque la ventana siga abierta' : null,
            onclick: (e) => {
              if (ow && !confirm('Esta ventana sigue abierta. ¿Abrir otra copia de todas formas?')) return;
              restore(meta, wi, e.currentTarget);
            },
          }, ow ? 'Abrir copia' : 'Restaurar ventana')
          : null),
      cards: () => tabs.map(({ t, ti }) => tabCard(t, w, wi, ti, shots[`${wi}:${ti}`])),
    });
  });

  const secs = sections.filter(Boolean);
  const nav = enhanceSections(secs);
  detail.replaceChildren(head, ...(nav ? [nav] : []), ...notices, ...secs);
}

function topicSections(meta, session, shots, q) {
  const items = [];
  session.windows.forEach((w, wi) =>
    w.tabs.forEach((t, ti) => { if (matches(t, q)) items.push({ t, w, wi, ti }); }));
  return topics.bucketize(items, classify, tstate.topics, (x) => x.t).map((b) => {
    const color = topicColor(b.topic.id === topics.UNCLASSIFIED.id ? null : b.topic);
    return foldSection({
      key: `topic:${b.topic.name}`, label: b.topic.name, count: b.items.length, color,
      head: h('header', { class: 'win-head topic-head', style: `--tc:${color}` },
        h('h3', {}, h('span', { class: 'dot' }), b.topic.name),
        h('span', { class: 'muted' }, plural(b.items.length, 'pestaña', 'pestañas')),
        h('button', {
          class: 'btn small',
          title: 'Abre estas pestañas en una ventana nueva',
          onclick: (e) => restoreThemed(meta, b.topic.id, e.currentTarget),
        }, 'Abrir en ventana')),
      cards: () => b.items.map(({ t, w, wi, ti }) => tabCard(t, w, wi, ti, shots[`${wi}:${ti}`])),
    });
  });
}

// ---------- acciones ----------

async function restore(meta, windowIndex, btn) {
  btn.disabled = true;
  try {
    const r = await send('restore', { id: meta.id, windowIndex });
    toast(r.failed ? `Abiertas ${r.opened} pestañas; ${r.failed} no se pudieron abrir` : `Abiertas ${r.opened} pestañas`, r.failed ? 'error' : 'ok');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function restoreThemed(meta, topicId, btn) {
  btn.disabled = true;
  try {
    const r = await send('restore', { id: meta.id, themed: true, topicId });
    toast(r.failed ? `Abiertas ${r.opened} pestañas; ${r.failed} no se pudieron abrir` : `Abiertas ${r.opened} pestañas`, r.failed ? 'error' : 'ok');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function update(meta, btn) {
  if (!confirm(`¿Sustituir «${meta.name}» por las pestañas abiertas ahora?`)) return;
  btn.disabled = true;
  try {
    await send('save', { id: meta.id, name: meta.name });
    toast('Sesión actualizada');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function remove(meta) {
  if (!confirm(`¿Eliminar «${meta.name}»? Se borrará también en tus otros equipos.`)) return;
  await store.deleteSession(meta);
  cache.delete(meta.id);
  send('cloudSoon').catch(() => {});
  toast('Sesión eliminada');
}

async function copyLinks(session) {
  const text = session.windows
    .map((w, i) => `## Ventana ${i + 1}\n` + w.tabs.map((t) => `- [${(t.title || t.url).replace(/[[\]]/g, '')}](${t.url})`).join('\n'))
    .join('\n\n');
  await navigator.clipboard.writeText(text);
  toast('Enlaces copiados en Markdown');
}

function download(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function exportSessions(metas) {
  if (!metas.length) return toast('No hay sesiones que exportar', 'error');
  const list = [];
  for (const m of metas) {
    try {
      const s = await getData(m);
      list.push({ name: m.name, created: m.created, updated: m.updated, device: m.device, windows: s.windows });
    } catch {}
  }
  const data = { format: 'tab-saver', version: 1, exported: new Date().toISOString(), sessions: list };
  download(JSON.stringify(data, null, 2), `tab-saver-${new Date().toISOString().slice(0, 10)}.json`);
}

function normalizeWindows(windows) {
  if (!Array.isArray(windows)) throw new Error('Formato no válido');
  return windows
    .map((w) => ({
      state: ['normal', 'maximized', 'fullscreen', 'minimized'].includes(w.state) ? w.state : 'normal',
      focused: !!w.focused,
      incognito: !!w.incognito,
      bounds: null,
      groups: Array.isArray(w.groups)
        ? w.groups.map((g) => ({ title: String(g.title || ''), color: GROUP_COLORS[g.color] ? g.color : 'grey', collapsed: !!g.collapsed }))
        : [],
      tabs: (Array.isArray(w.tabs) ? w.tabs : [])
        .filter((t) => t && typeof t.url === 'string' && t.url)
        .map((t) => ({
          url: t.url, title: String(t.title || t.url), pinned: !!t.pinned, active: !!t.active,
          group: Number.isInteger(t.group) ? t.group : -1,
        })),
    }))
    .filter((w) => w.tabs.length);
}

async function importFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es JSON válido'); }
  if (data?.format !== 'tab-saver' || !Array.isArray(data.sessions)) throw new Error('No es una exportación de Tab Saver');
  const dev = await store.getDevice();
  let n = 0, local = 0;
  for (const s of data.sessions) {
    const windows = normalizeWindows(s.windows);
    if (!windows.length) continue;
    const meta = await store.saveSession({
      id: store.newId(),
      name: String(s.name || 'Importada').slice(0, 80),
      created: Number(s.created) || Date.now(),
      device: s.device || dev.deviceName,
      deviceId: '',
      windows,
    });
    n++;
    if (meta.where === 'local') local++;
  }
  toast(`Importadas ${n} sesiones${local ? ` (${local} solo en local)` : ''}`);
}

// ---------- ajustes ----------

async function openSettings() {
  const [s, dev] = await Promise.all([store.getSettings(), store.getDevice()]);
  $('#sDevice').value = dev.deviceName;
  $('#sAutoCapture').checked = s.autoCapture;
  $('#sIncludeDiscarded').checked = s.includeDiscarded;
  $('#sLazy').checked = s.lazyRestore;
  $('#sPreferSync').checked = s.preferSync;
  $('#sAutosave').value = String(s.autosaveMinutes);
  $('#sSuspend').value = String(s.suspendAfterMinutes);
  $('#sArchiveDays').value = String(s.archiveAfterDays);
  $('#sStaleDays').value = String(s.staleDays);
  $('#sMaxTabs').value = String(s.maxTabsPerWindow);
  $('#sExcluded').value = (s.excludedDomains || []).join('\n');
  $('#sRootName').value = s.rootName;
  $('#sRootLocation').value = s.rootLocation;
  $('#sRemoveOnReopen').checked = s.removeOnReopen;
  $('#sOg').checked = s.ogPreviews;
  $('#sOther').checked = s.warnOtherDevices;
  $('#sWebClientId').value = s.driveWebClientId || '';
  $('#redirectUri').textContent = chrome.identity?.getRedirectURL?.() || '';
  $('#settings').showModal();
  renderDrive();
}

// ---------- Google Drive ----------

const fmtAgo = (ts) => new Intl.RelativeTimeFormat('es', { numeric: 'auto' })
  .format(-Math.round((Date.now() - ts) / 60000), 'minute');

async function renderDrive() {
  const st = await send('cloudStatus').catch((e) => ({ error: e.message }));
  driveOn = !!st.connected;
  setFirstSource(driveOn ? cloud.getThumb : null);
  const status = $('#driveStatus');
  if (!st.configured) {
    status.textContent = 'Falta configurar el acceso a Google (client_id). En cuanto esté, podrás conectar tu Drive aquí.';
  } else if (!st.connected) {
    status.textContent = 'No conectado. Al conectar, tus sesiones, miniaturas y una copia diaria se guardan en una carpeta oculta de tu propio Google Drive, que solo ve esta extensión.';
  } else {
    status.textContent = st.lastError
      ? `Conectado, pero la última sincronización falló: ${st.lastError}`
      : `Conectado · ${st.lastSync ? 'última sincronización ' + fmtAgo(st.lastSync) : 'sin sincronizar todavía'}${st.lastBackup ? ' · copia del ' + st.lastBackup : ''}`;
  }
  $('#driveConnect').hidden = !!st.connected;
  $('#driveConnect').disabled = !st.configured;
  $('#driveSync').hidden = !st.connected;
  $('#driveDisconnect').hidden = !st.connected;
  $('#driveThumbsRow').hidden = !st.connected;
  $('#driveThumbs').checked = st.thumbs !== false;
  $('#driveBackupsBox').hidden = !st.connected;
}

async function driveAction(btn, fn, ok) {
  btn.disabled = true;
  try {
    const r = await fn();
    if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    renderDrive();
    renderUsage();
  }
}

const syncMsg = (r) => (r?.skipped ? 'Drive no está conectado'
  : `Sincronizado: ${r.uploaded} subidas, ${r.downloaded} descargadas${r.deletedHere || r.deletedThere ? `, ${r.deletedHere + r.deletedThere} borradas` : ''}${r.thumbsUploaded ? ` · ${r.thumbsUploaded} miniaturas subidas` : ''}`);

function bindDrive() {
  $('#driveConnect').addEventListener('click', (e) => driveAction(e.currentTarget, () => send('cloudConnect'), syncMsg));
  $('#driveSync').addEventListener('click', (e) => driveAction(e.currentTarget, () => send('cloudSync'), syncMsg));
  $('#driveDisconnect').addEventListener('click', (e) => {
    if (!confirm('¿Desconectar Google Drive en este equipo? Lo que ya está en tu Drive no se borra.')) return;
    driveAction(e.currentTarget, () => send('cloudDisconnect'), 'Drive desconectado');
  });
  $('#driveThumbs').addEventListener('change', (e) => send('cloudThumbs', { on: e.target.checked }).catch(() => {}));
  $('#sWebClientId').addEventListener('change', (e) =>
    store.setSettings({ driveWebClientId: e.target.value.trim() }).then(renderDrive));
  $('#driveBackupsBox').addEventListener('toggle', async (e) => {
    if (!e.target.open) return;
    const ul = $('#driveBackups');
    ul.replaceChildren(h('li', { class: 'muted' }, 'Cargando…'));
    try {
      const list = await send('cloudBackups');
      ul.replaceChildren(...(list.length ? list.map((b) =>
        h('li', {},
          h('span', {}, `${b.day} · ${fmtBytes(b.size)}`),
          h('button', {
            type: 'button', class: 'btn small',
            onclick: (ev) => {
              if (!confirm(`¿Restaurar la copia del ${b.day}? Se recuperan sus sesiones (sustituyendo las del mismo nombre interno) y sus temáticas.`)) return;
              driveAction(ev.currentTarget, () => send('cloudRestore', { id: b.id }),
                (r) => `Restauradas ${r.sessions} sesiones y ${r.topics} temáticas de la copia del ${r.day}`);
            },
          }, 'Restaurar'))) : [h('li', { class: 'muted' }, 'Todavía no hay copias.')]));
    } catch (err) {
      ul.replaceChildren(h('li', { class: 'error' }, err.message));
    }
  });
}

/** Renombra o mueve la carpeta del archivo cuando cambian esos ajustes. */
async function moveRoot(patch) {
  const root = await archive.getRoot(false); // con los ajustes antiguos
  await store.setSettings(patch);
  settings = await store.getSettings();
  if (!root) return;
  if (patch.rootName) await chrome.bookmarks.update(root.id, { title: patch.rootName });
  if (patch.rootLocation) {
    const [tree] = await chrome.bookmarks.getTree();
    const kids = tree.children || [];
    const type = patch.rootLocation === 'other' ? 'other' : 'bookmarks-bar';
    const c = kids.filter((k) => k.folderType === type);
    const target = (c.find((k) => k.syncing) || c[0] || kids[type === 'other' ? 1 : 0])?.id;
    if (target) await chrome.bookmarks.move(root.id, { parentId: target });
  }
}

function bindSettings() {
  const save = (patch) => store.setSettings(patch)
    .then(async () => { settings = await store.getSettings(); })
    .catch((e) => toast(e.message, 'error'));
  $('#sSuspend').addEventListener('change', (e) => save({ suspendAfterMinutes: Number(e.target.value) }));
  $('#sArchiveDays').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (v && !confirm(`Las pestañas que lleves ${plural(v, 'día', 'días')} sin usar se archivarán y se cerrarán solas (las podrás reabrir desde el popup o el archivo). ¿Activarlo?`)) {
      e.target.value = String(settings.archiveAfterDays);
      return;
    }
    save({ archiveAfterDays: v });
  });
  $('#sStaleDays').addEventListener('change', (e) => save({ staleDays: Number(e.target.value) }));
  $('#sMaxTabs').addEventListener('change', (e) => save({ maxTabsPerWindow: Number(e.target.value) }));
  $('#sExcluded').addEventListener('change', (e) =>
    save({ excludedDomains: lines(e.target.value).map((d) => topics.cleanDomain(d)).filter(Boolean) }));
  $('#sRootName').addEventListener('change', (e) => {
    const v = e.target.value.trim();
    if (!v) { e.target.value = settings.rootName; return; }
    moveRoot({ rootName: v }).catch((err) => toast(err.message, 'error'));
  });
  $('#sRootLocation').addEventListener('change', (e) => moveRoot({ rootLocation: e.target.value }).catch((err) => toast(err.message, 'error')));
  $('#sRemoveOnReopen').addEventListener('change', (e) => save({ removeOnReopen: e.target.checked }));
  $('#sOg').addEventListener('change', (e) => save({ ogPreviews: e.target.checked }));
  $('#sOther').addEventListener('change', (e) => save({ warnOtherDevices: e.target.checked }));
  $('#sAutoCapture').addEventListener('change', (e) => save({ autoCapture: e.target.checked }));
  $('#sIncludeDiscarded').addEventListener('change', (e) => save({ includeDiscarded: e.target.checked }));
  $('#sLazy').addEventListener('change', (e) => save({ lazyRestore: e.target.checked }));
  $('#sPreferSync').addEventListener('change', (e) => save({ preferSync: e.target.checked }));
  $('#sAutosave').addEventListener('change', (e) => save({ autosaveMinutes: Number(e.target.value) }));
  $('#sDevice').addEventListener('change', (e) => store.setDeviceName(e.target.value));
  $('#clearThumbs').addEventListener('click', async () => {
    if (!confirm('¿Borrar todas las miniaturas guardadas en este equipo?')) return;
    await store.clearThumbnails();
    toast('Miniaturas borradas');
    renderDetail();
    renderUsage();
  });
}

// ---------- editor de temáticas ----------

let draft = null;
let commitChain = Promise.resolve();
const lines = (s) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

function commit() {
  const snap = { topics: structuredClone(draft.topics), ignore: [...draft.ignore] };
  commitChain = commitChain
    .then(() => topics.saveTopics(snap.topics, snap.ignore))
    .catch((e) => toast('No se pudieron guardar las temáticas: ' + e.message, 'error'));
  return commitChain;
}

async function openTopics() {
  await loadTopics();
  draft = structuredClone(tstate);
  renderTopicsEditor();
  const dlg = $('#topicsDlg');
  if (!dlg.open) dlg.showModal();
}

function moveTopic(i, d) {
  const j = i + d;
  if (j < 0 || j >= draft.topics.length) return;
  [draft.topics[i], draft.topics[j]] = [draft.topics[j], draft.topics[i]];
  commit();
  renderTopicsEditor();
}

function renderTopicsEditor() {
  $('#topicsList').replaceChildren(
    ...draft.topics.map((tp, i) =>
      h('div', { class: 'topic-row' },
        h('div', { class: 'topic-top' },
          h('input', {
            class: 'input', value: tp.name, maxlength: '40', 'aria-label': 'Nombre',
            onchange: (e) => { tp.name = e.target.value.trim() || tp.name; commit(); },
          }),
          h('div', { class: 'swatches' },
            ...topics.TOPIC_COLORS.map((c) =>
              h('button', {
                type: 'button', class: 'swatch', title: c, style: `--tc:${GROUP_COLORS[c]}`,
                'aria-pressed': String(tp.color === c),
                onclick: () => { tp.color = c; commit(); renderTopicsEditor(); },
              }))),
          h('button', { type: 'button', class: 'btn small ghost', title: 'Subir', disabled: i === 0, onclick: () => moveTopic(i, -1) }, '↑'),
          h('button', { type: 'button', class: 'btn small ghost', title: 'Bajar', disabled: i === draft.topics.length - 1, onclick: () => moveTopic(i, 1) }, '↓'),
          h('button', {
            type: 'button', class: 'btn small danger',
            onclick: () => {
              if (!confirm(`¿Eliminar la temática «${tp.name}»?`)) return;
              draft.topics.splice(i, 1);
              commit();
              renderTopicsEditor();
            },
          }, 'Eliminar')),
        h('div', { class: 'topic-rules' },
          h('label', {}, 'Dominios (uno por línea; vale ruta: google.com/maps)',
            h('textarea', {
              class: 'input', spellcheck: 'false',
              onchange: (e) => { tp.domains = lines(e.target.value); commit(); },
            }, tp.domains.join('\n'))),
          h('label', {}, 'Palabras clave (título o URL)',
            h('textarea', {
              class: 'input', spellcheck: 'false',
              onchange: (e) => { tp.keywords = lines(e.target.value); commit(); },
            }, tp.keywords.join('\n')))),
      )),
  );
  $('#ignoredBox').replaceChildren(
    draft.ignore.length
      ? h('div', { class: 'ignored' }, 'Dominios marcados como «Sin clasificar» (pulsa para quitar): ',
        ...draft.ignore.map((d) =>
          h('button', {
            type: 'button', class: 'btn small',
            onclick: () => { draft.ignore = draft.ignore.filter((x) => x !== d); commit(); renderTopicsEditor(); },
          }, d + ' ✕')))
      : '',
  );
}

$('#topicsBtn').addEventListener('click', openTopics);
$('#topicsClose').addEventListener('click', () => $('#topicsDlg').close());
$('#topicsDlg').addEventListener('close', () => {
  if (location.hash === '#topics') history.replaceState(null, '', selected ? '#' + selected : location.pathname);
});
$('#topicAdd').addEventListener('click', () => {
  const used = new Set(draft.topics.map((t) => t.color));
  draft.topics.push({
    id: 't' + store.newId(),
    name: 'Nueva temática',
    color: topics.TOPIC_COLORS.find((c) => !used.has(c) && c !== 'grey') || 'grey',
    domains: [],
    keywords: [],
  });
  commit();
  renderTopicsEditor();
  const inputs = document.querySelectorAll('#topicsList .topic-top .input');
  const last = inputs[inputs.length - 1];
  last?.focus();
  last?.select();
});
$('#topicsReset').addEventListener('click', async () => {
  if (!confirm('¿Volver a las temáticas predeterminadas? Se perderán tus cambios en todos tus equipos.')) return;
  await commitChain;
  await topics.resetTopics();
  await openTopics();
});

// ---------- selector de vista ----------

function renderSeg() {
  for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-selected', String(b.dataset.view === view));
}
for (const b of document.querySelectorAll('.seg button')) {
  b.addEventListener('click', () => {
    view = b.dataset.view;
    try { localStorage.setItem('view', view); } catch {}
    renderSeg();
    renderDetail();
  });
}
renderSeg();

// ---------- arranque ----------

$('#saveNow').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const meta = await send('save', {});
    selected = meta.id;
    toast(meta.where === 'sync' ? `Guardadas ${meta.tabs} pestañas · sincronizada${meta.evicted?.length ? ` (${plural(meta.evicted.length, 'sesión antigua pasa', 'sesiones antiguas pasan')} a solo local)` : ''}` : `Guardadas ${meta.tabs} pestañas · solo local`);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});
$('#importBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) importFile(f).catch((err) => toast(err.message, 'error'));
});
$('#exportAll').addEventListener('click', () => exportSessions(sessions));
$('#settingsBtn').addEventListener('click', openSettings);
bindSettings();
bindDrive();

let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    query = e.target.value.trim();
    renderList();
    renderDetail();
  }, 180);
});

window.addEventListener('hashchange', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id === 'topics') openTopics();
  else if (id && id !== selected) select(id);
});

// Refresca cuando llegan cambios (también desde otros equipos vía sync)
let refreshTimer;
let topicsTimer;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith('topic'))) {
    clearTimeout(topicsTimer);
    topicsTimer = setTimeout(() => loadTopics().then(renderDetail), 250);
  }
  const relevant = Object.keys(changes).some((k) => k.startsWith('m:') || k.startsWith('d:') || k.startsWith('shots:'));
  if (!relevant) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (document.activeElement?.classList.contains('name-input')) return;
    loadSessions();
  }, 300);
});

store.getSettings().then((s) => { settings = s; })
  .then(() => send('cloudStatus').then((st) => { driveOn = !!st.connected; setFirstSource(driveOn ? cloud.getThumb : null); }).catch(() => {}))
  .then(loadTopics).then(loadSessions).then(() => {
  if (initialHash === 'topics') openTopics();
});
