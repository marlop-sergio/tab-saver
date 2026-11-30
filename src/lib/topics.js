// Temáticas: clasificación de pestañas por dominio y palabras clave.
//
// Se guardan en chrome.storage.sync (una clave por temática, para no chocar
// con el límite de 8 KB por clave), así que se comparten entre tus equipos.
//   topic:<id>   { id, name, color, order, domains: [], keywords: [] }
//   topics:meta  { initialized: true, ignore: [dominios marcados "sin clasificar"] }
// Mientras no edites nada se usan las predeterminadas sin escribir en sync.

export const UNCLASSIFIED = { id: '_none', name: 'Sin clasificar', color: 'grey' };

export const DEFAULT_TOPICS = [
  {
    id: '3d', name: '3D', color: 'orange',
    domains: ['printables.com', 'thingiverse.com', 'makerworld.com', 'thangs.com', 'cults3d.com',
      'myminifactory.com', 'prusa3d.com', 'bambulab.com', 'creality.com', 'elegoo.com', 'sketchfab.com',
      'onshape.com', 'tinkercad.com', 'blender.org', 'polycam.ai', 'grabcad.com', 'fusion.online.autodesk.com'],
    keywords: ['3d', 'stl', 'impresión 3d', 'impresora 3d', '3d printing', 'filamento', 'filament',
      'petg', 'slicer', 'gcode', 'bambu', 'prusa', 'resina'],
  },
  {
    id: 'dev', name: 'Desarrollo', color: 'blue',
    domains: ['github.com', 'gitlab.com', 'bitbucket.org', 'stackoverflow.com', 'stackexchange.com',
      'developer.mozilla.org', 'npmjs.com', 'pypi.org', 'packagist.org', 'vercel.com', 'netlify.com',
      'dev.to', 'codepen.io', 'codesandbox.io', 'docs.python.org', 'php.net', 'leafphp.dev', 'react.dev',
      'nodejs.org', 'developer.chrome.com', 'cloud.google.com', 'portal.azure.com', 'localhost', '127.0.0.1'],
    keywords: ['api', 'sdk', 'docs', 'documentation', 'documentación', 'javascript', 'typescript', 'php',
      'python', 'npm', 'react', 'node.js', 'tutorial', 'github'],
  },
  {
    id: 'deco', name: 'Decoración', color: 'pink',
    domains: ['pinterest.com', 'pinterest.es', 'ikea.com', 'leroymerlin.es', 'houzz.com', 'houzz.es',
      'westwing.es', 'zarahome.com', 'maisonsdumonde.com', 'kavehome.com', 'elmueble.com', 'sklum.com',
      'bauhaus.es', 'hm.com/es_es/home'],
    keywords: ['decoración', 'decoracion', 'interiorismo', 'muebles', 'mueble', 'sofá', 'lámpara',
      'home decor', 'interior design', 'salón', 'dormitorio'],
  },
  {
    id: 'news', name: 'Noticias', color: 'red',
    domains: ['elpais.com', 'elmundo.es', 'abc.es', 'lavanguardia.com', '20minutos.es', 'eldiario.es',
      'rtve.es', 'elconfidencial.com', 'europapress.es', 'publico.es', 'larazon.es', 'heraldo.es',
      'xataka.com', 'genbeta.com', 'applesfera.com', 'bbc.com', 'bbc.co.uk', 'cnn.com', 'nytimes.com',
      'theguardian.com', 'reuters.com', 'apnews.com', 'theverge.com', 'arstechnica.com',
      'news.ycombinator.com', 'news.google.com', 'meneame.net'],
    keywords: ['noticias', 'news', 'última hora', 'actualidad', 'periódico'],
  },
  {
    id: 'video', name: 'Vídeo', color: 'purple',
    domains: ['youtube.com', 'youtu.be', 'twitch.tv', 'vimeo.com', 'netflix.com', 'primevideo.com',
      'disneyplus.com', 'max.com', 'movistarplus.es', 'filmin.es', 'kick.com'],
    keywords: ['trailer', 'tráiler'],
  },
  {
    id: 'shop', name: 'Compras', color: 'yellow',
    domains: ['amazon.es', 'amazon.com', 'amazon.de', 'aliexpress.com', 'aliexpress.es', 'ebay.es',
      'ebay.com', 'pccomponentes.com', 'wallapop.com', 'temu.com', 'mediamarkt.es', 'elcorteingles.es',
      'fnac.es', 'decathlon.es', 'carrefour.es', 'shein.com'],
    keywords: ['carrito', 'cesta', 'checkout', 'oferta', 'ofertas', 'comprar'],
  },
  {
    id: 'social', name: 'Redes sociales', color: 'cyan',
    domains: ['x.com', 'twitter.com', 'instagram.com', 'facebook.com', 'linkedin.com', 'reddit.com',
      'tiktok.com', 'threads.net', 'bsky.app', 'mastodon.social', 'web.whatsapp.com', 'web.telegram.org',
      'discord.com'],
    keywords: [],
  },
  {
    id: 'ai', name: 'IA', color: 'green',
    domains: ['claude.ai', 'chatgpt.com', 'gemini.google.com', 'aistudio.google.com', 'perplexity.ai',
      'huggingface.co', 'anthropic.com', 'openai.com', 'platform.openai.com', 'console.anthropic.com',
      'replicate.com', 'midjourney.com', 'notebooklm.google.com', 'copilot.microsoft.com'],
    keywords: ['llm', 'chatgpt', 'inteligencia artificial', 'machine learning'],
  },
];

