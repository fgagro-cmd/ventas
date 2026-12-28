'use strict';
/* Pruebas de las apps FG Agro: piezas comunes (el mismo fichero en cada repositorio).
   Sirve la carpeta de la app como lo hace GitHub Pages (con 10 minutos de memoria en el navegador), la abre en un
   Chromium de verdad y comprueba lo que toda app debe cumplir: que abre, que abre sin conexión y que se actualiza entera.
   Nada sale a internet: el navegador solo puede hablar con este servidor. Los datos de prueba son inventados. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const leer = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const scriptsDe = (dir) => [...leer(dir, 'index.html').matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1].split('?')[0]);
const estilosDe = (dir) => [...leer(dir, 'index.html').matchAll(/<link[^>]+rel="(?:stylesheet|manifest)"[^>]+href="([^"]+)"/g)].map((m) => m[1].split('?')[0]);
const assetsDe = (dir) => [...leer(dir, 'sw.js').match(/const ASSETS = \[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
const versionSw = (dir) => leer(dir, 'sw.js').match(/const VERSION = '([^']+)'/)[1];
const versionApp = (dir) => leer(dir, 'app.js').match(/const APP_VERSION = '([^']+)'/)[1];

/* Servidor. s.edicion: null = la app tal cual; 'A', 'B'… = una edición simulada: cada .js deja una marca y sw.js cambia de VERSION.
   s.fallan = ficheros que responden error, como cuando se corta la cobertura a media descarga. */
