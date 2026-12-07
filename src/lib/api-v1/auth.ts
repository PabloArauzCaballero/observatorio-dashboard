import 'server-only';
import { createHash } from 'node:crypto';
import { callCore } from '@/lib/admin/core-client';
import type { AdminSession } from '@/lib/admin/session';
import { admit, clientIp } from '@/lib/ip-limit';
import { PLANS, SERVICES_PATH, type Plan } from '@/lib/plans';
import {
  FAILED_KEYS_PER_WINDOW,
  FailureLedger,
  PlanMemory,
  burstPerMinute,
  decideAccess,
  quotaHeaders,
  readBearer,
  secondsToReset,
  type FailureTicket,
  type VerifiedAccount,
} from './contrato';
import { CORS_HEADERS, EXPOSED_HEADERS, apiError } from './errores';
import { API_V1_LIMITS, ConcurrencyGate, gateRefusal } from './limites';

// Los encabezados y el formato de error viven en `errores.ts` (puro, y lo usa
// también el `middleware`); aquí se reexportan para quien ya los importa de `auth`.
export { CORS_HEADERS, EXPOSED_HEADERS, apiError };

/**
 * Quién llama a `/api/v1` y si puede.
 *
 * La llave no se guarda en ningún lado del sitio: viaja al núcleo como su
 * huella sha256, y el núcleo —el único que escribe— dice de quién es, si el
 * plan está vigente y cuántas consultas lleva el mes, contando esta. El sitio
 * se presenta con un rol propio, `SITE_SUBSCRIPTIONS`, que no lee ni toca nada
 * más que eso.
 */
function apiIdentity(): AdminSession {
  return {
    subject: process.env.SITE_TELEMETRY_SUBJECT ?? 'observatorio-dashboard',
    name: 'Sitio público (API)',
    roles: ['SITE_SUBSCRIPTIONS'],
    expiresAt: Math.floor(Date.now() / 1000) + 120,
    csrf: '',
  };
}

const VERIFY_PATH = '/api/v1/site/subscriptions/api-keys/verify';
const VERIFY_TIMEOUT_MS = 4_000;
const MINUTE_MS = 60_000;

/** El plan de cada llave que el núcleo aceptó en el último minuto. */
const plans = new PlanMemory();

/**
 * Las llaves que el núcleo aceptó en las últimas horas, solo para no contarlas
 * ni bloquearlas por los fallos de su dirección (M1): una oficina con un
 * programa mal configurado no deja sin servicio a la llave buena. El núcleo
 * verifica igual cada pedido; en el primer 401 la llave se olvida.
 */
const trusted = new PlanMemory(API_V1_LIMITS.trustedKeyMs);

/** Las llaves que agotaron su cupo del mes, recordadas poco: ver `API_V1_LIMITS.exhaustedKeyMs`. */
const exhausted = new PlanMemory(API_V1_LIMITS.exhaustedKeyMs);

/** Las llaves rechazadas de cada dirección en los últimos diez minutos. */
const failures = new FailureLedger();

/**
 * Cuántos pedidos pesados corren a la vez. En `globalThis` porque Next puede
 * cargar este módulo más de una vez (una por ruta) y el tope es de todo el proceso.
 */
const holder = globalThis as unknown as { __apiV1Gate?: ConcurrencyGate };
const gate = (holder.__apiV1Gate ??= new ConcurrencyGate());

/** El 429 de una dirección que ya probó demasiadas llaves: no se pregunta al núcleo. */
function tooManyFailures(retryAfter: number, headers: Record<string, string>): Response {
  return apiError(
    429,
    `Más de ${FAILED_KEYS_PER_WINDOW} llaves rechazadas desde esta dirección en diez minutos. Conviene revisar la llave y esperar.`,
    { ...headers, 'Retry-After': String(retryAfter) },
  );
}

/** Lo que una ruta necesita saber de quien llama. */
export interface ApiCaller {
  account: VerifiedAccount;
  plan: Plan;
  used: number;
  /** Los encabezados de cupo, ya calculados para esta respuesta. */
  headers: Record<string, string>;
  /** Devuelve el lugar de concurrencia que ocupa este pedido; `serve` lo llama al terminar. */
  release: () => void;
}

