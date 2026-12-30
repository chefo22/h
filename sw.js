// Service worker de Audiobook Pro: permite abrir y usar la app sin conexión.
// Colócalo en la MISMA carpeta que index.html (y sírvelo por HTTPS).
const CACHE = 'audiobook-v8';
// La página y la librería de Telegram (GramJS): guardadas para arrancar rápido y también sin conexión
const LIB_TG = './vendor/telegram.js';
const PAGE = ['./', './index.html', LIB_TG];
// Librerías y fuentes externas que la app necesita para arrancar
const EXTERNAL = [
  'https://cdn.jsdelivr.net/npm/megajs@1/dist/main.browser-umd.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jsmediatags/3.9.5/jsmediatags.min.js',
  'https://cdn.jsdelivr.net/npm/mp4box@0.5.2/dist/mp4box.all.min.js',
  'https://fonts.googleapis.com/icon?family=Material+Icons'
];
// Solo se interceptan estos dominios; MEGA y el resto pasan directos a la red
const HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(PAGE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await Promise.all(EXTERNAL.map(u => fetch(new Request(u, { mode: 'no-cors' })).then(r => c.put(u, r)).catch(() => {})));
  })());
});

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));

async function stream(e, url) {
  const client = (e.clientId && await self.clients.get(e.clientId)) || (await self.clients.matchAll({ type: 'window' }))[0];
  if (!client) return new Response('', { status: 503 });
  const m = /bytes=(\d+)-(\d*)/.exec(e.request.headers.get('range') || '');
  const start = m ? +m[1] : 0, end = m && m[2] ? +m[2] + 1 : null;
  const r = await new Promise(res => {
    const ch = new MessageChannel(), t = setTimeout(() => res(null), 30000);
    ch.port1.onmessage = x => { clearTimeout(t); res(x.data); };
    client.postMessage({ type: 'stream', id: decodeURIComponent(url.pathname.split('/_stream/')[1]), start, end }, [ch.port2]);
  });
  if (!r || !r.buf) return new Response('', { status: 503 });
  return new Response(r.buf, { status: 206, headers: {
    'Content-Type': r.type, 'Accept-Ranges': 'bytes', 'Content-Length': String(r.buf.byteLength),
    'Content-Range': 'bytes ' + start + '-' + (start + r.buf.byteLength - 1) + '/' + r.size
  } });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Escuchar mientras se descarga: los trozos de audio los entrega la propia página
  if (url.origin === self.location.origin && url.pathname.includes('/_stream/')) { e.respondWith(stream(e, url)); return; }

  // La librería de Telegram: primero lo guardado (arranque rápido y sin conexión), y se actualiza en segundo plano
  if (url.origin === self.location.origin && url.pathname.endsWith('/telegram.js')) {
    e.respondWith(caches.match(req).then(hit => {
      const net = fetch(req).then(r => {
        if (r && r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {}); }
        return r;
      }).catch(() => hit);
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
    return;
  }

  // La página: con buena conexión se pide a la red (siempre la última versión). Si la red tarda más de 2,5 s o falla,
  // se abre al instante la guardada y la nueva queda lista para el siguiente arranque
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const net = fetch(req).then(r => {
        if (r && r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put('./index.html', cp)).catch(() => {}); }
        return r;
      });
      e.waitUntil(net.catch(() => {}));
      const hit = (await caches.match('./index.html')) || (await caches.match('./'));
      if (!hit) return net;
      return Promise.race([net.catch(() => hit), new Promise(res => setTimeout(() => res(hit), 2500))]);
    })());
    return;
  }

  // Librerías y fuentes: primero lo guardado, y se actualiza en segundo plano
  if (HOSTS.includes(url.hostname)) {
    e.respondWith(
      caches.match(req).then(hit => {
        const net = fetch(req).then(r => {
          if (r && (r.ok || r.type === 'opaque')) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {}); }
          return r;
        }).catch(() => hit);
        return hit || net;
      })
    );
  }
});
