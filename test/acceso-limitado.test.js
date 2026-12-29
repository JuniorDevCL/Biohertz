import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import {
  esRutaDeEquiposOClientes,
  puedeEliminarEquipos,
  soloEquiposYClientes,
} from '../src/services/accesoLimitado.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 4071;
const BASE = `http://127.0.0.1:${PORT}`;
const CLAVE = 'clave-de-prueba';
const CONSTANZA = 'Constanzasotovera1@gmail.com';
const TECNICO = 'tecnico@biohertz.cl';

test('reconoce la cuenta limitada sin importar mayúsculas ni espacios', () => {
  assert.equal(soloEquiposYClientes({ rol: 'user', email: CONSTANZA }), true);
  assert.equal(soloEquiposYClientes({ rol: 'user', email: ' constanzasotovera1@GMAIL.com ' }), true);
  assert.equal(soloEquiposYClientes({ rol: 'user', email: TECNICO }), false);
  assert.equal(soloEquiposYClientes(undefined), false);
});

test('solo equipos y clientes cuentan como rutas permitidas', () => {
  const permitidas = ['/equipos', '/equipos/', '/equipos/5', '/Equipos/5', '/clientes', '/clientes/3/contactos/1'];
  const bloqueadas = [
    '/', '/dashboard', '/tickets', '/tickets/1', '/mantenciones', '/mantenciones/nueva', '/calendario',
    '/usuarios', '/auth/users', '/ortografia', '/equiposx', '/equipos/5/mantenciones', '/EQUIPOS/5/Mantenciones/9',
  ];
  permitidas.forEach((ruta) => assert.equal(esRutaDeEquiposOClientes(ruta), true, ruta));
  bloqueadas.forEach((ruta) => assert.equal(esRutaDeEquiposOClientes(ruta), false, ruta));
});

test('eliminar equipos: admin y cuenta limitada sí, el resto no', () => {
  assert.equal(puedeEliminarEquipos({ rol: 'admin', email: 'otro@biohertz.cl' }), true);
  assert.equal(puedeEliminarEquipos({ rol: 'user', email: CONSTANZA }), true);
  assert.equal(puedeEliminarEquipos({ rol: 'user', email: TECNICO }), false);
  assert.equal(puedeEliminarEquipos(null), false);
});

test('el correo puede ingresar con Google', async () => {
  process.env.OFFLINE = 'true';
  process.env.GOOGLE_CLIENT_ID ||= 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET ||= 'test-client-secret';
  const { isAllowed } = await import('../src/passport.js');
  assert.equal(isAllowed(CONSTANZA), true);
  assert.equal(isAllowed('desconocido@gmail.com'), false);
});

function datosFicticios() {
  const password = bcrypt.hashSync(CLAVE, 4);
  const ahora = new Date().toISOString();
  const equipo = (id, extra = {}) => ({
    id, nombre: `Equipo ${id}`, marca: 'Marca', modelo: 'Modelo', numero_serie: `SN-${id}`,
    estado: 'operativo', cliente: 'CLIENTE UNO', cliente_id: 1, mantenciones: [], creado_en: ahora, actualizado_en: ahora, ...extra,
  });
  return {
    seq: { usuarios: 3, tickets: 2, comentarios: 1, equipos: 4, clientes: 3, mantenciones_fichas: 2, eventos: 1 },
    usuarios: [
      { id: 1, nombre: 'Constanza', email: CONSTANZA, password, rol: 'user' },
      { id: 2, nombre: 'Técnico', email: TECNICO, password, rol: 'user' },
    ],
    tickets: [{ id: 1, titulo: 'TICKET-PRIVADO', equipo_id: 1, cliente_id: 1, estado: 'pendiente', creado_en: ahora }],
    comentarios: [],
    equipos: [equipo(1, { mantenciones: [{ id: 9, trabajo: 'HISTORIAL-PRIVADO' }] }), equipo(2), equipo(3)],
    clientes: [
      { id: 1, nombre: 'CLIENTE UNO', creado_en: ahora, actualizado_en: ahora },
      { id: 2, nombre: 'CLIENTE DOS', creado_en: ahora, actualizado_en: ahora },
    ],
    mantenciones_fichas: [{ id: 1, equipo_id: 1, estado: 'firmada', trabajo: 'INFORME-PRIVADO', creado_en: ahora }],
    eventos: [],
  };
}

