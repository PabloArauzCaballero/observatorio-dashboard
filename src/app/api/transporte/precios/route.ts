import { NextRequest, NextResponse } from 'next/server';
import fuels from '@/data/fuel-prices.json';
import fares from '@/data/passenger-fares.json';
import { celdaEntrecomillada } from '@/lib/csv-seguro';
import { FILAS_JSON_SIN_PUERTA, conTopeDePuerta, cortarPorPlan } from '@/lib/descargas-plan';
import { descargaDeAbono } from '@/lib/descargas-plan-servidor';
import { puertaDeDescarga } from '@/lib/rodeo';
import { RODEO } from '@/lib/rodeo-constantes';
import { readVehiclePrices } from '@/lib/vehicle-prices';

/** Public, versioned snapshots behind the three price views. Source URLs stay in each row. */
export async function GET(request: NextRequest) {
  const dataset = request.nextUrl.searchParams.get('conjunto');
  // Solo la DESCARGA pasa por la puerta (sin plan, un tope por dirección); la vista de la página sigue libre.
  let gate = request.nextUrl.searchParams.get('formato') === 'csv' ? await puertaDeDescarga(request, RODEO.transportePrecios) : null;
  if (gate && !gate.ok) return gate.response;
  let served = 0;
  try {
  const vehicleRead = dataset === 'vehiculos' ? await readVehiclePrices() : null;
  const rows = vehicleRead?.rows ?? (dataset === 'carburantes' ? fuels : dataset === 'pasajes' ? fares : null);
  if (!rows) return NextResponse.json({ error: 'El conjunto de datos debe ser «vehiculos», «carburantes» o «pasajes».' }, { status: 400 });
  const observedAt = dataset === 'vehiculos'
    ? vehicleRead?.rows.reduce((latest, row) => row.observedAt > latest ? row.observedAt : latest, '') ?? ''
    : '2026-10-03';
  if (request.nextUrl.searchParams.get('formato') === 'csv') {
    // El tope es el del plan vigente (sin plan, quinientas filas), y una columna `aviso` que lo dice.
    const descarga = descargaDeAbono(gate?.suscriptor ?? null);
    const cut = cortarPorPlan(rows as Record<string, unknown>[], conTopeDePuerta(descarga.politica, gate?.tope ?? null), { orden: 'cabeza' });
    const note = cut.nota;
    served = cut.filas.length;
    descarga.anotar();
    const records: Record<string, unknown>[] = note ? cut.filas.map(row => ({ ...row, aviso: note })) : cut.filas;
    const columns = Object.keys(records[0] ?? {});
    // La neutralización de fórmulas es la del sitio (`lib/csv-seguro.ts`); aquí todo va entre comillas.
    const safe = (value: unknown) => celdaEntrecomillada(value == null ? '' : String(value));
    const csv = '\uFEFF' + [columns.join(';'), ...records.map(row => columns.map(column => safe(row[column])).join(';'))].join('\r\n');
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="transporte-${dataset}-${observedAt || 'sin-datos'}.csv"`,
        // El archivo cambia con la cookie del plan: una caché compartida le serviría el completo a quien no pagó.
        'Cache-Control': 'private, no-store',
      },
    });
  }
  const origen = vehicleRead ? { catalogOrigin: vehicleRead.catalogOrigin } : {};
  // El JSON es la FUENTE DE LA PÁGINA (vista pública, sin puerta) mientras quepa en el tope gratis;
  // pasado ese tamaño ya es un archivo entero y se trata como el CSV: puerta por dirección y corte por plan.
  if (rows.length <= FILAS_JSON_SIN_PUERTA) {
    return NextResponse.json({ observedAt, dataset, count: rows.length, rows, ...origen }, { headers: { 'Cache-Control': 'public, max-age=3600' } });
  }
  const puertaJson = await puertaDeDescarga(request, RODEO.transportePrecios);
  if (!puertaJson.ok) return puertaJson.response;
  gate = puertaJson; // solo una puerta abierta se salda en el `finally`
  const descarga = descargaDeAbono(puertaJson.suscriptor);
  const cut = cortarPorPlan(rows as Record<string, unknown>[], conTopeDePuerta(descarga.politica, puertaJson.tope), { orden: 'cabeza' });
  served = cut.filas.length;
  descarga.anotar();
  return NextResponse.json({ observedAt, dataset, count: cut.filas.length, total: cut.total, rows: cut.filas, ...(cut.nota ? { aviso: cut.nota } : {}), ...origen }, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
  } finally {
    // Lo reservado antes de leer se salda con lo que de verdad se sirvió (nada si falló).
    gate?.saldar(served);
  }
}
