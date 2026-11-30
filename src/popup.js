import * as store from './lib/store.js';
import {
  $, h, send, fmtDate, fmtBytes, plural, toast, whereBadge, openManager, favicon, host, GROUP_COLORS,
} from './lib/ui.js';

const nameEl = $('#name');
const captureEl = $('#captureAll');
const saveBtn = $('#save');
let stats = null;

try { captureEl.checked = localStorage.getItem('captureAll') === '1'; } catch {}
captureEl.addEventListener('change', () => {
  try { localStorage.setItem('captureAll', captureEl.checked ? '1' : '0'); } catch {}
});

const ago = (ts) => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'ahora';
  if (m < 60) return `hace ${m} min`;
  const hh = Math.round(m / 60);
  if (hh < 24) return `hace ${hh} h`;
  return `hace ${Math.round(hh / 24)} d`;
};

// ---------- memoria y archivo ----------

async function renderStats() {
  stats = await send('stats');
  $('#current').textContent =
    `${plural(stats.tabs, 'pestaña', 'pestañas')} · ${stats.discarded} suspendidas`;
  $('#staleN').textContent = stats.stale ? `(${stats.stale})` : '';
  $('#archiveStale').title = `Archiva por temática las pestañas sin usar desde hace más de ${plural(stats.staleDays, 'día', 'días')}`;
  $('#archiveStale').disabled = !stats.stale;
  $('#dupN').textContent = stats.dups ? `(${stats.dups})` : '';
  $('#closeDups').disabled = !stats.dups;

  const other = $('#closeOther');
  other.hidden = !stats.other;
  if (stats.other) {
    other.textContent = `Cerrar ${plural(stats.other, 'pestaña abierta', 'pestañas abiertas')} también en ${stats.otherDevices.join(', ')}`;
  }

  const lock = $('#lock');
  const lockable = /^(https?|file|ftp):/i.test(stats.currentUrl);
  lock.disabled = !lockable;
  lock.checked = stats.currentLocked;

  const { suspendAfterMinutes: sm, archiveAfterDays: ad } = stats.settings;
  const parts = [];
  parts.push(sm ? `Suspende tras ${sm >= 60 ? plural(sm / 60, 'hora', 'horas') : sm + ' min'} sin uso` : 'Suspensión automática desactivada');
  parts.push(ad ? `archiva tras ${plural(ad, 'día', 'días')}` : 'archivado automático desactivado');
  $('#autoInfo').textContent = parts.join(' · ') + '. Cámbialo en Ajustes del gestor.';

  // Archivadas hace poco
  const box = $('#recentBox');
  box.hidden = !stats.recent.length && !stats.lastArchive;
  $('#undo').hidden = !stats.lastArchive;
  if (stats.lastArchive) {
    $('#undo').title = `Reabre las ${stats.lastArchive.count} pestañas del último archivado (${stats.lastArchive.reason}, ${ago(stats.lastArchive.ts)})`;
  }
  $('#recent').replaceChildren(
    ...stats.recent.map((r) =>
      h('li', { class: 'item' },
        h('img', { class: 'fav', src: favicon(r.url, 32), alt: '' }),
        h('button', {
          class: 'item-main', title: `Reabrir\n${r.url}`,
          onclick: (e) => run(e.currentTarget, async () => { await send('reopen', { urls: [r.url] }); }),
        },
          h('span', { class: 'item-name' }, r.title),
          h('span', { class: 'item-meta' }, `${host(r.url)} · ${ago(r.ts)}`)),
      )),
  );
}

async function run(btn, fn, okMsg) {
  if (btn) btn.disabled = true;
  try {
    const r = await fn();
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
    renderStats().catch(() => {});
    renderTopicsOpen().catch(() => {});
  }
}

$('#archiveWindow').addEventListener('click', (e) =>
  run(e.currentTarget, () => send('archiveWindow', { windowId: stats.currentWindowId }),
    (r) => `Ventana archivada: «${r.folderTitle}» (${plural(r.count, 'pestaña', 'pestañas')})`));

