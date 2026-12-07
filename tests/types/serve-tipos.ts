/*
 * Lo que `tsc --noEmit` debe aceptar (y rechazar) de la firma de `serve`.
 *
 * No se ejecuta: existe para que el CI (`npm run typecheck`) falle si alguien
 * rompe la inferencia de `Q`. El caso que rompió #25: un `validate` en línea
 * SIN anotar el parámetro es sensible al contexto, TypeScript fija `Q` en su
 * valor por omisión (`undefined`) al tipar `produce` y rechaza lo que
 * `validate` devuelve (TS2345). Con el parámetro anotado, o con una función
 * con nombre, `Q` se infiere de lo que `validate` devuelve.
 */
import { parseDateParam } from '@/lib/api-v1/contrato';
import { accept, serve, type ApiPage, type Validate } from '@/lib/api-v1/responder';

const page: ApiPage = { data: [], siguiente: null, fuente: 'prueba', actualizado: null };

/** `validate` en línea con el parámetro anotado: la forma que usan las rutas. */
export function inlineAnnotated(request: Request): Promise<Response> {
  return serve(
    request,
    'prueba',
    async ({ query }) => {
      const desde: string | undefined = query.desde;
      void desde;
      return page;
    },
    (query: URLSearchParams) => ({ desde: accept(parseDateParam('desde', query.get('desde'))) }),
  );
}

/** `validate` como función con nombre (también tipada). */
function parseQuery(query: URLSearchParams): { hasta: string | undefined } {
  return { hasta: accept(parseDateParam('hasta', query.get('hasta'))) };
}

export function named(request: Request): Promise<Response> {
  return serve(
    request,
    'prueba',
    async ({ query }) => {
      const hasta: string | undefined = query.hasta;
      void hasta;
      return page;
    },
    parseQuery,
  );
}

/** Sin `validate`, `query` es `undefined`. */
export function withoutValidate(request: Request): Promise<Response> {
  return serve(request, 'prueba', async ({ query }) => {
    const nothing: undefined = query;
    void nothing;
    return page;
  });
}

/** El tipo público que las rutas pueden usar para anotar su `validate`. */
export const typed: Validate<{ n: number }> = (query) => ({ n: query.size });

/** Un `validate` en línea SIN anotar sigue sin tipar: este es el defecto que se guarda. */
export function inlineUnannotated(request: Request): Promise<Response> {
  return serve(
    request,
    'prueba',
    async ({ query }) => {
      void query;
      return page;
    },
    // @ts-expect-error `Q` ya se fijó en `undefined` al tipar `produce`: hay que anotar `(query: URLSearchParams)`.
    (query) => ({ desde: query.get('desde') }),
  );
}
