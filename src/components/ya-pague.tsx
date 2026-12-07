'use client';

import { useEffect, useId, useReducer, useState } from 'react';
import type { FormEvent } from 'react';
import type { Periodo } from '@/lib/cobro-puro';
import {
  etiquetaDelAviso,
  fechaHoraLarga,
  siguienteEstado,
  textoDePagoVerificado,
  validarFecha,
  validarOperacion,
  type EstadoDelAviso,
  type EventoDelAviso,
  type ReclamoPublico,
} from '@/lib/cuenta/reclamo-puro';
import styles from '@/app/servicios/servicios.module.css';

/**
 * «Ya pagué»: tras pagar el QR de Yape, el cliente avisa con el número de
 * operación. Es un AVISO: el equipo lo verifica en su app Yape y recién entonces
 * activa el plan. Nada en esta pantalla dice «activo» ni «pagado» por su cuenta.
 *
 * No se pide comprobante en imagen: el número de operación basta y no se guarda
 * ningún archivo. Las transiciones de la pantalla están en `siguienteEstado`
 * (puro, con sus pruebas); aquí solo se dibujan.
 */

interface Props {
  /** El código del pedido o de la cuenta, tal como aparece en pantalla. */
  codigo: string;
  plan: string;
  periodo: Periodo;
  /**
   * El estado de la cuenta (`ACTIVE`, `SUSPENDED`…), cuando quien mira es su titular en
   * Mi cuenta. Sin él no se afirma que el plan quedó habilitado (un pedido todavía no tiene cuenta
   * a la vista): una cuenta suspendida o cancelada no se reactiva al verificar el pago.
   */
  estadoDeCuenta?: string | null | undefined;
}

const reducir = (estado: EstadoDelAviso, evento: EventoDelAviso): EstadoDelAviso => siguienteEstado(estado, evento);

/** Lo que contestó el tablero: el aviso, o el mensaje en español y, si lo trae, el campo a marcar. */
async function llamar(url: string, init?: RequestInit) {
  try {
    const respuesta = await fetch(url, { cache: 'no-store', ...init });
    const cuerpo = (await respuesta.json().catch(() => null)) as {
      claim?: ReclamoPublico | null;
      error?: { code?: string; message?: string; field?: string };
    } | null;
    return { status: respuesta.status, ok: respuesta.ok, cuerpo };
  } catch {
    return null;
  }
}