export const TOPIC_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

const keysOf = async (area) =>
  typeof area.getKeys === 'function' ? area.getKeys() : Object.keys(await area.get(null));

export const norm = (s) =>
  String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

export function cleanDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  return s;
}

/** Dominio (sin www) de una URL, o '' si no es una web. */
export function domainOf(url) {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

// ---------- almacenamiento ----------

let memo = null;

export async function getTopicsState() {
  if (memo) return memo;
  const sync = chrome.storage.sync;
  const keys = (await keysOf(sync)).filter((k) => k.startsWith('topic:') || k === 'topics:meta');
  const items = keys.length ? await sync.get(keys) : {};
  const meta = items['topics:meta'];
  let topics;
  if (!meta?.initialized) {
    topics = structuredClone(DEFAULT_TOPICS);
  } else {
    topics = keys
      .filter((k) => k.startsWith('topic:'))
      .map((k) => items[k])
      .filter(Boolean)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(({ order, ...t }) => t);
  }
  memo = { topics, ignore: meta?.ignore || [] };
  return memo;
}

export async function getTopics() {
  return (await getTopicsState()).topics;
}

/** Sustituye la lista completa de temáticas (y opcionalmente la lista de ignorados). */
export async function saveTopics(topics, ignore) {
  const sync = chrome.storage.sync;
  const cur = await getTopicsState();
  const items = {
    'topics:meta': { initialized: true, ignore: (ignore ?? cur.ignore).slice(0, 2000) },
  };
  topics.forEach((t, i) => {
    items[`topic:${t.id}`] = {
      id: t.id,
      name: String(t.name || 'Temática').slice(0, 40),
      color: TOPIC_COLORS.includes(t.color) ? t.color : 'grey',
      order: i,
      domains: [...new Set((t.domains || []).map(cleanDomain).filter(Boolean))],
      keywords: [...new Set((t.keywords || []).map((k) => String(k).trim().toLowerCase()).filter(Boolean))],
    };
  });
  const old = (await keysOf(sync)).filter((k) => k.startsWith('topic:') && !(k in items));
  await sync.set(items);
  if (old.length) await sync.remove(old);
  memo = null;
}

export async function resetTopics() {
  await saveTopics(structuredClone(DEFAULT_TOPICS), []);
}

/** Asigna un dominio a una temática (o a "sin clasificar" con topicId = null). */
export async function assignDomain(domain, topicId) {
  domain = cleanDomain(domain);
  if (!domain) return;
  const { topics, ignore } = structuredClone(await getTopicsState());
  for (const t of topics) t.domains = t.domains.filter((d) => d !== domain);
  let ign = ignore.filter((d) => d !== domain);
  if (topicId) {
    const t = topics.find((x) => x.id === topicId);
    if (t) t.domains.unshift(domain);
  } else {
    ign.unshift(domain);
  }
  await saveTopics(topics, ign);
}

if (globalThis.chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith('topic'))) memo = null;
  });
}

