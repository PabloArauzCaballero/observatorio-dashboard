import 'server-only';
import { callCore, type CoreResult } from '../admin/core-client';
import type { InquiryReport, ServiceInquiry } from '../admin/contracts';
import type { AdminSession } from '../admin/session';
import { PLANS } from '../plans';
import { adminError, type AdminAccount, type Payment } from './admin';
import { mailIsConfigured, sendMail } from './correo';
import {
  cuentaSinReactivar,
  enlaceAlSitio,
  pagoRechazadoCorreo,
  pagoRecibidoCorreo,
  pagoRecibidoSinPlanCorreo,
  verificacionRefusal,
  type EntornoDeEnlaces,
  type ReclamoAdmin,
} from './reclamo-puro';

/**
 * Los reclamos de pago («Ya pagué») vistos desde el portal. Cada llamada viaja
 * con la identidad del operador (`SUBSCRIPTION_ADMIN`): si puede verificar o
 * rechazar lo decide el núcleo, no esta capa.
 */

const BASE = '/api/v1/admin/subscriptions/claims';
const claimPath = (id: string): string => `${BASE}/${encodeURIComponent(id)}`;

export interface PaginaDeReclamos {
  items: ReclamoAdmin[];
  total: number;
  /** El contador de «Pagos por verificar» es `counts.OPEN`. */
  counts: { OPEN: number; VERIFIED: number; REJECTED: number };
  newSince: number | null;
  nextCursor: string | null;
}

export const listarReclamos = (session: AdminSession, search: URLSearchParams): Promise<CoreResult<PaginaDeReclamos>> =>
  callCore<PaginaDeReclamos>(BASE, session, { search, timeoutMs: 8_000 });

export const leerReclamo = (session: AdminSession, id: string): Promise<CoreResult<{ claim: ReclamoAdmin }>> =>
  callCore<{ claim: ReclamoAdmin }>(claimPath(id), session, { timeoutMs: 8_000 });

export interface Verificado {
  claim: ReclamoAdmin;
  payment: Payment;
  account: AdminAccount;
  notice?: { code?: string; status?: string } | null;
}

/** El núcleo registra el pago y marca el reclamo en una sola transacción: si algo falla, no queda nada. */
export const verificarReclamo = (session: AdminSession, id: string, cuerpo: Record<string, unknown>) =>
  callCore<Verificado>(`${claimPath(id)}/verify`, session, { method: 'POST', body: cuerpo });

export const rechazarReclamo = (session: AdminSession, id: string, motivo: string) =>
  callCore<{ claim: ReclamoAdmin }>(`${claimPath(id)}/reject`, session, { method: 'POST', body: { reason: motivo } });

/** La respuesta del portal a un rechazo del núcleo, con mensaje propio en español. */
export function rechazoDelReclamo(accion: string, resultado: Extract<CoreResult<unknown>, { ok: false }>): Response {
  console.error('[reclamos] el núcleo rechazó', accion, resultado.status, resultado.code);
  const rechazo = verificacionRefusal(resultado, {
    planName: (codigo) => PLANS.find((plan) => plan.code === codigo)?.nombre ?? codigo,
  });
  return adminError(rechazo.status, rechazo.code, rechazo.message, rechazo.details);
}

/**
 * Los pedidos del buzón del núcleo que se piden por identificador (las primeras
 * páginas alcanzan: un pedido se resuelve poco después de llegar). Sirve para el
 * correo de un reclamo sin cuenta y para preseleccionar su cuenta en la cola. Se
 * recorre la bandeja una sola vez para todos, y se corta al hallarlos.
 */
export async function pedidosPorId(session: AdminSession, ids: ReadonlySet<string>): Promise<Map<string, ServiceInquiry>> {
  const hallados = new Map<string, ServiceInquiry>();
  if (ids.size === 0) return hallados;
  let cursor: string | null = null;
  for (let pagina = 0; pagina < 4; pagina += 1) {
    const search = new URLSearchParams({ pageSize: '50' });
    if (cursor) search.set('cursor', cursor);
    const resultado = await callCore<InquiryReport>('/api/v1/admin/inquiries', session, { search, timeoutMs: 6_000 });
    if (!resultado.ok) return hallados;
    for (const item of resultado.body.data.items) {
      if (ids.has(item.serviceInquiryId)) hallados.set(item.serviceInquiryId, item);
    }
    if (hallados.size >= ids.size) return hallados;
    cursor = resultado.body.data.nextCursor;
    if (!cursor) return hallados;
  }
  return hallados;
}

