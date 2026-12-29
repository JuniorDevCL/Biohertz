import { Router } from 'express';
import pool from '../db.js';
import authRequired from '../middleware/authRequired.js';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import {
  emptyToNull,
  parseMonths,
  addMonthsYmd,
  parseMpFechas,
  syncMpGarantiaEventos
} from '../services/garantiaEquipo.js';
import { puedeEliminarEquipos, sinHistorial, soloEquiposYClientes } from '../services/accesoLimitado.js';

const router = Router();

const mantencionesDir = path.join(process.cwd(), 'public', 'mantenciones');
try {
  fs.mkdirSync(mantencionesDir, { recursive: true });
} catch {}

const mantencionesStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, mantencionesDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '';
    const base = path.basename(file.originalname, ext).replace(/\s+/g, '-').toLowerCase();
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, `eq${req.params?.id || 'x'}-${base}-${unique}${ext}`);
  }
});

const mantencionesUpload = multer({
  storage: mantencionesStorage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (file.mimetype !== 'application/pdf' && file.mimetype !== 'image/png') {
      return cb(new Error('Solo se permiten archivos PNG o PDF'));
    }
    cb(null, true);
  }
});

function buildEquipoNombre({ nombre, marca, modelo, numero_serie }) {
  const explicit = typeof nombre === 'string' ? nombre.trim() : '';
  if (explicit) return explicit.slice(0, 150);
  const fromMarcaModelo = [marca, modelo]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ');
  if (fromMarcaModelo) return fromMarcaModelo.slice(0, 150);
  const serie = String(numero_serie || '').trim();
  if (serie) return `Equipo ${serie}`.slice(0, 150);
  return 'Equipo';
}

function trimOrNull(value) {
  if (typeof value !== 'string') return value ?? null;
  const trimmed = value.trim();
  return trimmed || null;
}

