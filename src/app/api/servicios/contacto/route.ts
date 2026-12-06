import { after } from 'next/server';
import { operatorMailbox, pagoConfigurado } from '@/lib/cobro';
import { acuseCorreo, avisoOperadorCorreo, lineaDePrecio, orderCode } from '@/lib/cobro-puro';
import { mailIsConfigured, sendMail } from '@/lib/cuenta/correo';
import { checkInquiry, type InquiryInput } from '@/lib/inquiry';
import { DAY_MS, HOUR_MS, admit, clientIp } from '@/lib/ip-limit';
import { INQUIRY_PLANS, PLANS } from '@/lib/plans';
import { inquiriesAreConfigured, recordInquiry } from '@/lib/servicios';

/**
 * El formulario de «Servicios»: un pedido de alguien que quiere un plan.
 *
 * Se valida aquí para contestar en el acto y se guarda en el núcleo, que lo
 * muestra en `/admin/pedidos`. Cinco envíos por hora y por dirección bastan para
 * quien se equivocó y quiere corregir, y frenan a quien quiere llenar la bandeja.
 *
 * Al guardar el pedido se le devuelve a la persona su código (`DB-XXXX-XXXX`),
 * que es la glosa obligatoria del pago, y se avisa al operador. El código sale
 * del identificador que guarda el núcleo, así que «Pedidos» muestra el mismo.
 */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SENT = { ok: true, mensaje: 'Pedido recibido. La respuesta llega por correo en un día hábil.' };

/** Los correos de un pedido nuevo: el aviso al operador y el acuse al cliente. Ninguno puede romper la respuesta. */
async function notifyInquiry(input: InquiryInput, codigo: string): Promise<void> {
  const planNombre = INQUIRY_PLANS.find((plan) => plan.code === input.planCode)?.nombre ?? input.planCode;
  try {
    const operador = operatorMailbox();
    if (operador) {
      await sendMail({
        to: operador,
        ...avisoOperadorCorreo({
          codigo,
          nombre: input.fullName,
          correo: input.email,
          organizacion: input.organization,
          telefono: input.phone,
          planNombre,
          mensaje: input.message,
        }),
      });
    }
    // Al correo que escribió quien llena el formulario: dos acuses al día por dirección, para que no sirva de buzón ajeno.
    if (mailIsConfigured() && admit('servicios-acuse', input.email, 2, DAY_MS).ok) {
      await sendMail({
        to: input.email,
        ...acuseCorreo({
          nombre: input.fullName,
          codigo,
          planNombre,
          precio: lineaDePrecio(PLANS, input.planCode),
          pago: pagoConfigurado(),
        }),
      });
    }
  } catch {
    console.error('[servicios] no se pudieron mandar los correos del pedido');
  }
}

export async function POST(request: Request): Promise<Response> {
  const admission = admit('servicios-contacto', clientIp(request), 5, HOUR_MS);
  if (!admission.ok) {
    return Response.json(
      { error: 'Ya se recibieron varios pedidos desde esta conexión. Volver a intentar en un rato o escribir por WhatsApp o correo.' },
      { status: 429, headers: { 'Retry-After': String(admission.retryAfter) } },
    );
  }

  const check = checkInquiry(await request.json().catch(() => null));
  if (!check.ok) {
    // A un robot se le contesta como a cualquiera: decirle por qué falló es enseñarle.
    if (check.spam) return Response.json(SENT, { status: 202 });
    return Response.json({ error: check.error, campo: check.field ?? null }, { status: 400 });
  }

  if (!inquiriesAreConfigured()) {
    console.error('[servicios] pedido sin núcleo configurado: CORE_API_URL o ADMIN_JWT_PRIVATE_KEY faltan');
    return Response.json(
      { error: 'No se pudo registrar el pedido en este momento. Escribir por WhatsApp o correo, o volver a intentar en unos minutos.' },
      { status: 503 },
    );
  }

  const result = await recordInquiry(check.value);
  if (!result.ok) {
    // Sin el contenido del pedido: el registro no es lugar para el correo ni el mensaje de nadie.
    console.error('[servicios] el núcleo no guardó el pedido', result.status, result.code);
    return Response.json(
      { error: 'No se pudo registrar el pedido en este momento. Escribir por WhatsApp o correo, o volver a intentar en unos minutos.' },
      { status: result.status === 400 ? 400 : 503 },
    );
  }
  const id = result.body?.data?.serviceInquiryId;
  const codigo = typeof id === 'string' && id ? orderCode(id) : null;
  // Un reenvío del mismo pedido (`duplicate`) ya avisó la primera vez.
  if (codigo && !result.body?.data?.duplicate) {
    const pedido = check.value;
    after(() => notifyInquiry(pedido, codigo));
  }
  return Response.json(
    {
      ...SENT,
      ...(codigo
        ? {
            codigo,
            mensaje: `Pedido recibido. Código de pedido: ${codigo}. Guardarlo: es la referencia obligatoria del pago. La respuesta con la propuesta llega por correo en un día hábil.`,
          }
        : {}),
    },
    { status: 202, headers: { 'Cache-Control': 'no-store' } },
  );
}
