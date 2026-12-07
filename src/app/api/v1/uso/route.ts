import { nextQuotaReset } from '@/lib/api-v1/contrato';
import { OPTIONS, serveObject } from '@/lib/api-v1/responder';

/**
 * El cupo de la propia llave: plan, consultas del mes, cuántas quedan y los
 * límites del plan que la API aplica (por minuto y lugares por consulta).
 *
 * Preguntar el uso también es una consulta y cuenta como una: el núcleo suma
 * antes de contestar, así que la cifra que llega ya la incluye.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

export function GET(request: Request): Promise<Response> {
  return serveObject(request, 'uso', ({ account, plan, used }) => {
    const now = new Date();
    return {
      data: {
        plan: plan.code,
        nombre: plan.nombre,
        estado: account.effectiveStatus,
        pagado_hasta: account.paidUntil,
        cupo_mensual: plan.apiPorMes,
        // Nunca más usadas que el cupo: el núcleo sigue contando los pedidos rechazados.
        usadas: Math.min(used, plan.apiPorMes),
        restantes: Math.max(0, plan.apiPorMes - used),
        reinicio: nextQuotaReset(now).toISOString().slice(0, 10),
        por_minuto: plan.apiPorMinuto,
        lugares_por_consulta: plan.lugaresPorDescarga,
      },
      siguiente: null,
      fuente: 'DatosBolivia.com',
      actualizado: now.toISOString(),
    };
  });
}
