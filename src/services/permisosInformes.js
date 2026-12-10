// Correos que pueden borrar informes técnicos firmados sin ser admin.
const CORREOS_BORRAR_INFORMES_FIRMADOS = [
  'leslie_vejares@hotmail.com',
];

export function puedeBorrarInformeFirmado(user) {
  if (!user) return false;
  if (user.rol === 'admin') return true;
  const email = String(user.email || '').trim().toLowerCase();
  return CORREOS_BORRAR_INFORMES_FIRMADOS.includes(email);
}
