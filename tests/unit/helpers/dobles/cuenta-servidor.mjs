// Doble de `@/lib/cuenta/servidor`: el plan sale del encabezado `x-plan` del pedido.
import { PLANS } from '../../../../src/lib/plans.ts';

export const usos = [];

export async function entitledPlan(request) {
  const codigo = request.headers.get('x-plan');
  if (!codigo) return null;
  const plan = PLANS.find((candidato) => candidato.code === codigo);
  return plan ? { customer: { accountId: `cuenta-${codigo}` }, plan } : null;
}

export function recordUsage(accountId, tipo) {
  usos.push({ accountId, tipo });
}