$('#archiveStale').addEventListener('click', (e) => {
  if (!confirm(`¿Archivar y cerrar ${plural(stats.stale, 'pestaña vieja', 'pestañas viejas')}? Podrás deshacerlo.`)) return;
  run(e.currentTarget, () => send('archiveStale'), (r) => `Archivadas ${r.count} por temática${r.skipped ? ` (${r.skipped} ya estaban)` : ''}`);
});

$('#suspendNow').addEventListener('click', (e) =>
  run(e.currentTarget, () => send('suspendNow'), (r) => `${plural(r.suspended, 'pestaña suspendida', 'pestañas suspendidas')}`));

$('#closeDups').addEventListener('click', (e) =>
  run(e.currentTarget, () => send('closeDuplicates'), (r) => `${plural(r.closed, 'duplicada cerrada', 'duplicadas cerradas')}`));

$('#closeOther').addEventListener('click', (e) => {
  if (!confirm(`¿Cerrar aquí ${plural(stats.other, 'pestaña', 'pestañas')} que ya tienes abiertas en ${stats.otherDevices.join(', ')}?`)) return;
  run(e.currentTarget, () => send('closeOnOther'), (r) => `${plural(r.closed, 'pestaña cerrada', 'pestañas cerradas')}`);
});

$('#lock').addEventListener('change', (e) =>
  run(null, () => send('toggleLock', { url: stats.currentUrl }), (r) => (r.locked ? 'Esta página no se archivará nunca' : 'Bloqueo quitado')));

$('#undo').addEventListener('click', (e) =>
  run(e.currentTarget, () => send('undoArchive'), (r) => `Reabiertas ${r.count} pestañas`));

// ---------- temáticas abiertas ----------

let maxPerWindow = 25;

async function renderTopicsOpen() {
  const [list, settings] = await Promise.all([send('openTopics'), store.getSettings()]);
  maxPerWindow = settings.maxTabsPerWindow || 25;
  const ul = $('#topicsOpen');
  if (!list.length) {
    ul.replaceChildren(h('li', { class: 'empty' }, 'No hay pestañas abiertas que clasificar.'));
    return;
  }
  ul.replaceChildren(...list.map((t) => {
    const none = t.id === '_none';
    const need = Math.ceil(t.count / maxPerWindow);
    return h('li', { class: 'trow', style: `--tc:${none ? 'var(--muted)' : GROUP_COLORS[t.color] || GROUP_COLORS.grey}` },
      h('span', { class: 'dot' }),
      h('span', { class: 'tname', title: t.name }, t.name),
      h('span', { class: 'tcount', title: `${t.count} pestañas repartidas en ${plural(t.windows, 'ventana', 'ventanas')}` },
        `${t.count} · ${t.windows} v.`),
      none ? null : h('button', {
        class: 'btn', title: `Juntar estas ${t.count} pestañas en ${plural(need, 'ventana', 'ventanas')} de hasta ${maxPerWindow}`,
        onclick: (e) => run(e.currentTarget, () => send('organizeTopic', { topicId: t.id }),
          (r) => `${t.name}: ${plural(r.windows, 'ventana', 'ventanas')} (${r.moved} pestañas movidas)`),
      }, 'Ventanas'),
      h('button', {
        class: 'btn', title: `Guardar estas ${t.count} pestañas en el archivo («${t.name}») y cerrarlas`,
        onclick: (e) => {
          if (!confirm(`¿Archivar y cerrar las ${t.count} pestañas de «${t.name}»? Las reabres desde el archivo cuando las necesites (o deshaces ahora).`)) return;
          run(e.currentTarget, () => send('archiveTopic', { topicId: t.id }),
            (r) => `Archivadas ${r.count} pestañas de ${t.name}${r.skipped ? ` (${r.skipped} ya estaban)` : ''}`);
        },
      }, 'Archivar'));
  }));
}

