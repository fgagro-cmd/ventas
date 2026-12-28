'use strict';
/* Pruebas de Ventas. Se pasan antes de cada subida: node --test --test-reporter=spec test/*.test.js
   Todos los nombres, precios y cantidades son inventados: el repositorio es público. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { servidor, pagina, guardar, guardado, cerrar, pruebasComunes } = require('./comun.js');

const DIR = path.join(__dirname, '..'), BASE = 'ventas-fgagro';
const LISTA = "typeof state !== 'undefined' && !!state && !!document.querySelector('#view').children.length";

/* 20 uds compradas (10 a 10 € y 10 a 20 €: precio medio 15 €) y 11 vendidas: quedan 9 uds, 135 € */
const datos = () => ({
  v: 2, settings: { margenPropio: 0.05, lastBackup: new Date().toISOString() },
  proveedores: [{ id: 'v1', nombre: 'Proveedor Prueba' }],
  productos: [
    { id: 'p1', nombre: 'Abono Prueba 25 kg', tipo: 'Fertilizantes', prov: 'v1', tarifa: 20, activo: true, min: 5 },
    { id: 'p2', nombre: 'Producto Agotado 1 L', tipo: 'Fitosanitarios', prov: 'v1', tarifa: 8, activo: true },
    { id: 'p3', nombre: 'Descatalogado 5 L', tipo: 'Herbicidas', prov: 'v1', tarifa: 3, activo: false },
  ],
  clientes: [{ id: 'c1', nombre: 'Cliente Uno', propio: false, activo: true }, { id: 'c2', nombre: 'Cliente Dos', propio: false, activo: true }, { id: 'c9', nombre: 'Fincas Propias', propio: true, activo: true }],
  compras: [
    { id: 'k1', ts: 1, fecha: '2026-01-10', prod: 'p1', prov: 'v1', cant: 10, precio: 10, nota: '' },
    { id: 'k2', ts: 2, fecha: '2026-02-10', prod: 'p1', prov: 'v1', cant: 10, precio: 20, nota: '' },
  ],
  pedidos: [
    { id: 'o1', ts: 3, fecha: '2026-02-15', cli: 'c1', nota: '', lineas: [{ k: 'l1', prod: 'p1', txt: '', cant: 4, precio: 20, coste: 15 }] },
    { id: 'o2', ts: 4, fecha: '2026-03-01', cli: 'c1', nota: 'nota inventada', lineas: [{ k: 'l1', prod: 'p1', txt: '', cant: 5, precio: 22.5, coste: 15 }] },
    { id: 'o3', ts: 5, fecha: '2026-03-05', cli: 'c9', nota: '', lineas: [{ k: 'l1', prod: 'p1', txt: '', cant: 2, precio: 15.75, coste: 15 }] },
  ],
  cobros: [],
  comisiones: [{ id: 'm1', ts: 6, fecha: '2026-03-10', producto: 'Producto comisión', prov: 'Proveedor Prueba', cliente: 'Cliente Dos', cant: 10, precio: 10, modo: 'pct', pct: 0.05, fijo: 0, cobrado: false }],
  mxPend: [],
});

pruebasComunes(test, { dir: DIR, lista: LISTA, sembrar: (p, url) => guardar(p, url, BASE, { state: datos() }) });

/* Abre la app con unos datos guardados y pasa la prueba; al final comprueba que no hubo errores */
const con = (d, fn) => async () => {
  const s = await servidor(DIR), p = await pagina();
  try {
    await guardar(p, s.url, BASE, { state: d });
    await p.goto(s.url); await p.waitForFunction(LISTA);
    await fn(p, s);
    assert.deepEqual(p.errores, []);
  } finally { await p.context().close(); await s.parar(); }
};
const sinGuardar = (p) => p.evaluate(() => saveChain);

test('lee los datos guardados sin cambiar nada', con(datos(), async (p) => {
  const d = await guardado(p, BASE, 'state'), o = datos();
  o.settings.lastBackup = d.settings.lastBackup;
  assert.deepEqual(d, o);
}));

const v1 = datos(); delete v1.mxPend; v1.v = 1;
test('pasa los datos de la primera versión a la actual sin perder nada', con(v1, async (p) => {
  const d = await guardado(p, BASE, 'state');
  assert.deepEqual(d, { ...v1, v: 2, mxPend: [] });
}));

