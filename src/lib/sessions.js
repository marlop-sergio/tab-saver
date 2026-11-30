// Foto del estado actual del navegador y restauración.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ventanas normales con sus pestañas en orden, grupos y estado. */
export async function snapshot() {
  const [wins, focused] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    chrome.windows.getLastFocused().catch(() => null),
  ]);
  const windows = [];
  for (const w of wins) {
    const tabs = (w.tabs || [])
      .slice()
      .sort((a, b) => a.index - b.index)
      .filter((t) => t.url || t.pendingUrl);
    if (!tabs.length) continue;

    // Grupos ordenados por la posición de su primera pestaña
    const groups = [];
    const gIndex = new Map();
    if (chrome.tabGroups) {
      const gs = await chrome.tabGroups.query({ windowId: w.id }).catch(() => []);
      const byId = new Map(gs.map((g) => [g.id, g]));
      for (const t of tabs) {
        if (t.groupId > -1 && byId.has(t.groupId) && !gIndex.has(t.groupId)) {
          const g = byId.get(t.groupId);
          gIndex.set(g.id, groups.length);
          groups.push({ title: g.title || '', color: g.color, collapsed: g.collapsed });
        }
      }
    }

    windows.push({
      focused: focused?.id === w.id,
      state: w.state,
      incognito: w.incognito,
      bounds: { left: w.left, top: w.top, width: w.width, height: w.height },
      groups,
      tabs: tabs.map((t) => ({
        tabId: t.id, // solo en memoria, no se guarda
        url: t.url || t.pendingUrl,
        title: t.title || '',
        pinned: t.pinned,
        active: t.active,
        group: gIndex.has(t.groupId) ? gIndex.get(t.groupId) : -1,
      })),
    });
  }
  // La ventana enfocada primero
  windows.sort((a, b) => Number(b.focused) - Number(a.focused));
  return { windows };
}

const safeUrl = (u) => (!u || /^javascript:/i.test(u) ? 'chrome://newtab/' : u);

function waitLoaded(tabId, timeout = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(fn);
      clearTimeout(t);
      resolve();
    };
    const fn = (id, info) => id === tabId && info.status === 'complete' && finish();
    const t = setTimeout(finish, timeout);
    chrome.tabs.onUpdated.addListener(fn);
    chrome.tabs.get(tabId).then((tab) => tab.status === 'complete' && finish(), finish);
  });
}

async function restoreWindow(w, { lazy, useBounds }) {
  const tabs = w.tabs.filter((t) => t.url);
  if (!tabs.length) return { opened: 0, failed: 0 };
  let failed = 0;

  const opts = { focused: true, url: safeUrl(tabs[0].url) };
  if (useBounds && w.state === 'normal' && w.bounds?.width) Object.assign(opts, w.bounds);

  let win;
  try {
    win = await chrome.windows.create(opts);
  } catch {
    delete opts.url;
    win = await chrome.windows.create(opts);
    failed++;
  }
  const ids = [win.tabs[0].id];
  if (tabs[0].pinned) await chrome.tabs.update(ids[0], { pinned: true }).catch(() => {});

  for (let i = 1; i < tabs.length; i++) {
    try {
      const t = await chrome.tabs.create({
        windowId: win.id,
        url: safeUrl(tabs[i].url),
        active: false,
        pinned: !!tabs[i].pinned,
      });
      ids.push(t.id);
    } catch {
      ids.push(null);
      failed++;
    }
  }

  // Grupos
  const groupCollapsed = [];
  if (chrome.tabGroups && w.groups?.length) {
    for (let gi = 0; gi < w.groups.length; gi++) {
      const members = ids.filter((id, i) => id && tabs[i].group === gi);
      if (!members.length) continue;
      try {
        const gid = await chrome.tabs.group({ tabIds: members, createProperties: { windowId: win.id } });
        const g = w.groups[gi];
        await chrome.tabGroups.update(gid, { title: g.title || '', color: g.color || 'grey' });
        if (g.collapsed) groupCollapsed.push(gid);
      } catch (e) {
        console.warn('[tab-saver] grupo', e?.message);
      }
    }
  }

  // Pestaña activa
  const activeIdx = Math.max(0, tabs.findIndex((t) => t.active));
  const activeId = ids[activeIdx] ?? ids.find(Boolean);
  if (activeId) await chrome.tabs.update(activeId, { active: true }).catch(() => {});
  for (const gid of groupCollapsed) await chrome.tabGroups.update(gid, { collapsed: true }).catch(() => {});

  if (w.state === 'maximized' || w.state === 'fullscreen') {
    await chrome.windows.update(win.id, { state: w.state }).catch(() => {});
  }

  if (lazy) {
    const others = ids.filter((id) => id && id !== activeId);
    if (others.length > 12) {
      // Muchas pestañas: se suspenden al momento, sin dejar que carguen
      // (se cargan al pulsarlas; mientras tanto muestran la URL).
      for (const id of others) {
        await chrome.tabs.discard(id).catch(() => waitLoaded(id).then(() => chrome.tabs.discard(id)).catch(() => {}));
      }
    } else {
      // Pocas: se deja que carguen (título e icono) y luego se suspenden
      const queue = others.slice();
      const worker = async () => {
        while (queue.length) {
          const id = queue.shift();
          await waitLoaded(id);
          await chrome.tabs.discard(id).catch(() => {});
        }
      };
      Promise.all(Array.from({ length: 6 }, worker)).catch(() => {});
    }
  }

  return { opened: ids.filter(Boolean).length, failed };
}

/** Restaura toda la sesión o solo una ventana (windowIndex). */
export async function restoreSession(session, { windowIndex = null, lazy = false, useBounds = false } = {}) {
  const list = windowIndex == null ? session.windows : [session.windows[windowIndex]].filter(Boolean);
  let opened = 0;
  let failed = 0;
  for (const w of list) {
    const r = await restoreWindow(w, { lazy, useBounds });
    opened += r.opened;
    failed += r.failed;
    await sleep(50);
  }
  return { opened, failed, windows: list.length };
}