function normalizeEstadoEquipo(estado) {
  const v = String(estado || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (v === 'en_reparacion' || v === 'reparacion') return 'en_reparacion';
  return 'operativo';
}

const EQUIPOS_ORDER_BY = `ORDER BY NULLIF(LOWER(TRIM(marca)), '') ASC NULLS LAST, NULLIF(LOWER(TRIM(modelo)), '') ASC NULLS LAST, NULLIF(LOWER(TRIM(numero_serie)), '') ASC NULLS LAST, id ASC`;

const EQUIPO_BUSQUEDA = {
  nombre: 'nombre',
  marca: 'marca',
  modelo: 'modelo',
  cliente: 'cliente',
  serie: 'numero_serie',
  orden: 'numero_orden',
  ubicacion: 'ubicacion',
  aplicacion: 'aplicacion',
  estado: 'estado'
};

const EQUIPO_CAMPO_LABEL = {
  nombre: 'Equipo',
  marca: 'Marca',
  modelo: 'Modelo',
  cliente: 'Cliente',
  serie: 'Serie',
  orden: 'Nº orden',
  ubicacion: 'Ubicación',
  aplicacion: 'Aplicación',
  estado: 'Estado'
};

function buildEquiposWhere(query) {
  const where = [];
  const values = [];
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  const campo = Object.prototype.hasOwnProperty.call(EQUIPO_BUSQUEDA, query.campo) ? String(query.campo) : '';

  if (query.estado && campo !== 'estado') {
    values.push(query.estado);
    where.push(`estado = $${values.length}`);
  }

  if (q && campo === 'estado') {
    const v = q.toLowerCase();
    const estadoVal = v.includes('repar') ? 'en_reparacion' : (v.includes('oper') ? 'operativo' : null);
    if (estadoVal) {
      values.push(estadoVal);
      where.push(`estado = $${values.length}`);
    } else {
      values.push(`%${q}%`);
      where.push(`estado ILIKE $${values.length}`);
    }
  } else if (q && campo) {
    values.push(`%${q}%`);
    where.push(`${EQUIPO_BUSQUEDA[campo]} ILIKE $${values.length}`);
  } else if (q) {
    values.push(`%${q}%`);
    const n = values.length;
    where.push(`(nombre ILIKE $${n} OR marca ILIKE $${n} OR modelo ILIKE $${n} OR numero_serie ILIKE $${n} OR numero_orden ILIKE $${n} OR ubicacion ILIKE $${n} OR cliente ILIKE $${n} OR aplicacion ILIKE $${n})`);
  }

  if (query.marca) { values.push(`%${query.marca}%`); where.push(`marca ILIKE $${values.length}`); }
  if (query.aplicacion) { values.push(`%${query.aplicacion}%`); where.push(`aplicacion ILIKE $${values.length}`); }
  if (query.modelo) { values.push(`%${query.modelo}%`); where.push(`modelo ILIKE $${values.length}`); }
  if (query.anio_venta) { values.push(parseInt(query.anio_venta, 10)); where.push(`anio_venta = $${values.length}`); }
  if (query.serie) { values.push(`%${query.serie}%`); where.push(`numero_serie ILIKE $${values.length}`); }
  if (query.cliente) { values.push(`%${query.cliente}%`); where.push(`cliente ILIKE $${values.length}`); }

  return {
    where,
    values,
    q,
    campo,
    campoLabel: campo ? EQUIPO_CAMPO_LABEL[campo] : 'Todos los campos'
  };
}

let extendedReady = false;
async function ensureExtendedSchema() {
  if (extendedReady) return;
  try {
    await pool.query(`
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS aplicacion VARCHAR(150);
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS cliente VARCHAR(150);
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS anio_venta INTEGER;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS cliente_id INTEGER;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS fecha_instalacion DATE;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS numero_orden VARCHAR(150);
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS fecha_embarque DATE;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS fecha_ingreso DATE;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS plazo_garantia_meses INTEGER;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS fecha_vencimiento_garantia DATE;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS mp_garantia_fechas JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE equipos ADD COLUMN IF NOT EXISTS mantenciones JSONB DEFAULT '[]'::jsonb;
    `);
  } catch {}
  try {
    await pool.query(`ALTER TABLE equipos ALTER COLUMN estado SET DEFAULT 'operativo'`);
    await pool.query(`UPDATE equipos SET estado = 'operativo' WHERE estado IS NULL OR estado NOT IN ('operativo', 'en_reparacion')`);
  } catch {}
  extendedReady = true;
}

let clientsCache = null;
let clientsCacheTs = 0;
const CLIENTS_CACHE_TTL_MS = 5 * 60 * 1000;

async function getClientsCached() {
  const now = Date.now();
  if (clientsCache && now - clientsCacheTs < CLIENTS_CACHE_TTL_MS) {
    return clientsCache;
  }
  const result = await pool.query('SELECT id, nombre FROM clientes ORDER BY nombre');
  clientsCache = result.rows;
  clientsCacheTs = now;
  return clientsCache;
}

export function clearEquiposClientsCache() {
  clientsCache = null;
  clientsCacheTs = 0;
}

async function tieneInformesTecnicos(equipoId) {
  const r = await pool.query('SELECT id FROM mantenciones_fichas WHERE equipo_id = $1 LIMIT 1', [equipoId]);
  return r.rowCount > 0;
}

router.get('/', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { limit: limitStr, offset: offsetStr } = req.query;
    const { where, values, q, campo, campoLabel } = buildEquiposWhere(req.query);
    let limit = parseInt(limitStr);
    let offset = parseInt(offsetStr);
    if (isNaN(limit) || limit <= 0) limit = 50;
    if (limit > 100) limit = 100;
    if (isNaN(offset) || offset < 0) offset = 0;

    const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const selectCols = `id, nombre, marca, modelo, numero_serie, numero_orden, fecha_embarque, fecha_ingreso, ubicacion, estado, cliente, cliente_id, anio_venta, fecha_instalacion, plazo_garantia_meses, fecha_vencimiento_garantia, mp_garantia_fechas, actualizado_en`;
    const wantsJson = String(req.get('accept') || '').includes('application/json');
    const sql = wantsJson
      ? `SELECT ${selectCols} FROM equipos${whereSql} ${EQUIPOS_ORDER_BY} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`
      : `SELECT ${selectCols} FROM equipos${whereSql} ${EQUIPOS_ORDER_BY}`;
    const result = await pool.query(sql, wantsJson ? [...values, limit, offset] : values);

    const totalSql = 'SELECT COUNT(*) FROM equipos';
    const totalResult = await pool.query(totalSql);
    const totalEquipos = Number(totalResult.rows[0].count) || 0;

    const clients = await getClientsCached();

    if (String(req.get('accept') || '').includes('application/json')) {
      return res.json({
        equipos: result.rows,
        total: totalEquipos,
        limit,
        offset
      });
    }

    const usuariosRes = await pool.query('SELECT id, nombre, email FROM usuarios ORDER BY nombre');

    res.render('equipos', {
      equipos: result.rows,
      clientes: clients,
      usuarios: usuariosRes.rows,
      query: q || '',
      campo,
      campoLabel,
      totalEquipos,
      puedeEliminar: puedeEliminarEquipos(req.user),
      title: 'Equipos - BIODATA',
      user: req.user || req.session.user || { nombre: 'Usuario' }
    });
  } catch (err) {
    console.error('Error al listar equipos:', err);
    res.status(500).json({ error: 'Error al listar equipos' });
  }
});

