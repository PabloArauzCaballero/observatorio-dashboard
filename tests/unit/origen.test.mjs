/*
 * El origen público de los enlaces: prioridades, https, sin barra final y
 * valores inválidos. Un solo resolvedor sirve a la recuperación de clave, a las
 * invitaciones, a los avisos, al portal y al canonical.
 *
 * Correr con: node --test tests/unit/origen.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_SITE_ORIGIN,
  normalizeOrigin,
  resolveSiteOrigin,
} from '../../src/lib/cuenta/origen.ts';

const PRODUCCION = 'https://datosbolivia.com';

test('SITE_ORIGIN manda sobre los nombres anteriores', () => {
  const env = {
    SITE_ORIGIN: 'https://test.datosbolivia.com',
    AVISOS_SITIO_URL: 'https://otro.ejemplo.com',
    NEXT_PUBLIC_SITE_URL: 'https://datosbolivia.com',
  };
  const r = resolveSiteOrigin(env);
  assert.equal(r.origin, 'https://test.datosbolivia.com');
  assert.equal(r.source, 'SITE_ORIGIN');
  assert.deepEqual(r.ignored, []);
});

test('sin SITE_ORIGIN cae a AVISOS_SITIO_URL y luego a NEXT_PUBLIC_SITE_URL', () => {
  assert.deepEqual(
    resolveSiteOrigin({
      AVISOS_SITIO_URL: 'https://a.ejemplo.com',
      NEXT_PUBLIC_SITE_URL: 'https://b.ejemplo.com',
    }),
    { origin: 'https://a.ejemplo.com', source: 'AVISOS_SITIO_URL', ignored: [] },
  );
  assert.deepEqual(resolveSiteOrigin({ NEXT_PUBLIC_SITE_URL: 'https://b.ejemplo.com' }), {
    origin: 'https://b.ejemplo.com',
    source: 'NEXT_PUBLIC_SITE_URL',
    ignored: [],
  });
});

test('una variable vacía o en blanco se salta sin contar como inválida', () => {
  const r = resolveSiteOrigin({
    SITE_ORIGIN: '',
    AVISOS_SITIO_URL: '   ',
    NEXT_PUBLIC_SITE_URL: 'https://b.ejemplo.com',
  });
  assert.equal(r.source, 'NEXT_PUBLIC_SITE_URL');
  assert.deepEqual(r.ignored, []);
});

test('sin barra final, sin ruta ni consulta', () => {
  assert.equal(normalizeOrigin('https://test.datosbolivia.com/'), 'https://test.datosbolivia.com');
  assert.equal(
    normalizeOrigin('https://test.datosbolivia.com///'),
    'https://test.datosbolivia.com',
  );
  assert.equal(
    normalizeOrigin('https://test.datosbolivia.com/servicios?x=1#a'),
    'https://test.datosbolivia.com',
  );
  assert.equal(
    normalizeOrigin('  https://test.datosbolivia.com  '),
    'https://test.datosbolivia.com',
  );
});

test('https: un host sin esquema se toma como https; http solo si se escribe', () => {
  assert.equal(normalizeOrigin('test.datosbolivia.com'), 'https://test.datosbolivia.com');
  assert.equal(normalizeOrigin('test.datosbolivia.com:8443'), 'https://test.datosbolivia.com:8443');
  assert.equal(normalizeOrigin('http://161.97.85.216:3050'), 'http://161.97.85.216:3050');
  assert.equal(normalizeOrigin('HTTPS://Test.DatosBolivia.com'), 'https://test.datosbolivia.com');
});

test('localhost:3000 sin esquema es un host: https; con http:// se respeta', () => {
  assert.equal(normalizeOrigin('localhost:3000'), 'https://localhost:3000');
  assert.equal(normalizeOrigin('http://localhost:3000'), 'http://localhost:3000');
});

test('un valor inválido se ignora, se reporta y cae a la siguiente variable', () => {
  const r = resolveSiteOrigin({
    SITE_ORIGIN: 'javascript:alert(1)',
    AVISOS_SITIO_URL: 'https://a.ejemplo.com',
  });
  assert.equal(r.origin, 'https://a.ejemplo.com');
  assert.equal(r.source, 'AVISOS_SITIO_URL');
  assert.deepEqual(r.ignored, ['SITE_ORIGIN']);

  for (const malo of [
    'no es una url',
    'ftp://ejemplo.com',
    'javascript:alert(1)',
    'mailto:a@b.co',
    'user:clave@host.com',
    'con espacios.com',
    '://',
    'https://',
  ]) {
    assert.equal(normalizeOrigin(malo), null, malo);
  }
});

test('sin nada válido el predeterminado es producción y lo dice', () => {
  const r = resolveSiteOrigin({ SITE_ORIGIN: 'basura de verdad', NEXT_PUBLIC_SITE_URL: 'ftp://x' });
  assert.equal(r.origin, PRODUCCION);
  assert.equal(r.origin, DEFAULT_SITE_ORIGIN);
  assert.equal(r.source, 'default');
  assert.deepEqual(r.ignored, ['SITE_ORIGIN', 'NEXT_PUBLIC_SITE_URL']);
  assert.equal(resolveSiteOrigin({}).source, 'default');
});

test('con variable, la petición no cuenta: un Host alterado no cambia el enlace', () => {
  const r = resolveSiteOrigin(
    { SITE_ORIGIN: 'https://test.datosbolivia.com' },
    { host: 'atacante.ejemplo.com', proto: 'https' },
  );
  assert.equal(r.origin, 'https://test.datosbolivia.com');
  assert.equal(r.source, 'SITE_ORIGIN');
});

test('sin variable, el host del operador solo sirve si no es el del portal', () => {
  const desdeSitio = resolveSiteOrigin({}, { host: 'test.datosbolivia.com', proto: 'https' });
  assert.deepEqual(desdeSitio, {
    origin: 'https://test.datosbolivia.com',
    source: 'request',
    ignored: [],
  });

  const proto = resolveSiteOrigin(
    {},
    { host: 'test.datosbolivia.com, interno:3000', proto: 'http, https' },
  );
  assert.equal(proto.origin, 'http://test.datosbolivia.com');

  // El enlace al dominio del portal llevaría al cliente al login de operadores.
  const desdePortal = resolveSiteOrigin(
    { ADMIN_HOST: 'Portal.Datosbolivia.com' },
    { host: 'portal.datosbolivia.com:443', proto: 'https' },
  );
  assert.equal(desdePortal.origin, PRODUCCION);
  assert.equal(desdePortal.source, 'default');
});

test('en test el enlace nunca apunta a producción si SITE_ORIGIN está fijada', () => {
  for (const env of [
    { SITE_ORIGIN: 'https://test.datosbolivia.com' },
    { SITE_ORIGIN: 'test.datosbolivia.com/' },
    { AVISOS_SITIO_URL: 'https://test.datosbolivia.com' },
  ]) {
    assert.notEqual(
      resolveSiteOrigin(env, { host: 'portal.test', proto: 'https' }).origin,
      PRODUCCION,
    );
  }
});
