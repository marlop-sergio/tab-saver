// Página a la que apuntan los marcadores «▶ Abrir … (Tab Saver)».
// Pide al service worker que abra la carpeta y se cierra sola.

const msg = document.getElementById('msg');
const sub = document.getElementById('sub');

(async () => {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'openSpecial', url: location.href });
    if (!r?.ok) throw new Error(r?.error || 'Error desconocido');
    msg.textContent = `Abiertas ${r.result.opened} pestañas`;
    const me = await chrome.tabs.getCurrent();
    if (me) setTimeout(() => chrome.tabs.remove(me.id).catch(() => {}), 300);
  } catch (e) {
    msg.textContent = 'No se pudo abrir';
    sub.textContent = e.message;
  }
})();