router.get('/count', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { where, values } = buildEquiposWhere(req.query);
    const sql = `SELECT COUNT(*) FROM equipos${where.length ? ' WHERE ' + where.join(' AND ') : ''}`;
    const result = await pool.query(sql, values);
    res.json({ total: Number(result.rows[0].count) });
  } catch (err) {
    console.error('Error en /equipos/count:', err);
    res.status(500).json({ error: 'Error al contar equipos' });
  }
});

router.get('/:id', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { id } = req.params;
    const result = await pool.query(`SELECT * FROM equipos WHERE id = $1`, [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });

    const accept = String(req.get('accept') || '');
    if (accept.includes('text/html')) {
      return res.redirect(`/equipos?detalle=${encodeURIComponent(id)}`);
    }

    const equipo = result.rows[0];
    if (soloEquiposYClientes(req.user)) return res.json(sinHistorial(equipo));

    // Obtener tickets asociados
    const ticketsRes = await pool.query(`
      SELECT t.*, 
             u.nombre AS creado_por_nombre, 
             ua.nombre AS asignado_a_nombre
      FROM tickets t
      LEFT JOIN usuarios u ON u.id = t.creado_por
      LEFT JOIN usuarios ua ON ua.id = t.asignado_a
      WHERE t.equipo_id = $1
      ORDER BY t.creado_en DESC
    `, [id]);

    equipo.tickets = ticketsRes.rows;

    try {
      const { ensureMantencionesSchema } = await import('../services/mantencionesSchema.js');
      await ensureMantencionesSchema();
      const fichasRes = await pool.query(
        `SELECT id, tipo, estado, fecha, hora, trabajo, nota, realizado_por, firmada_en, creado_en,
                archivo_ruta, archivo_nombre
         FROM mantenciones_fichas
         WHERE equipo_id = $1
         ORDER BY COALESCE(fecha, creado_en::date) DESC, id DESC`,
        [id]
      );
      equipo.fichas_mantencion = fichasRes.rows;
      // Compat: también exponer como mantenciones para la UI
      equipo.mantenciones = fichasRes.rows.map((f) => ({
        id: f.id,
        ficha_id: f.id,
        fecha: f.fecha,
        hora: f.hora,
        trabajo: f.trabajo,
        nota: f.nota,
        realizado_por: f.realizado_por,
        tipo: f.tipo,
        estado: f.estado,
        archivo: f.archivo_ruta ? { ruta: f.archivo_ruta, nombre: f.archivo_nombre } : null,
      }));
    } catch (e) {
      console.warn('No se pudieron cargar fichas de mantención:', e.message);
    }

    res.json(equipo);
  } catch (err) {
    console.error('Error al obtener equipo:', err);
    res.status(500).json({ error: 'Error al obtener equipo' });
  }
});

