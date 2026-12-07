import Link from 'next/link';
import { count, day, instant } from '@/components/admin/format';
import { DataTable } from '@/components/admin/data-table';
import { ClientActions, NewClientForm } from '@/components/admin/clientes';
import { ReclamosCola, type ReclamoDeLaCola } from '@/components/admin/reclamos';
import { CobroAviso } from '@/components/admin/cobro-aviso';
import { PageHeader } from '@/components/admin/page-header';
import { EmptyNote, ProblemNote } from '@/components/admin/panel';
import { SegmentedLinks } from '@/components/admin/segmented';
import { StatStrip } from '@/components/admin/stat';
import { StateBadge } from '@/components/admin/state-badge';
import type { InquiryReport } from '@/lib/admin/contracts';
import { callCore } from '@/lib/admin/core-client';
import { currentSession } from '@/lib/admin/session';
import { ADMIN_STATUS_WORDS, isLocked, listAccounts, statusTone, type AdminAccount } from '@/lib/cuenta/admin';
import { USAGE_KINDS, USAGE_WORDS, isUuid, type UsageRow } from '@/lib/cuenta/puro';
import { leerReclamo, listarReclamos, pedidosPorId } from '@/lib/cuenta/reclamo-admin';
import { ordenarCola, periodoDelEnlace } from '@/lib/cuenta/reclamo-puro';
import { readAccount } from '@/lib/cuenta/servidor';
import { orderCode } from '@/lib/cobro-puro';
import { PLANS } from '@/lib/plans';

export const dynamic = 'force-dynamic';

/**
 * Los filtros son los estados guardados, que son los que el núcleo sabe
 * filtrar. «En gracia» y «Vencida» se calculan con la vigencia al leer, así
 * que no se filtran: se cuentan en la banda de cifras y se ven en la tabla.
 */
const FILTERS = [
  { value: '', label: 'Todas' },
  { value: 'PENDING', label: 'Pendientes' },
  { value: 'TRIAL', label: 'En prueba' },
  { value: 'ACTIVE', label: 'Activas' },
  { value: 'SUSPENDED', label: 'Suspendidas' },
  { value: 'CANCELLED', label: 'Canceladas' },
] as const;

const planOf = (code: string) => PLANS.find((plan) => plan.code === code);

/**
 * El pedido del que sale una cuenta nueva. Se busca en la bandeja de pedidos
 * (las primeras páginas alcanzan: un pedido se convierte en cuenta poco después
 * de llegar), para no llevar el correo del cliente en la dirección.
 */
async function findInquiry(session: NonNullable<Awaited<ReturnType<typeof currentSession>>>, id: string) {
  let cursor: string | null = null;
  for (let page = 0; page < 4; page += 1) {
    const search = new URLSearchParams({ pageSize: '50' });
    if (cursor) search.set('cursor', cursor);
    const result = await callCore<InquiryReport>('/api/v1/admin/inquiries', session, { search, timeoutMs: 6_000 });
    if (!result.ok) return null;
    const found = result.body.data.items.find((item) => item.serviceInquiryId === id);
    if (found) return found;
    cursor = result.body.data.nextCursor;
    if (!cursor) return null;
  }
  return null;
}

/** Cuántos pedidos esperan respuesta; `null` si el núcleo no contestó (el aviso simplemente no sale). */
async function newInquiries(session: NonNullable<Awaited<ReturnType<typeof currentSession>>>): Promise<number | null> {
  const search = new URLSearchParams({ pageSize: '1', status: 'NEW' });
  const result = await callCore<InquiryReport>('/api/v1/admin/inquiries', session, { search, timeoutMs: 6_000 });
  if (!result.ok) return null;
  return result.body.data.summary.find((entry) => entry.status === 'NEW')?.count ?? 0;
}

