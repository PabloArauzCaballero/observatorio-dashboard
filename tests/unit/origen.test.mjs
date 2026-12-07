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
  isProductionDeployment,
  linkOriginProblem,
  normalizeOrigin,
  resolveSiteOrigin,
  secretMayTravelTo,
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

/* ------------------- Enlaces fuera de producción: falla cerrado ------------------- */

test('isProductionDeployment: solo con NODE_ENV=production Y una etiqueta de producción EXPLÍCITA (falla cerrado)', () => {
  assert.equal(isProductionDeployment({}), false);
  assert.equal(isProductionDeployment({ NODE_ENV: 'development' }), false);
  assert.equal(isProductionDeployment({ NODE_ENV: 'development', ADMIN_ENVIRONMENT_LABEL: 'produccion' }), false);
  // Etiqueta vacía = entorno DESCONOCIDO, no producción.
  assert.equal(isProductionDeployment({ NODE_ENV: 'production' }), false);
  assert.equal(isProductionDeployment({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: '' }), false);
  assert.equal(isProductionDeployment({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: ' ' }), false);
  for (const label of ['producción', 'produccion', 'Production', 'PROD', 'prd', ' prod ']) {
    assert.equal(isProductionDeployment({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: label }), true, label);
  }
  for (const label of ['test', 'dev', 'staging', 'por confirmar']) {
    assert.equal(isProductionDeployment({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: label }), false, label);
  }
});

test('linkOriginProblem: solo el origen predeterminado fuera de producción es un problema', () => {
  const porOmision = resolveSiteOrigin({});
  assert.match(linkOriginProblem(porOmision, { NODE_ENV: 'development' }), /SITE_ORIGIN/);
  assert.match(
    linkOriginProblem(porOmision, { NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test' }),
    /https:\/\/datosbolivia\.com/,
  );
  // Producción DECLARADA: el predeterminado ES el origen correcto.
  assert.equal(linkOriginProblem(porOmision, { NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'produccion' }), null);
  // Producción sin declarar (etiqueta vacía o ausente) es desconocida: no se emite, y el texto dice qué fijar.
  for (const env of [{ NODE_ENV: 'production' }, { NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: '' }]) {
    const problema = linkOriginProblem(porOmision, env);
    assert.match(problema, /SITE_ORIGIN=https:\/\/<dirección pública de este entorno>/);
    assert.match(problema, /ADMIN_ENVIRONMENT_LABEL=produccion/);
  }
  // Con variable válida, en cualquier entorno.
  const fijada = resolveSiteOrigin({ SITE_ORIGIN: 'https://test.datosbolivia.com' });
  assert.equal(linkOriginProblem(fijada, { NODE_ENV: 'development' }), null);
  // El host del operador (fuera del portal) tampoco es el predeterminado.
  const deLaPeticion = resolveSiteOrigin({ ADMIN_HOST: 'portal.x.com' }, { host: 'test.x.com' });
  assert.equal(deLaPeticion.source, 'request');
  assert.equal(linkOriginProblem(deLaPeticion, { NODE_ENV: 'development' }), null);
  // Desde el host del portal sin variable: predeterminado, y fuera de producción se rechaza.
  const delPortal = resolveSiteOrigin({ ADMIN_HOST: 'portal.x.com' }, { host: 'portal.x.com' });
  assert.equal(delPortal.source, 'default');
  assert.ok(linkOriginProblem(delPortal, { NODE_ENV: 'development' }));
});

test('secretMayTravelTo: https siempre; http solo hacia esta máquina', () => {
  assert.equal(secretMayTravelTo('https://test.datosbolivia.com'), true);
  assert.equal(secretMayTravelTo('https://161.97.85.216:8443'), true);
  assert.equal(secretMayTravelTo('http://localhost:3000'), true);
  assert.equal(secretMayTravelTo('http://127.0.0.1:3050'), true);
  assert.equal(secretMayTravelTo('http://[::1]:3000'), true);
  // La IP cruda de Contabo por http: el secreto iría en claro por la red.
  assert.equal(secretMayTravelTo('http://161.97.85.216:3050'), false);
  assert.equal(secretMayTravelTo('http://test.datosbolivia.com'), false);
  assert.equal(secretMayTravelTo('http://127.0.0.1.evil.example'), false);
  assert.equal(secretMayTravelTo('ftp://localhost'), false);
  assert.equal(secretMayTravelTo('no es una dirección'), false);
});