router.post('/', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    let { nombre, marca, modelo, numero_serie, numero_orden, fecha_embarque, fecha_ingreso, ubicacion, estado, aplicacion, cliente, cliente_id, anio_venta, fecha_instalacion, plazo_garantia_meses, mantenciones } = req.body;
    const limitado = soloEquiposYClientes(req.user);
    if (limitado) mantenciones = undefined;
    marca = trimOrNull(marca);
    modelo = trimOrNull(modelo);
    if (typeof numero_serie === 'string') numero_serie = numero_serie.trim() || null;
    if (typeof numero_orden === 'string') numero_orden = numero_orden.trim() || null;
    nombre = buildEquipoNombre({ nombre, marca, modelo, numero_serie });
    const plazoMeses = parseMonths(plazo_garantia_meses);
    const fechaInst = emptyToNull(fecha_instalacion);
    const vencimiento = addMonthsYmd(fechaInst, plazoMeses);
    const mpFechas = parseMpFechas(req.body);
    // if (!cliente_id) return res.status(400).json({ error: 'Debe seleccionar un cliente' }); // Permitir STOCK (null)

    let finalClienteName = cliente;
    let finalClienteId = (cliente_id && cliente_id !== 'STOCK') ? parseInt(cliente_id) : null;

    if (!finalClienteName && finalClienteId) {
      try {
        const cRes = await pool.query('SELECT * FROM clientes WHERE id = $1', [finalClienteId]);
        if (cRes.rowCount > 0) {
          finalClienteName = cRes.rows[0].nombre;
        }
      } catch (e) {
        console.warn('Could not fetch client name for equipment creation', e);
      }
    }

    const insert = await pool.query(
      `INSERT INTO equipos (nombre, marca, modelo, numero_serie, numero_orden, fecha_embarque, fecha_ingreso, ubicacion, estado, aplicacion, cliente, cliente_id, anio_venta, fecha_instalacion, plazo_garantia_meses, fecha_vencimiento_garantia, mp_garantia_fechas, mantenciones, creado_en, actualizado_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, COALESCE($18::jsonb, '[]'::jsonb), NOW(), NOW())
       RETURNING *`,
      [nombre, marca || null, modelo || null, numero_serie || null, numero_orden || null, emptyToNull(fecha_embarque), emptyToNull(fecha_ingreso), ubicacion || null, normalizeEstadoEquipo(estado), aplicacion || null, finalClienteName || null, finalClienteId, anio_venta ? parseInt(anio_venta) : null, fechaInst, plazoMeses, vencimiento, JSON.stringify(mpFechas), mantenciones ? JSON.stringify(mantenciones) : null]
    );

    try {
      await syncMpGarantiaEventos({
        equipoId: insert.rows[0].id,
        clienteId: finalClienteId,
        fechas: mpFechas,
        tituloBase: `MP Garantía · ${insert.rows[0].numero_serie || insert.rows[0].nombre}`,
        userId: req.user?.id
      });
    } catch (e) {
      console.warn('No se pudieron crear eventos de MP garantía:', e.message);
    }

    const io = req.app.get('io');
    io?.emit('equipo:created', insert.rows[0]);

    if (req.accepts('json') && !req.accepts('html')) {
      const equipo = limitado ? sinHistorial(insert.rows[0]) : insert.rows[0];
      return res.status(201).json({ mensaje: 'Equipo creado', equipo });
    }

    res.redirect('/equipos');
  } catch (err) {
    console.error('Error al crear equipo:', err);
    res.status(500).json({ error: 'Error al crear equipo' });
  }
});

