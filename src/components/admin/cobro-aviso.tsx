import Link from 'next/link';
import { operatorMailbox, pagoConfigurado } from '@/lib/cobro';

/**
 * Lo que el operador debe saber antes de cobrar: si los datos de pago están
 * completos en este despliegue y cuántos pedidos nuevos esperan respuesta.
 *
 * Sin `SERVICIOS_CORREO_OPERADOR` ningún correo avisa de un pedido nuevo, así
 * que el contador es el aviso. Las variables se leen en la aplicación del
 * portal: si los datos de pago viven solo en la del sitio público, esta alerta
 * lo dirá aunque el sitio esté bien, y hay que repetirlas aquí o ignorarla.
 */
export function CobroAviso({ nuevos, enlazar = true }: { nuevos: number | null; enlazar?: boolean }) {
  const pago = pagoConfigurado();
  const buzon = operatorMailbox();
  return (
    <>
      {!pago.configurado ? (
        <p className="admin-aviso-cobro" role="alert">
          <strong>Configuración de cobro incompleta.</strong> El sitio muestra «Pago en configuración» a los clientes. En esta
          aplicación faltan o son inválidas: <code>{pago.faltan.join(', ')}</code>.
        </p>
      ) : null}
      {nuevos !== null && nuevos > 0 ? (
        <p className="admin-aviso-cobro" role="status">
          <strong>
            {nuevos === 1 ? '1 pedido nuevo' : `${nuevos} pedidos nuevos`} sin contestar.
          </strong>{' '}
          {enlazar ? <Link href="/admin/pedidos">Ver los pedidos</Link> : null}
          {buzon ? null : (
            <>
              {' '}
              <small>No hay <code>SERVICIOS_CORREO_OPERADOR</code>: este contador es el único aviso.</small>
            </>
          )}
        </p>
      ) : null}
    </>
  );
}
