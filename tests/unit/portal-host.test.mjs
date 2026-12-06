/*
 * La decisión del middleware del portal: qué pasa con una petición según el
 * host y la ruta. Los enlaces de cliente no rebotan al login de operadores.
 *
 * Correr con: node --test tests/unit/portal-host.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decidePortalRoute } from '../../src/lib/admin/portal-host.ts';

const PORTAL = 'portal.test.datosbolivia.com';

const peticion = (pathname, extra = {}) => ({
  portalHost: PORTAL,
  forwardedHost: PORTAL,
  host: 'contenedor:3000',
  pathname,
  forwardedProto: 'https',
  ...extra,
});

const LOGIN = { action: 'redirect', location: `https://${PORTAL}/admin/login` };

test('sin ADMIN_HOST el middleware no hace nada', () => {
  assert.deepEqual(decidePortalRoute(peticion('/', { portalHost: undefined })), { action: 'next' });
  assert.deepEqual(decidePortalRoute(peticion('/', { portalHost: '  ' })), { action: 'next' });
});

test('otro host (el sitio público) no se toca', () => {
  assert.deepEqual(decidePortalRoute(peticion('/', { forwardedHost: 'test.datosbolivia.com' })), {
    action: 'next',
  });
  assert.deepEqual(
    decidePortalRoute(peticion('/cuenta', { forwardedHost: null, host: 'test.datosbolivia.com' })),
    { action: 'next' },
  );
});

test('en el host del portal, lo que no es del portal va al login de operadores', () => {
  for (const ruta of [
    '/',
    '/servicios',
    '/cuenta',
    '/cuenta/ingresar',
    '/api/medidas',
    '/cuenta/activarx',
  ]) {
    assert.deepEqual(decidePortalRoute(peticion(ruta)), LOGIN, ruta);
  }
});

test('el portal y sus recursos siguen su camino', () => {
  for (const ruta of [
    '/admin',
    '/admin/login',
    '/admin/clientes',
    '/api/admin/session',
    '/api/analytics/visita',
    '/_next/static/x.js',
    '/favicon.ico',
    '/mapa.png',
  ]) {
    assert.deepEqual(decidePortalRoute(peticion(ruta)), { action: 'next' }, ruta);
  }
});

test('H-08: /cuenta/activar y /cuenta/recuperar NO rebotan a /admin/login en el host del portal', () => {
  for (const ruta of [
    '/cuenta/activar',
    '/cuenta/recuperar',
    '/api/cuenta/activar',
    '/api/cuenta/recuperar',
  ]) {
    assert.deepEqual(decidePortalRoute(peticion(ruta)), { action: 'next' }, ruta);
  }
});

test('el host se compara sin puerto, sin mayúsculas y con el primero de la lista del proxy', () => {
  assert.deepEqual(
    decidePortalRoute(peticion('/', { forwardedHost: `${PORTAL.toUpperCase()}:443` })),
    LOGIN,
  );
  assert.deepEqual(
    decidePortalRoute(peticion('/', { forwardedHost: `${PORTAL}, interno` })),
    LOGIN,
  );
  assert.deepEqual(
    decidePortalRoute(peticion('/', { portalHost: ` ${PORTAL.toUpperCase()} ` })),
    LOGIN,
  );
});

test('la redirección usa el host público y el esquema del proxy, no el del contenedor', () => {
  assert.deepEqual(decidePortalRoute(peticion('/', { forwardedProto: 'http' })), {
    action: 'redirect',
    location: `http://${PORTAL}/admin/login`,
  });
  assert.deepEqual(decidePortalRoute(peticion('/', { forwardedProto: null })), LOGIN);
  assert.deepEqual(decidePortalRoute(peticion('/', { forwardedHost: `${PORTAL}:8443` })), {
    action: 'redirect',
    location: `https://${PORTAL}:8443/admin/login`,
  });
});
