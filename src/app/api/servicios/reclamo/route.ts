import { after } from 'next/server';
import { avisadorDelProceso, depsReales } from '@/lib/cuenta/reclamo-red';
import {
  estadoDelReclamo,
  radicarReclamo,
  type ClienteSesion,
  type Salida,
} from '@/lib/cuenta/reclamo-servicio';
import { currentCustomer, customerFor, foreignOrigin, refuse, requestIsSameOrigin } from '@/lib/cuenta/servidor';
import { clientIp } from '@/lib/ip-limit';
import { inquiriesAreConfigured } from '@/lib/servicios';

/**
 * «Ya pagué»: el cliente avisa que pagó el QR de Yape. Es un AVISO, no un pago:
 * queda en la cola del portal hasta que el operador lo verifica en su app Yape.
 * Nada aquí activa un plan.
 *
 * POST registra el aviso: código de pedido (que debe corresponder a un pedido
 * existente o a la cuenta de quien está conectado), número de operación de Yape
 * y, si quiere, la hora aproximada. El prefijo de red con que el núcleo acota
 * los avisos sin cuenta lo calcula ESTE servidor con la dirección confiable
 * (`clientIp`); nunca viene del cuerpo. GET dice el estado del último aviso de
 * un código para mostrar «Pago en verificación».
 *
 * No se admite comprobante en imagen (decisión del núcleo): el número de
 * operación basta y el operador lo contrasta en su app.
 */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SIN_CACHE = { 'Cache-Control': 'no-store' };

const responder = (salida: Salida): Response =>
  Response.json(salida.body, { status: salida.status, headers: { ...SIN_CACHE, ...(salida.headers ?? {}) } });

/**
 * La titular conectada, si hay una sesión válida. Una cookie vencida o de una
 * sesión cerrada cuenta como anónima (`customerFor` ya la borró); un miembro
 * que no es titular recibe su 403 al avisar.
 */
async function clienteDe(request: Request, necesita: 'any' | 'owner'): Promise<ClienteSesion | null | Response> {
  if (!(await currentCustomer(request))) return null;
  const contexto = await customerFor(request, necesita);
  if (contexto instanceof Response) return contexto.status === 401 ? null : contexto;
  const cuenta = contexto.detail.account;
  return {
    accountId: cuenta.subscriberAccountId,
    planCode: cuenta.planCode,
    billingPeriod: cuenta.billingPeriod,
    email: cuenta.email,
    fullName: cuenta.fullName,
    organization: cuenta.organization,
  };
}

export async function POST(request: Request): Promise<Response> {
  if (!requestIsSameOrigin(request)) return foreignOrigin();
  if (!inquiriesAreConfigured()) {
    return refuse(503, 'CORE_NOT_CONFIGURED', 'No se pudo registrar el aviso en este momento. Escribir al equipo por WhatsApp o correo.');
  }
  const cliente = await clienteDe(request, 'owner');
  if (cliente instanceof Response) return cliente;

  const salida = await radicarReclamo(
    { cuerpo: await request.json().catch(() => null), ip: clientIp(request), cliente },
    depsReales(),
  );
  const nuevo = salida.nuevo;
  if (nuevo) {
    // El correo al operador no retiene la respuesta ni puede romperla.
    after(async () => {
      try {
        await avisadorDelProceso().avisar(nuevo);
      } catch {
        console.error('[reclamo] no se pudo avisar al operador de un reclamo nuevo');
      }
    });
  }
  return responder(salida);
}

export async function GET(request: Request): Promise<Response> {
  if (!inquiriesAreConfigured()) return Response.json({ claim: null }, { headers: SIN_CACHE });
  const cliente = await clienteDe(request, 'any');
  if (cliente instanceof Response) return cliente;
  const codigo = new URL(request.url).searchParams.get('codigo');
  return responder(await estadoDelReclamo({ codigo, ip: clientIp(request), cliente }, depsReales()));
}
