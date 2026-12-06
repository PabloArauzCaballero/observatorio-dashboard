import 'server-only';
import { pagoEstado, type PagoEstado } from './cobro-puro';

/**
 * Los datos de pago de este despliegue, leídos del entorno en cada pedido: un
 * cambio de variable en Coolify se ve tras reiniciar, sin recompilar. El estado
 * es serializable, así que pasa tal cual a los componentes del navegador; lo
 * que sale ahí son datos que el cliente debe ver de todos modos para pagar.
 */
export function pagoConfigurado(): PagoEstado {
  return pagoEstado(process.env);
}

/**
 * Quién recibe el aviso de cada pedido nuevo. Sin esta variable el aviso no
 * sale por correo y el operador lo ve como contador en «Clientes» y «Pedidos».
 */
export function operatorMailbox(): string | null {
  const correo = (process.env.SERVICIOS_CORREO_OPERADOR ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(correo) ? correo : null;
}