router.patch('/:id', authRequired, async (req, res) => {
  try {
    const { id } = req.params;
    await ensureExtendedSchema();
    let { nombre, marca, modelo, numero_serie, numero_orden, fecha_embarque, fecha_ingreso, ubicacion, estado, aplicacion, cliente, cliente_id, anio_venta, fecha_instalacion, plazo_garantia_meses, mantenciones } = req.body;
    const limitado = soloEquiposYClientes(req.user);
    if (limitado) mantenciones = undefined;
    if (typeof numero_serie === 'string') numero_serie = numero_serie.trim() || null;
    if (typeof numero_orden === 'string') numero_orden = numero_orden.trim() || null;
    const plazoMeses = parseMonths(plazo_garantia_meses);
    const fechaInst = emptyToNull(fecha_instalacion);
    const vencimiento = addMonthsYmd(fechaInst, plazoMeses);
    const hasMpFechas = Object.prototype.hasOwnProperty.call(req.body, 'mp_fechas')
      || Object.prototype.hasOwnProperty.call(req.body, 'cant_mp_garantia');
    const mpFechas = hasMpFechas ? parseMpFechas(req.body) : null;

    let finalClienteName = cliente;
    let finalClienteId = cliente_id;

    // If updating client_id but not client name, try to fetch name
    if (cliente_id !== undefined && cliente === undefined) {
       const cid = (cliente_id && cliente_id !== 'STOCK') ? parseInt(cliente_id) : null;
       if (cid) {
          try {
             const cRes = await pool.query('SELECT nombre FROM clientes WHERE id = $1', [cid]);
             if (cRes.rowCount > 0) {
                finalClienteName = cRes.rows[0].nombre;
             }
          } catch (e) { console.warn('Error fetching client name in patch', e); }
       } else if (cliente_id === null || cliente_id === 'STOCK') {
           // If clearing client, clear name too if not provided
           finalClienteName = null;
       }
    }

    const update = await pool.query(
      `UPDATE equipos
       SET nombre = COALESCE($1, nombre),
           marca = COALESCE($2, marca),
           modelo = COALESCE($3, modelo),
           numero_serie = COALESCE($4, numero_serie),
           numero_orden = COALESCE($5, numero_orden),
           fecha_embarque = COALESCE($6, fecha_embarque),
           fecha_ingreso = COALESCE($7, fecha_ingreso),
           ubicacion = COALESCE($8, ubicacion),
           estado = COALESCE($9, estado),
           aplicacion = COALESCE($10, aplicacion),
           cliente = COALESCE($11, cliente),
           cliente_id = COALESCE($12, cliente_id),
           anio_venta = COALESCE($13, anio_venta),
           fecha_instalacion = COALESCE($14, fecha_instalacion),
           plazo_garantia_meses = COALESCE($15, plazo_garantia_meses),
           fecha_vencimiento_garantia = COALESCE($16, fecha_vencimiento_garantia),
           mp_garantia_fechas = COALESCE($17::jsonb, mp_garantia_fechas),
           mantenciones = COALESCE($18::jsonb, mantenciones),
           actualizado_en = NOW()
       WHERE id = $19
       RETURNING *`,
      [
        nombre, marca, modelo, numero_serie, numero_orden,
        emptyToNull(fecha_embarque), emptyToNull(fecha_ingreso), ubicacion, estado !== undefined ? normalizeEstadoEquipo(estado) : undefined, aplicacion, finalClienteName,
        (finalClienteId && finalClienteId !== 'STOCK') ? parseInt(finalClienteId) : (finalClienteId === null || finalClienteId === 'STOCK' ? null : undefined),
        anio_venta ? parseInt(anio_venta) : null,
        fechaInst,
        plazoMeses,
        vencimiento,
        mpFechas ? JSON.stringify(mpFechas) : null,
        mantenciones ? JSON.stringify(mantenciones) : null,
        id
      ]
    );

    if (update.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });

    if (mpFechas) {
      try {
        await syncMpGarantiaEventos({
          equipoId: update.rows[0].id,
          clienteId: update.rows[0].cliente_id,
          fechas: mpFechas,
          tituloBase: `MP Garantía · ${update.rows[0].numero_serie || update.rows[0].nombre}`,
          userId: req.user?.id
        });
      } catch (e) {
        console.warn('No se pudieron actualizar eventos de MP garantía:', e.message);
      }
    }

    const equipo = limitado ? sinHistorial(update.rows[0]) : update.rows[0];
    res.json({ mensaje: 'Equipo actualizado', equipo });

    const io = req.app.get('io');
    io?.emit('equipo:updated', update.rows[0]);
  } catch (err) {
    console.error('Error al actualizar equipo:', err);
    res.status(500).json({ error: 'Error al actualizar equipo' });
  }
});