async function servidor(dir) {
  const s = { edicion: null, fallan: new Set() };
  const srv = http.createServer((q, r) => {
    let f = decodeURIComponent(new URL(q.url, 'http://x').pathname).slice(1) || 'index.html';
    if (f === '__vacia') { r.writeHead(200, { 'Content-Type': TIPOS['.html'], 'Cache-Control': 'no-store' }); return r.end('<!doctype html><title>vacía</title>'); }
    const abs = path.resolve(dir, f);
    if (s.fallan.has(f)) { r.writeHead(503); return r.end(); }
    if (!abs.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) { r.writeHead(404); return r.end(); }
    let cuerpo = fs.readFileSync(abs);
    if (s.edicion && f === 'sw.js') cuerpo = cuerpo.toString().replace(/const VERSION = '[^']+'/, `const VERSION = 'v-${s.edicion}'`);
    else if (s.edicion && f.endsWith('.js')) cuerpo = cuerpo.toString() + `\n;(self.__edicion = self.__edicion || {})[${JSON.stringify(f)}] = '${s.edicion}';\n`;
    r.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    r.end(cuerpo);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  s.url = `http://127.0.0.1:${srv.address().port}/`;
  s.parar = () => new Promise((ok) => { srv.close(ok); srv.closeAllConnections(); });
  return s;
}

let nav;
// Todo lo que no sea este servidor se manda a un proxy que no existe: no sale nada a internet
const navegador = async () => (nav = nav || await chromium.launch({ proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' } }));
const cerrar = async () => { if (nav) await nav.close(); nav = null; };

/* Página nueva y limpia, con los errores que salgan apuntados en p.errores */
async function pagina({ sw = 'block', ...op } = {}) {
  const ctx = await (await navegador()).newContext({ serviceWorkers: sw, viewport: { width: 412, height: 900 }, locale: 'es-ES', timezoneId: 'Europe/Madrid', ...op });
  ctx.setDefaultTimeout(10000);
  const p = await ctx.newPage();
  p.errores = [];
  p.on('pageerror', (e) => p.errores.push(e.message));
  return p;
}
/* Datos «ya guardados en el móvil»: se escriben en IndexedDB antes de abrir la app */
async function guardar(p, url, base, datos) {
  await p.goto(url + '__vacia');
  await p.evaluate(([b, d]) => new Promise((ok, ko) => {
    const r = indexedDB.open(b, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => ko(r.error);
    r.onsuccess = () => { const t = r.result.transaction('kv', 'readwrite'); for (const [k, v] of Object.entries(d)) t.objectStore('kv').put(v, k); t.oncomplete = () => { r.result.close(); ok(); }; t.onerror = () => ko(t.error); };
  }), [base, datos]);
}
const guardado = (p, base, k) => p.evaluate(([b, c]) => new Promise((ok, ko) => {
  const r = indexedDB.open(b, 1);
  r.onerror = () => ko(r.error);
  r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get(c); q.onsuccess = () => { r.result.close(); ok(q.result); }; q.onerror = () => ko(q.error); };
}), [base, k]);

const swListo = (p) => p.waitForFunction(() => navigator.serviceWorker.controller && navigator.serviceWorker.controller.state === 'activated');
const ediciones = (p) => p.evaluate(() => self.__edicion || {});
/* Lo que la app abrirá la próxima vez: la edición de cada .js dentro de cada caché del móvil */
const enCache = (p, scripts) => p.evaluate(async (fs) => {
  const o = {};
  for (const k of await caches.keys()) {
    const c = await caches.open(k), h = {};
    for (const f of fs) { const r = await c.match(f); if (r) h[f] = ((await r.text()).match(/= '(\w+)';\s*$/) || [])[1]; }
    if (Object.keys(h).length) o[k.split('v-').pop()] = h; // una caché vacía es una instalación que no terminó
  }
  return o;
}, scripts);
/* Obliga a buscar versión nueva y espera a que la instalación acabe, bien o mal */
const buscarVersion = (p) => p.evaluate(async () => {
  const reg = await navigator.serviceWorker.ready;
  try { await reg.update(); } catch (_) { return; }
  const w = reg.installing || reg.waiting;
  if (w) await new Promise((ok) => { const f = () => { if (['activated', 'redundant'].includes(w.state)) ok(); }; w.addEventListener('statechange', f); f(); });
});

/* Las pruebas que valen para todas las apps.
   lista = expresión que es verdadera cuando la app ha terminado de abrir. sembrar(p, url) = datos guardados antes de abrir.
   zona = lo que se compara con y sin conexión. */
function pruebasComunes(test, { dir, lista, sembrar, zona = 'body', pendienteMezcla = false }) {
  const scripts = scriptsDe(dir);
  const abrir = async (p, url) => { await p.goto(url); await p.waitForFunction(lista); };

  test('sw.js guarda todos los ficheros de la app y las versiones coinciden', () => {
    const assets = assetsDe(dir);
    for (const f of [...scripts, ...estilosDe(dir)]) assert.ok(assets.includes(f), `${f} está en index.html y falta en ASSETS de sw.js`);
    for (const f of assets) assert.ok(f === './' || fs.existsSync(path.join(dir, f)), `${f} está en ASSETS y no existe: la actualización no se instalaría`);
    assert.equal(versionSw(dir), 'v' + versionApp(dir), 'VERSION (sw.js) y APP_VERSION (app.js) deben ser la misma');
  });

  test('abre vacía, como en un móvil nuevo, sin errores', async () => {
    const s = await servidor(dir), p = await pagina();
    try { await abrir(p, s.url); assert.deepEqual(p.errores, []); } finally { await p.context().close(); await s.parar(); }
  });

  test('abre sin conexión con los datos guardados', async () => {
    const s = await servidor(dir), p = await pagina({ sw: 'allow' });
    let parado = false;
    try {
      if (sembrar) await sembrar(p, s.url);
      await abrir(p, s.url); await swListo(p);
      const antes = await p.innerText(zona);
      await s.parar(); parado = true;
      await abrir(p, s.url);
      assert.equal(await p.innerText(zona), antes);
      assert.deepEqual(p.errores, []);
    } finally { await p.context().close(); if (!parado) await s.parar(); }
  });

  const todas = (e) => Object.fromEntries(scripts.map((f) => [f, e]));
  test('al actualizarse coge todos los ficheros nuevos, no los que recuerda el navegador', async () => {
    const s = await servidor(dir), p = await pagina({ sw: 'allow' });
    try {
      s.edicion = 'A';
      await abrir(p, s.url); await swListo(p);
      assert.deepEqual(await ediciones(p), todas('A'));
      s.edicion = 'B';
      await buscarVersion(p); await abrir(p, s.url);
      assert.deepEqual(await ediciones(p), todas('B'));
      assert.deepEqual(await enCache(p, scripts), { B: todas('B') });
    } finally { await p.context().close(); await s.parar(); }
  });

  test('si la actualización se corta a medias, sigue la versión anterior completa', { todo: pendienteMezcla }, async () => {
    const s = await servidor(dir), p = await pagina({ sw: 'allow' });
    try {
      s.edicion = 'A';
      await abrir(p, s.url); await swListo(p);
      // Han pasado más de 10 minutos: el navegador ya no recuerda los ficheros de A
      const cdp = await p.context().newCDPSession(p); await cdp.send('Network.clearBrowserCache');
      s.edicion = 'B'; s.fallan.add('icons/icon-512.png');
      for (let i = 0; i < 3; i++) {
        await buscarVersion(p); await abrir(p, s.url); await p.waitForTimeout(500);
        assert.deepEqual(await ediciones(p), todas('A'));
        assert.deepEqual(await enCache(p, scripts), { A: todas('A') });
      }
      // Vuelve la cobertura: pasa entera a B
      s.fallan.clear();
      await buscarVersion(p); await abrir(p, s.url);
      assert.deepEqual(await ediciones(p), todas('B'));
      assert.deepEqual(await enCache(p, scripts), { B: todas('B') });
    } finally { await p.context().close(); await s.parar(); }
  });
}

module.exports = { servidor, pagina, guardar, guardado, cerrar, pruebasComunes };
