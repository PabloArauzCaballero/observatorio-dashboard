// `tamano.filas` lo cambia una prueba (los datos reales de hoy son 36 filas).
export const tamano = { filas: 1200 };
export async function readVehiclePrices() {
  return {
    rows: Array.from({ length: tamano.filas }, (_, i) => ({ id: i, modelo: `V${i}`, observedAt: '2026-12-01' })),
    catalogOrigin: 'doble',
  };
}