test('stock, precio medio y valor', con(datos(), async (p) => {
  const r = await p.evaluate(() => { const s = stockOf('p1'); return { qty: s.qty, valor: s.valor, avg: s.avg, vs: valorStock(), rep: listaReponer().map((x) => x.id) }; });
  assert.deepEqual(r, { qty: 9, valor: 135, avg: 15, vs: { v: 135, n: 1 }, rep: ['p2'] });
}));

test('el coste de una venta no cambia aunque después se compre más caro', con(datos(), async (p) => {
  const r = await p.evaluate(() => {
    const antes = totOf(state.pedidos[0]);
    commit((c) => { c.compras.push({ id: 'k3', ts: 9, fecha: '2026-04-01', prod: 'p1', prov: 'v1', cant: 9, precio: 25, nota: '' }); });
    return { antes, despues: totOf(state.pedidos[0]), avg: stockOf('p1').avg };
  });
  assert.deepEqual(r.antes, { imp: 80, coste: 60, ben: 20 });
  assert.deepEqual(r.despues, r.antes);
  assert.equal(r.avg, 20); // (135 + 225) ÷ 18
}));

test('resumen del año: clientes y fincas propias por separado', con(datos(), async (p) => {
  const r = await p.evaluate(() => { const x = resumenAnio(2026); return { imp: x.imp, coste: x.coste, ben: x.ben, cli: x.cli.imp, own: x.own.imp, com: x.com, n: x.n, feb: x.mes[1], vacio: resumenAnio(2025).imp }; });
  assert.deepEqual(r, { imp: 224, coste: 165, ben: 59, cli: 192.5, own: 31.5, com: 5, n: 3, feb: { imp: 80, ben: 20, compras: 200, salidas: 60 }, vacio: 0 });
}));

test('precio propuesto: tarifa para clientes, precio medio + 5 % para las fincas propias', con(datos(), async (p) => {
  assert.deepEqual(await p.evaluate(() => [precioPropuesto('p1', 'c1'), precioPropuesto('p1', 'c9')]), [20, 15.75]);
}));

test('no deja vender ni borrar compras si el stock quedaría en negativo', con(datos(), async (p) => {
  const r = await p.evaluate(() => {
    const antes = JSON.stringify(state);
    const vender = commit((c) => { c.pedidos.push({ id: 'ox', ts: 9, fecha: '2026-04-01', cli: 'c2', nota: '', lineas: [{ k: 'l1', prod: 'p1', txt: '', cant: 9.01, precio: 20, coste: 15 }] }); });
    const borrar = commit((c) => { c.compras = c.compras.filter((x) => x.id !== 'k2'); });
    return { vender, borrar, igual: JSON.stringify(state) === antes };
  });
  assert.deepEqual(r, { vender: false, borrar: false, igual: true });
}));

test('deudas y cobros a cuenta: salda primero lo más antiguo', con(datos(), async (p) => {
  const r = await p.evaluate(() => {
    const o = { antes: deudaCli('c1'), f: fifo('c1', 100) };
    commit((c) => { c.cobros.push({ id: 'b1', ts: 9, fecha: '2026-04-01', cli: 'c1', aplic: o.f.aplic, nota: '', hist: false }); });
    return { ...o, despues: deudaCli('c1'), est: state.pedidos.map((x) => estadoOf(x)), dd: (({ totCli, totOwn }) => ({ totCli, totOwn }))(deudas()) };
  });
  assert.deepEqual(r, { antes: 192.5, f: { aplic: { o1: 80, o2: 20 }, resto: 0 }, despues: 92.5, est: ['cob', 'par', 'pen'], dd: { totCli: 92.5, totOwn: 31.5 } });
}));

