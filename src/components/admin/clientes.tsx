'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { day, instant } from '@/components/admin/format';
import { StateBadge } from '@/components/admin/state-badge';
import {
  buildLedger,
  buildPaymentBody,
  coverageOverrideProblem,
  eventLine,
  operationProblem,
  REASON_MAX,
  REASON_MIN,
  type EventItem,
  type LedgerItem,
  type LedgerLine,
} from '@/lib/cuenta/admin-puro';
import {
  copiarTexto,
  cotejarMonto,
  diaDeLaPaz,
  formatAmount,
  parseAmount,
  precioDeLista,
  referenciaRepetida,
  type Periodo,
} from '@/lib/cobro-puro';
import { PLANS } from '@/lib/plans';

/**
 * Los formularios de «Clientes»: crear una cuenta, registrar un pago, cambiar
 * plan o estado, desbloquear el ingreso, cerrar sesiones y generar un enlace.
 * Todas las escrituras van por `/api/admin/clientes/*` con el token CSRF de la
 * sesión, igual que el estado de un pedido. El historial de pagos y los
 * miembros se leen al abrir la ficha, no con la página: son dos llamadas al
 * núcleo por cuenta y casi nunca se miran todas.
 */

export const PLAN_OPTIONS = [
  { value: 'analista', label: 'Analista' },
  { value: 'profesional', label: 'Profesional' },
  { value: 'institucional', label: 'Institucional' },
] as const;

/**
 * Los estados a los que el operador lleva una cuenta; el servidor valida la
 * misma lista (`OPERATOR_STATUSES`). Prueba y Pendiente no son destino: una
 * cuenta no vuelve a ellos, y «Activa» exige un pago registrado.
 */
export const STATUS_OPTIONS = [
  { value: 'ACTIVE', label: 'Activa' },
  { value: 'SUSPENDED', label: 'Suspendida' },
  { value: 'CANCELLED', label: 'Cancelada' },
] as const;

/** Lo que contestó el tablero: los datos, o el mensaje en español y, si lo trae, el código y los datos del rechazo. */
export type Failure = { ok: false; message: string; code: string | null; details: Record<string, unknown> | null };
export type Outcome = { ok: true; data: Record<string, unknown> | null } | Failure;

const messageOf = (data: Record<string, unknown> | null, status: number): string =>
  (data?.['error'] as { message?: string } | undefined)?.message ??
  (status === 401 ? 'La sesión venció. Volver a ingresar al portal.' : 'No se pudo completar la acción.');

const failureOf = (data: Record<string, unknown> | null, status: number): Failure => {
  const error = data?.['error'] as { code?: unknown; details?: unknown } | undefined;
  const details = error?.details && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : null;
  return {
    ok: false,
    message: messageOf(data, status),
    code: typeof error?.code === 'string' ? error.code : null,
    details,
  };
};

export async function send(url: string, method: 'POST' | 'PATCH', csrf: string, body?: unknown): Promise<Outcome> {
  try {
    const response = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', 'x-obs-csrf': csrf },
      body: JSON.stringify(body ?? {}),
    });
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return response.ok ? { ok: true, data } : failureOf(data, response.status);
  } catch {
    return { ok: false, message: 'Sin conexión con el servidor. Volver a intentar.', code: null, details: null };
  }
}

async function read<T>(url: string): Promise<{ ok: true; items: T[] } | { ok: false; message: string }> {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) return { ok: false, message: messageOf(data, response.status) };
    return { ok: true, items: Array.isArray(data?.['items']) ? (data['items'] as T[]) : [] };
  } catch {
    return { ok: false, message: 'Sin conexión con el servidor.' };
  }
}

