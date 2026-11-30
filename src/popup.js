import * as store from './lib/store.js';
import { $, h, send, fmtDate, fmtBytes, plural, toast, whereBadge, openManager } from './lib/ui.js';

const nameEl = $('#name');
const captureEl = $('#captureAll');
const saveBtn = $('#save');

try { captureEl.checked = localStorage.getItem('captureAll') === '1'; } catch {}
captureEl.addEventListener('change', () => {
  try { localStorage.setItem('captureAll', captureEl.checked ? '1' : '0'); } catch {}
});

async function renderCurrent() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const tabs = wins.reduce((n, w) => n + w.tabs.length, 0);
  $('#current').textContent = `${plural(wins.length, 'ventana', 'ventanas')} · ${plural(tabs, 'pestaña abierta', 'pestañas abiertas')}`;
}

async function renderList() {
  const sessions = (await store.listSessions()).slice(0, 6);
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
      ? `Guardadas ${meta.tabs} pestañas · sincronizada`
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
async function runBtn(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; }
}
$('#groupTopics').addEventListener('click', (e) => runBtn(e.currentTarget, async () => {
  const r = await send('groupTopics');
  toast(r.groups ? `${r.grouped} pestañas en ${plural(r.groups, 'grupo', 'grupos')}` : 'Nada que agrupar (hace falta al menos 2 pestañas por temática)');
}));
$('#ungroupTopics').addEventListener('click', (e) => runBtn(e.currentTarget, async () => {
  const r = await send('ungroupTopics');
  toast(`${r.ungrouped} pestañas desagrupadas`);
}));
$('#editTopics').addEventListener('click', () => openManager('topics').then(() => window.close()));

$('#cancel').addEventListener('click', () => send('cancel').catch(() => {}));
$('#openManager').addEventListener('click', () => openManager().then(() => window.close()));

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'progress') showJob(msg.job);
});

renderCurrent();
renderList();
renderUsage();
send('job').then(showJob).catch(() => {});
nameEl.focus();
