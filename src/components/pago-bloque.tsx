'use client';

import { useId, useState, type ReactNode } from 'react';
import { PLANS } from '@/lib/plans';
import { bs, copiarTexto, montoExacto, precioDeLista, type PagoEstado, type Periodo } from '@/lib/cobro-puro';
import { YaPague } from '@/components/ya-pague';
import { planAdmiteAviso } from '@/lib/cuenta/reclamo-puro';
import styles from '@/app/servicios/servicios.module.css';

const PLANES_DE_PAGO = PLANS.filter((plan) => plan.code !== 'gratis');

export interface PagoBloqueProps {
  /** Los datos de pago de este despliegue (ver `pagoEstado`). */
  estado: PagoEstado;
  /** El plan a pagar; uno sin precio fijo (`a-medida`) no muestra QR ni monto exacto. */
  plan: string;
  periodo?: Periodo;
  /** Qué puede cambiar quien lo mira: todo, solo el periodo, o nada (la cuenta ya tiene plan). */
  selector: 'plan-y-periodo' | 'periodo' | 'ninguno';
  /** El código de pedido o de cuenta que identifica el pago; sin él se dice dónde se obtiene. */
  codigo?: string;
  codigoRotulo?: string;
  /** Dónde se obtiene el código cuando todavía no existe. */
  codigoPendiente?: string;
  /** El estado de la cuenta (solo en Mi cuenta): el aviso verificado no afirma «plan habilitado» sin él. */
  estadoDeCuenta?: string | null | undefined;
}

/** Copia con `navigator.clipboard` si existe (no en http) y, si no, con un campo temporal. */
function copiarDelNavegador(texto: string): Promise<boolean> {
  return copiarTexto(texto, {
    clipboard: typeof navigator === 'undefined' ? null : navigator.clipboard,
    execCommand: (valor) => {
      const campo = document.createElement('textarea');
      campo.value = valor;
      campo.setAttribute('readonly', '');
      campo.style.position = 'fixed';
      campo.style.top = '0';
      campo.style.opacity = '0';
      document.body.appendChild(campo);
      campo.select();
      try {
        return document.execCommand('copy');
      } finally {
        document.body.removeChild(campo);
      }
    },
  });
}

/**
 * Cómo pagar: el QR de Yape, el monto exacto del plan y el código de pedido.
 *
 * El QR de Yape no lleva monto, así que el monto y el código se repiten junto a
 * él. Solo se dibuja el QR cuando el plan tiene precio fijo: uno que se cotiza
 * (a medida) no tiene monto que pagar todavía. Si falta algo de la
 * configuración, o la imagen del QR no carga, el bloque dice «Pago en
 * configuración» y no dibuja ni un dato de pago: un QR o un beneficiario
 * inventados llevarían el dinero a otra parte.
 */
