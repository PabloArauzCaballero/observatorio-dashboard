/*
 * Los archivos de despliegue y su documentación dicen lo mismo y no se pisan:
 * el compose es YAML válido (sin claves repetidas), las variables de cobro son
 * las de «solo Yape» y `PROXY_SALTOS` se declara una sola vez (la de #25).
 *
 * Son pruebas de TEXTO sobre archivos del repositorio: fijan lo que se decidió,
 * no que Coolify haga lo que dice el compose.
 *
 * Correr con: node --test tests/unit/operacion-config.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const leer = (ruta) => readFileSync(new URL(`../../${ruta}`, import.meta.url), 'utf8');
const compose = leer('docker-compose.coolify.yml');
const ejemplo = leer('.env.example');
const guia = leer('docs/operacion-cuentas-y-avisos.md');
const plan = leer('docs/plan-monetizacion-2026-10-27.md');
const layout = leer('src/app/admin/(private)/layout.tsx');

/** Las claves del bloque `environment:` del servicio, tal como están escritas. */
const clavesDelEntorno = () => {
  const lineas = compose.split(/\r?\n/u);
  const inicio = lineas.findIndex((l) => /^ {4}environment:\s*$/u.test(l));
  assert.ok(inicio > 0, 'el compose tiene un bloque environment');
  const claves = [];
  for (const linea of lineas.slice(inicio + 1)) {
    if (/^ {4}\S/u.test(linea)) break; // otra clave del servicio
    const clave = /^ {6}([A-Z][A-Z0-9_]*):/u.exec(linea)?.[1];
    if (clave) claves.push(clave);
  }
  return claves;
};

test('el compose no repite ninguna variable del entorno (una clave duplicada invalida el YAML)', () => {
  const claves = clavesDelEntorno();
  assert.ok(claves.length > 20);
  const repetidas = claves.filter((clave, i) => claves.indexOf(clave) !== i);
  assert.deepEqual(repetidas, []);
});