/** El consumo del mes de cada cuenta: del listado si lo trae, si no, de la ficha de cada una. */
async function usageOf(items: readonly AdminAccount[]): Promise<Map<string, UsageRow[]>> {
  const map = new Map<string, UsageRow[]>();
  await Promise.all(
    items.map(async (item) => {
      if (item.usage) {
        map.set(item.subscriberAccountId, item.usage);
        return;
      }
      const detail = await readAccount(item.subscriberAccountId);
      if (detail.ok) map.set(item.subscriberAccountId, detail.body.data.usage);
    }),
  );
  return map;
}

/** El consumo de la API frente al cupo del mes; los demás contadores, solo cuánto se usó. */
function usageText(rows: readonly UsageRow[] | undefined, planCode: string): string {
  if (!rows) return 'sin medición';
  const quota = planOf(planCode)?.apiPorMes ?? 0;
  return USAGE_KINDS.map((kind) => {
    const used = rows.filter((entry) => entry.usageKind === kind).reduce((sum, entry) => sum + (Number(entry.used) || 0), 0);
    if (kind === 'API' && quota > 0) {
      return `${USAGE_WORDS[kind]}: ${count(used)} de ${count(quota)} (${Math.floor((used / quota) * 100)} %)`;
    }
    return `${USAGE_WORDS[kind]}: ${count(used)}`;
  }).join(' · ');
}

/**
 * Las cuentas de cliente: quién tiene un plan, hasta cuándo y cuánto lo usa.
 * Aquí se abre una cuenta (o se convierte un pedido en cuenta), se registran
 * los pagos, se desbloquea el ingreso, se cierran sesiones y se genera el
 * enlace para fijar o recuperar la contraseña.
 */