async function levantarServidor(t) {
  // Carpeta temporal: el servidor lee y escribe store.json en su cwd.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'biohertz-acceso-'));
  fs.writeFileSync(path.join(cwd, 'store.json'), JSON.stringify(datosFicticios()));
  fs.symlinkSync(path.join(ROOT, 'views'), path.join(cwd, 'views'));
  fs.mkdirSync(path.join(cwd, 'public'));

  const env = {
    ...process.env,
    OFFLINE: 'true',
    PORT: String(PORT),
    NODE_ENV: 'test',
    JWT_SECRET: 'offline_secret',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
  };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, [path.join(ROOT, 'src/index.js')], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  let logs = '';
  child.stdout.on('data', (d) => { logs += d; });
  child.stderr.on('data', (d) => { logs += d; });
  const limite = Date.now() + 20000;
  while (Date.now() < limite) {
    const ok = await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false);
    if (ok) return { store: () => JSON.parse(fs.readFileSync(path.join(cwd, 'store.json'), 'utf8')) };
    if (child.exitCode != null) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('El servidor de prueba no levantó\n' + logs);
}

async function ingresar(email) {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/html' },
    body: JSON.stringify({ email, password: CLAVE }),
    redirect: 'manual',
  });
  assert.equal(res.status, 302);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const pedir = (method, accept) => (ruta, body) => fetch(`${BASE}${ruta}`, {
    method,
    headers: { Cookie: cookie, Accept: accept, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  return {
    pagina: pedir('GET', 'text/html'),
    get: pedir('GET', 'application/json'),
    post: pedir('POST', 'application/json'),
    patch: pedir('PATCH', 'application/json'),
    del: pedir('DELETE', 'application/json'),
  };
}

test('la cuenta limitada trabaja solo en equipos y clientes', async (t) => {
  const servidor = await levantarServidor(t);
  const constanza = await ingresar(CONSTANZA);
  const tecnico = await ingresar(TECNICO);

  await t.test('las demás páginas la devuelven a Equipos', async () => {
    // Con barra final: /mantenciones coincide con una carpeta de public/ y express.static la redirige antes.
    for (const ruta of ['/dashboard', '/tickets', '/mantenciones/', '/mantenciones/1', '/calendario', '/usuarios']) {
      const res = await constanza.pagina(ruta);
      assert.equal(res.status, 302, ruta);
      assert.equal(res.headers.get('location'), '/equipos', ruta);
    }
  });

  await t.test('las demás APIs responden 403', async () => {
    const respuestas = await Promise.all([
      constanza.get('/tickets/1'),
      constanza.get('/auth/users'),
      constanza.get('/mantenciones/fotos/1/foto.jpg'),
      constanza.get('/equipos/1/mantenciones'),
      constanza.post('/tickets', { titulo: 'x' }),
      constanza.post('/equipos/1/mantenciones', { trabajo: 'x' }),
      constanza.del('/tickets/1'),
      constanza.del('/mantenciones/1'),
    ]);
    respuestas.forEach((res) => assert.equal(res.status, 403, res.url));
    assert.equal(servidor.store().tickets.length, 1);
    assert.equal(servidor.store().mantenciones_fichas.length, 1);
  });

  await t.test('las páginas permitidas no muestran otras secciones ni sus datos', async () => {
    for (const ruta of ['/equipos', '/clientes', '/clientes/1']) {
      const res = await constanza.pagina(ruta);
      const html = await res.text();
      assert.equal(res.status, 200, ruta);
      assert.match(html, /href="\/equipos" class="sidebar-link"/);
      assert.match(html, /href="\/clientes" class="sidebar-link"/);
      assert.doesNotMatch(html, /href="\/(dashboard|tickets|mantenciones|calendario|usuarios)" class="sidebar-link"/, ruta);
      assert.doesNotMatch(html, /PRIVADO|Ver informes técnicos|Tickets del cliente|ticket-details-modal/, ruta);
      assert.doesNotMatch(html, new RegExp(TECNICO), ruta);
    }
    assert.match(await (await constanza.pagina('/equipos')).text(), /Eliminar equipo/);
  });

  await t.test('el detalle no incluye tickets ni informes', async () => {
    const equipo = await (await constanza.get('/equipos/1')).json();
    const cliente = await (await constanza.get('/clientes/1')).json();
    assert.equal(equipo.numero_serie, 'SN-1');
    assert.equal(cliente.equipos.length, 3);
    assert.doesNotMatch(JSON.stringify([equipo, cliente]), /PRIVADO/);
  });

  await t.test('puede agregar, modificar y quitar equipos', async () => {
    const creado = await constanza.post('/equipos', { marca: 'Nueva', modelo: 'M1', numero_serie: 'SN-NUEVO' });
    assert.equal(creado.status, 201);
    const { equipo } = await creado.json();
    const editado = await constanza.patch(`/equipos/${equipo.id}`, { ubicacion: 'Bodega' });
    assert.equal((await editado.json()).equipo.ubicacion, 'Bodega');
    assert.equal((await constanza.del(`/equipos/${equipo.id}`)).status, 200);
    assert.equal(servidor.store().equipos.some((e) => e.id === equipo.id), false);
  });

  await t.test('al guardar un equipo no lee ni cambia su historial de mantenciones', async () => {
    const historial = [{ id: 1, trabajo: 'FALSO' }];
    const editado = await constanza.patch('/equipos/1', { ubicacion: 'Sala 2', mantenciones: historial });
    const creado = await constanza.post('/equipos', { marca: 'Otra', mantenciones: historial });
    const { equipo } = await creado.json();

    assert.equal(editado.status, 200);
    assert.equal(creado.status, 201);
    assert.doesNotMatch(await editado.text(), /PRIVADO|FALSO/);
    assert.equal('mantenciones' in equipo, false);
    const guardados = servidor.store().equipos;
    assert.equal(guardados.find((e) => e.id === 1).ubicacion, 'Sala 2');
    assert.match(JSON.stringify(guardados), /HISTORIAL-PRIVADO/);
    assert.doesNotMatch(JSON.stringify(guardados), /FALSO/);
  });

  await t.test('no puede quitar un equipo con informes, porque se borrarían con él', async () => {
    const res = await constanza.del('/equipos/1');
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /informes técnicos/);
    assert.equal(servidor.store().equipos.some((e) => e.id === 1), true);
  });

  await t.test('puede agregar, modificar y quitar clientes', async () => {
    const creado = await constanza.post('/clientes', { nombre: 'Cliente Nuevo' });
    assert.equal(creado.status, 201);
    const { id } = await creado.json();
    assert.equal((await constanza.patch(`/clientes/${id}`, { telefono: '123' })).status, 200);
    assert.equal((await constanza.del(`/clientes/${id}`)).status, 200);
    assert.equal(servidor.store().clientes.some((c) => c.id === id), false);
  });

  await t.test('el resto del personal sigue igual', async () => {
    assert.equal((await tecnico.pagina('/tickets')).status, 200);
    const html = await (await tecnico.pagina('/equipos')).text();
    assert.match(html, /href="\/dashboard" class="sidebar-link"/);
    assert.match(html, /Ver informes técnicos/);
    assert.doesNotMatch(html, /Eliminar equipo/);
    assert.match(await (await tecnico.pagina('/clientes/1')).text(), /Tickets del cliente/);
    assert.equal((await tecnico.get('/mantenciones/fotos/1/foto.jpg')).status, 404);
    assert.equal((await tecnico.del('/equipos/2')).status, 403);
  });
});