/** Opciones de `authorize`. */
export interface AuthorizeOptions {
  /**
   * Se corre justo después de comprobar que hay una llave con forma válida y
   * ANTES de reservar nada, preguntar al núcleo o contar cupo: si devuelve una
   * respuesta (un 400 por un parámetro mal escrito, un 404 por un código de
   * serie sin forma válida), es la que se entrega y el pedido no gasta cupo. Recibe los encabezados de cupo de la última
   * consulta respondida a esta llave (vacíos si no se recuerda ninguna).
   * Solo para validaciones que no dependen del plan.
   */
  precheck?: (quota: Record<string, string>) => Response | null;
  /**
   * El pedido lee la base: ocupa un lugar del tope de concurrencia por llave y
   * global, y si no lo hay se rechaza (429 / 503). Una llave que el núcleo
   * aceptó en las últimas horas pide el lugar ANTES de contar cupo (el rechazo
   * no gasta nada); una que no se recuerda lo pide DESPUÉS de que el núcleo la
   * aceptó, para que una llave inventada no ocupe lugares mientras se la
   * verifica, y ese primer rechazo sí queda contado.
   */
  heavy?: boolean;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const planByCode = (code: string | undefined): Plan | undefined =>
  code === undefined ? undefined : PLANS.find((one) => one.code === code);

/**
 * Autoriza un pedido o devuelve la respuesta de error ya armada.
 *
 * El orden importa, y cada paso solo gasta lo que el anterior dejó pasar:
 *
 *  1. La llave tiene que existir y tener forma válida (401, gratis).
 *  2. `precheck`: los parámetros que no dependen del plan (400, gratis). Un
 *     pedido mal escrito no gasta cupo ni hace trabajar al núcleo (A3).
 *  3. La cuenta de llaves rechazadas de la dirección, solo para una llave que
 *     el núcleo nunca aceptó: quien inventa una llave por pedido no toca el
 *     freno por llave, y sin esta cuenta haría trabajar al núcleo sin fin. Una
 *     llave aceptada antes no pasa por ella (M1), y la misma llave rechazada
 *     cuenta una sola vez: lo que se frena es probar llaves, no insistir.
 *  4. El tope de concurrencia (429 por llave o por cuenta, 503 global). Para una llave que
 *     el núcleo aceptó en las últimas horas va antes de contar cupo: un pedido
 *     rechazado por «hay otro corriendo» no gasta nada. Para una llave que no se
 *     recuerda va después del paso 6 (si el núcleo la aceptó): una llave
 *     inventada no ocupa un lugar durante los hasta cuatro segundos que tarda
 *     el núcleo en decir que no la conoce. El costo: la primera consulta de una
 *     llave buena que no se recordaba y encuentra el tope lleno ya la sumó el
 *     núcleo; el rechazo lo dice («sí se contó»).
 *  5. El freno por minuto, reservado antes de cualquier espera: una llave que
 *     insiste más de lo que admite su plan no gasta su cupo mensual ni hace
 *     trabajar al núcleo de más, y dos pedidos simultáneos no ven los dos el
 *     mismo lugar libre. Es el del plan que el núcleo dio para esa llave en el
 *     último minuto; una llave que no se recuerda va con el ritmo por omisión.
 *  6. El núcleo: verifica la llave y suma una consulta al mes en la misma
 *     transacción. Desde aquí el pedido cuenta, salga como salga.
 *
 * Todo lo anterior al paso 6 es sincrónico: las reservas quedan anotadas antes
 * del primer `await`.
 *
 * «Cobro solo de lo servido» NO es una garantía de esta función. El núcleo suma
 * antes de leer (DIN-07, abierto en el núcleo), así que un pedido que pasó el
 * paso 6 queda cobrado aunque después `serve` conteste 404 (serie que no
 * existe), 503 (base ocupada o plazo agotado), 499 (el cliente cortó) o el 400
 * de un parámetro que solo la base puede juzgar. Lo gratis es lo que se decide
 * antes: llave, parámetros y código de serie con forma válida (`validate`),
 * ritmo y concurrencia de una llave recordada.
 */
export async function authorize(
  request: Request,
  options: AuthorizeOptions = {},
): Promise<{ ok: true; caller: ApiCaller } | { ok: false; response: Response }> {
  const now = new Date();
  const anonymous = quotaHeaders(0, 0, now);
  const bearer = readBearer(request.headers.get('authorization'));
  const address = clientIp(request);
  if (bearer.kind === 'malformed') {
    const admission = failures.admit(address, now.getTime());
    if (!admission.ok) return { ok: false, response: tooManyFailures(admission.retryAfter, anonymous) };
    admission.ticket.confirm();
  }
  if (bearer.kind !== 'key') {
    return {
      ok: false,
      response: apiError(
        401,
        bearer.kind === 'missing'
          ? 'Falta la llave. Va en el encabezado «Authorization: Bearer obs_live_…».'
          : 'La llave no tiene la forma «obs_live_» seguida de 43 caracteres. Va en el encabezado «Authorization: Bearer obs_live_…».',
        {
          ...anonymous,
          'WWW-Authenticate':
            bearer.kind === 'missing'
              ? 'Bearer realm="api-v1"'
              : 'Bearer realm="api-v1", error="invalid_token"',
        },
      ),
    };
  }
  const keyHash = sha256(bearer.key);

  // Sincrónico de punta a punta: las reservas quedan anotadas antes del primer `await`.
  const remembered = plans.recall(keyHash, now.getTime());
  const known = planByCode(remembered?.planCode);
  // Las cifras de cupo de un pedido que no llega al núcleo son las de la última consulta respondida.
  const lastKnown = (): Record<string, string> =>
    known && remembered ? quotaHeaders(known.apiPorMes, remembered.used, now) : anonymous;

  // El 400 lleva el cupo de la última consulta respondida si se conoce (esta no cuenta), y nada si no.
  const refused = options.precheck?.(known && remembered ? lastKnown() : {}) ?? null;
  if (refused) return { ok: false, response: refused };

  let ticket: FailureTicket | null = null;
  const trustedEntry = trusted.recall(keyHash, now.getTime());
  const wasTrusted = trustedEntry !== undefined;
  if (!wasTrusted) {
    const admission = failures.admit(address, now.getTime(), keyHash);
    if (!admission.ok) return { ok: false, response: tooManyFailures(admission.retryAfter, anonymous) };
    ticket = admission.ticket;
  }

  let release: () => void = () => undefined;
  if (options.heavy && wasTrusted) {
    const slot = gate.tryAcquire(keyHash, trustedEntry?.accountId);
    if (!slot.ok) {
      ticket?.release();
      const refusal = gateRefusal(slot.scope);
      return {
        ok: false,
        response: apiError(refusal.status, refusal.error, {
          ...lastKnown(),
          'Retry-After': String(slot.retryAfter),
        }),
      };
    }
    release = slot.release;
  }
  const giveBack = () => {
    ticket?.release();
    release();
  };

  const perMinute = burstPerMinute(remembered?.planCode, PLANS);
  const burst = admit('api-v1', keyHash, perMinute, MINUTE_MS);
  if (!burst.ok) {
    giveBack();
    return {
      ok: false,
      response: apiError(
        429,
        `Más de ${perMinute} consultas por minuto con esta llave. Conviene espaciarlas.`,
        { ...lastKnown(), 'Retry-After': String(burst.retryAfter) },
      ),
    };
  }

  // Un cupo del mes ya agotado no se vuelve a preguntar al núcleo durante unos
  // segundos: cada pregunta sumaría una consulta más a un contador que ya pasó
  // del tope (B3) y haría trabajar al núcleo para repetir la misma respuesta.
  const spent = exhausted.recall(keyHash, now.getTime());
  const spentPlan = planByCode(spent?.planCode);
  if (spent && spentPlan) {
    const answer = decideAccess(
      {
        status: 200,
        account: {
          subscriberAccountId: '',
          planCode: spentPlan.code,
          effectiveStatus: '',
          entitled: true,
          paidUntil: null,
        },
        used: spent.used,
      },
      spentPlan.apiPorMes,
      now,
    );
    if (!answer.ok && answer.status === 429) {
      giveBack();
      return {
        ok: false,
        response: apiError(
          429,
          answer.error,
          { ...quotaHeaders(spentPlan.apiPorMes, spent.used, now), 'Retry-After': String(secondsToReset(now)) },
          { planes: SERVICES_PATH },
        ),
      };
    }
    exhausted.forget(keyHash);
  }

  const result = await callCore<{ account: VerifiedAccount; used: number }>(
    VERIFY_PATH,
    apiIdentity(),
    {
      method: 'POST',
      body: { keyHash, usageKind: 'API', amount: 1 },
      timeoutMs: VERIFY_TIMEOUT_MS,
    },
  ).catch((error: unknown) => {
    // Sin `CORE_API_URL` o sin la llave privada, `callCore` lanza antes de pedir.
    console.error('[observatorio] api-v1: no se pudo preguntar al núcleo', error);
    return { ok: false as const, status: 503, code: 'CORE_UNAVAILABLE', message: '' };
  });

  // Un 200 sin la forma pactada se trata como un núcleo que no respondió bien,
  // no como una llave válida.
  const answered = result.ok ? result.body?.data : undefined;
  const verify =
    answered?.account && typeof answered.used === 'number'
      ? { status: 200 as const, account: answered.account, used: answered.used }
      : { status: result.ok ? 503 : result.status };
  const plan = planByCode(verify.account?.planCode);
  const limit = plan?.apiPorMes ?? 0;
  const used = verify.used ?? 0;
  const headers = verify.account ? quotaHeaders(limit, used, now) : anonymous;

  const decision = decideAccess(verify, plan ? limit : null, now);
  // Solo una llave que el núcleo no conoce es un rechazo; un núcleo caído no lo es.
  if (decision.ok || decision.status !== 401) ticket?.release();
  else ticket?.confirm();
  if (!decision.ok) {
    release();
    if (decision.status === 401) {
      // Revocada o desconocida: no se recuerda ni un minuto más (B4). Si estaba
      // recordada y no pasó por la cuenta de fallos, este rechazo se cuenta ahora.
      plans.forget(keyHash);
      trusted.forget(keyHash);
      if (!ticket) {
        const late = failures.admit(address, Date.now(), keyHash);
        if (late.ok) late.ticket.confirm();
      }
    } else if (decision.status === 429 && plan) {
      // Con la cuenta al tope, `used` es lo que el núcleo ya contó: se recuerda
      // el agotamiento y se informa el cupo, nunca más usadas que el cupo.
      exhausted.remember(keyHash, { planCode: plan.code, used }, Date.now());
    }
    const extra = decision.status === 402 || decision.status === 429 ? { planes: SERVICES_PATH } : {};
    return {
      ok: false,
      response: apiError(
        decision.status,
        decision.status === 402
          ? `${decision.error} Los planes están en https://datosbolivia.com${SERVICES_PATH}`
          : decision.error,
        {
          ...headers,
          ...(decision.retryAfter ? { 'Retry-After': String(decision.retryAfter) } : {}),
          ...(decision.status === 401
            ? { 'WWW-Authenticate': 'Bearer realm="api-v1", error="invalid_token"' }
            : {}),
        },
        extra,
      ),
    };
  }

  // `decideAccess` solo deja pasar una cuenta con plan conocido.
  const account = verify.account as VerifiedAccount;
  exhausted.forget(keyHash);
  plans.remember(keyHash, { planCode: account.planCode, used }, Date.now());
  trusted.remember(
    keyHash,
    { planCode: account.planCode, used, accountId: account.subscriberAccountId },
    Date.now(),
  );

  // Una llave que no se recordaba pide su lugar ya aceptada por el núcleo (paso 4).
  if (options.heavy && !wasTrusted) {
    const slot = gate.tryAcquire(keyHash, account.subscriberAccountId);
    if (!slot.ok) {
      const refusal = gateRefusal(slot.scope, true);
      return {
        ok: false,
        response: apiError(refusal.status, refusal.error, {
          ...headers,
          'Retry-After': String(slot.retryAfter),
        }),
      };
    }
    release = slot.release;
  }
  return { ok: true, caller: { account, plan: plan as Plan, used, headers, release } };
}