export default async function ClientsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await currentSession();
  if (!session) return null;
  const parameters = await searchParams;
  const pick = (name: string): string => (typeof parameters[name] === 'string' ? (parameters[name] as string) : '');
  const asked = pick('status');
  const status = FILTERS.some((filter) => filter.value === asked) ? asked : '';
  const search = new URLSearchParams({ pageSize: '50' });
  if (status) search.set('status', status);
  const cursor = pick('cursor');
  if (cursor) search.set('cursor', cursor);

  const inquiryId = pick('pedido');
  const claimId = pick('reclamo');
  const [result, inquiry, waiting, claims, selectedClaim] = await Promise.all([
    listAccounts(session, search),
    isUuid(inquiryId) ? findInquiry(session, inquiryId) : Promise.resolve(null),
    newInquiries(session),
    listarReclamos(session, new URLSearchParams({ status: 'OPEN', pageSize: '50' })),
    isUuid(claimId) ? leerReclamo(session, claimId) : Promise.resolve(null),
  ]);
  const usage = result.ok ? await usageOf(result.body.data.items) : new Map<string, UsageRow[]>();
  const now = Date.now();

  const href = (value: string, next?: string): string => {
    const query = new URLSearchParams();
    if (value) query.set('status', value);
    if (next) query.set('cursor', next);
    const text = query.toString();
    return `/admin/clientes${text ? `?${text}` : ''}`;
  };

  const items = result.ok ? result.body.data.items : [];

  // La cola «Pagos por verificar»: los abiertos, del más antiguo al más nuevo, y el que abre el enlace del correo.
  const queue = claims.ok ? ordenarCola(claims.body.data.items) : [];
  const pickedClaim = selectedClaim?.ok ? selectedClaim.body.data.claim : null;
  if (pickedClaim && !queue.some((claim) => claim.claimId === pickedClaim.claimId)) queue.unshift(pickedClaim);
  const orphans = new Set(
    queue.flatMap((claim) => (!claim.account && claim.serviceInquiryId ? [claim.serviceInquiryId] : [])),
  );
  const inquiries = await pedidosPorId(session, orphans);
  const queueEntries: ReclamoDeLaCola[] = queue.map((claim) => {
    const order = claim.serviceInquiryId ? inquiries.get(claim.serviceInquiryId) : undefined;
    const suggested = order ? items.find((item) => item.email.trim().toLowerCase() === order.email.trim().toLowerCase()) : undefined;
    return {
      reclamo: claim,
      cuentaSugerida: suggested?.subscriberAccountId ?? null,
      pedido: order ? { nombre: order.fullName, correo: order.email, organizacion: order.organization } : null,
    };
  });
  const openClaims = claims.ok ? claims.body.data.counts.OPEN : 0;
  const accountChoices = items.map((item) => ({
    id: item.subscriberAccountId,
    etiqueta: `${item.fullName} · ${item.email} · ${planOf(item.planCode)?.nombre ?? item.planCode}`,
  }));
  const scope = result.ok && result.body.data.nextCursor ? 'en esta página' : 'en el listado';
  const entitled = items.filter((item) => item.entitled).length;
  const lapsing = items.filter((item) => item.effectiveStatus === 'GRACE' || item.effectiveStatus === 'EXPIRED').length;
  const locked = items.filter((item) => isLocked(item, now)).length;

  return (
    <>
      <PageHeader
        title="Clientes"
        lead="Las cuentas con plan: estado, vigencia y consumo del mes. Aquí se abren, se cobran, se desbloquean y se recupera la contraseña."
        {...(result.ok && result.body.meta
          ? { observedAt: result.body.meta.observedAt, requestId: result.body.meta.requestId }
          : {})}
        actions={
          <SegmentedLinks
            label="Estado"
            options={FILTERS.map((filter) => ({
              href: href(filter.value),
              label: filter.label,
              current: filter.value === status,
            }))}
          />
        }
      />

      <CobroAviso nuevos={waiting} />

      <section className="admin-panel" id="pagos-por-verificar" aria-labelledby="pagos-por-verificar-titulo">
        <h2 id="pagos-por-verificar-titulo">
          Pagos por verificar{' '}
          {claims.ok ? <StateBadge tone={openClaims > 0 ? 'warn' : 'ok'} label={`${count(openClaims)} en espera`} /> : null}
        </h2>
        <p className="admin-note">
          Avisos «Ya pagué» de los clientes, del más antiguo al más nuevo. Un aviso no es un pago: mirar el pago en la app de Yape y,
          si coincide, verificarlo; solo entonces se registra el pago y se activa el plan.
        </p>
        {claims.ok ? (
          <ReclamosCola
            csrf={session.csrf}
            reclamos={queueEntries}
            cuentas={accountChoices}
            abiertos={openClaims}
            seleccionado={pickedClaim?.claimId ?? null}
          />
        ) : claims.status === 404 ? (
          <p className="admin-note">
            El núcleo de este entorno todavía no tiene los avisos de pago (migración 0111): se verán aquí cuando se despliegue.
          </p>
        ) : (
          <ProblemNote problem={claims} />
        )}
      </section>

      <section className="admin-panel" aria-labelledby="nueva-cuenta">
        <h2 id="nueva-cuenta">Cuenta nueva</h2>
        {inquiryId && !inquiry ? (
          <p className="admin-note">No se encontró el pedido; completar los datos a mano.</p>
        ) : null}
        {inquiry ? (
          <p className="admin-note">
            Desde el pedido de {inquiry.fullName}, recibido el {day(inquiry.createdAt)}. Código de pedido:{' '}
            <strong>{orderCode(inquiry.serviceInquiryId)}</strong>: lo cita al avisar su pago. La referencia del pago
            es el número de operación del comprobante de Yape.
          </p>
        ) : null}
        <NewClientForm
          key={`${inquiryId}|${pick('periodo')}`}
          csrf={session.csrf}
          prefill={
            inquiry
              ? {
                  email: inquiry.email,
                  fullName: inquiry.fullName,
                  organization: inquiry.organization ?? '',
                  planCode: inquiry.planCode,
                  billingPeriod: periodoDelEnlace(pick('periodo')),
                  inquiryId: inquiry.serviceInquiryId,
                }
              : null
          }
        />
      </section>

      {!result.ok ? (
        <section className="admin-panel">
          <ProblemNote problem={result} />
        </section>
      ) : (
        <>
          {items.length > 0 ? (
            <StatStrip
              label="Cifras de las cuentas"
              stats={[
                { label: 'Cuentas', value: count(items.length), detail: scope },
                {
                  label: 'Con acceso al plan',
                  value: count(entitled),
                  detail: 'en prueba, activas o en gracia',
                  state: { tone: entitled > 0 ? 'ok' : 'unknown', label: entitled > 0 ? 'Con clientes' : 'Ninguna' },
                },
                {
                  label: 'En gracia o vencidas',
                  value: count(lapsing),
                  detail: 'pago pendiente de registrar',
                  state: { tone: lapsing > 0 ? 'warn' : 'ok', label: lapsing > 0 ? 'Por cobrar' : 'Al día' },
                },
                {
                  label: 'Ingreso bloqueado',
                  value: count(locked),
                  detail: 'por intentos fallidos, ahora',
                  state: { tone: locked > 0 ? 'warn' : 'ok', label: locked > 0 ? 'Revisar' : 'Ninguna' },
                },
              ]}
            />
          ) : null}
          <section className="admin-panel">
            {items.length === 0 ? (
              <EmptyNote
                title="Sin cuentas"
                detail={status ? 'No hay cuentas en este estado.' : 'Todavía no se abrió ninguna cuenta de cliente.'}
              />
            ) : (
              <DataTable<AdminAccount>
                caption="Cuentas de cliente"
                rows={items}
                rowKey={(row) => row.subscriberAccountId}
                columns={[
                  {
                    header: 'Cliente',
                    wrap: true,
                    cell: (row) => (
                      <>
                        <strong>{row.fullName}</strong>
                        {row.organization ? <> · {row.organization}</> : null}
                        <br />
                        <a href={`mailto:${row.email}`}>{row.email}</a>
                      </>
                    ),
                  },
                  {
                    header: 'Plan',
                    cell: (row) =>
                      `${planOf(row.planCode)?.nombre ?? row.planCode} · ${row.billingPeriod === 'ANNUAL' ? 'anual' : 'mensual'}`,
                  },
                  {
                    header: 'Estado',
                    wrap: true,
                    cell: (row) => (
                      <>
                        <StateBadge
                          tone={statusTone(row.effectiveStatus)}
                          label={ADMIN_STATUS_WORDS[row.effectiveStatus] ?? row.effectiveStatus}
                        />
                        {isLocked(row, now) ? (
                          <>
                            <br />
                            <small>Ingreso bloqueado hasta {instant(row.lockedUntil)}</small>
                          </>
                        ) : null}
                      </>
                    ),
                  },
                  { header: 'Vigente hasta', cell: (row) => day(row.paidUntil) },
                  {
                    header: 'Consumo del mes',
                    wrap: true,
                    cell: (row) => usageText(usage.get(row.subscriberAccountId), row.planCode),
                  },
                  {
                    header: 'Acciones',
                    wrap: true,
                    cell: (row) => (
                      <ClientActions
                        csrf={session.csrf}
                        id={row.subscriberAccountId}
                        fullName={row.fullName}
                        planCode={row.planCode}
                        billingPeriod={row.billingPeriod}
                        paidUntil={row.paidUntil}
                        status={row.status}
                        lockedUntilText={isLocked(row, now) ? instant(row.lockedUntil) : null}
                        maxMembers={Math.max(0, (planOf(row.planCode)?.usuarios ?? 1) - 1)}
                      />
                    ),
                  },
                ]}
              />
            )}
            {result.body.data.nextCursor ? (
              <p className="admin-more">
                <Link href={href(status, result.body.data.nextCursor)}>Cuentas anteriores</Link>
              </p>
            ) : null}
          </section>
        </>
      )}
    </>
  );
}
