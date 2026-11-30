// Cliente mínimo de Google Drive para la carpeta oculta de la app
// (appDataFolder). Solo la ve esta extensión; el usuario puede borrarla desde
// Drive → Configuración → Administrar aplicaciones.
//
// Autenticación:
//  - Chrome: chrome.identity.getAuthToken con el client_id «Chrome Extension»
//    declarado en manifest.json → oauth2 (sin ventanas, usa la cuenta de Chrome).
//  - Otros navegadores (Edge…) o sin oauth2 en el manifest: launchWebAuthFlow
//    con un client_id de tipo «Aplicación web» configurado en Ajustes.

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.file',
];
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

// Cliente OAuth de tipo «Aplicación web» (público por diseño: el flujo implícito
// no usa secreto). Redirección autorizada: https://<id-extensión>.chromiumapp.org/
const BUILTIN_WEB_CLIENT_ID = '355586503591-gh29q53u3ptha5htmi0fbgcntv766fdg.apps.googleusercontent.com';

export class NotConfiguredError extends Error {}
export class AuthError extends Error {}

const manifestClientId = () => {
  const id = chrome.runtime.getManifest?.().oauth2?.client_id || '';
  return /\.apps\.googleusercontent\.com$/.test(id) ? id : '';
};

/** Client ID web elegido en Ajustes (avanzado), si lo hay. */
export async function customWebClientId() {
  const { settings } = await chrome.storage.local.get('settings');
  const id = (settings?.driveWebClientId || '').trim();
  // El de tipo «Extensión de Chrome» no sirve para el flujo web: se ignora
  return id && id !== manifestClientId() ? id : '';
}

export async function webClientId() {
  return (await customWebClientId()) || BUILTIN_WEB_CLIENT_ID;
}

/** ¿Es Google Chrome? (Brave, Edge, Opera… no implementan getAuthToken con Google) */
function isGoogleChrome() {
  if (globalThis.navigator?.brave) return false;
  const brands = globalThis.navigator?.userAgentData?.brands || [];
  return brands.some((b) => b.brand === 'Google Chrome');
}

export async function isConfigured() {
  return !!(manifestClientId() || (await webClientId()));
}

// ---------- token ----------

async function tokenViaIdentity(interactive) {
  const r = await chrome.identity.getAuthToken({ interactive, scopes: SCOPES });
  const token = typeof r === 'string' ? r : r?.token;
  if (!token) throw new AuthError('Google no devolvió un token.');
  return token;
}

async function tokenViaWebFlow(interactive) {
  const { webToken } = await chrome.storage.session.get('webToken').catch(() => ({}));
  if (webToken && webToken.exp > Date.now() + 60_000) return webToken.token;
  const clientId = await webClientId();
  const redirect = chrome.identity.getRedirectURL();
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('response_type', 'token');
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('scope', SCOPES.join(' '));
  u.searchParams.set('include_granted_scopes', 'true');
  const { webLoginHint } = await chrome.storage.local.get('webLoginHint');
  if (webLoginHint) u.searchParams.set('login_hint', webLoginHint);
  // Sin interacción: renovación silenciosa (el token implícito dura 1 hora)
  if (!interactive) u.searchParams.set('prompt', 'none');
  let back;
  try {
    back = await chrome.identity.launchWebAuthFlow({ url: u.toString(), interactive });
  } catch (e) {
    throw new AuthError(interactive ? e.message : 'Hace falta volver a conectar con Google.');
  }
  const p = new URLSearchParams(new URL(back).hash.slice(1));
  const token = p.get('access_token');
  if (!token) throw new AuthError(p.get('error') || 'No se pudo conectar con Google.');
  const exp = Date.now() + Number(p.get('expires_in') || 3600) * 1000;
  await chrome.storage.session.set({ webToken: { token, exp } }).catch(() => {});
  return token;
}

/**
 * Método de acceso:
 *  - 'web' si hay un client_id web en Ajustes, si no es Google Chrome, o si el
 *    método nativo de Chrome ya falló antes en este navegador;
 *  - 'chrome' (getAuthToken, sin ventanas) en Google Chrome.
 */
