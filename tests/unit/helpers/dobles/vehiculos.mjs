export async function readVehiclePrices() {
  return {
    rows: Array.from({ length: 1200 }, (_, i) => ({ id: i, modelo: `V${i}`, observedAt: '2026-12-01' })),
    catalogOrigin: 'doble',
  };
}
