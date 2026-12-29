import jwt from 'jsonwebtoken';
import { esRutaDeEquiposOClientes, soloEquiposYClientes } from '../services/accesoLimitado.js';
const SECRET = process.env.JWT_SECRET || 'offline_secret';

/** Con el usuario ya identificado, cierra las secciones que su cuenta no puede usar. */
function autorizarSeccion(req, res, next) {
  const limitado = soloEquiposYClientes(req.user);
  res.locals.soloEquiposClientes = limitado;
  if (!limitado || esRutaDeEquiposOClientes(req.baseUrl + req.path)) return next();

  const abrePagina = req.method === 'GET' && String(req.headers.accept || '').includes('text/html');
  if (abrePagina) return res.redirect('/equipos');
  return res.status(403).json({ error: 'Tu cuenta solo tiene acceso a Equipos y Clientes' });
}

export default function authRequired(req, res, next) {
  if (process.env.NODE_ENV !== 'production') {
    console.log('Auth Middleware Check - isAuthenticated:', req.isAuthenticated && req.isAuthenticated(), 'User:', req.user ? req.user.email : 'none', 'SessionID:', req.sessionID);
  }

  // Sesión solo-portal: nunca autoriza rutas del staff / APIs internas
  const portalOnly = req.session?.portalUser && !(req.isAuthenticated && req.isAuthenticated());
  if (portalOnly) {
    if (req.accepts('html') && !String(req.headers.accept || '').includes('application/json')) {
      return res.redirect('/portal');
    }
    return res.status(403).json({ error: 'Acceso denegado' });
  }

  // 1. Support Passport Session (SSR)
  if (req.isAuthenticated && req.isAuthenticated()) {
    return autorizarSeccion(req, res, next);
  }

  // 2. Support JWT Bearer Token (API) — no acepta tokens de portal
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    // If request expects HTML, redirect to login
    if (req.accepts('html')) {
      return res.redirect('/');
    }
    return res.status(401).json({ error: 'Token requerido' });
  }

  const [, token] = authHeader.split(' ');

  try {
    const decoded = jwt.verify(token, SECRET);
    if (decoded && decoded.portal) {
      return res.status(403).json({ error: 'Acceso denegado' });
    }
    req.user = decoded; // aquí vienen id, email, rol, etc.
    autorizarSeccion(req, res, next);
  } catch (err) {
    console.error('Error en authRequired:', err);
    if (req.accepts('html')) {
      return res.redirect('/');
    }
    return res.status(401).json({ error: 'Token inválido' });
  }
}
