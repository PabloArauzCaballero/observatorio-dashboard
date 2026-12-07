// Doble de `@/lib/automotive-study`: 1.200 ofertas.
export async function readAutomotiveStudy() {
  return {
    study: {
      observedAt: '2026-12-01',
      offers: Array.from({ length: 1200 }, (_, i) => ({ id: i, marca: `M${i}` })),
      dealers: [],
      comparisons: [],
      sources: [],
      fleet: { departments: [] },
    },
  };
}