export function PagoBloque({
  estado,
  plan: planInicial,
  periodo: periodoInicial = 'MONTHLY',
  selector,
  codigo,
  codigoRotulo = 'Código de pedido',
  codigoPendiente = 'Aparece al enviar el pedido, en el formulario de más abajo.',
  estadoDeCuenta,
}: PagoBloqueProps) {
  const id = useId();
  const [plan, setPlan] = useState(planInicial);
  const [periodo, setPeriodo] = useState<Periodo>(periodoInicial);
  const [copia, setCopia] = useState<'idle' | 'hecho' | 'fallo'>('idle');
  const [qrRoto, setQrRoto] = useState(false);

  const precio = precioDeLista(PLANES_DE_PAGO, plan, periodo);
  const exacto = montoExacto(precio);
  const monto =
    exacto !== null
      ? bs(exacto)
      : precio?.monto != null
        ? `Desde ${bs(precio.monto)}: el monto exacto llega en la propuesta`
        : 'A convenir: el monto llega en la propuesta';
  const nombrePlan = PLANES_DE_PAGO.find((p) => p.code === plan)?.nombre ?? 'Plan a medida';

  const copiar = () => {
    if (!codigo) return;
    void copiarDelNavegador(codigo).then((hecho) => setCopia(hecho ? 'hecho' : 'fallo'));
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

  if (!estado.configurado || qrRoto) {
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
  const filaCodigo = (
    <div>
      <dt>
        {codigoRotulo} <em>(escribirlo en el mensaje del pago)</em>
      </dt>
      <dd>
        {codigo ? (
          <>
            <code className={styles.pagoCodigo} id={`${id}-codigo`}>
              {codigo}
            </code>{' '}
            <button type="button" className={styles.pagoCopiar} onClick={copiar} aria-describedby={`${id}-codigo`}>
              Copiar
            </button>
            {/* Región viva: el lector de pantalla anuncia el resultado sin mover el foco. */}
            <span role="status" aria-live="polite">
              {copia === 'hecho' ? 'Copiado' : ''}
              {copia === 'fallo' ? ' No se pudo copiar: seleccionar el código y copiarlo a mano.' : ''}
            </span>
          </>
        ) : (
          codigoPendiente
        )}
      </dd>
    </div>
  );

  // Sin precio fijo no hay monto que pagar ni, por tanto, QR: la propuesta lo fija.
  if (exacto === null) {
    return (
      <div className={styles.pago}>
        {selectores}
        <dl className={styles.pagoDatos}>
          <div>
            <dt>Monto</dt>
            <dd className={styles.pagoMonto}>
              {nombrePlan}: {monto}
            </dd>
          </div>
          {filaCodigo}
        </dl>
        <p>
          El pago se hace por {datos.medio} una vez acordado el monto. El QR y el monto exacto aparecen en la propuesta.
        </p>
      </div>
    );
  }

  const contactos: ReactNode[] = [];
  if (datos.whatsapp) {
    contactos.push(
      <a key="wa" href={`https://wa.me/${datos.whatsapp}?text=${mensajeWhatsapp}`} target="_blank" rel="noopener noreferrer">
        WhatsApp
      </a>,
    );
  }
  if (datos.correo) {
    contactos.push(
      <a key="correo" href={`mailto:${datos.correo}?subject=${asuntoCorreo}`}>
        {datos.correo}
      </a>,
    );
  }

  return (
    <div className={styles.pago}>
      {selectores}
      <div className={styles.pagoCuerpo}>
        <figure style={{ margin: 0 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- un QR se sirve tal cual: reescalarlo puede romper los módulos. */}
          <img
            className={styles.pagoQr}
            src={datos.qrUrl}
            alt={`Código QR de ${datos.medio} para pagar a ${datos.beneficiario}`}
            width={270}
            height={375}
            style={{ width: '16rem', height: 'auto', maxWidth: '100%' }}
            onError={() => setQrRoto(true)}
            ref={(imagen) => {
              // Un fallo de carga anterior a la hidratación no dispara `onError`: se mira el estado de la imagen.
              if (imagen && imagen.complete && imagen.naturalWidth === 0) setQrRoto(true);
            }}
          />
          <figcaption>Escanea con la app {datos.medio}</figcaption>
        </figure>
        <dl className={styles.pagoDatos}>
          <div>
            <dt>Monto exacto</dt>
            <dd className={styles.pagoMonto}>
              {monto}
              <small> · plan {nombrePlan}, pago {periodo === 'ANNUAL' ? 'anual' : 'mensual'}</small>
            </dd>
          </div>
          {filaCodigo}
          <div>
            <dt>Beneficiario</dt>
            <dd>{datos.beneficiario}</dd>
          </div>
          <div>
            <dt>Medio de pago</dt>
            <dd>Pago por {datos.medio}</dd>
          </div>
        </dl>
      </div>
      <ol className={styles.pagoPasos}>
        <li>
          Abrir la app {datos.medio} y escanear el QR. El QR no lleva el monto: escribir <strong>{monto}</strong>.
        </li>
        <li>
          Escribir el código {codigo ? <strong>{codigo}</strong> : 'de pedido'} en el mensaje del pago, para saber a qué pedido
          corresponde.
        </li>
        <li>
          Guardar el <strong>número de operación</strong> que muestra el comprobante: es la referencia del pago y se pide para
          confirmarlo.
          {contactos.length > 0 ? (
            <>
              {' '}
              También se puede enviar el comprobante, con el código, por{' '}
              {contactos.map((contacto, i) => (
                <span key={i}>
                  {i > 0 ? ' o a ' : ''}
                  {contacto}
                </span>
              ))}
              .
            </>
          ) : null}
        </li>
        <li>
          Pulsar <strong>Ya pagué</strong> y escribir ese número de operación. El equipo verifica el pago en su app {datos.medio} y
          activa el plan el mismo día hábil: el aviso no activa nada por sí solo.
        </li>
      </ol>
      {/* Solo con código de pedido (sin él no hay a qué atar el aviso) y con plan de precio fijo (a medida da 422). */}
      {codigo && planAdmiteAviso(plan) ? <YaPague codigo={codigo} plan={plan} periodo={periodo} estadoDeCuenta={estadoDeCuenta} /> : null}
    </div>
  );
}
