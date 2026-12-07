import 'server-only';
import { statSync } from 'node:fs';
import path from 'node:path';
import { pagoEstado, type PagoEstado } from './cobro-puro';

/**
 * Si un archivo de `public/` existe de verdad. La ruta ya viene relativa y sin
 * `..` (ver `rutaPublicaDeQr`); aun así se comprueba que no salga de `public/`.
 * En el contenedor `public/` queda junto a `server.js`, que es el directorio de
 * trabajo del proceso.
 */
function existeEnPublic(rutaRelativa: string): boolean {
  const base = path.resolve(process.cwd(), 'public');
  const completa = path.resolve(base, rutaRelativa);
  if (!completa.startsWith(base + path.sep)) return false;
  try {
    return statSync(completa).isFile();
  } catch {
    return false;
  }
}

/**
 * Los datos de pago de este despliegue, leídos del entorno en cada pedido: un
 * cambio de variable en Coolify se ve tras reiniciar, sin recompilar. El estado
 * es serializable, así que pasa tal cual a los componentes del navegador; lo
 * que sale ahí son datos que el cliente debe ver de todos modos para pagar.
 *
 * Si el QR es un archivo del sitio (`/cobro/…`) y no está en `public/`, el pago
 * queda «en configuración»: mejor eso que una imagen rota.
 */
export function pagoConfigurado(): PagoEstado {
  return pagoEstado(process.env, existeEnPublic);
}

/**
 * Quién recibe el aviso de cada pedido nuevo. Sin esta variable el aviso no
 * sale por correo y el operador lo ve como contador en «Clientes» y «Pedidos».
 */
export function operatorMailbox(): string | null {
  const correo = (process.env.SERVICIOS_CORREO_OPERADOR ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(correo) ? correo : null;
}

/** Cuántos acuses por correo se mandan en un día en total, de cualquier dirección. Configurable. */
export function acusesPorDia(): number {
  const valor = Number.parseInt(process.env.SERVICIOS_ACUSES_POR_DIA ?? '', 10);
  return Number.isFinite(valor) && valor > 0 ? Math.min(valor, 100_000) : 200;
}
