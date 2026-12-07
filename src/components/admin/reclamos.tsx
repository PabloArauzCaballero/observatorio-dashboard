'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { PaymentForm, send, type Failure, type Outcome } from '@/components/admin/clientes';
import { day, elapsed, instant } from '@/components/admin/format';
import { StateBadge } from '@/components/admin/state-badge';
import { bs, coberturaSugerida, formatAmount } from '@/lib/cobro-puro';
import { REASON_MAX, REASON_MIN, type LedgerItem } from '@/lib/cuenta/admin-puro';
import {
  etiquetaDelAviso,
  fechaHoraLarga,
  marcasDeReclamo,
  precargaDePago,
  type ReclamoAdmin,
} from '@/lib/cuenta/reclamo-puro';
import { PLANS } from '@/lib/plans';

/**
 * La cola «Pagos por verificar» de Clientes: los avisos «Ya pagué» de los
 * clientes, del más antiguo al más nuevo. Cada uno abre el formulario de pago
 * YA lleno (cuenta, plan, periodo, monto de lista y número de operación); el
 * operador mira su app de Yape y, si el pago coincide, pulsa «Verificar pago y
 * activar plan». Nada se activa solo y nada se activa sin esa pulsación.
 *
 * Verificar y rechazar viajan a `/api/admin/reclamos/:id/*`, con el token CSRF
 * de la sesión. El núcleo registra el pago y marca el reclamo en una sola
 * transacción; si falla, el reclamo sigue abierto.
 */

export interface CuentaElegible {
  id: string;
  etiqueta: string;
}

export interface ReclamoDeLaCola {
  reclamo: ReclamoAdmin;
  /** La cuenta que lleva el correo del pedido, para preseleccionarla cuando el reclamo aún no tiene cuenta. */
  cuentaSugerida: string | null;
  /** Nombre y correo del pedido, cuando el reclamo es de un pedido sin cuenta. */
  pedido: { nombre: string; correo: string; organizacion: string | null } | null;
}

const planName = (code: string): string => PLANS.find((plan) => plan.code === code)?.nombre ?? code;

const MAIL_WORDS: Record<string, string> = {
  enviado: 'Se mandó el correo de aviso al cliente.',
  'no-salio': 'El correo al cliente NO salió: avisarle a mano.',
  'sin-correo-configurado': 'Este despliegue no manda correos: avisar al cliente a mano.',
  'sin-destinatario': 'No hay un correo del cliente a quien avisar: avisarle a mano.',
};

