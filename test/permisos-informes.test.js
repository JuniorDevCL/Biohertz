import { test } from 'node:test';
import assert from 'node:assert/strict';
import { puedeBorrarInformeFirmado } from '../src/services/permisosInformes.js';

test('un admin puede borrar informes firmados', () => {
  assert.equal(puedeBorrarInformeFirmado({ rol: 'admin', email: 'otro@biohertz.cl' }), true);
});

test('Leslie puede borrar informes firmados aunque no sea admin', () => {
  assert.equal(puedeBorrarInformeFirmado({ rol: 'user', email: 'leslie_vejares@hotmail.com' }), true);
  assert.equal(puedeBorrarInformeFirmado({ rol: 'user', email: ' Leslie_Vejares@Hotmail.com ' }), true);
});

test('un usuario normal no puede borrar informes firmados', () => {
  assert.equal(puedeBorrarInformeFirmado({ rol: 'user', email: 'tecnico@biohertz.cl' }), false);
  assert.equal(puedeBorrarInformeFirmado({ rol: 'user', email: 'leslie_vejares@gmail.com' }), false);
});

test('sin sesión no se puede borrar', () => {
  assert.equal(puedeBorrarInformeFirmado(undefined), false);
  assert.equal(puedeBorrarInformeFirmado(null), false);
  assert.equal(puedeBorrarInformeFirmado({}), false);
});
