'use client';

import { useState } from 'react';
import { AbiNewsExplorer } from './abi-news-explorer';
import { BbvYieldsPanel } from './bbv-yields-panel';
import { FilingExplorer } from './filing-explorer';
import { OnOpenNotice, useOnOpen } from './on-open';
import type { CompanyFiling } from '@/lib/series';

type View = 'rates' | 'filings' | 'news';

const VIEWS: ReadonlyArray<readonly [View, string]> = [
  ['rates', 'Bonos y tasas de rendimiento'],
  ['filings', 'Hechos relevantes BBV'],
  ['news', 'Noticias ABI'],
];

export function BbvCompanyPage() {
  const [view, setView] = useState<View>('rates');
  const [issuer, setIssuer] = useState('');
  return (
    <>
      <div className="chips bbv-switch" role="group" aria-label="Información de la bolsa de valores">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={view === id ? 'chip chip-on' : 'chip'}
            aria-pressed={view === id}
            onClick={() => {
              setIssuer('');
              setView(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'rates' ? (
        <BbvYieldsPanel />
      ) : view === 'news' ? (
        <AbiNewsExplorer key={issuer} initialIssuer={issuer} />
      ) : (
        <Filings
          onReadNews={(code) => {
            setIssuer(code);
            setView('news');
          }}
        />
      )}
    </>
  );
}
function Filings({ onReadNews }: { onReadNews: (code: string) => void }) {
  const { payload, failed } = useOnOpen<{ filings: CompanyFiling[] }>('/api/empresas');
  if (!payload)
    return (
      <OnOpenNotice what="los hechos relevantes de la Bolsa Boliviana de Valores" failed={failed} />
    );
  if (!payload.filings.length)
    return <div className="callout">Todavía no hay hechos relevantes cargados.</div>;
  return <FilingExplorer filings={payload.filings} onReadNews={onReadNews} />;
}
