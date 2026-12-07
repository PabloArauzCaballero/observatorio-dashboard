import { REASON_MAX, REASON_MIN } from '@/lib/cuenta/admin-puro';
import { adminError, adminOk, coreRefusal, operatorFor, voidPayment } from '@/lib/cuenta/admin';
import { isUuid } from '@/lib/cuenta/puro';
import { forgetWholeAccount } from '@/lib/cuenta/servidor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Anula un pago: el núcleo no lo borra, agrega un reverso (monto negativo, con
 * el motivo) y recalcula la vigencia de la cuenta con lo que queda en el libro.
 * El número de operación del pago anulado queda libre: si el pago era bueno
 * y solo se anuló para corregir otra cosa, se puede registrar de nuevo.
 *
 * El motivo es obligatorio: queda en el historial de la cuenta. Solo se anula el
 * pago que cubre el último día vigente; si no lo es, el núcleo contesta 409 `PAYMENT_NOT_LATEST`
 * y el portal lo explica.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; pagoId: string }> },
): Promise<Response> {
  const session = await operatorFor(request);
  if (session instanceof Response) return session;
  const { id, pagoId } = await params;
  if (!isUuid(id) || !isUuid(pagoId)) return adminError(400, 'VALIDATION_ERROR', 'El pago no es válido.');

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const reason = typeof body?.['reason'] === 'string' ? body['reason'].replace(/\s+/gu, ' ').trim() : '';
  if (reason.length < REASON_MIN) {
    return adminError(400, 'VALIDATION_ERROR', `Escribir el motivo de la anulación (al menos ${REASON_MIN} letras): queda en el historial.`);
  }

  const result = await voidPayment(session, id, pagoId, reason.slice(0, REASON_MAX));
  if (!result.ok) return coreRefusal('anular pago', result);
  forgetWholeAccount(id);
  return adminOk(result.body.data ?? null, 201);
}
