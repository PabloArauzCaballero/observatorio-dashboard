/*
 * El calentamiento del arranque (`src/instrumentation.ts`): que un fallo al
 * calentar los catálogos de /api/v1 NO salte el calentamiento de la portada y
 * sus lecturas (WARM_PATHS).
 *
 * `warm` corre como `void warm()` (nadie atrapa su rechazo), y el catálogo se
 * importa de forma dinámica: si ese `import` se rechazaba, antes saltaba todo lo
 * demás. La prueba levanta un servidor HTTP local que hace de «el propio
 * servidor», sustituye `@/lib/api-v1/catalogos` por un módulo que lanza al
 * importarse (o por uno sano) y comprueba qué rutas se pidieron.
 *
 * Correr con: node --test tests/unit/instrumentation-warm.test.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import './_api-v1-harness.mjs';

let serial = 0;
// Va DESPUÉS del arnés, así que corre primero (los ganchos se apilan: el último registrado manda).
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/api-v1/catalogos') {
      serial += 1;
      const body =
        globalThis.__modoCatalogos === 'rompe'
          ? "throw new Error('catalogos roto')"
          : "export async function warmCatalogs() { globalThis.__catalogosCalentados = (globalThis.__catalogosCalentados ?? 0) + 1; }";
      return { url: `data:text/javascript,${encodeURIComponent(body)}//${serial}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { register } = await import('../../src/instrumentation.ts');

/** Un servidor que anota cada ruta pedida y contesta 200; devuelve el puerto y las rutas vistas. */
async function servidor() {
  const vistas = [];
  const server = createServer((req, res) => {
    vistas.push(req.url);
    res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, resolve));
  return { port: server.address().port, vistas, cerrar: () => new Promise((resolve) => server.close(resolve)) };
}

/** Corre `register()` en «producción» y espera a que se haya pedido la última ruta del calentamiento. */
async function calentar(modo) {
  const entorno = { ...process.env };
  const { port, vistas, cerrar } = await servidor();
  const avisos = [];
  const advertir = console.warn;
  const registrar = console.log;
  console.warn = (...args) => avisos.push(args.join(' '));
  console.log = () => {};
  process.env.NEXT_RUNTIME = 'nodejs';
  process.env.NODE_ENV = 'production';
  delete process.env.DASHBOARD_WARMUP;
  process.env.PORT = String(port);
  globalThis.__modoCatalogos = modo;
  globalThis.__catalogosCalentados = 0;
  try {
    register();
    const limite = Date.now() + 15_000;
    while (!vistas.includes('/api/ambiente') && Date.now() < limite) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return { vistas, avisos, calentados: globalThis.__catalogosCalentados };
  } finally {
    console.warn = advertir;
    console.log = registrar;
    for (const clave of ['NEXT_RUNTIME', 'NODE_ENV', 'DASHBOARD_WARMUP', 'PORT']) {
      if (entorno[clave] === undefined) delete process.env[clave];
      else process.env[clave] = entorno[clave];
    }
    await cerrar();
  }
}

test('si el import del catálogo se rechaza, el calentamiento de la portada y las lecturas sigue', async () => {
  const { vistas, avisos, calentados } = await calentar('rompe');
  assert.equal(calentados, 0);
  // Se pidió todo WARM_PATHS, de «/» a «/api/ambiente», después de comprobar que el servidor escucha.
  assert.equal(vistas[0], '/api/version');
  for (const ruta of ['/', '/api/medidas', '/api/empresas', '/api/panel', '/api/ambiente']) {
    assert.ok(vistas.includes(ruta), `falta ${ruta}; se pidió ${JSON.stringify(vistas)}`);
  }
  // Y el fallo quedó registrado, sin volcar el mensaje del error.
  assert.ok(avisos.some((aviso) => aviso.includes('calentamiento de catalogos: fallo')), JSON.stringify(avisos));
});

test('con el catálogo sano se calienta primero el catálogo y después las rutas', async () => {
  const { vistas, avisos, calentados } = await calentar('sano');
  assert.equal(calentados, 1);
  assert.ok(vistas.includes('/') && vistas.includes('/api/ambiente'));
  assert.ok(!avisos.some((aviso) => aviso.includes('calentamiento de catalogos')), JSON.stringify(avisos));
});