const dateOnly = (value: string | null | undefined): string =>
  value ? day(/^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T12:00:00Z` : value) : '—';

type KnownPayment = LedgerItem & { amountBob: string };

async function loadPayments(accountId: string): Promise<KnownPayment[] | null> {
  try {
    const response = await fetch(`/api/admin/clientes/${accountId}/pagos`, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = (await response.json().catch(() => null)) as { items?: KnownPayment[] } | null;
    return Array.isArray(data?.items) ? data.items : null;
  } catch {
    return null;
  }
}

function ClaimItem({
  entry,
  accounts,
  csrf,
  open,
  onDone,
}: {
  entry: ReclamoDeLaCola;
  accounts: readonly CuentaElegible[];
  csrf: string;
  open: boolean;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const id = useId();
  const root = useRef<HTMLDetailsElement>(null);
  const { reclamo } = entry;
  const account = reclamo.account;
  const resolved = reclamo.status !== 'OPEN';
  const [chosen, setChosen] = useState(entry.cuentaSugerida ?? '');
  const [busy, setBusy] = useState<'verificar' | 'rechazar' | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  // El reloj se lee tras montar: la página se dibuja en el servidor y «hace 3 h» no debe cambiar al hidratar.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  const [known, setKnown] = useState<readonly KnownPayment[] | null>(null);

  const accountId = reclamo.subscriberAccountId ?? (chosen || null);
  const period = reclamo.billingPeriod === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';

  // El enlace del correo (`?reclamo=<id>`) abre este reclamo y lo deja a la vista.
  useEffect(() => {
    if (open && root.current) {
      root.current.open = true;
      root.current.scrollIntoView({ block: 'center' });
    }
  }, [open]);

  // Los pagos que ya tiene la cuenta, para avisar de un número de operación repetido antes de enviar.
  useEffect(() => {
    if (resolved) return;
    if (!accountId) {
      setKnown([]);
      return;
    }
    let current = true;
    setKnown(null);
    void loadPayments(accountId).then((items) => {
      if (current) setKnown(items ?? []);
    });
    return () => {
      current = false;
    };
  }, [accountId, resolved]);

  const verify = async (body: Record<string, unknown>, reset: () => void): Promise<Outcome> => {
    if (!account && !chosen) {
      const failure: Failure = {
        ok: false,
        message:
          'Este aviso es de un pedido que todavía no tiene cuenta: elegir la cuenta del cliente arriba, o abrirla con «Abrir la cuenta de este pedido».',
        code: null,
        details: null,
      };
      setProblem(failure);
      return failure;
    }
    setBusy('verificar');
    setProblem(null);
    const result = await send(`/api/admin/reclamos/${reclamo.claimId}/verificar`, 'POST', csrf, {
      ...body,
      ...(!account && chosen ? { subscriberAccountId: chosen } : {}),
    });
    setBusy(null);
    if (!result.ok) {
      setProblem(result);
      return result;
    }
    reset();
    const answer = result.data as { account?: { paidUntil?: string | null }; correo?: string } | null;
    const until = answer?.account?.paidUntil;
    onDone(
      `Pago verificado y plan activado (${reclamo.orderCode}). ${until ? `La cuenta queda vigente hasta el ${day(until)}. ` : ''}${MAIL_WORDS[answer?.correo ?? ''] ?? ''}`.trim(),
    );
    router.refresh();
    return result;
  };

  const reject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reason.trim().length < REASON_MIN) {
      setProblem({ ok: false, message: `Escribir el motivo (al menos ${REASON_MIN} letras): el cliente lo recibe por correo.`, code: null, details: null });
      return;
    }
    setBusy('rechazar');
    setProblem(null);
    const result = await send(`/api/admin/reclamos/${reclamo.claimId}/rechazar`, 'POST', csrf, { reason });
    setBusy(null);
    if (!result.ok) {
      setProblem(result);
      return;
    }
    const answer = result.data as { correo?: string } | null;
    onDone(`Aviso rechazado (${reclamo.orderCode}). ${MAIL_WORDS[answer?.correo ?? ''] ?? ''}`.trim());
    router.refresh();
  };

  const marks = marcasDeReclamo(reclamo);
  const idle = busy === null;
  const who = account
    ? { name: account.fullName, mail: account.email }
    : entry.pedido
      ? { name: entry.pedido.nombre, mail: entry.pedido.correo }
      : null;
  const existing = problem?.code === 'PAYMENT_REFERENCE_DUPLICATE' ? String(problem.details?.['existingSubscriberAccountId'] ?? '') : '';
  const suggestedCover = now === null ? null : coberturaSugerida(account?.paidUntil ?? null, period, now);

  return (
    <details ref={root} id={`reclamo-${reclamo.claimId}`} className="admin-cliente-acciones admin-reclamo">
      <summary>
        <strong>{reclamo.orderCode}</strong> · {planName(reclamo.planCode)} {period === 'ANNUAL' ? 'anual' : 'mensual'} ·{' '}
        {bs(Number(reclamo.listPriceBob))} · avisado {now === null ? instant(reclamo.claimedAt) : elapsed(reclamo.claimedAt)}{' '}
        {resolved ? (
          <StateBadge tone={reclamo.status === 'VERIFIED' ? 'ok' : 'unknown'} label={etiquetaDelAviso(reclamo.status)} />
        ) : (
          marks.map((mark) => <StateBadge key={mark.clave} tone={mark.tono} label={mark.etiqueta} />)
        )}
      </summary>

      <dl className="admin-reclamo-datos">
        <div>
          <dt>Número de operación</dt>
          <dd>
            <code>{reclamo.operationNumber}</code>
          </dd>
        </div>
        <div>
          <dt>Cliente</dt>
          <dd>{who ? <>{who.name} · <a href={`mailto:${who.mail}`}>{who.mail}</a></> : 'Sin datos: pedido sin cuenta'}</dd>
        </div>
        <div>
          <dt>Avisado</dt>
          <dd>
            {instant(reclamo.claimedAt)}
            {reclamo.paidAt ? <> · dice haber pagado hacia el {fechaHoraLarga(reclamo.paidAt)}</> : null}
          </dd>
        </div>
        {account ? (
          <div>
            <dt>Cuenta</dt>
            <dd>
              {planName(account.planCode)} {account.billingPeriod === 'ANNUAL' ? 'anual' : 'mensual'} · estado {account.status} · vigente
              hasta {dateOnly(account.paidUntil)} (<Link href={`/admin/clientes#cuenta-${reclamo.subscriberAccountId ?? ''}`}>abrir la ficha</Link>)
            </dd>
          </div>
        ) : null}
        {resolved ? (
          <div>
            <dt>Resolución</dt>
            <dd>
              {etiquetaDelAviso(reclamo.status)} {reclamo.resolvedAt ? `el ${instant(reclamo.resolvedAt)}` : ''}
              {reclamo.resolvedBy ? ` por ${reclamo.resolvedBy}` : ''}
              {reclamo.rejectionReason ? ` · Motivo: ${reclamo.rejectionReason}` : ''}
            </dd>
          </div>
        ) : null}
      </dl>

      {marks.map((mark) => (
        <p key={mark.clave} className="admin-cliente-alerta" role="status">
          <strong>{mark.etiqueta}.</strong> {mark.detalle}
        </p>
      ))}

      {!resolved ? (
        <>
          {!account ? (
            <div className="admin-cliente-form">
              <label>
                Cuenta del cliente
                <select value={chosen} onChange={(event) => setChosen(event.target.value)} aria-describedby={`${id}-cuenta`}>
                  <option value="">Elegir la cuenta…</option>
                  {accounts.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.etiqueta}
                    </option>
                  ))}
                </select>
              </label>
              <p className="admin-cliente-hint" id={`${id}-cuenta`}>
                {entry.cuentaSugerida
                  ? 'Se preseleccionó la cuenta que lleva el correo del pedido: confirmar que es la correcta.'
                  : 'Ninguna cuenta de esta página lleva el correo del pedido.'}{' '}
                {reclamo.serviceInquiryId ? (
                  <Link href={`/admin/clientes?pedido=${reclamo.serviceInquiryId}#nueva-cuenta`}>Abrir la cuenta de este pedido</Link>
                ) : null}
              </p>
            </div>
          ) : null}

          <p className="admin-cliente-hint">
            Mirar el pago en la app de Yape (monto, mensaje con {reclamo.orderCode} y número de operación). Si coincide, el núcleo calcula
            la vigencia{suggestedCover ? `: cubriría hasta alrededor del ${dateOnly(suggestedCover)}` : ''}.
          </p>
          <PaymentForm
            accountId={accountId ?? ''}
            planCode={reclamo.planCode}
            period={period}
            paidUntil={account?.paidUntil ?? null}
            known={known}
            busy={busy === 'verificar'}
            idle={idle}
            onSubmit={verify}
            initial={precargaDePago(reclamo, formatAmount)}
            labels={{ submit: 'Verificar pago y activar plan', busy: 'Verificando…' }}
          />

          {rejecting ? (
            <form className="admin-cliente-form" onSubmit={(event) => void reject(event)} aria-busy={busy === 'rechazar'}>
              <label>
                Motivo del rechazo
                <input
                  type="text"
                  value={reason}
                  maxLength={REASON_MAX}
                  autoComplete="off"
                  placeholder="por qué no se puede confirmar (el cliente lo recibe por correo)"
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <p className="admin-cliente-hint">No se registra ningún pago y el pedido queda libre para avisar de nuevo.</p>
              <button type="submit" disabled={!idle || reason.trim().length < REASON_MIN}>
                {busy === 'rechazar' ? 'Rechazando…' : 'Rechazar y avisar al cliente'}
              </button>{' '}
              <button type="button" disabled={!idle} onClick={() => setRejecting(false)}>
                No rechazar
              </button>
            </form>
          ) : (
            <p>
              <button type="button" disabled={!idle} onClick={() => setRejecting(true)}>
                Rechazar este aviso
              </button>
            </p>
          )}
        </>
      ) : null}

      {problem ? (
        <>
          <p className="admin-inquiry-problem" role="alert">
            {problem.message}
          </p>
          {existing ? (
            <p>
              <Link href={`/admin/clientes#cuenta-${existing}`}>Abrir la cuenta que ya tiene ese número de operación</Link> (si no aparece en esta
              página, buscarla en las otras páginas del listado).
            </p>
          ) : null}
        </>
      ) : null}
    </details>
  );
}

