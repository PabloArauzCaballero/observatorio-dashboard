import { Icon } from './icons';
import type { AvisoDeLimite } from '@/lib/limite-mensajes';

/**
 * El aviso de un tope por dirección o de la puerta de los planes.
 *
 * Dice lo que el servidor dijo (cuál tope y cuánto esperar) y lleva a los
 * planes. No ofrece «Reintentar»: repetir el pedido ahora vuelve a dar el mismo
 * 429; hay que esperar el tiempo que dice el mensaje.
 */
export function LimiteAviso({ aviso, suave = false }: { aviso: AvisoDeLimite; suave?: boolean }) {
  return (
    // `suave`: el aviso vive dentro de una región `role="status"` de quien lo usa, y no interrumpe
    // (el mapa de lugares, que además conserva el dibujo); sin ella es una alerta.
    <div className="callout callout-warn" role={suave ? undefined : 'alert'}>
      <Icon name="campana" size={14} /> {aviso.mensaje}{' '}
      <a className="callout-link" href={aviso.planes}>
        Ver los planes
      </a>
    </div>
  );
}
