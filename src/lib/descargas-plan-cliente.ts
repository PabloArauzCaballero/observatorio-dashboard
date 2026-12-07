/**
 * Qué plan tiene quien mira el tablero, sabido UNA vez por página.
 *
 * Cerca de ochenta paneles montan un menú «Descargar», y cada uno necesita
 * decir cuántas filas se lleva el lector. Un `fetch` por panel serían ochenta
 * pedidos al montar una pestaña; aquí hay una memoria de módulo y una sola
 * llamada a `/api/cuenta/plan`, compartida por todos los menús, que también
 * pueden esperarla antes de recortar un archivo en el navegador.
 *
 * Sin React ni red propia (el `fetch` se inyecta) para probarlo con `node --test`.
 * El gancho que lo une a React vive en `components/ui/use-plan-de-descarga.ts`.
 */
import { planDeLaRespuesta, politicaDeDescarga, type PoliticaDeDescarga } from './descargas-plan';
import type { PlanCode } from './plans';

/** Cuánto vale lo sabido antes de volver a preguntar: lo bastante para no repetirse, lo bastante poco para ver un cambio de cuenta. */
const VIGENCIA_MS = 5 * 60_000;
/** Tras un fallo no se insiste de inmediato: el lector ve el plan gratis y el servidor recorta igual. */
const ESPERA_TRAS_FALLO_MS = 30_000;

export interface AlmacenDePlan {
  /** Lo último que se sabe; `null` mientras no llegó la primera respuesta. */
  leer: () => PlanCode | null;
  /** La política con lo que se sabe; sin respuesta, la gratuita. */
  politica: () => PoliticaDeDescarga;
  /** Espera la respuesta (una sola llamada compartida) y devuelve la política. */
  obtener: () => Promise<PoliticaDeDescarga>;
  suscribir: (aviso: () => void) => () => void;
  /**
   * Olvida lo sabido: la sesión cambió (se ingresó o se salió) y el plan de antes ya no es el de
   * quien mira. Una respuesta que estaba en vuelo se descarta; si hay menús suscritos se vuelve a
   * preguntar de inmediato (y se les avisa al llegar), y si no, la próxima consulta lo hace.
   */
  invalidar: () => void;
  /** Cuántas llamadas hizo; para las pruebas. */
  llamadas: () => number;
}

type Leer = (direccion: string, opciones: { credentials: 'same-origin'; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export function crearAlmacenDePlan(
  leerRed: Leer,
  ahora: () => number = Date.now,
  direccion = '/api/cuenta/plan',
): AlmacenDePlan {
  let plan: PlanCode | null = null;
  let sabidoEn = 0;
  let fallidoEn = 0;
  let enCurso: Promise<PoliticaDeDescarga> | null = null;
  let llamadas = 0;
  /** Sube cada vez que la sesión cambia; una respuesta de una generación anterior no vale. */
  let generacion = 0;
  const avisos = new Set<() => void>();

  const politica = (): PoliticaDeDescarga => politicaDeDescarga(plan);

  const preguntar = (): Promise<PoliticaDeDescarga> => {
    llamadas += 1;
    const mia = generacion;
    const tarea = (async () => {
      // Siempre asíncrono: `enCurso` se asigna antes de que el `finally` lo limpie.
      await null;
      try {
        const respuesta = await leerRed(
          direccion,
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? { credentials: 'same-origin', signal: AbortSignal.timeout(5_000) }
            : { credentials: 'same-origin' },
        );
        if (!respuesta.ok) throw new Error('plan no disponible');
        const llegado = planDeLaRespuesta(await respuesta.json());
        if (mia === generacion) {
          plan = llegado;
          sabidoEn = ahora();
          fallidoEn = 0;
        }
      } catch {
        // Sin saberlo se muestra y se recorta como gratis; el servidor decide de verdad al entregar.
        if (mia === generacion) {
          if (plan === null) plan = 'gratis';
          fallidoEn = ahora();
        }
      } finally {
        if (mia === generacion) enCurso = null;
      }
      // La sesión cambió mientras esperaba: lo que llegó es de la sesión de antes; se pregunta de nuevo.
      if (mia !== generacion) return obtener();
      for (const aviso of avisos) aviso();
      return politica();
    })();
    enCurso = tarea;
    return tarea;
  };

  const obtener = (): Promise<PoliticaDeDescarga> => {
    if (enCurso) return enCurso;
    const t = ahora();
    const vigente = sabidoEn > 0 && t - sabidoEn < VIGENCIA_MS;
    const enEspera = fallidoEn > 0 && t - fallidoEn < ESPERA_TRAS_FALLO_MS;
    if (vigente || enEspera) return Promise.resolve(politica());
    return preguntar();
  };

  const invalidar = (): void => {
    generacion += 1;
    plan = null;
    sabidoEn = 0;
    fallidoEn = 0;
    enCurso = null;
    for (const aviso of avisos) aviso();
    // Un menú ya montado no volverá a pedir el plan por su cuenta (el gancho lo hace una vez, al montar):
    // si hay alguien mirando, se pregunta ahora, y el aviso de la respuesta corrige la etiqueta.
    if (avisos.size > 0) void obtener();
  };

  return {
    leer: () => plan,
    politica,
    obtener,
    suscribir: (aviso) => {
      avisos.add(aviso);
      return () => void avisos.delete(aviso);
    },
    invalidar,
    llamadas: () => llamadas,
  };
}

let almacen: AlmacenDePlan | null = null;

/** El almacén de esta página: se crea al primer uso, en el navegador. */
export function almacenDePlan(): AlmacenDePlan {
  almacen ??= crearAlmacenDePlan((direccion, opciones) => fetch(direccion, opciones));
  return almacen;
}
