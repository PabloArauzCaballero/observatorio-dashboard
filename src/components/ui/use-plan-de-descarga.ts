'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { almacenDePlan } from '@/lib/descargas-plan-cliente';
import { politicaDeDescarga, type PoliticaDeDescarga } from '@/lib/descargas-plan';

/**
 * La política de descargas de quien mira la página, compartida por todos los
 * menús «Descargar»: la primera vez que un menú se monta dispara la única
 * llamada a `/api/cuenta/plan` y los demás se suscriben a su resultado.
 *
 * Mientras no llega —y en el servidor, al renderizar— devuelve la política
 * gratuita, que es lo que el servidor aplicaría ante la duda.
 */
export function usePlanDeDescarga(): PoliticaDeDescarga {
  const almacen = almacenDePlan;
  useEffect(() => {
    void almacen().obtener();
  }, [almacen]);
  const codigo = useSyncExternalStore(
    (aviso) => almacen().suscribir(aviso),
    () => almacen().leer(),
    () => null,
  );
  return politicaDeDescarga(codigo);
}