// ---------- clasificación ----------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Prepara las temáticas para clasificar muchas pestañas rápido. */
export function compile({ topics, ignore = [] }) {
  const ignoreSet = new Set(ignore);
  const rules = topics.map((t) => ({
    topic: t,
    domains: t.domains.map(cleanDomain).filter(Boolean),
    keywords: t.keywords
      .map(norm)
      .filter(Boolean)
      .map((k) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(k)}($|[^\\p{L}\\p{N}])`, 'u')),
  }));

  return function classify(tab) {
    let host = '';
    let path = '';
    try {
      const u = new URL(tab.url);
      host = u.hostname.toLowerCase().replace(/^www\./, '');
      path = host + u.pathname.toLowerCase();
    } catch {}
    if (!host) return null;
    if ([...ignoreSet].some((d) => host === d || host.endsWith('.' + d))) return null;

    // 1) Dominio: gana la regla más específica (la más larga)
    let best = null;
    let bestLen = 0;
    for (const r of rules) {
      for (const d of r.domains) {
        const hit = d.includes('/') ? path.startsWith(d) : host === d || host.endsWith('.' + d);
        if (hit && d.length > bestLen) {
          best = r.topic;
          bestLen = d.length;
        }
      }
    }
    if (best) return best;

    // 2) Palabras clave en el título y la URL: gana la temática con más coincidencias
    const text = norm(`${tab.title || ''} ${decodeSafe(tab.url)}`).replace(/[-_/+.]/g, ' ');
    let top = null;
    let topHits = 0;
    for (const r of rules) {
      let hits = 0;
      for (const re of r.keywords) if (re.test(text)) hits++;
      if (hits > topHits) {
        top = r.topic;
        topHits = hits;
      }
    }
    return top;
  };
}

function decodeSafe(u) {
  try {
    return decodeURIComponent(u);
  } catch {
    return u || '';
  }
}

/**
 * Agrupa una lista de pestañas por temática, en el orden de las temáticas
 * y con "Sin clasificar" al final. Devuelve [{ topic, items }].
 */
export function bucketize(items, classify, topics, getTab = (x) => x) {
  const pos = new Map(topics.map((t, i) => [t.id, i]));
  const order = (t) => (t.id === UNCLASSIFIED.id ? Infinity : pos.get(t.id) ?? 1e6);
  const map = new Map();
  for (const it of items) {
    const t = classify(getTab(it)) || UNCLASSIFIED;
    if (!map.has(t.id)) map.set(t.id, { topic: t, items: [] });
    map.get(t.id).items.push(it);
  }
  return [...map.values()].sort((a, b) => order(a.topic) - order(b.topic));
}

/**
 * Construye una ventana virtual con las pestañas ordenadas por temática,
 * cada temática como un grupo de Chrome. Quita duplicados.
 */
export function themedWindow(windows, classify, topics, onlyTopicId = null) {
  const seen = new Set();
  const all = [];
  for (const w of windows) {
    for (const t of w.tabs) {
      if (!t.url || seen.has(t.url)) continue;
      seen.add(t.url);
      all.push(t);
    }
  }
  let buckets = bucketize(all, classify, topics);
  if (onlyTopicId) buckets = buckets.filter((b) => b.topic.id === onlyTopicId);
  const groups = [];
  const tabs = [];
  for (const b of buckets) {
    let gi = -1;
    if (b.topic.id !== UNCLASSIFIED.id) {
      gi = groups.length;
      groups.push({ title: b.topic.name, color: b.topic.color, collapsed: false });
    }
    for (const t of b.items) tabs.push({ url: t.url, title: t.title, pinned: false, active: false, group: gi });
  }
  if (tabs.length) tabs[0].active = true;
  return { state: 'normal', focused: true, incognito: false, bounds: null, groups, tabs };
}