/** El instante que eligió el cliente en su zona, en ISO con zona; `''` si no eligió o no se entiende. */
function instanteDe(valor: string): string {
  if (!valor) return '';
  const ms = new Date(valor).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

export function YaPague({ codigo, plan, periodo, estadoDeCuenta }: Props) {
  const id = useId();
  const [estado, enviar] = useReducer(reducir, { tipo: 'cargando' } as EstadoDelAviso);
  const [operacion, setOperacion] = useState('');
  const [fecha, setFecha] = useState('');
  const [local, setLocal] = useState<string | null>(null);

  // ¿Ya hay un aviso de este código? Se muestra su estado en lugar del botón.
  useEffect(() => {
    let vigente = true;
    void llamar(`/api/servicios/reclamo?codigo=${encodeURIComponent(codigo)}`).then((respuesta) => {
      if (!vigente) return;
      if (respuesta?.ok) enviar({ tipo: 'consultado', reclamo: respuesta.cuerpo?.claim ?? null });
      else enviar({ tipo: 'consulta-fallida' });
    });
    return () => {
      vigente = false;
    };
  }, [codigo]);

  const mandar = async (evento: FormEvent<HTMLFormElement>) => {
    evento.preventDefault();
    setLocal(null);
    const numero = validarOperacion(operacion);
    if (!numero.ok) return setLocal(numero.razon);
    const iso = instanteDe(fecha);
    const hora = validarFecha(iso || null, Date.now());
    if (!hora.ok) return setLocal(hora.razon);
    enviar({ tipo: 'enviar' });
    const respuesta = await llamar('/api/servicios/reclamo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        codigo,
        planCode: plan,
        billingPeriod: periodo,
        operationNumber: numero.valor,
        ...(iso ? { paidAt: iso } : {}),
      }),
    });
    if (!respuesta) {
      return enviar({ tipo: 'fallo', mensaje: 'Sin conexión con el servidor. Comprobar la red y volver a intentar.', campo: null, codigo: null });
    }
    const falla = respuesta.cuerpo?.error;
    if (respuesta.ok && respuesta.cuerpo?.claim) {
      setOperacion('');
      setFecha('');
      return enviar({ tipo: 'creado', reclamo: respuesta.cuerpo.claim });
    }
    if (respuesta.status === 409 && falla?.code === 'CLAIM_ALREADY_OPEN') {
      return enviar({ tipo: 'ya-abierto', reclamo: respuesta.cuerpo?.claim ?? null });
    }
    enviar({
      tipo: 'fallo',
      mensaje: falla?.message ?? 'No se pudo registrar el aviso. Volver a intentar en unos minutos.',
      campo: falla?.field ?? null,
      codigo: falla?.code ?? null,
    });
  };

  if (estado.tipo === 'cargando') {
    return (
      <div className={styles.pago} aria-busy="true">
        <p className={styles.nota}>Comprobando si ya hay un aviso de pago…</p>
      </div>
    );
  }

  if (estado.tipo === 'verificacion') {
    return (
      <section className={styles.pago} aria-labelledby={`${id}-titulo`}>
        <h4 id={`${id}-titulo`} className={styles.pagoTitulo}>
          {etiquetaDelAviso('OPEN')}
        </h4>
        <p role="status">
          Recibimos tu aviso (operación terminada en <strong>{estado.reclamo.operationNumberTail}</strong>, {fechaHoraLarga(estado.reclamo.claimedAt)}).
          El equipo verifica el pago en su app Yape y activa el plan: <strong>todavía no está activo</strong>. Si el pago coincide,
          llega un correo de confirmación.
        </p>
        <p className={styles.nota}>No hace falta avisar otra vez: un solo aviso por pedido.</p>
      </section>
    );
  }

  if (estado.tipo === 'verificado') {
    return (
      <section className={styles.pago} aria-labelledby={`${id}-titulo`}>
        <h4 id={`${id}-titulo`} className={styles.pagoTitulo}>
          {etiquetaDelAviso('VERIFIED')}
        </h4>
        <p role="status">{textoDePagoVerificado(estado.reclamo, estadoDeCuenta)}</p>
        <p className={styles.nota}>
          Para renovar o pagar otro periodo, se puede avisar otro pago con su propio número de operación: el equipo lo verifica igual.
        </p>
        <div className={styles.acciones}>
          <button type="button" className={styles.secundario} onClick={() => enviar({ tipo: 'abrir' })}>
            Avisar otro pago
          </button>
        </div>
      </section>
    );
  }

  const rechazado = estado.tipo === 'rechazado' ? estado.reclamo : null;
  const formulario = estado.tipo === 'formulario' || estado.tipo === 'enviando' || estado.tipo === 'error';
  const otroPago = (estado.tipo === 'formulario' || estado.tipo === 'enviando' || estado.tipo === 'error') && estado.previo !== undefined;

  return (
    <section className={styles.pago} aria-labelledby={`${id}-titulo`}>
      <h4 id={`${id}-titulo`} className={styles.pagoTitulo}>
        {otroPago ? 'Avisar otro pago' : 'Ya pagué'}
      </h4>
      {rechazado ? (
        <p className={styles.error} role="status">
          <strong>{etiquetaDelAviso('REJECTED')}.</strong>{' '}
          {rechazado.rejectionReason ? `Motivo: ${rechazado.rejectionReason}. ` : 'El motivo llegó por correo, y se ve en Mi cuenta. '}Si el pago ya se hizo, se puede avisar de nuevo con el
          número de operación correcto.
        </p>
      ) : null}
      {!formulario ? (
        <>
          <p className={styles.nota}>
            Después de pagar por Yape, avisar aquí con el número de operación del comprobante. El equipo verifica el pago en su app
            Yape y activa el plan: el aviso no activa nada por sí solo.
          </p>
          <div className={styles.acciones}>
            <button type="button" className={styles.enviar} onClick={() => enviar({ tipo: 'abrir' })}>
              Ya pagué
            </button>
          </div>
        </>
      ) : (
        <form className={styles.form} onSubmit={(evento) => void mandar(evento)} noValidate aria-busy={estado.tipo === 'enviando'}>
          <label className={styles.campo}>
            <span>Número de operación de Yape</span>
            <input
              name="operationNumber"
              value={operacion}
              onChange={(evento) => setOperacion(evento.target.value)}
              required
              maxLength={64}
              autoComplete="off"
              inputMode="text"
              placeholder="el número del comprobante"
              aria-invalid={estado.tipo === 'error' && estado.campo === 'operationNumber' ? true : undefined}
            />
          </label>
          <label className={styles.campo}>
            <span>
              Fecha y hora aproximadas del pago <em>(opcional)</em>
            </span>
            <input name="paidAt" type="datetime-local" value={fecha} onChange={(evento) => setFecha(evento.target.value)} />
          </label>
          <p className={styles.nota}>
            Código de pedido: <strong>{codigo}</strong>. No se pide el comprobante en imagen: con el número de operación el equipo lo
            contrasta en su app Yape, y no se guarda ningún archivo.
          </p>
          {local || estado.tipo === 'error' ? (
            <p className={styles.error} role="alert">
              {local ?? (estado.tipo === 'error' ? estado.mensaje : '')}
            </p>
          ) : null}
          <div className={styles.acciones}>
            <button type="submit" className={styles.enviar} disabled={estado.tipo === 'enviando'}>
              {estado.tipo === 'enviando' ? 'Enviando el aviso…' : 'Enviar el aviso de pago'}
            </button>
            <button type="button" className={styles.secundario} disabled={estado.tipo === 'enviando'} onClick={() => enviar({ tipo: 'cancelar' })}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