test('si baja el importe de una venta cobrada, lo que sobra pasa a otra deuda; si se borra, se quita', con(datos(), async (p) => {
  const r = await p.evaluate(() => {
    commit((c) => { c.cobros.push({ id: 'b1', ts: 9, fecha: '2026-04-01', cli: 'c1', aplic: { o1: 80 }, nota: '', hist: false }); });
    commit((c) => { c.pedidos[0].lineas[0].cant = 3; });
    const baja = { ...state.cobros[0].aplic };
    commit((c) => { c.pedidos = c.pedidos.filter((x) => x.id !== 'o1'); });
    return { baja, borrada: state.cobros[0].aplic, quitado: lastTrim };
  });
  assert.deepEqual(r, { baja: { o1: 60, o2: 20 }, borrada: { o2: 20 }, quitado: 60 });
}));

test('todas las pestañas y los ajustes abren con datos', con(datos(), async (p) => {
  for (const t of ['inicio', 'ventas', 'compras', 'stock', 'deudas', 'comisiones']) {
    await p.click(`.tab[data-tab="${t}"]`);
    assert.equal(await p.evaluate(() => ui.tab), t);
    const txt = await p.innerText('body');
    assert.ok(!/NaN|undefined|\[object/.test(txt), `en ${t} sale un dato roto: ${(txt.match(/.*(NaN|undefined|\[object).*/) || [])[0]}`);
  }
  await p.click('#btnSettings');
  assert.match(await p.innerText('.sheet-body'), /Restaurar desde fichero/);
}));

test('anotar una venta como se hace en el móvil, y sigue ahí al volver a abrir', con(datos(), async (p) => {
  await p.click('.tab[data-tab="ventas"]'); await p.click('#fab');
  await p.selectOption('#pC', 'c9');
  await p.selectOption('[data-f="prod"]', 'p1');
  assert.equal(await p.inputValue('[data-f="precio"]'), '15,75');
  await p.fill('[data-f="cant"]', '9,5'); await p.click('#pSave'); // hay 9: no debe dejar
  assert.equal(await p.evaluate(() => state.pedidos.length), 3);
  await p.fill('[data-f="cant"]', '3'); await p.click('#pSave');
  await p.waitForFunction(() => state.pedidos.length === 4);
  await sinGuardar(p); await p.reload(); await p.waitForFunction(LISTA);
  const l = await p.evaluate(() => { const x = state.pedidos[3]; return { cli: x.cli, ...x.lineas[0], k: null, stock: stockOf('p1').qty }; });
  assert.deepEqual(l, { cli: 'c9', k: null, prod: 'p1', txt: '', cant: 3, precio: 15.75, coste: 15, stock: 6 });
}));

test('la copia en fichero se puede restaurar entera, y un fichero que no es se rechaza', con(datos(), async (p) => {
  const copia = await p.evaluate(() => JSON.stringify({ app: 'ventas-fgagro', version: APP_VERSION, state }));
  const orig = JSON.parse(copia).state;
  await p.evaluate(() => commit((c) => { c.pedidos = []; c.cobros = []; }));
  p.on('dialog', (d) => d.accept());
  await p.click('#btnSettings');
  await p.setInputFiles('#sRs', { name: 'otra.json', mimeType: 'application/json', buffer: Buffer.from('{"state":{"movs":[]}}') });
  await p.waitForFunction(() => /no es una copia/.test(document.querySelector('#toast').textContent));
  assert.equal(await p.evaluate(() => state.productos.length), 3);
  await p.setInputFiles('#sRs', { name: 'copia.json', mimeType: 'application/json', buffer: Buffer.from(copia) });
  await p.waitForFunction(() => state.pedidos.length === 3);
  await sinGuardar(p);
  assert.deepEqual(await guardado(p, BASE, 'state'), orig);
}));

test('lo que se manda a la hoja de Google lleva todas las líneas y el estado completo', con(datos(), async (p) => {
  const r = await p.evaluate(() => { const x = syncPayload(); return { filas: Object.fromEntries(x.tablas.map((t) => [t.nombre, t.filas.length])), anchos: x.tablas.every((t) => t.filas.every((f) => f.length === t.cabecera.length)), igual: x.estado === JSON.stringify(state) }; });
  assert.ok(r.igual); assert.ok(r.anchos, 'una fila no tiene las mismas columnas que su cabecera');
  assert.deepEqual([r.filas.Ventas, r.filas.Compras, r.filas.Stock, r.filas.Pendientes, r.filas.Cobros, r.filas.Comisiones], [3, 2, 3, 3, 0, 1]);
}));

test.after(cerrar);
