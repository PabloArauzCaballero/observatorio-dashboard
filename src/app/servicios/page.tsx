import type { Metadata } from 'next';
import Link from 'next/link';
import { Masthead } from '@/components/masthead';
import { PlanesEscalera } from '@/components/planes-escalera';
import { ServiciosForm } from '@/components/servicios-form';
import { SiteFooter } from '@/components/site-footer';
import {
  FREE_ROW_CAP,
  MESES_PAGADOS_POR_ANIO,
  PLANS,
  PRECIO_MENSUAL_BOB,
  ahorroAnualBob,
  bolivianos,
  isInquiryPlan,
  jsonLdParaScript,
  miles,
  planesJsonLd,
  precioAnualBob,
  type InquiryPlan,
  type Plan,
} from '@/lib/plans';
import { pagoConfigurado } from '@/lib/cobro';
import type { Periodo } from '@/lib/cobro-puro';
import { currentCustomer, publicSiteOrigin } from '@/lib/cuenta/servidor';
import { salesContacts } from '@/lib/servicios';
import { THEME_BOOT } from '@/lib/theme';
import styles from './servicios.module.css';

const { analista, profesional, institucional } = PRECIO_MENSUAL_BOB;

export const metadata: Metadata = {
  title: 'Planes y servicios',
  description: `Planes de DatosBolivia.com en bolivianos: Analista ${bolivianos(analista)}, Profesional ${bolivianos(profesional)} e Institucional ${bolivianos(institucional)} por mes, con descargas completas de la selección y consultas por API. Pago por Yape; el plan anual cuesta ${MESES_PAGADOS_POR_ANIO} meses.`,
  alternates: { canonical: '/servicios' },
};

const MESES_GRATIS = 12 - MESES_PAGADOS_POR_ANIO;

/** Cada fila de la comparación: qué se mide y cómo se lee en cada plan. */
const COMPARACION: ReadonlyArray<{ rotulo: string; valor: (plan: Plan) => string }> = [
  {
    rotulo: 'Precio por mes',
    valor: (p) => (p.mensual === null ? '—' : bolivianos(p.mensual)),
  },
  {
    rotulo: `Precio por año (${MESES_GRATIS} meses gratis)`,
    valor: (p) => (p.anual === null ? '—' : bolivianos(p.anual)),
  },
  { rotulo: 'Usuarios', valor: (p) => (p.code === 'gratis' ? '—' : miles(p.usuarios)) },
  {
    rotulo: 'Filas por archivo en las exportaciones CSV y JSON',
    valor: (p) => (p.filasPorArchivo === null ? 'Selección completa' : miles(p.filasPorArchivo)),
  },
  {
    rotulo: 'Lugares por descarga del mapa',
    valor: (p) => (p.lugaresPorDescarga === null ? 'Completo' : miles(p.lugaresPorDescarga)),
  },
  { rotulo: 'Consultas a la API por mes', valor: (p) => (p.apiPorMes === 0 ? '—' : miles(p.apiPorMes)) },
  { rotulo: 'Llaves de API', valor: (p) => (p.llaves === 0 ? '—' : miles(p.llaves)) },
  { rotulo: 'Preguntas al asistente por día', valor: (p) => miles(p.chatPorDia) },
];

/** «Bs 1.500, Bs 5.000 o Bs 15.000»: los tres precios anuales, calculados. */
const ANUALES = [analista, profesional, institucional].map((m) => bolivianos(precioAnualBob(m)));
const AHORROS = [analista, profesional, institucional].map((m) => bolivianos(ahorroAnualBob(m)));

