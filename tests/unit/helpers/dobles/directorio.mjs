// Doble de `@/lib/business-directory`: 1.200 empresas, de fuente redistribuible.
export async function readBusinessDirectoryForExport() {
  const rows = Array.from({ length: 1200 }, (_, i) => ({ id: `E${i}`, name: `Empresa ${i}` }));
  return { rows, meta: { redistributable: true, note: 'nota de fuente' } };
}
