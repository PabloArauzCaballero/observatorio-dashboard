import { adminError, adminOk, operatorFor } from '@/lib/cuenta/admin';
import { avisarPagoRechazado, rechazarReclamo, rechazoDelReclamo } from '@/lib/cuenta/reclamo-admin';
import { motivoDeRechazo } from '@/lib/cuenta/reclamo-puro';
import { isUuid } from '@/lib/cuenta/puro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Rechaza un reclamo con motivo: no toca pagos ni cuenta, y el pedido queda libre
 * para avisar de nuevo. El cliente recibe un correo con el motivo que escribió
 * el operador (escapado en el HTML); la respuesta dice si salió.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await operatorFor(request);
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!isUuid(id)) return adminError(400, 'VALIDATION_ERROR', 'El reclamo no es válido.');

  const leido = motivoDeRechazo(await request.json().catch(() => null));
  if (!leido.ok) return adminError(400, 'VALIDATION_ERROR', leido.mensaje);

  const resultado = await rechazarReclamo(session, id, leido.motivo);
  if (!resultado.ok) return rechazoDelReclamo('rechazar reclamo', resultado);

  const reclamo = resultado.body.data.claim;
  const correo = await avisarPagoRechazado(session, reclamo, leido.motivo);
  return adminOk({ claim: reclamo, correo });
}