async function mode() {
  if (await customWebClientId()) return 'web';
  if (!manifestClientId() || !isGoogleChrome()) return (await webClientId()) ? 'web' : null;
  const { authMode } = await chrome.storage.local.get('authMode');
  return authMode === 'web' ? 'web' : 'chrome';
}

export async function getToken(interactive = false) {
  const m = await mode();
  if (m === 'web') return tokenViaWebFlow(interactive);
  if (m === 'chrome') {
    try {
      return await tokenViaIdentity(interactive);
    } catch (e) {
      // Si el método nativo falla al conectar, se pasa al flujo web y se recuerda
      if (!interactive) throw e;
      console.warn('[tab-saver] getAuthToken falló, se usa el flujo web:', e?.message);
      await chrome.storage.local.set({ authMode: 'web' });
      return tokenViaWebFlow(true);
    }
  }
  throw new NotConfiguredError('Falta el client_id de Google (ver README → «Conectar con Google Drive»).');
}

async function dropToken(token) {
  if ((await mode()) === 'chrome') await chrome.identity.removeCachedAuthToken({ token }).catch(() => {});
  else await chrome.storage.session.remove('webToken').catch(() => {});
}

export async function revoke() {
  try {
    const token = await getToken(false);
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => {});
    await dropToken(token);
  } catch {}
  if (chrome.identity.clearAllCachedAuthTokens) await chrome.identity.clearAllCachedAuthTokens().catch(() => {});
}

// ---------- peticiones ----------

async function api(url, opts = {}, { interactive = false, retry = true } = {}) {
  const token = await getToken(interactive);
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401 && retry) {
    await dropToken(token);
    return api(url, opts, { interactive, retry: false });
  }
  if (!res.ok) {
    let msg = `${res.status}`;
    try { msg += ' ' + ((await res.json()).error?.message || ''); } catch {}
    if (res.status === 401 || res.status === 403) throw new AuthError(`Google Drive: ${msg}`);
    throw new Error(`Google Drive: ${msg}`);
  }
  return res;
}

/** Comprueba el acceso (y pide permiso si interactive). */
export async function ping(interactive = false) {
  await api(`${API}/files?spaces=appDataFolder&pageSize=1&fields=files(id)`, {}, { interactive });
  return true;
}

/** Lista archivos de appDataFolder. q: filtro Drive opcional. */
export async function list(q = '') {
  const out = [];
  let pageToken = '';
  do {
    const u = new URL(`${API}/files`);
    u.searchParams.set('spaces', 'appDataFolder');
    u.searchParams.set('pageSize', '1000');
    u.searchParams.set('fields', 'nextPageToken,files(id,name,modifiedTime,size,appProperties)');
    if (q) u.searchParams.set('q', q);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const j = await (await api(u.toString())).json();
    out.push(...(j.files || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

/** Crea o sustituye un archivo. body: Blob | string. */
export async function upload({ id = null, name, body, mimeType = 'application/octet-stream', appProperties = {} }) {
  const meta = id ? { name, appProperties } : { name, parents: ['appDataFolder'], appProperties };
  const boundary = 'ts' + Math.random().toString(36).slice(2);
  const blob = body instanceof Blob ? body : new Blob([body], { type: mimeType });
  const multipart = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`, blob, `\r\n--${boundary}--`,
  ]);
  const url = `${UPLOAD}/files${id ? '/' + id : ''}?uploadType=multipart&fields=id,name,modifiedTime,appProperties`;
  const res = await api(url, {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  return res.json();
}

export async function download(id) {
  return (await api(`${API}/files/${id}?alt=media`)).blob();
}

export async function remove(id) {
  try {
    await api(`${API}/files/${id}`, { method: 'DELETE' });
  } catch (e) {
    if (!/404/.test(e.message)) throw e;
  }
}

// ---------- utilidades ----------

export async function gzip(str) {
  const s = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(s).blob();
}

export async function gunzip(blob) {
  const s = blob.stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).text();
}

export async function hashUrl(url) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(url));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
}

export async function dataUrlToBlob(dataUrl) {
  return (await fetch(dataUrl)).blob();
}

export async function blobToDataUrl(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(s)}`;
}