/**
 * La cola de avisos de pago. `abiertos` es el contador del núcleo
 * (`counts.OPEN`): puede ser mayor que lo que cabe en la página.
 */
export function ReclamosCola({
  csrf,
  reclamos,
  cuentas,
  abiertos,
  seleccionado,
}: {
  csrf: string;
  reclamos: readonly ReclamoDeLaCola[];
  cuentas: readonly CuentaElegible[];
  abiertos: number;
  seleccionado: string | null;
}) {
  const [done, setDone] = useState<string | null>(null);
  return (
    <>
      {done ? (
        <p className="admin-note" role="status">
          {done}
        </p>
      ) : null}
      {reclamos.length === 0 ? (
        <p>No hay avisos de pago esperando verificación.</p>
      ) : (
        <>
          {abiertos > reclamos.length ? (
            <p className="admin-note">
              Hay {abiertos} avisos por verificar; esta página muestra los {reclamos.length} más antiguos. Al resolver estos aparecen los demás.
            </p>
          ) : null}
          <ul className="admin-reclamos">
            {reclamos.map((entry) => (
              <li key={entry.reclamo.claimId}>
                <ClaimItem entry={entry} accounts={cuentas} csrf={csrf} open={seleccionado === entry.reclamo.claimId} onDone={setDone} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
