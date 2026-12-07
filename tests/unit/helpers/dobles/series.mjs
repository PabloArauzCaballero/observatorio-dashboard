// Doble de `@/lib/series`: series de 1.200 puntos fechados, más que cualquier tope por plan de filas.
const N = 1200;
const dia = (i) => new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

export async function readObservatory() {
  const puntos = Array.from({ length: N }, (_, i) => ({
    date: dia(i),
    aggregation: 'MEDIAN',
    value: 6.9 + i / 1000,
    spread: 0.1,
    venues: 3,
    changePercent: 0,
  }));
  return { series: new Map([['FX_OFFICIAL_USD_BOB:buy', puntos]]) };
}
export const readMacroAnnual = async () => [];
export const readBoliviaPanel = async () => [];
export const readCompanyFilings = async () => [];
export const readPressPage = async () => ({ articles: [] });
export const readTermMonths = async () => [];
export const readWorldBoard = async () => [];
export const isUnaffordableRead = () => false;