test('PROXY_SALTOS se declara UNA sola vez, la de fix/api-v1-limites (#25): en el compose y en .env.example', () => {
  assert.equal(clavesDelEntorno().filter((clave) => clave === 'PROXY_SALTOS').length, 1);
  assert.equal(ejemplo.match(/^#?\s*(\[[PA]\]\s*)*PROXY_SALTOS\s*=/gmu)?.length, 1);
  // La referencia vive en la documentación.
  assert.match(guia, /`PROXY_SALTOS`[^\n]*fix\/api-v1-limites/u);
});

test('ADMIN_ENVIRONMENT_LABEL llega al contenedor y el layout usa || (una cadena vacía cae en «por confirmar»)', () => {
  assert.ok(clavesDelEntorno().includes('ADMIN_ENVIRONMENT_LABEL'));
  assert.match(compose, /ADMIN_ENVIRONMENT_LABEL: \$\{ADMIN_ENVIRONMENT_LABEL:-\}/u);
  assert.match(layout, /ADMIN_ENVIRONMENT_LABEL\?\.trim\(\) \|\| 'por confirmar'/u);
  assert.doesNotMatch(layout, /ADMIN_ENVIRONMENT_LABEL \?\? /u);
});

test('solo Yape: SERVICIOS_PAGO_BANCO no está en el compose, en .env.example ni en las guías', () => {
  for (const [nombre, texto] of [['compose', compose], ['.env.example', ejemplo], ['guía', guia], ['plan', plan]]) {
    assert.doesNotMatch(texto, /SERVICIOS_PAGO_BANCO/u, nombre);
  }
  assert.equal(clavesDelEntorno().includes('SERVICIOS_PAGO_BANCO'), false);
});

test('el compose pasa el medio y lleva los valores por omisión de QR, beneficiario y medio', () => {
  assert.match(compose, /SERVICIOS_QR_URL: \$\{SERVICIOS_QR_URL:-\/cobro\/yape-qr-tarjeta\.png\}/u);
  assert.match(compose, /SERVICIOS_PAGO_BENEFICIARIO: \$\{SERVICIOS_PAGO_BENEFICIARIO:-Pablo Arauz Caballero\}/u);
  assert.match(compose, /SERVICIOS_PAGO_MEDIO: \$\{SERVICIOS_PAGO_MEDIO:-Yape\}/u);
  for (const opcional of ['SERVICIOS_WHATSAPP', 'SERVICIOS_CORREO', 'SERVICIOS_CORREO_OPERADOR']) {
    assert.ok(compose.includes(`${opcional}: ${'$'}{${opcional}:-}`), opcional);
  }
});

test('.env.example y la guía documentan las variables de cobro con sus valores por omisión', () => {
  for (const texto of [ejemplo, guia]) {
    assert.match(texto, /SERVICIOS_PAGO_MEDIO/u);
    assert.match(texto, /\/cobro\/yape-qr-tarjeta\.png/u);
    assert.match(texto, /Pablo Arauz Caballero/u);
    assert.match(texto, /SERVICIOS_CORREO_OPERADOR/u);
  }
  assert.match(guia, /06-dic-2028/u);
});

test('ya no se dice que las variables «las agrega fix/cobro-ui (aún no en dev)»', () => {
  for (const [nombre, texto] of [['compose', compose], ['.env.example', ejemplo], ['guía', guia]]) {
    assert.doesNotMatch(texto, /las agrega la rama fix\/cobro-ui|aun no estan en dev|Las agrega la rama `fix\/cobro-ui`/iu, nombre);
  }
});

test('todo lo que el compose declara con valor por omisión de cobro coincide con DEFAULT_QR_URL del chequeo', async () => {
  await import('./_resolver-ts.mjs');
  const { DEFAULT_QR_URL } = await import('../../src/lib/admin/config-check.ts');
  assert.equal(DEFAULT_QR_URL, '/cobro/yape-qr-tarjeta.png');
  assert.ok(compose.includes(`:-${DEFAULT_QR_URL}}`));
});

/* ---- Lo decidido en la revisión de la fase 3 (texto: fija lo que se escribió, no lo que haga Coolify) ---- */

test('SITE_ORIGIN es obligatoria en todos los despliegues y la guía lista el orden de las variables', () => {
  for (const [nombre, texto] of [['guía', guia], ['.env.example', ejemplo], ['compose', compose]]) {
    assert.match(texto, /OBLIGATORIA/iu, nombre);
    assert.match(texto, /ADMIN_ENVIRONMENT_LABEL=produccion/u, nombre);
  }
  assert.match(guia, /Orden de despliegue de variables/u);
  assert.match(guia, /antes\*\* que el código/u);
  // Ya no se dice que una etiqueta vacía es producción.
  assert.doesNotMatch(guia, /vacía o «producción» (es|=) producción/u);
  assert.doesNotMatch(ejemplo, /vacia o\s*#?\s*«produccion» = produccion/u);
});

test('la guía declara la dependencia del mes de La Paz con el núcleo (DIN-06)', () => {
  assert.match(guia, /requiere el núcleo con DIN-06 desplegado/u);
});

test('.env.example genera el digest de ADMIN_OPERATORS por stdin, sin la clave como argumento', () => {
  assert.match(ejemplo, /read -rs CLAVE; printf %s "\$CLAVE" \| node -e/u);
  assert.doesNotMatch(ejemplo, /process\.argv\[1\]/u);
});

test('la tarea de avisos de la guía usa 127.0.0.1, como el HEALTHCHECK del compose', () => {
  assert.match(guia, /fetch\('http:\/\/127\.0\.0\.1:3000\/api\/servicios\/avisos'/u);
  assert.match(compose, /fetch\('http:\/\/127\.0\.0\.1:3000\/api\/version'/u);
});

test('el plan de monetización ya no habla de transferencia ni de QR del banco', () => {
  assert.doesNotMatch(plan, /QR \/ transferencia|QR real del banco/u);
  assert.match(plan, /\*\*Solo Yape\*\*/u);
});