export async function pedidoPorId(session: AdminSession, serviceInquiryId: string): Promise<ServiceInquiry | null> {
  return (await pedidosPorId(session, new Set([serviceInquiryId]))).get(serviceInquiryId) ?? null;
}

/** Las variables que deciden a qué dirección apuntan los enlaces de los correos de este proceso. */
export const entornoDeEnlaces = (): EntornoDeEnlaces => ({
  NODE_ENV: process.env.NODE_ENV,
  ADMIN_ENVIRONMENT_LABEL: process.env.ADMIN_ENVIRONMENT_LABEL,
  ADMIN_HOST: process.env.ADMIN_HOST,
  ADMIN_PUBLIC_ORIGIN: process.env.ADMIN_PUBLIC_ORIGIN,
  SITE_ORIGIN: process.env.SITE_ORIGIN,
  AVISOS_SITIO_URL: process.env.AVISOS_SITIO_URL,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
});

const nombreDelPlan = (codigo: string): string => PLANS.find((plan) => plan.code === codigo)?.nombre ?? codigo;

/** Qué pasó con el correo al cliente: el portal se lo dice al operador para que avise a mano si no salió. */
export type EnvioAlCliente = 'enviado' | 'no-salio' | 'sin-correo-configurado' | 'sin-destinatario';

async function mandar(para: string | null, correo: { subject: string; text: string; html: string }): Promise<EnvioAlCliente> {
  if (!para) return 'sin-destinatario';
  if (!mailIsConfigured()) return 'sin-correo-configurado';
  try {
    const { sent } = await sendMail({ to: para, ...correo });
    return sent ? 'enviado' : 'no-salio';
  } catch {
    return 'no-salio';
  }
}

/**
 * «Pago recibido» al cliente (cierra COB-04): plan y vigencia de la respuesta
 * del núcleo, enviado solo al correo de la cuenta. Texto fijo; nada de lo que
 * escribió el cliente entra al cuerpo.
 */
export function avisarPagoRecibido(verificado: Verificado): Promise<EnvioAlCliente> {
  const cuenta = verificado.account;
  const para = cuenta?.email ?? verificado.claim.account?.email ?? null;
  // Con la cuenta suspendida o cancelada el núcleo registra el pago pero no la reactiva: nada de «Ya puedes entrar».
  if (cuentaSinReactivar(verificado.notice)) {
    return mandar(para, pagoRecibidoSinPlanCorreo({ codigo: verificado.claim.orderCode, planNombre: nombreDelPlan(verificado.claim.planCode) }));
  }
  return mandar(
    para,
    pagoRecibidoCorreo({
      codigo: verificado.claim.orderCode,
      planNombre: nombreDelPlan(verificado.claim.planCode),
      periodo: verificado.claim.billingPeriod,
      vigenteHasta: cuenta?.paidUntil ?? null,
      enlaceCuenta: enlaceAlSitio(entornoDeEnlaces(), '/cuenta'),
      enlaceRecuperar: enlaceAlSitio(entornoDeEnlaces(), '/cuenta/recuperar'),
    }),
  );
}

/**
 * Al rechazar: el motivo que escribió el operador (escapado) y qué hacer. Va al
 * correo de la cuenta; un reclamo sin cuenta usa el del pedido, que solo el
 * núcleo guarda y se lee con la sesión del operador.
 */
export async function avisarPagoRechazado(session: AdminSession, reclamo: ReclamoAdmin, motivo: string): Promise<EnvioAlCliente> {
  let destino = reclamo.account?.email ?? null;
  if (!destino && reclamo.serviceInquiryId) destino = (await pedidoPorId(session, reclamo.serviceInquiryId))?.email ?? null;
  return mandar(
    destino,
    pagoRechazadoCorreo({
      codigo: reclamo.orderCode,
      planNombre: nombreDelPlan(reclamo.planCode),
      motivo,
      enlaceServicios: enlaceAlSitio(entornoDeEnlaces(), '/servicios'),
    }),
  );
}