/** Una fecha `YYYY-MM-DD` leída al mediodía, para que el huso de La Paz no la corra un día. */
const dateOnly = (value: string): string => day(/^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T12:00:00Z` : value);

interface IssuedLink {
  link: string;
  emailed: boolean;
  mailConfigured: boolean;
  /** Cuándo vence el enlace, tal como lo dijo el núcleo. */
  expiresAt: string | null;
}

/** Copia con `navigator.clipboard` si existe (no en http, como Contabo por IP) y, si no, con un campo temporal. */
function copyFromBrowser(value: string): Promise<boolean> {
  return copiarTexto(value, {
    clipboard: typeof navigator === 'undefined' ? null : navigator.clipboard,
    execCommand: (text) => {
      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.top = '0';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      try {
        return document.execCommand('copy');
      } finally {
        document.body.removeChild(field);
      }
    },
  });
}

function LinkBox({ link, emailed, mailConfigured, expiresAt }: IssuedLink) {
  const id = useId();
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle');
  return (
    <div className="admin-cliente-enlace" role="status">
      <p>
        <strong>Enlace de un solo uso{expiresAt ? `, vence el ${instant(expiresAt)}` : ''}.</strong>{' '}
        {emailed
          ? 'Se mandó por correo al cliente; también queda aquí para copiarlo.'
          : mailConfigured
            ? 'El correo no salió: copiar el enlace y mandarlo a mano.'
            : 'Este despliegue no manda correos: copiar el enlace y mandarlo a mano.'}{' '}
        Un enlace nuevo deja sin efecto los anteriores de esa cuenta.
      </p>
      <label className="sr-only" htmlFor={id}>
        Enlace de un solo uso
      </label>
      <input id={id} type="text" readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
      <button
        type="button"
        onClick={() => {
          void copyFromBrowser(link).then((copied) => setCopy(copied ? 'done' : 'failed'));
        }}
      >
        {copy === 'done' ? 'Copiado' : 'Copiar el enlace'}
      </button>
      <span role="status" className="sr-only">
        {copy === 'done' ? 'Enlace copiado' : ''}
      </span>
      {copy === 'failed' ? <p>No se pudo copiar: seleccionar el texto y copiarlo a mano.</p> : null}
    </div>
  );
}

const issued = (data: Record<string, unknown> | null, key: 'link' | 'activationLink'): IssuedLink => {
  const expires = data?.[key === 'link' ? 'expiresAt' : 'activationExpiresAt'];
  return {
    link: String(data?.[key] ?? ''),
    emailed: data?.['emailed'] === true,
    mailConfigured: data?.['mailConfigured'] === true,
    expiresAt: typeof expires === 'string' ? expires : null,
  };
};

export function NewClientForm({
  csrf,
  prefill,
}: {
  csrf: string;
  prefill: { email: string; fullName: string; organization: string; planCode: string; inquiryId: string } | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<IssuedLink | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setProblem(null);
    setCreated(null);
    const result = await send('/api/admin/clientes', 'POST', csrf, {
      email: String(data.get('email') ?? ''),
      fullName: String(data.get('fullName') ?? ''),
      organization: String(data.get('organization') ?? ''),
      planCode: String(data.get('planCode') ?? ''),
      billingPeriod: String(data.get('billingPeriod') ?? ''),
      trial: data.get('trial') === 'si',
      ...(prefill?.inquiryId ? { serviceInquiryId: prefill.inquiryId } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setCreated(issued(result.data, 'activationLink'));
    form.reset();
    router.refresh();
  };

  const plan = PLAN_OPTIONS.some((option) => option.value === prefill?.planCode) ? prefill?.planCode : 'analista';

  return (
    <>
      <form className="admin-cliente-form" onSubmit={(event) => void submit(event)} aria-busy={busy}>
        <label>
          Correo
          <input name="email" type="email" required maxLength={254} autoComplete="off" defaultValue={prefill?.email ?? ''} />
        </label>
        <label>
          Nombre
          <input name="fullName" type="text" required minLength={2} maxLength={120} autoComplete="off" defaultValue={prefill?.fullName ?? ''} />
        </label>
        <label>
          Organización
          <input name="organization" type="text" maxLength={160} autoComplete="off" defaultValue={prefill?.organization ?? ''} />
        </label>
        <label>
          Plan
          <select name="planCode" defaultValue={plan}>
            {PLAN_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Periodo
          <select name="billingPeriod" defaultValue="MONTHLY">
            <option value="MONTHLY">Mensual</option>
            <option value="ANNUAL">Anual</option>
          </select>
        </label>
        <label className="admin-cliente-check">
          <input name="trial" type="checkbox" value="si" />
          Prueba de 7 días (más 5 de gracia: la cuenta abierta sin pago sirve hasta 12 días)
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Creando la cuenta…' : 'Crear cuenta'}
        </button>
        {problem ? (
          <p className="admin-inquiry-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </form>
      {created ? <LinkBox {...created} /> : null}
    </>
  );
}

/* ------------------------------ Ficha de cuenta ----------------------------- */

type PaymentItem = LedgerItem & { amountBob: string };

interface MemberItem {
  memberId: string;
  email: string;
  fullName: string;
  status: 'ACTIVE' | 'REMOVED';
  createdAt: string;
  activated: boolean;
}

type Listing<T> = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; items: T[] } | { state: 'failed'; message: string };

function useListing<T>(url: string) {
  const [listing, setListing] = useState<Listing<T>>({ state: 'idle' });
  const load = useCallback(async () => {
    setListing({ state: 'loading' });
    const result = await read<T>(url);
    setListing(result.ok ? { state: 'ready', items: result.items } : { state: 'failed', message: result.message });
  }, [url]);
  return [listing, load] as const;
}

function ListingNote<T>({
  listing,
  loading,
  empty,
  retry,
}: {
  listing: Listing<T>;
  loading: string;
  empty: string;
  retry: () => void;
}) {
  if (listing.state === 'idle' || listing.state === 'loading') return <p role="status">{loading}</p>;
  if (listing.state === 'failed') {
    return (
      <div className="admin-inquiry-form">
        <p className="admin-inquiry-problem" role="alert">
          {listing.message}
        </p>
        <button type="button" onClick={retry}>
          Volver a intentar
        </button>
      </div>
    );
  }
  return listing.items.length === 0 ? <p>{empty}</p> : null;
}

/** Lo que el formulario necesita saber de lo que contestó el tablero a un pago. */
type PaymentOutcome = Outcome | null;

/**
 * El formulario de un pago: el monto de lista del plan y el periodo ya puestos
 * y la referencia obligatoria, que es el NÚMERO DE OPERACIÓN DE YAPE (el del
 * comprobante), no el código de pedido: el código se repite en cada renovación,
 * el número de operación es único por pago.
 *
 * La vigencia NO se pide: la calcula el núcleo (un mes o un año desde el mayor
 * entre hoy y la vigencia actual). Solo si hay que corregirla a mano se abre
 * «Cubre hasta», con su motivo; mandarla siempre marcaría cada pago como
 * corregido y haría fallar la renovación anual anticipada.
 *
 * Lo que el operador puede equivocar en dinero se le avisa antes de enviar: un
 * monto que no es el de lista y un número de operación que ya figura en un pago
 * de la cuenta. El segundo es solo un aviso —quien decide si una referencia es
 * única es el núcleo, con un índice sobre todo el libro—; el primero se
 * confirma, y esa confirmación viaja como `confirmAmountMismatch`. Si el núcleo
 * ve una diferencia que el formulario no vio (el precio de lista es suyo), la
 * muestra con su precio y pide la misma confirmación.
 */
export function PaymentForm({
  accountId,
  planCode,
  period,
  paidUntil,
  known,
  busy,
  idle,
  onSubmit,
  initial,
  labels,
}: {
  accountId: string;
  planCode: string;
  period: Periodo;
  /** Hasta cuándo está vigente hoy; solo se muestra, el núcleo hace la cuenta. */
  paidUntil: string | null;
  /** Los pagos ya registrados; `null` mientras se cargan. */
  known: readonly PaymentItem[] | null;
  busy: boolean;
  idle: boolean;
  onSubmit: (body: Record<string, unknown>, reset: () => void) => Promise<PaymentOutcome> | PaymentOutcome;
  /** Para abrirlo ya lleno, como una cola de pagos por verificar: monto y número de operación. */
  initial?: { amount?: string; reference?: string };
  /** Los textos del botón cuando el formulario sirve para otra acción (verificar un reclamo). */
  labels?: { submit?: string; busy?: string };
}) {
  const formId = useId();
  const list = precioDeLista(PLANS, planCode, period);
  const expected = list?.monto != null ? formatAmount(list.monto) : '';
  const [amount, setAmount] = useState(initial?.amount ?? expected);
  const [reference, setReference] = useState(initial?.reference ?? '');
  const [covers, setCovers] = useState('');
  const [reason, setReason] = useState('');
  const [confirmDifference, setConfirmDifference] = useState(false);
  const [coreList, setCoreList] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Al cambiar el plan o el periodo, el monto vuelve a ser el de lista.
  useEffect(() => {
    setAmount(initial?.amount ?? expected);
  }, [expected, initial?.amount]);

  const parsed = parseAmount(amount);
  const comparison = parsed.ok ? cotejarMonto(parsed.value, list) : null;
  const differs = comparison === 'distinto' || coreList !== null;
  const listForText = coreList ?? list?.monto ?? null;
  // Anular un pago libera su número de operación: solo cuentan los pagos que siguen en pie.
  const standing = known === null ? null : buildLedger(known).lines.filter((line) => line.kind === 'PAYMENT' && !line.voided).map((line) => line.item);
  const repeated = standing !== null && referenciaRepetida(reference, standing);
  const planName = PLANS.find((plan) => plan.code === planCode)?.nombre ?? planCode;
  const periodWord = period === 'ANNUAL' ? 'anual' : 'mensual';

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProblem(null);
    if (!parsed.ok) return setProblem(parsed.reason);
    const missing = operationProblem(reference);
    if (missing) return setProblem(missing);
    const override = coverageOverrideProblem(covers, reason, diaDeLaPaz(Date.now()));
    if (override) return setProblem(override);
    if (differs && !confirmDifference) {
      return setProblem('El monto no es el de lista: confirmar la diferencia o corregir el monto.');
    }
    const outcome = await onSubmit(
      buildPaymentBody({
        amountBob: parsed.value,
        reference,
        coversUntil: covers,
        reason,
        confirmAmountMismatch: differs && confirmDifference,
      }),
      () => {
        setReference('');
        setCovers('');
        setReason('');
        setConfirmDifference(false);
        setCoreList(null);
      },
    );
    // El núcleo vio una diferencia con su precio de lista que el formulario no vio: se muestra y se pide confirmar.
    if (outcome && !outcome.ok && outcome.code === 'PAYMENT_AMOUNT_MISMATCH') {
      const listed = Number(outcome.details?.['listPriceBob']);
      setCoreList(Number.isFinite(listed) ? listed : (list?.monto ?? 0));
      setConfirmDifference(false);
    }
  };

  return (
    <form className="admin-cliente-form" onSubmit={(event) => void submit(event)} aria-busy={busy} noValidate>
      <label>
        Monto (Bs)
        <input
          name="amountBob"
          type="text"
          inputMode="decimal"
          required
          placeholder="1.250,00"
          autoComplete="off"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
            setConfirmDifference(false);
            setCoreList(null);
          }}
          aria-describedby={`${formId}-lista`}
        />
      </label>
      <label>
        N.º de operación de Yape
        <input
          name="reference"
          type="text"
          required
          minLength={6}
          maxLength={200}
          autoComplete="off"
          placeholder="el número del comprobante"
          value={reference}
          onChange={(event) => setReference(event.target.value)}
          aria-describedby={`${formId}-operacion`}
        />
      </label>
      <p className="admin-cliente-hint" id={`${formId}-lista`}>
        {list?.monto != null
          ? `Precio de lista: Bs ${formatAmount(list.monto)}${list.desde ? ' o más' : ''} (${planName}, ${periodWord}). `
          : `${planName} ${periodWord}: precio a convenir, no hay monto de lista con qué compararlo. `}
        {paidUntil ? `Hoy la cuenta está vigente hasta el ${day(paidUntil)}. ` : 'Hoy la cuenta no tiene vigencia. '}
        El núcleo calcula lo que cubre el pago: un {period === 'ANNUAL' ? 'año' : 'mes'} desde el mayor entre hoy y esa fecha.
      </p>
      <p className="admin-cliente-hint" id={`${formId}-operacion`}>
        El número de operación identifica el pago y no puede registrarse dos veces. Se copia del comprobante de Yape del
        cliente o de la app de Yape del negocio; el código de pedido no sirve aquí.
      </p>
      {repeated ? (
        <p className="admin-cliente-alerta" role="status">
          Ese número ya figura en un pago de esta cuenta: el núcleo lo va a rechazar como repetido.
        </p>
      ) : null}
      <details>
        <summary>Corregir la vigencia (solo si hace falta)</summary>
        <label>
          Cubre hasta
          <input name="coversUntil" type="date" value={covers} onChange={(event) => setCovers(event.target.value)} />
        </label>
        <label>
          Motivo
          <input
            name="reason"
            type="text"
            maxLength={REASON_MAX}
            autoComplete="off"
            placeholder="por qué la fecha no es la que calcula el núcleo"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <p className="admin-cliente-hint">
          Dejar la fecha vacía es lo normal. Escrita, reemplaza al cálculo del núcleo (no puede pasar de 13 meses) y el
          motivo queda en el historial.
        </p>
      </details>
      {differs && parsed.ok ? (
        <label className="admin-cliente-alerta admin-cliente-check" role="alert">
          <input type="checkbox" checked={confirmDifference} onChange={(event) => setConfirmDifference(event.target.checked)} />
          El monto (Bs {formatAmount(parsed.value)}) no es el de lista
          {listForText !== null ? ` (Bs ${formatAmount(listForText)}${list?.desde && coreList === null ? ' o más' : ''})` : ''}.
          Confirmo que es correcto.
        </label>
      ) : null}
      {problem ? (
        <p className="admin-inquiry-problem" role="alert">
          {problem}
        </p>
      ) : null}
      <button type="submit" disabled={!idle || known === null}>
        {busy ? (labels?.busy ?? 'Registrando…') : known === null ? 'Comprobando pagos anteriores…' : (labels?.submit ?? 'Registrar pago')}
      </button>
    </form>
  );
}

/** Un pago del libro: el pago, su reverso o un pago anulado, con el botón de anular en el último vigente. */
function LedgerRow({
  line,
  voiding,
  voidReason,
  busy,
  idle,
  onAsk,
  onReason,
  onCancel,
  onConfirm,
}: {
  line: LedgerLine;
  voiding: boolean;
  voidReason: string;
  busy: boolean;
  idle: boolean;
  onAsk: () => void;
  onReason: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { item } = line;
  const reasonId = useId();
  return (
    <li>
      {line.kind === 'REVERSAL' ? (
        <>
          <StateBadge tone="warn" label="Reverso" /> anula {line.amountLabel}
          {item.reason ? <> · Motivo: {item.reason}</> : null}
        </>
      ) : (
        <>
          {line.voided ? <s>{line.amountLabel}</s> : <strong>{line.amountLabel}</strong>}
          {line.voided ? (
            <>
              {' '}
              <StateBadge tone="unknown" label="Anulado" />
            </>
          ) : null}
          , cubre hasta el {dateOnly(item.coversUntil)}
          {item.reference ? <> · N.º {item.reference}</> : null}
          {item.reason ? <> · {item.reason}</> : null}
        </>
      )}
      <br />
      <small>
        Registrado el {instant(item.recordedAt)} por {item.recordedBy}
      </small>
      {line.canVoid && !voiding ? (
        <>
          {' '}
          <button type="button" disabled={!idle} onClick={onAsk}>
            Anular pago
          </button>
        </>
      ) : null}
      {line.canVoid && voiding ? (
        <div className="admin-cliente-form" role="group" aria-label="Anular este pago">
          <label htmlFor={reasonId}>Motivo de la anulación</label>
          <input
            id={reasonId}
            type="text"
            maxLength={REASON_MAX}
            autoComplete="off"
            placeholder="por qué se anula (queda en el historial)"
            value={voidReason}
            onChange={(event) => onReason(event.target.value)}
          />
          <p className="admin-cliente-hint">
            El pago no se borra: se agrega un reverso y la vigencia se recalcula con lo que queda. Su número de operación
            queda libre para registrarlo de nuevo si el pago era bueno.
          </p>
          <button type="button" disabled={!idle || voidReason.trim().length < REASON_MIN} onClick={onConfirm}>
            {busy ? 'Anulando…' : 'Confirmar la anulación'}
          </button>{' '}
          <button type="button" disabled={!idle} onClick={onCancel}>
            No anular
          </button>
        </div>
      ) : null}
    </li>
  );
}

export function ClientActions({
  csrf,
  id,
  fullName,
  planCode,
  billingPeriod,
  paidUntil,
  status,
  lockedUntilText,
  maxMembers,
}: {
  csrf: string;
  id: string;
  /** Para nombrar la ficha ante un lector de pantalla. */
  fullName: string;
  planCode: string;
  /** `MONTHLY` o `ANNUAL`: con el plan fija el monto de lista del pago. */
  billingPeriod: string;
  /** Hasta cuándo está vigente hoy. */
  paidUntil: string | null;
  /** El estado guardado, no el efectivo: es el que el operador cambia. */
  status: string;
  /** Hasta cuándo está bloqueado el ingreso, ya escrito; `null` si no lo está. */
  lockedUntilText: string | null;
  /** Cuántos miembros admite el plan además del titular. */
  maxMembers: number;
}) {
  const router = useRouter();
  const formId = useId();
  const root = useRef<HTMLDetailsElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [link, setLink] = useState<IssuedLink | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [payments, loadPayments] = useListing<PaymentItem>(`/api/admin/clientes/${id}/pagos`);
  const [members, loadMembers] = useListing<MemberItem>(`/api/admin/clientes/${id}/miembros`);
  const [events, loadEvents] = useListing<EventItem>(`/api/admin/clientes/${id}/eventos`);

  // Un enlace a `#cuenta-<id>` (el de «esa operación ya está en otra cuenta») abre la ficha.
  useEffect(() => {
    const open = () => {
      if (window.location.hash === `#cuenta-${id}` && root.current) {
        root.current.open = true;
        root.current.scrollIntoView({ block: 'center' });
      }
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [id]);

  const run = async (
    what: string,
    url: string,
    method: 'POST' | 'PATCH',
    body: unknown,
    after?: (data: Record<string, unknown> | null) => void,
  ): Promise<Outcome> => {
    setBusy(what);
    setProblem(null);
    setDone(null);
    setLink(null);
    const result = await send(url, method, csrf, body);
    setBusy(null);
    if (!result.ok) {
      setProblem(result);
      return result;
    }
    after?.(result.data);
    router.refresh();
    return result;
  };

  const untilText = (answer: Record<string, unknown> | null): string => {
    const until = (answer?.['account'] as { paidUntil?: string | null } | undefined)?.paidUntil;
    return until ? `La cuenta queda vigente hasta el ${day(until)}.` : 'La cuenta queda sin vigencia.';
  };

  const pay = (body: Record<string, unknown>, reset: () => void) =>
    run('pago', `/api/admin/clientes/${id}/pagos`, 'POST', body, (answer) => {
      reset();
      const notice = answer?.['notice'] as { code?: string; status?: string } | null | undefined;
      const warning =
        notice?.code === 'ACCOUNT_NOT_REACTIVATED'
          ? ' Ojo: la cuenta no se reactivó sola (está suspendida o cancelada); reactivarla en «Plan y estado» si corresponde.'
          : '';
      setDone(`Pago registrado. ${untilText(answer)}${warning}`);
      void loadPayments();
      void loadEvents();
    });

  const voidPay = (paymentId: string) =>
    void run('anular', `/api/admin/clientes/${id}/pagos/${paymentId}/anular`, 'POST', { reason: voidReason }, (answer) => {
      setVoiding(null);
      setVoidReason('');
      setDone(`Pago anulado. ${untilText(answer)}`);
      void loadPayments();
      void loadEvents();
    });

  const change = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body: Record<string, string> = {};
    const nextPlan = String(data.get('planCode') ?? '');
    const nextStatus = String(data.get('status') ?? '');
    const why = String(data.get('reason') ?? '').trim();
    if (nextPlan && nextPlan !== planCode) body['planCode'] = nextPlan;
    if (nextStatus && nextStatus !== status) body['status'] = nextStatus;
    if (Object.keys(body).length === 0) {
      setDone(null);
      setProblem({ ok: false, message: 'No hay cambios que guardar.', code: null, details: null });
      return;
    }
    if (why) body['reason'] = why;
    if (body['status'] === 'CANCELLED' && !window.confirm(`¿Cancelar la cuenta de ${fullName}? Pierde el acceso al plan.`)) {
      return;
    }
    void run('cambio', `/api/admin/clientes/${id}`, 'PATCH', body, () => {
      setDone('Cuenta actualizada.');
      void loadEvents();
    });
  };

  const unlock = () =>
    void run('desbloqueo', `/api/admin/clientes/${id}`, 'PATCH', { unlock: true }, () =>
      setDone('Ingreso desbloqueado.'),
    );

  const revoke = () => {
    if (!window.confirm(`¿Cerrar todas las sesiones de ${fullName} y de sus miembros? Deberán volver a ingresar.`)) return;
    void run('sesiones', `/api/admin/clientes/${id}/sesiones`, 'POST', {}, () =>
      setDone('Sesiones cerradas: la cuenta y sus miembros deben volver a ingresar.'),
    );
  };

  const issue = (purpose: 'ACTIVATE' | 'RESET') =>
    void run(purpose, `/api/admin/clientes/${id}/enlace`, 'POST', { purpose }, (data) => setLink(issued(data, 'link')));

  const field = (name: string): string => `${formId}-${name}`;
  const idle = busy === null;
  const ledger = payments.state === 'ready' ? buildLedger(payments.items) : null;
  const existingAccount =
    problem?.code === 'PAYMENT_REFERENCE_DUPLICATE' ? String(problem.details?.['existingSubscriberAccountId'] ?? '') : '';

  return (
    <details
      ref={root}
      id={`cuenta-${id}`}
      className="admin-cliente-acciones"
      onToggle={(event) => {
        if (!event.currentTarget.open) return;
        if (payments.state === 'idle') void loadPayments();
        if (members.state === 'idle') void loadMembers();
      }}
    >
      <summary aria-label={`Gestionar la cuenta de ${fullName}`}>Gestionar</summary>

      <section aria-labelledby={field('acceso')}>
        <h3 id={field('acceso')}>Acceso</h3>
        {lockedUntilText ? <p>El ingreso está bloqueado hasta {lockedUntilText} por intentos fallidos.</p> : null}
        <div className="admin-inquiry-form">
          {lockedUntilText ? (
            <button type="button" disabled={!idle} onClick={unlock}>
              {busy === 'desbloqueo' ? 'Desbloqueando…' : 'Desbloquear'}
            </button>
          ) : null}
          <button type="button" disabled={!idle} onClick={revoke}>
            {busy === 'sesiones' ? 'Cerrando sesiones…' : 'Cerrar sesiones'}
          </button>
          <button type="button" disabled={!idle} onClick={() => issue('RESET')}>
            {busy === 'RESET' ? 'Generando…' : 'Generar enlace de contraseña'}
          </button>
          <button type="button" disabled={!idle} onClick={() => issue('ACTIVATE')}>
            {busy === 'ACTIVATE' ? 'Generando…' : 'Reenviar activación'}
          </button>
        </div>
        {link ? <LinkBox {...link} /> : null}
      </section>

      <section aria-labelledby={field('pago')}>
        <h3 id={field('pago')}>Registrar pago</h3>
        <PaymentForm
          accountId={id}
          planCode={planCode}
          period={billingPeriod === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY'}
          paidUntil={paidUntil}
          known={payments.state === 'ready' ? payments.items : payments.state === 'failed' ? [] : null}
          busy={busy === 'pago'}
          idle={idle}
          onSubmit={pay}
        />
      </section>

      <section aria-labelledby={field('plan')}>
        <h3 id={field('plan')}>Plan y estado</h3>
        <form className="admin-cliente-form" onSubmit={change} aria-busy={busy === 'cambio'}>
          <label>
            Plan
            <select name="planCode" defaultValue={planCode}>
              {PLAN_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Estado
            <select name="status" defaultValue={STATUS_OPTIONS.some((option) => option.value === status) ? status : ''}>
              <option value="">Sin cambiar</option>
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Motivo (opcional)
            <input name="reason" type="text" maxLength={REASON_MAX} autoComplete="off" />
          </label>
          <p className="admin-cliente-hint">
            «Activa» exige un pago registrado: para dar acceso a una cuenta pendiente se registra su pago, que la activa. Una
            cuenta no vuelve a Prueba ni a Pendiente.
          </p>
          <button type="submit" disabled={!idle}>
            {busy === 'cambio' ? 'Guardando…' : 'Guardar plan y estado'}
          </button>
        </form>
      </section>

      {done ? <p role="status">{done}</p> : null}
      {problem ? (
        <>
          <p className="admin-inquiry-problem" role="alert">
            {problem.message}
          </p>
          {existingAccount === id ? (
            <p>Ese pago es de esta cuenta: está en «Pagos registrados», más abajo.</p>
          ) : existingAccount ? (
            <p>
              <a href={`#cuenta-${existingAccount}`}>Abrir la cuenta que ya tiene ese pago</a> (si no aparece en esta página,
              buscarla en las otras páginas del listado).
            </p>
          ) : null}
        </>
      ) : null}

      <section aria-labelledby={field('pagos')}>
        <h3 id={field('pagos')}>Pagos registrados</h3>
        <ListingNote
          listing={payments}
          loading="Cargando los pagos…"
          empty="Sin pagos registrados."
          retry={() => void loadPayments()}
        />
        {ledger && ledger.lines.length > 0 ? (
          <>
            <ul>
              {ledger.lines.map((line) => (
                <LedgerRow
                  key={line.item.subscriberPaymentId}
                  line={line}
                  voiding={voiding === line.item.subscriberPaymentId}
                  voidReason={voidReason}
                  busy={busy === 'anular'}
                  idle={idle}
                  onAsk={() => {
                    setVoiding(line.item.subscriberPaymentId);
                    setVoidReason('');
                  }}
                  onReason={setVoidReason}
                  onCancel={() => setVoiding(null)}
                  onConfirm={() => voidPay(line.item.subscriberPaymentId)}
                />
              ))}
            </ul>
            <p>
              Neto cobrado: <strong>{ledger.netLabel}</strong>
              {ledger.hasReversals ? ' (pagos menos reversos)' : ''}
            </p>
          </>
        ) : null}
      </section>

      <section aria-labelledby={field('historial')}>
        <h3 id={field('historial')}>Historial de la cuenta</h3>
        {events.state === 'idle' ? (
          <button type="button" onClick={() => void loadEvents()}>
            Ver el historial
          </button>
        ) : (
          <>
            <ListingNote
              listing={events}
              loading="Cargando el historial…"
              empty="Sin cambios registrados."
              retry={() => void loadEvents()}
            />
            {events.state === 'ready' && events.items.length > 0 ? (
              <ul>
                {events.items.map((event) => (
                  <li key={event.subscriberAccountEventId}>
                    {eventLine(event)}
                    {event.reason ? <> · {event.reason}</> : null}
                    <br />
                    <small>
                      {instant(event.occurredAt)} · {event.actor}
                    </small>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </section>

      <section aria-labelledby={field('miembros')}>
        <h3 id={field('miembros')}>
          Miembros{' '}
          <small>
            {maxMembers > 0
              ? `(el plan admite ${maxMembers} además del titular)`
              : '(el plan es de un solo usuario)'}
          </small>
        </h3>
        <ListingNote
          listing={members}
          loading="Cargando los miembros…"
          empty="La cuenta no tiene miembros."
          retry={() => void loadMembers()}
        />
        {members.state === 'ready' && members.items.length > 0 ? (
          <ul>
            {members.items.map((member) => (
              <li key={member.memberId}>
                <strong>{member.fullName}</strong> · <a href={`mailto:${member.email}`}>{member.email}</a>
                <br />
                <small>
                  {member.status === 'ACTIVE' ? 'Activo' : 'Retirado'} ·{' '}
                  {member.activated ? 'contraseña fijada' : 'sin activar'} · alta el {day(member.createdAt)}
                </small>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </details>
  );
}
