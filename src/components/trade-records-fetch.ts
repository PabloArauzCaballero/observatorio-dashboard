'use client';

import { useEffect, useState } from 'react';
import { avisoDeError, pedirJson, type AvisoDeLimite } from '@/lib/limite-mensajes';
import type { TradeView } from '@/lib/trade-records';

/**
 * Una lectura de la base aduanera por dirección.
 *
 * Mientras llega la lectura nueva se conserva la anterior —el gráfico se
 * atenúa en vez de vaciarse—, y una dirección `null` es «todavía no hay nada
 * que pedir». Un cambio de dirección cancela la lectura en vuelo: el lector que
 * arrastra el control de años no deja una cola de pedidos que ya no importan.
 */
export function useTradeViews(url: string | null): {
  views: Record<string, TradeView> | null;
  loading: boolean;
  failed: boolean;
  /** Si lo que falló fue el tope por dirección o la puerta de planes, y no una caída. */
  limit: AvisoDeLimite | null;
} {
  const [views, setViews] = useState<Record<string, TradeView> | null>(null);
  const [loading, setLoading] = useState(url !== null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState<AvisoDeLimite | null>(null);

  useEffect(() => {
    if (!url) {
      setLoading(false);
      return;
    }
    const control = new AbortController();
    setLoading(true);
    pedirJson<{ views: Record<string, TradeView> }>(url, { signal: control.signal })
      .then((body) => {
        setViews(body.views);
        setFailed(false);
        setLimit(null);
      })
      .catch((error: unknown) => {
        if ((error as { name?: string }).name === 'AbortError') return;
        setFailed(true);
        setLimit(avisoDeError(error));
      })
      .finally(() => {
        if (!control.signal.aborted) setLoading(false);
      });
    return () => control.abort();
  }, [url]);

  return { views, loading, failed, limit };
}