const PREGUNTAS: ReadonlyArray<{ pregunta: string; respuesta: string }> = [
  {
    pregunta: 'Qué sigue siendo gratuito',
    respuesta: `Todo el tablero: cada página, gráfico y mapa, y las imágenes de los gráficos. Las descargas de datos llevan hasta ${miles(FREE_ROW_CAP)} filas por archivo, no hay API y el asistente contesta 10 preguntas por día desde cada conexión.`,
  },
  {
    pregunta: 'Cambian las cifras con un plan',
    respuesta:
      'No. Los planes dan acceso y volumen, no otra versión de los datos. Las fuentes, las fechas y el método son los mismos para todos y están en la sección Método.',
  },
  {
    pregunta: 'Cómo pago',
    respuesta:
      'Solo por Yape, en bolivianos. Al tocar «Elegir plan» y enviar el formulario se crea el pedido y aparece «Cómo pagar»: el QR de Yape, el monto exacto del plan y el código de pedido (DB-XXXX-XXXX), que se escribe en el mensaje del pago para saber a qué pedido corresponde. Tras pagar, el equipo verifica el pago en su app Yape y activa el plan; se hace el mismo día hábil. Conviene guardar el número de operación del comprobante.',
  },
  {
    pregunta: 'Cuánto cuesta pagar el año',
    respuesta: `El año se paga en ${MESES_PAGADOS_POR_ANIO} meses: ${MESES_GRATIS} meses gratis. Analista ${ANUALES[0]} por año (ahorra ${AHORROS[0]}), Profesional ${ANUALES[1]} (ahorra ${AHORROS[1]}) e Institucional ${ANUALES[2]} (ahorra ${AHORROS[2]}). El precio de cada plan es fijo y en bolivianos.`,
  },
  {
    pregunta: 'Se emite factura',
    respuesta:
      'Por ahora los planes se cobran sin factura. Si la organización necesita una, conviene decirlo en el mensaje del pedido. Con la cuenta abierta, la razón social y el NIT se cargan en Mi cuenta, en «Datos de facturación», y quedan registrados para cuando la factura esté disponible.',
  },
  {
    pregunta: 'Qué pasa al agotar el cupo del mes',
    respuesta:
      'El cupo mensual es el de las consultas a la API. Al llegar al 80 % se envía un aviso por correo. Al llegar al 100 %, la API responde con el código 429 hasta el mes siguiente o hasta cambiar de plan. Las descargas, el mapa y el asistente no dependen de ese cupo: siguen con los topes del plan mientras esté vigente, y pasan a los topes gratuitos solo si el plan vence.',
  },
  {
    pregunta: 'Puedo probar',
    respuesta:
      'Sí: siete días de Analista o Profesional, a pedido. Hay que pedirla en el mensaje del formulario; la abre el equipo al contestar. Al terminar, la cuenta conserva el acceso completo cinco días más de gracia, así que el acceso dura hasta doce días en total antes de pasar a los topes gratuitos.',
  },
  {
    pregunta: 'Hay descuento para universidades',
    respuesta:
      'Sí: 50 % en Analista y Profesional para universidades, centros de investigación y estudiantes.',
  },
  {
    pregunta: 'Se puede cancelar',
    respuesta:
      'Sí. El plan dura el periodo pagado y no se renueva solo: si no se paga el periodo siguiente, la cuenta pasa a gratuita después de cinco días de gracia.',
  },
];

/**
 * Planes y servicios: lo que se paga, lo que no y cómo se pide.
 *
 * La página vende sin dejar de ser el sitio: la misma cabecera, la misma voz y
 * ninguna promesa que los datos no cumplan. Las cifras de cada plan salen de
 * `src/lib/plans.ts`, que es también lo que aplican las descargas y el chat, así
 * que lo que se anuncia aquí y lo que el sitio hace no pueden separarse. Los
 * precios son fijos, en bolivianos y por Yape; el pedido de un plan viaja por
 * el formulario de esta página y se paga con el código de pedido que se devuelve.
 */
