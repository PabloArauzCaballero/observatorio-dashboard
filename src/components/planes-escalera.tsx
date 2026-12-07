'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { Periodo } from '@/lib/cobro-puro';
import {
  FREE_ROW_CAP,
  MESES_PAGADOS_POR_ANIO,
  ahorroAnualBob,
  bolivianos,
  equivalenteMensualTexto,
  limitesDelPlan,
  miles,
  type Plan,
} from '@/lib/plans';
import styles from '@/app/servicios/servicios.module.css';

/** El plan que se recomienda y el que sirve de ancla (el tope de la escalera). */
const RECOMENDADO = 'profesional';
const ANCLA = 'institucional';

const MESES_GRATIS = 12 - MESES_PAGADOS_POR_ANIO;

function Precio({ plan, periodo }: { plan: Plan; periodo: Periodo }) {
  const mensual = plan.mensual ?? 0;
  const anual = plan.anual ?? 0;
  if (periodo === 'ANNUAL') {
    return (
      <div className={styles.precioBloque}>
        <p className={styles.precio}>
          <span className={styles.monto}>{bolivianos(anual)}</span>
          <span className={styles.periodo}> por año</span>
        </p>
        <p className={styles.ahorro}>
          {MESES_GRATIS} meses gratis · ahorras {bolivianos(ahorroAnualBob(mensual))}
        </p>
        <p className={styles.anual}>
          Equivale a {equivalenteMensualTexto(mensual)} por mes. Mensual: {bolivianos(mensual)} por mes.
        </p>
      </div>
    );
  }
  return (
    <div className={styles.precioBloque}>
      <p className={styles.precio}>
        <span className={styles.monto}>{bolivianos(mensual)}</span>
        <span className={styles.periodo}> por mes</span>
      </p>
      <p className={styles.anual}>
        Anual: {bolivianos(anual)} por año · {MESES_GRATIS} meses gratis · ahorras {bolivianos(ahorroAnualBob(mensual))}
      </p>
    </div>
  );
}

/**
 * La escalera de planes de pago —Analista, Profesional, Institucional— con el
 * interruptor Mensual/Anual y el contraste con quien no paga.
 *
 * Mensual es lo que se ve primero; el anual está a un toque y dice cuánto se
 * ahorra. Cada plan cuenta para quién es, lo que se gana y sus límites en
 * texto, y tiene un solo botón: «Elegir plan» lleva al formulario con el plan
 * y el periodo ya puestos, y al enviarlo aparece «Cómo pagar». Las cifras
 * salen de `plans.ts`; nada de lo escrito aquí es un precio.
 */
export function PlanesEscalera({ planes, periodoInicial }: { planes: readonly Plan[]; periodoInicial: Periodo }) {
  const [periodo, setPeriodo] = useState<Periodo>(periodoInicial);
  const gratis = planes.find((plan) => plan.code === 'gratis');
  const pagos = planes.filter((plan) => plan.code !== 'gratis');

  return (
    <>
      <div className={styles.interruptor} role="group" aria-label="Periodo de pago">
        <button type="button" aria-pressed={periodo === 'MONTHLY'} onClick={() => setPeriodo('MONTHLY')}>
          Mensual
        </button>
        <button type="button" aria-pressed={periodo === 'ANNUAL'} onClick={() => setPeriodo('ANNUAL')}>
          Anual <span>{MESES_GRATIS} meses gratis</span>
        </button>
      </div>

      <section className={styles.escalera} aria-label="Planes de pago">
        {pagos.map((plan) => (
          <article
            key={plan.code}
            className={styles.plan}
            data-destacado={plan.code === RECOMENDADO ? '' : undefined}
            data-ancla={plan.code === ANCLA ? '' : undefined}
          >
            {plan.code === RECOMENDADO ? <p className={styles.recomendado}>Recomendado</p> : null}
            {plan.code === ANCLA ? <p className={styles.cupoMaximo}>Cupo máximo</p> : null}
            <h3 className={styles.nombre}>{plan.nombre}</h3>
            <Precio plan={plan} periodo={periodo} />
            <p className={styles.paraQuien}>
              <strong>Para quién es.</strong> {plan.paraQuien}
            </p>
            <p className={styles.resumen}>{plan.valor}</p>
            <dl className={styles.limites} aria-label={`Límites del plan ${plan.nombre}`}>
              {limitesDelPlan(plan).map((limite) => (
                <div key={limite.rotulo}>
                  <dt>{limite.rotulo}</dt>
                  <dd>{limite.valor}</dd>
                </div>
              ))}
            </dl>
            <ul className={styles.incluye}>
              {plan.incluye.map((linea) => (
                <li key={linea}>{linea}</li>
              ))}
            </ul>
            {plan.proximamente.length > 0 ? (
              <ul className={styles.proximamente} aria-label={`Próximamente en el plan ${plan.nombre}, todavía no incluido`}>
                {plan.proximamente.map((linea) => (
                  <li key={linea}>
                    <span className={styles.etiqueta}>Próximamente</span>
                    {linea}
                  </li>
                ))}
              </ul>
            ) : null}
            <a
              className={styles.primario}
              href={`?plan=${plan.code}&periodo=${periodo === 'ANNUAL' ? 'anual' : 'mensual'}#contacto`}
            >
              Elegir plan
            </a>
          </article>
        ))}
      </section>

      {gratis ? (
        <section className={styles.sinPlan} aria-label="Sin plan">
          <h3 className={styles.nombre}>Sin plan: {bolivianos(0)}</h3>
          <p className={styles.resumen}>
            {gratis.valor} Las descargas llevan hasta {miles(FREE_ROW_CAP)} filas por archivo, no hay API y el asistente
            contesta {miles(gratis.chatPorDia)} preguntas por día.
          </p>
          <Link className={styles.secundario} href="/">
            Ir al tablero
          </Link>
        </section>
      ) : null}
    </>
  );
}