router.delete('/:id', authRequired, async (req, res) => {
  try {
    if (!puedeEliminarEquipos(req.user)) {
      return res.status(403).json({ error: 'Solo admin puede eliminar equipos' });
    }
    const { id } = req.params;
    // Borrar el equipo borra también sus informes (ON DELETE CASCADE), y esta cuenta no maneja informes.
    if (soloEquiposYClientes(req.user) && await tieneInformesTecnicos(id)) {
      return res.status(409).json({
        error: 'Este equipo tiene informes técnicos y se borrarían con él. Pide a un administrador que lo elimine.'
      });
    }
    const del = await pool.query(`DELETE FROM equipos WHERE id = $1`, [id]);
    if (del.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });

    res.json({ mensaje: 'Equipo eliminado' });

    const io = req.app.get('io');
    io?.emit('equipo:deleted', { id });
  } catch (err) {
    console.error('Error al eliminar equipo:', err);
    res.status(500).json({ error: 'Error al eliminar equipo' });
  }
});

// Mantenciones
router.get('/:id/mantenciones', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { id } = req.params;
    const r = await pool.query('SELECT mantenciones FROM equipos WHERE id = $1', [id]);
    if (r.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });
    res.json(r.rows[0].mantenciones || []);
  } catch (err) {
    console.error('Error al listar mantenciones:', err);
    res.status(500).json({ error: 'Error al listar mantenciones' });
  }
});

router.post('/:id/mantenciones', authRequired, mantencionesUpload.single('archivo'), async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { id } = req.params;
    const { fecha, hora, trabajo, nota, realizado_por } = req.body;
    const file = req.file || null;
    const r = await pool.query('SELECT mantenciones FROM equipos WHERE id = $1', [id]);
    if (r.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });
    const list = Array.isArray(r.rows[0].mantenciones) ? r.rows[0].mantenciones : [];
    const archivo = file
      ? {
          nombre: file.originalname,
          ruta: `/mantenciones/${file.filename}`,
          tipo: file.mimetype
        }
      : null;
    const entry = {
      id: Date.now(),
      fecha: fecha || null,
      hora: hora || null,
      trabajo: trabajo || '',
      nota: nota || '',
      realizado_por: realizado_por || (req.user && req.user.nombre) || null,
      archivo
    };
    const next = [...list, entry];
    const u = await pool.query('UPDATE equipos SET mantenciones = $1::jsonb, actualizado_en = NOW() WHERE id = $2 RETURNING mantenciones', [JSON.stringify(next), id]);
    res.status(201).json(u.rows[0].mantenciones);
  } catch (err) {
    console.error('Error al agregar mantención:', err);
    res.status(500).json({ error: 'Error al agregar mantención' });
  }
});

router.patch('/:id/mantenciones/:mid', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { id, mid } = req.params;
    const { fecha, trabajo, nota } = req.body;
    const r = await pool.query('SELECT mantenciones FROM equipos WHERE id = $1', [id]);
    if (r.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });
    const list = Array.isArray(r.rows[0].mantenciones) ? r.rows[0].mantenciones : [];
    const next = list.map(m => (String(m.id) === String(mid) ? { ...m, fecha: fecha ?? m.fecha, trabajo: trabajo ?? m.trabajo, nota: nota ?? m.nota } : m));
    const u = await pool.query('UPDATE equipos SET mantenciones = $1::jsonb, actualizado_en = NOW() WHERE id = $2 RETURNING mantenciones', [JSON.stringify(next), id]);
    res.json(u.rows[0].mantenciones);
  } catch (err) {
    console.error('Error al editar mantención:', err);
    res.status(500).json({ error: 'Error al editar mantención' });
  }
});

router.delete('/:id/mantenciones/:mid', authRequired, async (req, res) => {
  try {
    await ensureExtendedSchema();
    const { id, mid } = req.params;
    const r = await pool.query('SELECT mantenciones FROM equipos WHERE id = $1', [id]);
    if (r.rowCount === 0) return res.status(404).json({ error: 'Equipo no encontrado' });
    const list = Array.isArray(r.rows[0].mantenciones) ? r.rows[0].mantenciones : [];
    const next = list.filter(m => String(m.id) !== String(mid));
    const u = await pool.query('UPDATE equipos SET mantenciones = $1::jsonb, actualizado_en = NOW() WHERE id = $2 RETURNING mantenciones', [JSON.stringify(next), id]);
    res.json(u.rows[0].mantenciones);
  } catch (err) {
    console.error('Error al eliminar mantención:', err);
    res.status(500).json({ error: 'Error al eliminar mantención' });
  }
});

export default router;
