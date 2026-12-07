'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  directoryApiUrl,
  directoryExcelUrl,
  directoryUnavailableMessage,
  type BusinessDirectoryFilters,
  type BusinessDirectoryPage,
} from '@/lib/business-directory-contract';
import { CompanyLogo } from './company-logo';
import { LimiteAviso } from './limite-aviso';
import { avisoDeError, pedirJson, type AvisoDeLimite } from '@/lib/limite-mensajes';
import styles from './business.module.css';
import { Panel } from '@/components/ui/panel';

const say = (value: number): string => value.toLocaleString('es-BO');

export function BusinessDirectoryPanel() {
  const [filters, setFilters] = useState<BusinessDirectoryFilters>({ page: 1 });
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<BusinessDirectoryPage | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  /** Si lo que falló fue el tope por dirección y no una caída: no se ofrece reintentar. */
  const [limit, setLimit] = useState<AvisoDeLimite | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    void pedirJson<BusinessDirectoryPage>(directoryApiUrl(filters), { signal: controller.signal })
      .then((payload) => {
        setResult(payload);
        setLimit(null);
        setStatus('ready');
      })
      .catch((error: unknown) => {
        if ((error as { name?: string }).name === 'AbortError') return;
        setLimit(avisoDeError(error));
        setStatus('error');
      });
    return () => controller.abort();
  }, [attempt, filters]);

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setFilters((current) => ({ ...current, search, page: 1 }));
  };
  const pageCount = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  const maxTerm = Math.max(...(result?.terms.map((term) => term.value) ?? [1]));

  return (
    <Panel
      id="tejido-directorio"
      title="Directorio de empresas del registro de comercio (cantidad de empresas)"
      lede="Nombre, ubicación y dirección declarada de empresas inscritas en el Servicio Plurinacional de Registro de Comercio (SEPREC). La cobertura es parcial: la base oficial completa se solicita al SEPREC mediante el Trámite 58."
      meta={result ? `${say(result.total)} coincidencias` : undefined}
      source="Servicio Plurinacional de Registro de Comercio (SEPREC), directorio parcial de empresas"
      extraDownloads={[
        {
          etiqueta: 'Todas las empresas filtradas',
          nota: 'Excel',
          href: directoryExcelUrl(filters),
        },
      ]}
    >
      {status === 'error' && limit ? (
        <LimiteAviso aviso={limit} />
      ) : status === 'error' ? (
        <div className="callout" role="status">
          {directoryUnavailableMessage()}{' '}
          <button type="button" className="chip" onClick={() => setAttempt((value) => value + 1)}>
            Reintentar
          </button>
        </div>
      ) : null}

      {result ? (
        <>
          <div className={styles.directorySummary}>
            <span>
              Cobertura {result.meta.coverage.toLocaleLowerCase('es')} ·{' '}
              {say(result.meta.availableRecords)} registros disponibles
            </span>
            <span>
              {result.meta.cutDate
                ? `Corte ${new Date(result.meta.cutDate).toLocaleDateString('es-BO')}`
                : 'Corte no declarado por la fuente'}
            </span>
          </div>

          <form className={styles.directoryFilters} onSubmit={submitSearch}>
            <label>
              <span>Nombre</span>
              <input
                type="search"
                value={search}
                placeholder="Buscar empresa"
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label>
              <span>Departamento</span>
              <select
                value={filters.department ?? ''}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    department: event.target.value,
                    municipality: '',
                    page: 1,
                  }))
                }
              >
                <option value="">Todos</option>
                {result.meta.departments.map((department) => (
                  <option key={department} value={department}>
                    {department}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Municipio</span>
              <select
                value={filters.municipality ?? ''}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    municipality: event.target.value,
                    page: 1,
                  }))
                }
              >
                <option value="">Todos</option>
                {result.meta.municipalities.map((municipality) => (
                  <option key={municipality} value={municipality}>
                    {municipality}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="chip chip-on">
              Buscar
            </button>
          </form>

          {result.terms.length ? (
            <div className={styles.wordCloudBlock}>
              <div className={styles.subhead}>
                Palabras más repetidas en los nombres de empresas
              </div>
              <div
                className={styles.wordCloud}
                aria-label="Nube de palabras de nombres empresariales"
              >
                {result.terms.map((term) => {
                  const selected = filters.word === term.term;
                  const scale = 0.82 + (term.value / maxTerm) * 1.05;
                  return (
                    <button
                      key={term.term}
                      type="button"
                      className={selected ? styles.wordOn : styles.word}
                      style={{ fontSize: `${scale}rem` }}
                      aria-pressed={selected}
                      title={`${say(term.value)} empresas`}
                      onClick={() =>
                        setFilters((current) => ({
                          ...current,
                          word: selected ? '' : term.term,
                          page: 1,
                        }))
                      }
                    >
                      {term.label} <small>{say(term.value)}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {status === 'loading' ? <p className={styles.foot}>Actualizando directorio…</p> : null}
          <div className="table-wrap">
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Registro</th>
                  <th>Nombre</th>
                  <th>Departamento</th>
                  <th>Municipio</th>
                  <th>Dirección declarada</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((company) => (
                  <tr key={company.placeId}>
                    <td>{company.registrationId}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <CompanyLogo slug={company.placeId} name={company.name} size={24} />
                        <strong>{company.name}</strong>
                      </div>
                    </td>
                    <td>{company.department ?? '—'}</td>
                    <td>{company.municipality ?? '—'}</td>
                    <td>{company.address ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!result.rows.length ? (
            <div className="callout">No hay empresas que coincidan con estos filtros.</div>
          ) : null}

          <div className={styles.directoryPager} aria-label="Paginación del directorio">
            <button
              type="button"
              className="chip"
              disabled={result.page <= 1}
              onClick={() =>
                setFilters((current) => ({ ...current, page: Math.max(1, result.page - 1) }))
              }
            >
              Anterior
            </button>
            <span>
              Página {result.page} de {pageCount}
            </span>
            <button
              type="button"
              className="chip"
              disabled={result.page >= pageCount}
              onClick={() =>
                setFilters((current) => ({
                  ...current,
                  page: Math.min(pageCount, result.page + 1),
                }))
              }
            >
              Siguiente
            </button>
          </div>
          <p className={styles.foot}>
            {result.meta.note} {result.meta.licence}.
          </p>
        </>
      ) : status === 'loading' ? (
        <div className="callout" role="status">
          Cargando el directorio de empresas…
        </div>
      ) : null}
    </Panel>
  );
}