$('#organizeAll').addEventListener('click', (e) => {
  if (!confirm(`¿Repartir todas las temáticas en sus propias ventanas (hasta ${maxPerWindow} pestañas cada una)? Las pestañas sin clasificar se quedan donde están.`)) return;
  run(e.currentTarget, () => send('organizeAll'),
    (r) => `${r.moved} pestañas ordenadas en ${plural(r.windows, 'ventana', 'ventanas')} (${plural(r.topics, 'temática', 'temáticas')})`);
});

// ---------- temáticas ----------

$('#groupTopics').addEventListener('click', (e) => run(e.currentTarget, () => send('groupTopics'),
  (r) => (r.groups ? `${r.grouped} pestañas en ${plural(r.groups, 'grupo', 'grupos')}` : 'Nada que agrupar (hace falta al menos 2 pestañas por temática)')));
$('#ungroupTopics').addEventListener('click', (e) => run(e.currentTarget, () => send('ungroupTopics'),
  (r) => `${r.ungrouped} pestañas desagrupadas`));
$('#editTopics').addEventListener('click', () => openManager('topics').then(() => window.close()));

// ---------- sesiones ----------

async function renderList() {
  const sessions = (await store.listSessions()).slice(0, 4);
  const list = $('#list');
  if (!sessions.length) {
    list.replaceChildren(h('li', { class: 'empty' }, 'Aún no hay sesiones guardadas.'));
    return;
  }
  list.replaceChildren(
    ...sessions.map((s) =>
      h('li', { class: 'item' },
        h('button', { class: 'item-main', title: 'Ver en el gestor', onclick: () => openManager(s.id).then(() => window.close()) },
          h('span', { class: 'item-name' }, s.name),
          h('span', { class: 'item-meta' },
            `${fmtDate(s.updated || s.created)} · ${s.tabs} pest. · ${s.windows} vent.${s.device ? ' · ' + s.device : ''}`)),
        whereBadge(s.where),
        h('button', { class: 'btn small', onclick: (e) => restore(s, e.currentTarget) }, 'Restaurar'),
      ),
    ),
  );
}

async function renderUsage() {
  const u = await store.usage();
  const pct = Math.min(100, (u.syncBytes / u.syncQuota) * 100);
  $('#usageText').textContent = `${fmtBytes(u.syncBytes)} de ${fmtBytes(u.syncQuota)}`;
  $('#usageBar').style.width = pct + '%';
  $('#usageMeter').classList.toggle('hot', pct > 80);
}

function showJob(job) {
  const box = $('#job');
  box.hidden = !job;
  saveBtn.disabled = !!job;
  if (!job) return;
  $('#jobLabel').textContent = job.label || 'Trabajando…';
  $('#jobCount').textContent = job.total ? `${job.done}/${job.total}` : '';
  $('#jobBar').style.width = job.total ? `${(job.done / job.total) * 100}%` : '15%';
}

async function restore(s, btn) {
  btn.disabled = true;
  try {
    const r = await send('restore', { id: s.id });
    if (r.failed) toast(`Abiertas ${r.opened}; ${r.failed} no se pudieron abrir`, 'error');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

saveBtn.addEventListener('click', async () => {
  saveBtn.disabled = true;
  try {
    const meta = await send('save', { name: nameEl.value.trim(), captureAll: captureEl.checked });
    nameEl.value = '';
    toast(meta.where === 'sync'
      ? `Guardadas ${meta.tabs} pestañas · sincronizada${meta.evicted?.length ? ` (${plural(meta.evicted.length, 'sesión antigua pasa', 'sesiones antiguas pasan')} a solo local)` : ''}`
      : `Guardadas ${meta.tabs} pestañas · solo local (no cabe en sync)`);
    renderList();
    renderUsage();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    saveBtn.disabled = false;
  }
});

nameEl.addEventListener('keydown', (e) => e.key === 'Enter' && saveBtn.click());
$('#cancel').addEventListener('click', () => send('cancel').catch(() => {}));
$('#openManager').addEventListener('click', () => openManager().then(() => window.close()));

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'progress') showJob(msg.job);
});

renderStats().catch((e) => toast(e.message, 'error'));
renderTopicsOpen().catch((e) => toast(e.message, 'error'));
renderList();
renderUsage();
send('job').then(showJob).catch(() => {});
