'use client';

import { useId, useState } from 'react';
import { PLANS } from '@/lib/plans';
import { bs, precioDeLista, type PagoEstado, type Periodo } from '@/lib/cobro-puro';
import styles from '@/app/servicios/servicios.module.css';

const PLANES_DE_PAGO = PLANS.filter((plan) => plan.code !== 'gratis');

export interface PagoBloqueProps {
  /** Los datos de pago de este despliegue (ver `pagoEstado`). */
  estado: PagoEstado;
  /** El plan a pagar; `a-medida` no tiene precio de lista. */
  plan: string;
  periodo?: Periodo;
  /** Qué puede cambiar quien lo mira: todo, solo el periodo, o nada (la cuenta ya tiene plan). */
  selector: 'plan-y-periodo' | 'periodo' | 'ninguno';
  /** El código de pedido o de cuenta que va en la glosa; sin él se dice dónde se obtiene. */
  codigo?: string;
  codigoRotulo?: string;
  /** Dónde se obtiene el código cuando todavía no existe. */
  codigoPendiente?: string;
}

/**
 * Cómo pagar: el QR, el monto exacto del plan y el código que va como glosa.
 *
 * Todo lo que no sea el precio sale de la configuración del despliegue. Si le
 * falta algo, el bloque dice «Pago en configuración» y no dibuja ni un dato de
 * pago: un QR o un beneficiario inventados llevarían el dinero a otra parte.
 */
export function PagoBloque({
  estado,
  plan: planInicial,
  periodo: periodoInicial = 'MONTHLY',
  selector,
  codigo,
  codigoRotulo = 'Código de pedido',
  codigoPendiente = 'Aparece al enviar el pedido, en el formulario de más abajo.',
}: PagoBloqueProps) {
  const id = useId();
  const [plan, setPlan] = useState(planInicial);
  const [periodo, setPeriodo] = useState<Periodo>(periodoInicial);
  const [copia, setCopia] = useState<'idle' | 'hecho' | 'fallo'>('idle');

  const precio = plan === 'a-medida' ? null : precioDeLista(PLANES_DE_PAGO, plan, periodo);
  const monto =
    precio?.monto != null
      ? `${precio.desde ? 'Desde ' : ''}${bs(precio.monto)}`
      : 'A convenir: el monto llega en la propuesta';
  const nombrePlan = PLANES_DE_PAGO.find((p) => p.code === plan)?.nombre ?? 'Plan a medida';

  const copiar = () => {
    if (!codigo) return;
    void navigator.clipboard
      .writeText(codigo)
      .then(() => setCopia('hecho'))
      .catch(() => setCopia('fallo'));
  };

  const selectores = (
    <div className={styles.pagoElige}>
      {selector === 'plan-y-periodo' ? (
        <label className={styles.campo}>
          <span>Plan</span>
          <select value={plan} onChange={(evento) => setPlan(evento.target.value)}>
            {PLANES_DE_PAGO.map((p) => (
              <option key={p.code} value={p.code}>
                {p.nombre}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {selector !== 'ninguno' ? (
        <label className={styles.campo}>
          <span>Periodo</span>
          <select value={periodo} onChange={(evento) => setPeriodo(evento.target.value === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY')}>
            <option value="MONTHLY">Mensual</option>
            <option value="ANNUAL">Anual</option>
          </select>
        </label>
      ) : null}
    </div>
  );

  if (!estado.configurado) {
    return (
      <div className={styles.pago}>
        {selectores}
        <p className={styles.pagoPendiente} role="status">
          <strong>Pago en configuración.</strong> Los datos de pago de este sitio todavía no están habilitados.
        </p>
        <dl className={styles.pagoDatos}>
          <div>
            <dt>Plan y monto de lista</dt>
            <dd className={styles.pagoMonto}>
              {nombrePlan}: {monto}
            </dd>
          </div>
          <div>
            <dt>{codigoRotulo}</dt>
            <dd>{codigo ?? codigoPendiente}</dd>
          </div>
        </dl>
      </div>
    );
  }

  const datos = estado.datos;
  const mensajeWhatsapp = encodeURIComponent(
    codigo
      ? `Hola, envío el comprobante de pago del pedido ${codigo} (${nombrePlan}).`
      : `Hola, envío el comprobante de pago del plan ${nombrePlan}.`,
  );
  const asuntoCorreo = encodeURIComponent(codigo ? `Comprobante de pago ${codigo}` : 'Comprobante de pago');

  return (
    <div className={styles.pago}>
      {selectores}
      <div className={styles.pagoCuerpo}>
        {/* eslint-disable-next-line @next/next/no-img-element -- un QR se sirve tal cual: reescalarlo puede romper los módulos. */}
        <img
          className={styles.pagoQr}
          src={datos.qrUrl}
          alt="Código QR para pagar el plan de DatosBolivia.com"
          width={220}
          height={220}
        />
        <dl className={styles.pagoDatos}>
          <div>
            <dt>Monto exacto</dt>
            <dd className={styles.pagoMonto}>
              {monto}
              {precio?.monto != null ? <small> · plan {nombrePlan}, pago {periodo === 'ANNUAL' ? 'anual' : 'mensual'}</small> : null}
            </dd>
          </div>
          <div>
            <dt>
              {codigoRotulo} <em>(glosa obligatoria)</em>
            </dt>
            <dd>
              {codigo ? (
                <>
                  <code className={styles.pagoCodigo} id={`${id}-codigo`}>
                    {codigo}
                  </code>{' '}
                  <button type="button" className={styles.pagoCopiar} onClick={copiar} aria-describedby={`${id}-codigo`}>
                    {copia === 'hecho' ? 'Copiado' : 'Copiar'}
                  </button>
                  {copia === 'fallo' ? <small> No se pudo copiar: seleccionar el código y copiarlo a mano.</small> : null}
                </>
              ) : (
                codigoPendiente
              )}
            </dd>
          </div>
          <div>
            <dt>Beneficiario</dt>
            <dd>{datos.beneficiario}</dd>
          </div>
          <div>
            <dt>Banco</dt>
            <dd>{datos.banco}</dd>
          </div>
        </dl>
      </div>
      <ol className={styles.pagoPasos}>
        <li>Pagar el monto exacto escaneando el QR desde la aplicación del banco.</li>
        <li>
          Escribir el código {codigo ? <strong>{codigo}</strong> : 'de pedido'} en la glosa o el concepto del pago. Sin él
          no se puede saber a qué pedido corresponde.
        </li>
        <li>
          Enviar el comprobante, con el código, por{' '}
          <a href={`https://wa.me/${datos.whatsapp}?text=${mensajeWhatsapp}`} target="_blank" rel="noopener noreferrer">
            WhatsApp
          </a>{' '}
          o a{' '}
          <a href={`mailto:${datos.correo}?subject=${asuntoCorreo}`}>{datos.correo}</a>.
        </li>
        <li>La cuenta se activa el mismo día hábil en que se confirma el pago.</li>
      </ol>
    </div>
  );
}
