import * as store from './lib/store.js';
import {
  $, h, send, fmtDate, fmtBytes, plural, host, favicon, toast, whereBadge, GROUP_COLORS,
} from './lib/ui.js';
import * as topics from './lib/topics.js';

const initialHash = decodeURIComponent(location.hash.slice(1));
let sessions = [];
let selected = initialHash && initialHash !== 'topics' ? initialHash : null;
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
  if (!sessions.find((s) => s.id === selected)) selected = sessions[0]?.id || null;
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

function closeMenu() {
  $('#menu').hidden = true;
}

function openTopicMenu(anchor, tab) {
  const menu = $('#menu');
  const domain = topics.domainOf(tab.url);
  if (!domain) return toast('Esta pestaña no tiene un dominio que clasificar', 'error');
  const cur = classify(tab);
  const pick = async (id, name) => {
    closeMenu();
    try {
      await topics.assignDomain(domain, id);
      toast(`${domain} → ${name}`);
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
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - mw - 8)) + 'px';
  menu.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
}

document.addEventListener('click', (e) => { if (!$('#menu').contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
window.addEventListener('scroll', closeMenu, true);
window.addEventListener('resize', closeMenu);

// ---------- ventanas y pestañas que siguen abiertas ----------

// Una sesión guardada no conserva los IDs de Chrome (cambian al reiniciar),
// así que se busca la ventana abierta cuyas URLs más se parecen a la guardada.
let live = { windows: [], byUrl: new Map() };
const MATCH_MIN = 0.4; // índice de Jaccard mínimo para considerar que es "la misma" ventana

async function refreshLive() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }).catch(() => []);
  const byUrl = new Map();
  for (const w of wins) for (const t of w.tabs) if (t.url && !byUrl.has(t.url)) byUrl.set(t.url, t);
  live = { windows: wins, byUrl };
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
    h('div', { class: 'thumb' },
      img
        ? h('img', { src: img, alt: '', loading: 'lazy' })
        : h('div', { class: 'ph' }, h('img', { src: favicon(t.url, 64), alt: '' }))),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-title' },
        h('img', { class: 'fav', src: favicon(t.url, 32), alt: '' }),
        h('span', {}, t.title || t.url)),
      h('div', { class: 'card-meta' },
        topicChip(t),
        g ? h('span', { class: 'gchip' }, g.title || 'Grupo') : null,
        t.pinned ? h('span', { class: 'pin' }, '📌') : null,
        h('span', { class: 'host' }, host(t.url)),
        openTab ? h('span', { class: 'open-dot', title: 'Abierta ahora' }) : null)),
  );
}

async function renderDetail() {
  const token = ++renderToken;
  const detail = $('#detail');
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
      try { await store.renameSession(meta, e.target.value); } catch (err) { toast(err.message, 'error'); }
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
    return h('section', { class: 'window' },
      h('header', { class: 'win-head' },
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
      h('div', { class: 'grid' }, ...tabs.map(({ t, ti }) => tabCard(t, w, wi, ti, shots[`${wi}:${ti}`]))),
    );
  });

  detail.replaceChildren(head, ...notices, ...sections.filter(Boolean));
}

function topicSections(meta, session, shots, q) {
  const items = [];
  session.windows.forEach((w, wi) =>
    w.tabs.forEach((t, ti) => { if (matches(t, q)) items.push({ t, w, wi, ti }); }));
  return topics.bucketize(items, classify, tstate.topics, (x) => x.t).map((b) =>
    h('section', { class: 'window' },
      h('header', { class: 'win-head topic-head', style: `--tc:${topicColor(b.topic.id === topics.UNCLASSIFIED.id ? null : b.topic)}` },
        h('h3', {}, h('span', { class: 'dot' }), b.topic.name),
        h('span', { class: 'muted' }, plural(b.items.length, 'pestaña', 'pestañas')),
        h('button', {
          class: 'btn small',
          title: 'Abre estas pestañas en una ventana nueva',
          onclick: (e) => restoreThemed(meta, b.topic.id, e.currentTarget),
        }, 'Abrir en ventana')),
      h('div', { class: 'grid' }, ...b.items.map(({ t, w, wi, ti }) => tabCard(t, w, wi, ti, shots[`${wi}:${ti}`]))),
    ));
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
  $('#settings').showModal();
}

function bindSettings() {
  const save = (patch) => store.setSettings(patch).catch((e) => toast(e.message, 'error'));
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
    toast(meta.where === 'sync' ? `Guardadas ${meta.tabs} pestañas · sincronizada` : `Guardadas ${meta.tabs} pestañas · solo local`);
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

loadTopics().then(loadSessions).then(() => {
  if (initialHash === 'topics') openTopics();
});