export default async function ServiciosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const parametros = await searchParams;
  const pedido = typeof parametros['plan'] === 'string' ? parametros['plan'] : '';
  const planInicial: InquiryPlan = isInquiryPlan(pedido) ? pedido : 'analista';
  const periodo: Periodo = parametros['periodo'] === 'anual' ? 'ANNUAL' : 'MONTHLY';
  const { whatsapp, correo } = salesContacts();
  const cliente = await currentCustomer();
  const pago = pagoConfigurado();
  const mensajeWhatsapp = encodeURIComponent(
    'Hola, quiero información sobre los planes de datos de DatosBolivia.com.',
  );

  return (
    <main>
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdParaScript(planesJsonLd(publicSiteOrigin())) }} />
      <a className="skip-link" href="#contenido">
        Ir al contenido principal
      </a>
      <Masthead stamp={<span>Planes de acceso a los datos</span>} />

      <div className={styles.pagina} id="contenido">
        <header className={styles.cabecera}>
          <p className={styles.antetitulo}>Servicios · Acceso a los datos</p>
          <h2 className={styles.titulo}>Planes y servicios</h2>
          <p className={styles.entradilla}>
            El tablero es gratuito y lo seguirá siendo. Los planes son para quien necesita la
            base completa: descargas de la selección entera, sin el recorte de {miles(FREE_ROW_CAP)} filas, y
            consultas por API, con las mismas fuentes y fechas que el sitio publica. Precios fijos
            en bolivianos y pago por Yape.
          </p>
        </header>

        <PlanesEscalera planes={PLANS} periodoInicial={periodo} />

        <section className={styles.bloque} aria-labelledby="comparacion">
          <h2 id="comparacion" className={styles.subtitulo}>
            Comparación de los planes
          </h2>
          <div className={styles.tablaScroll} tabIndex={0} role="region" aria-label="Comparación desplazable">
            <table className={styles.tabla}>
              <thead>
                <tr>
                  <th scope="col">Qué incluye</th>
                  {PLANS.map((plan) => (
                    <th scope="col" key={plan.code}>
                      {plan.nombre}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {COMPARACION.map((fila) => (
                  <tr key={fila.rotulo}>
                    <th scope="row">{fila.rotulo}</th>
                    {PLANS.map((plan) => (
                      <td key={plan.code}>{fila.valor(plan)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={styles.notaTabla}>
            Las descargas con plan se hacen con la sesión de Mi cuenta iniciada. «Selección completa» es todo lo que
            el filtro elegido devuelve, sin el recorte del plan gratis, hasta el techo propio de cada conjunto: Prensa
            60.000 filas, Hechos relevantes de empresas 5.000, factores externos 20.000 puntos, noticias de empresas
            10.000 y lugares 60.000 en el archivo (100.000 en la vista del mapa con «todos»). Al llegar al techo, Prensa y
            Hechos relevantes (el archivo JSON de la exportación) lo declaran como «truncado»; factores y noticias,
            en cambio, rechazan el pedido con un aviso (413 o 422) y piden acotar el periodo o el filtro.
          </p>
        </section>

        <section className={styles.bloque} id="como-pagar" aria-labelledby="como">
          <h2 id="como" className={styles.subtitulo}>
            Cómo se contrata y cómo se paga
          </h2>
          <ol className={styles.pasos}>
            <li>
              <strong>Elegir plan.</strong> Se toca «Elegir plan» en el plan y el periodo que corresponden y se envía el
              formulario de abajo con nombre y correo. Se crea el pedido y el código (DB-XXXX-XXXX) aparece en pantalla:
              guardarlo. Si el envío de correos está activo se manda además un acuse, pero no hay que esperarlo.
            </li>
            <li>
              <strong>Pagar por Yape.</strong> Con el pedido aparece «Cómo pagar»: el QR de Yape, el monto exacto del plan
              y el código de pedido, que se escribe en el mensaje del pago.
            </li>
            <li>
              <strong>Verificación.</strong> Tras pagar, el equipo verifica el pago en su app Yape y activa el plan. Se hace
              el mismo día hábil.
            </li>
            <li>
              <strong>Prueba.</strong> Una prueba de siete días de Analista o Profesional se pide en el mensaje del pedido,
              antes de pagar.
            </li>
          </ol>
        </section>

        <section className={styles.bloque} id="contacto" aria-labelledby="contacto-titulo">
          <p className={styles.legal}>
            {cliente ? (
              <Link href="/cuenta">Mi cuenta</Link>
            ) : (
              <>
                ¿Ya hay una cuenta? <Link href="/cuenta/ingresar">Ingresar</Link>
              </>
            )}
          </p>
          <h2 id="contacto-titulo" className={styles.subtitulo}>
            Elegir un plan o pedir un informe
          </h2>
          <p className={styles.legal}>
            Un informe o un estudio a medida se cotiza aparte: se elige esa opción en el formulario y el precio llega en
            la propuesta.
          </p>
          <div className={styles.contacto}>
            <ServiciosForm planInicial={planInicial} periodoInicial={periodo} pago={pago} />
            {whatsapp || correo ? (
              <aside className={styles.directo} aria-label="Contacto directo">
                <h3>Contacto directo</h3>
                {whatsapp ? (
                  <a
                    className={styles.secundario}
                    href={`https://wa.me/${whatsapp}?text=${mensajeWhatsapp}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Escribir por WhatsApp
                  </a>
                ) : null}
                {correo ? (
                  <a className={styles.secundario} href={`mailto:${correo}?subject=${encodeURIComponent('Planes de DatosBolivia.com')}`}>
                    Escribir a {correo}
                  </a>
                ) : null}
              </aside>
            ) : null}
          </div>
        </section>

        <section className={styles.bloque} aria-labelledby="preguntas">
          <h2 id="preguntas" className={styles.subtitulo}>
            Preguntas frecuentes
          </h2>
          <div className={styles.preguntas}>
            {PREGUNTAS.map((item) => (
              <details key={item.pregunta}>
                <summary>{item.pregunta}</summary>
                <p>{item.respuesta}</p>
              </details>
            ))}
          </div>
          <p className={styles.legal}>
            Cómo se consulta la API, con ejemplos en curl, Python y Excel:{' '}
            <Link href="/servicios/api">documentación de la API</Link>.
          </p>
          <p className={styles.legal}>
            El uso de los datos y de la API se rige por los <Link href="/terminos">términos de uso</Link>.
          </p>
        </section>
      </div>

      <SiteFooter />
    </main>
  );
}
