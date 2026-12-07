/*
 * El grupo de concurrencia del workflow de CI: en un PR las corridas viejas se
 * cancelan; en push cada commit tiene su propio grupo, de modo que ninguna corrida
 * pendiente de un commit desplegado se cancele por otro push posterior.
 *
 * No hay un YAML declarado como dependencia, asi que se leen las dos lineas de
 * `concurrency` y se evalua la expresion con un evaluador minimo (propiedades con
 * punto, `||`, `==` y literales de cadena), que es todo lo que usa ese bloque.
 *
 * Correr con: node --test tests/unit/ci-concurrency.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const YAML = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');

function linea(clave) {
  // `\\s` y no `\s`: dentro de una plantilla de cadena `\s` se reduce a `s`.
  const m = YAML.match(new RegExp(String.raw`^  ${clave}:\s*(.+?)\s*$`, 'm'));
  assert.ok(m, `falta ${clave} en concurrency`);
  return m[1];
}

function valor(ctx, ruta) {
  return ruta.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
}

function atomo(texto, ctx) {
  const t = texto.trim();
  const cadena = t.match(/^'(.*)'$/);
  if (cadena) return cadena[1];
  return valor(ctx, t);
}

// Evalua `a || b || c` y `a == 'x'` dentro de `${{ ... }}`; el resto es texto literal.
function evaluar(plantilla, ctx) {
  return plantilla.replace(/\$\{\{(.+?)\}\}/g, (_, expr) => {
    const e = expr.trim();
    if (e.includes('==')) {
      const [a, b] = e.split('==');
      return String(atomo(a, ctx) === atomo(b, ctx));
    }
    for (const parte of e.split('||')) {
      const v = atomo(parte, ctx);
      if (v) return String(v);
    }
    return '';
  });
}

const push = (sha, ref = 'refs/heads/dev') => ({
  workflow: 'dashboard-quality',
  event_name: 'push',
  sha,
  ref,
});
const pr = (numero, sha) => ({
  workflow: 'dashboard-quality',
  event_name: 'pull_request',
  sha,
  ref: `refs/pull/${numero}/merge`,
  event: { pull_request: { number: numero } },
});
// El contexto real cuelga todo de `github.`; se arma igual.
const ctx = (e) => ({
  github: {
    workflow: e.workflow,
    event_name: e.event_name,
    sha: e.sha,
    ref: e.ref,
    event: e.event ?? {},
  },
});

test('linea() extrae el valor exacto, sin espacios sobrantes (la expresion regular lleva \\s de verdad)', () => {
  // Con `\s` sin escapar en la plantilla la regex pasaba a `s*` y el valor salia con
  // un espacio delante (el .trim() de grupo()/cancela() lo tapaba).
  for (const clave of ['group', 'cancel-in-progress']) {
    const v = linea(clave);
    assert.equal(v, v.trim(), `${clave} trae espacios sobrantes: ${JSON.stringify(v)}`);
    assert.ok(v.startsWith('${{') && v.endsWith('}}'), `${clave} no es una expresion: ${JSON.stringify(v)}`);
  }
});

const grupo = (e) => evaluar(linea('group'), ctx(e)).trim();
const cancela = (e) => evaluar(linea('cancel-in-progress'), ctx(e)).trim() === 'true';

test('en push, cada commit tiene su propio grupo (el del medio conserva su veredicto)', () => {
  const a = grupo(push('aaa111'));
  const b = grupo(push('bbb222'));
  const c = grupo(push('ccc333'));
  assert.equal(new Set([a, b, c]).size, 3);
  // Y no depende de la rama: dev y test con el mismo SHA son el mismo commit.
  assert.notEqual(grupo(push('aaa111')), grupo(push('bbb222', 'refs/heads/test')));
});

test('en push nunca se cancela una corrida en curso', () => {
  assert.equal(cancela(push('aaa111')), false);
});

test('en un PR, las corridas del mismo PR comparten grupo aunque cambie el SHA', () => {
  assert.equal(grupo(pr(17, 'aaa111')), grupo(pr(17, 'bbb222')));
  assert.notEqual(grupo(pr(17, 'aaa111')), grupo(pr(18, 'aaa111')));
});

test('en un PR se cancelan las corridas viejas', () => {
  assert.equal(cancela(pr(17, 'aaa111')), true);
});

test('el comentario de cabecera ya no dice que el flujo no construye Next', () => {
  assert.doesNotMatch(YAML, /no construye Next/);
  assert.match(YAML, /^  build:\r?$/m);
  assert.match(YAML, /run: npm run build/);
});
