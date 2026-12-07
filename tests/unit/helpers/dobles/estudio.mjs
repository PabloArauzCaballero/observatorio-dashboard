// Doble de `@/lib/automotive-study`: 1.200 ofertas (`tamano.ofertas` las cambia, para probar el JSON de la página).
export const tamano = { ofertas: 1200 };
export async function readAutomotiveStudy() {
  return {
    study: {
      observedAt: '2026-12-01',
      offers: Array.from({ length: tamano.ofertas }, (_, i) => ({ id: i, marca: `M${i}` })),
      dealers: [],
      comparisons: [],
      sources: [],
      fleet: { departments: [] },
    },
  };
}
