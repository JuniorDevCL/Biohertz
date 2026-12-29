// Correos que solo trabajan en Equipos y Clientes: el resto del sistema les queda cerrado.
// Para que puedan ingresar también deben estar en la lista blanca de src/passport.js.
const CORREOS_SOLO_EQUIPOS_Y_CLIENTES = [
  'constanzasotovera1@gmail.com',
];

const RUTA_EQUIPOS_O_CLIENTES = /^\/(equipos|clientes)(\/|$)/i;
const RUTA_MANTENCIONES_DE_EQUIPO = /^\/equipos\/[^/]+\/mantenciones(\/|$)/i;

export function soloEquiposYClientes(user) {
  const email = String(user?.email || '').trim().toLowerCase();
  return CORREOS_SOLO_EQUIPOS_Y_CLIENTES.includes(email);
}

export function esRutaDeEquiposOClientes(ruta) {
  return RUTA_EQUIPOS_O_CLIENTES.test(ruta) && !RUTA_MANTENCIONES_DE_EQUIPO.test(ruta);
}

export function puedeEliminarEquipos(user) {
  return user?.rol === 'admin' || soloEquiposYClientes(user);
}

/** Copia del equipo sin su historial de mantenciones, que pertenece a Informes Técnicos. */
export function sinHistorial(equipo) {
  const { mantenciones, ...resto } = equipo;
  return resto;
}
