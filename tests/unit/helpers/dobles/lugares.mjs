// Doble de `@/lib/places`: 5.200 lugares, más que el tope de Analista (5.000).
const lugares = Array.from({ length: 5200 }, (_, i) => ({
  placeId: `L${i}`,
  city: 'Santa Cruz',
  name: `Lugar ${i}`,
  entityGroup: 'g',
  entityFamily: 'f',
  zone: 'z',
  address: 'a',
  brand: null,
  latitude: -17.8,
  longitude: -63.1,
  isRegulated: false,
  officialValidationSource: null,
  confidence: 0.5,
  qualityGrade: 'B',
  positionMethod: 'x',
}));

export async function readPlacesForExport() {
  return lugares;
}

export async function readPlaces(_ciudades, _familias, limite) {
  return { places: lugares.slice(0, limite), total: lugares.length };
}

// Como `readPlacesForExportChecked` de verdad: lee hasta `limite` (el techo por omision son 60.000)
// e informa si dejo lugares fuera.
export const EXPORT_PLACE_LIMIT = 60_000;

export async function readPlacesForExportChecked(_ciudades, _familias, limite = EXPORT_PLACE_LIMIT) {
  const leidos = lugares.slice(0, Math.min(limite, EXPORT_PLACE_LIMIT));
  return { places: leidos, truncated: lugares.length > leidos.length };
}
