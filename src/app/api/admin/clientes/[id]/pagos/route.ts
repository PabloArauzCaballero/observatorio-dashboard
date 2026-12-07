import { buildPaymentBody, coverageOverrideProblem, operationProblem, REASON_MAX } from '@/lib/cuenta/admin-puro';
import { isIsoDate, isUuid } from '@/lib/cuenta/puro';
import { diaDeLaPaz } from '@/lib/cobro-puro';
import { forgetWholeAccount } from '@/lib/cuenta/servidor';
import {
  adminError,
  adminOk,
  coreRefusal,
  listPayments,
  operatorFor,
  operatorForRead,
  registerPayment,
} from '@/lib/cuenta/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const AMOUNT_MAX = 10_000_000;

/** El historial de pagos de una cuenta, del más reciente al más antiguo. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await operatorForRead();
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!isUuid(id)) return adminError(400, 'VALIDATION_ERROR', 'La cuenta no es válida.');

  const result = await listPayments(session, id);
  if (!result.ok) return coreRefusal('listar pagos', result);
  return adminOk({ items: result.body.data?.items ?? [] });
}

/**
 * Registra un pago a mano. El núcleo calcula lo que el pago compra (un mes o un
 * año desde el mayor entre hoy y la vigencia actual) y nunca la acorta; no borra
 * pagos: una corrección es un reverso (`.../pagos/:id/anular`) y otro registro.
 *
 * La referencia es el NÚMERO DE OPERACIÓN DE YAPE: es lo que hace que registrar
 * dos veces el mismo pago sea un 409 y no una segunda fila. `coversUntil` solo
 * viaja si el operador corrige la vigencia a mano, y entonces con su motivo;
 * `confirmAmountMismatch`, solo si confirmó que el monto no es el de lista. El
 * núcleo decide qué hacer con cada uno y esta ruta traduce sus rechazos.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await operatorFor(request);
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!isUuid(id)) return adminError(400, 'VALIDATION_ERROR', 'La cuenta no es válida.');

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const amountBob = Number(body?.['amountBob']);
  const reference = typeof body?.['reference'] === 'string' ? body['reference'] : '';
  const coversUntil = body?.['coversUntil'];
  const reason = typeof body?.['reason'] === 'string' ? body['reason'].replace(/\s+/gu, ' ').trim().slice(0, REASON_MAX) : '';
  if (!Number.isFinite(amountBob) || amountBob <= 0 || amountBob > AMOUNT_MAX) {
    return adminError(400, 'VALIDATION_ERROR', 'Revisar el monto en bolivianos.');
  }
  const operation = operationProblem(reference);
  if (operation) return adminError(400, 'VALIDATION_ERROR', operation);
  if (coversUntil !== undefined && coversUntil !== null && coversUntil !== '') {
    if (!isIsoDate(coversUntil)) return adminError(400, 'VALIDATION_ERROR', 'Revisar la fecha «Cubre hasta».');
    const override = coverageOverrideProblem(coversUntil, reason, diaDeLaPaz(Date.now()));
    if (override) return adminError(400, 'VALIDATION_ERROR', override);
  }

  const result = await registerPayment(
    session,
    id,
    buildPaymentBody({
      amountBob: Math.round(amountBob * 100) / 100,
      reference,
      coversUntil: typeof coversUntil === 'string' ? coversUntil : undefined,
      reason,
      confirmAmountMismatch: body?.['confirmAmountMismatch'] === true,
    }),
  );
  if (!result.ok) return coreRefusal('registrar pago', result);
  // El plan que habilita el pago se ve en /cuenta sin esperar a que venza la memoria del sitio.
  forgetWholeAccount(id);
  return adminOk(result.body.data ?? null, 201);
}
