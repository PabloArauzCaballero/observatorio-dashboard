import { after } from 'next/server';
import { admit, clientIp } from '@/lib/ip-limit';
import { membersAllowed } from '@/lib/plans';
import { INVITATION_NO_MAIL, invitationAnswer, invitationToken, inviteRefusal, linkWithPurpose } from '@/lib/cuenta/admin-puro';
import { activationLink, isActivationToken, memberInvite } from '@/lib/cuenta/puro';
import {
  answer,
  customerFor,
  foreignOrigin,
  inviteMember,
  linkOriginProblem,
  mailAccountLink,
  mailIsConfigured,
  publicSiteOrigin,
  readJson,
  refuse,
  requestIsSameOrigin,
  tooMany,
} from '@/lib/cuenta/servidor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Invita a una persona a la cuenta. Solo la titular, con la cuenta vigente y
 * dentro de los usuarios del plan: el tope sale de `plans.ts` y lo hace cumplir
 * el núcleo (409 `LIMIT_REACHED`; 429 `INVITE_RATE_LIMIT` si la cuenta ya pidió
 * demasiadas invitaciones en el día).
 *
 * La respuesta de ESTA llamada es la misma (202, sin datos de la persona), exista
 * o no el correo como cliente: no dice «ese correo ya está en uso». El enlace
 * tampoco se muestra: solo viaja por correo, y el correo sale después de
 * responder (`after`) para no añadir una diferencia de tiempo. El núcleo contesta
 * con un token real si creó al miembro y con un señuelo si el correo ya era de un
 * cliente; el sitio manda el mismo mensaje en los dos casos.
 *
 * Riesgo residual aceptado: eso NO impide que una titular lo infiera, porque la
 * lista del equipo muestra la fila «Sin activar» solo si el núcleo creó al
 * miembro. Lo acotan las 10 invitaciones por cuenta y por día del núcleo
 * (`INVITE_RATE_LIMIT`) y que quien lo intenta ya es una titular autenticada.
 * Ver `docs/operacion-cuentas-y-avisos.md`, §10.
 *
 * Sin correo configurado no hay cómo entregar la invitación, y se dice antes de
 * pedir nada al núcleo: eso depende del despliegue, no del correo escrito.
 */
export async function POST(request: Request): Promise<Response> {
  if (!requestIsSameOrigin(request)) return foreignOrigin();
  const admission = admit('cuenta-miembros', clientIp(request), 20, 60 * 60 * 1000);
  if (!admission.ok) return tooMany(admission.retryAfter);
  const contexto = await customerFor(request, 'owner');
  if (contexto instanceof Response) return contexto;
  const { customer, detail, plan } = contexto;

  if (!detail.account.entitled) return refuse(403, 'NOT_ENTITLED', 'La cuenta no está vigente.');
  const maximo = plan ? membersAllowed(plan) : 0;
  if (maximo <= 0) return refuse(403, 'NOT_ENTITLED', 'El plan no incluye otros usuarios.');

  const datos = memberInvite(await readJson(request));
  if (!datos.ok) return refuse(400, 'VALIDATION_ERROR', datos.message, { field: datos.field });
  if (datos.value.email === detail.account.email) {
    return refuse(400, 'VALIDATION_ERROR', 'Ese correo es el de la titular de la cuenta.', { field: 'email' });
  }

  // Sin correo no se puede entregar la invitación: es una propiedad del despliegue, no del correo escrito.
  if (!mailIsConfigured()) return refuse(503, 'NOT_CONFIGURED', INVITATION_NO_MAIL);
  // Sin origen seguro el enlace de la invitación apuntaría a producción: se dice ANTES de pedir el token
  // al núcleo (emitirlo anula el anterior y crea al miembro a medias).
  if (linkOriginProblem()) {
    return refuse(503, 'ORIGIN_NOT_CONFIGURED', 'No se puede invitar desde este entorno: falta configurar la dirección pública del sitio.');
  }

  const result = await inviteMember(customer.accountId, datos.value.email, datos.value.fullName, maximo);
  if (!result.ok) {
    const refusal = inviteRefusal(result);
    return refuse(
      refusal.status,
      refusal.code,
      refusal.message,
      refusal.code === 'MEMBER_CONFLICT' ? { field: 'email' } : {},
    );
  }

  // 202 del núcleo nuevo (`inviteToken`, real o señuelo) o 201 de uno anterior (`activationToken`).
  const emitido = invitationToken(result.body?.data);
  if (!emitido || !isActivationToken(emitido.token)) {
    return refuse(503, 'CORE_REFUSED', 'No se pudo invitar a la persona. Intentar de nuevo en unos minutos.');
  }
  const mensaje = {
    to: datos.value.email,
    purpose: 'INVITE' as const,
    fullName: datos.value.fullName,
    link: linkWithPurpose(activationLink(publicSiteOrigin(), emitido.token), 'ACTIVATE'),
    expiresAt: emitido.expiresAt,
    accountName: detail.account.organization ?? detail.account.fullName,
  };
  after(() => mailAccountLink(mensaje));
  return answer(invitationAnswer(), 202);
}
