import { adminError, adminOk, operatorFor } from '@/lib/cuenta/admin';
import { avisarPagoRecibido, rechazoDelReclamo, verificarReclamo } from '@/lib/cuenta/reclamo-admin';
import { cuerpoDeVerificacion } from '@/lib/cuenta/reclamo-puro';
import { isUuid } from '@/lib/cuenta/puro';
import { forgetWholeAccount } from '@/lib/cuenta/servidor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Verifica un reclamo: el operador ya miró su app de Yape. El núcleo registra el
 * pago con la misma lógica de «Registrar pago» (calcula `paid_until`, rechaza un
 * número de operación repetido con 409 y un monto distinto del de lista con 422
 * si no se confirmó) y marca el reclamo en UNA transacción: si algo falla, el
 * reclamo sigue abierto y el libro queda intacto.
 *
 * Al terminar bien se olvida la memoria de la cuenta (el plan se ve al instante
 * en /cuenta) y se manda «pago recibido» al correo de la cuenta; la respuesta
 * dice si ese correo salió, para que el operador avise a mano si no.
 *
 * Si el núcleo avisa `notice: ACCOUNT_NOT_REACTIVATED` (cuenta SUSPENDED o
 * CANCELLED: el pago consta pero el plan NO se reactivó), el aviso viaja tal cual
 * en la respuesta, para que el operador lo lea, y al cliente le sale el correo
 * neutro (sin «Ya puedes entrar»).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await operatorFor(request);
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!isUuid(id)) return adminError(400, 'VALIDATION_ERROR', 'El reclamo no es válido.');

  const leido = cuerpoDeVerificacion(await request.json().catch(() => null), Date.now());
  if (!leido.ok) return adminError(400, 'VALIDATION_ERROR', leido.mensaje);

  const resultado = await verificarReclamo(session, id, leido.cuerpo);
  if (!resultado.ok) return rechazoDelReclamo('verificar reclamo', resultado);

  const verificado = resultado.body.data;
  const cuentaId = verificado.claim?.subscriberAccountId ?? verificado.account?.subscriberAccountId ?? null;
  if (cuentaId) forgetWholeAccount(cuentaId);
  const correo = await avisarPagoRecibido(verificado);
  return adminOk({ ...verificado, correo }, 201);
}
