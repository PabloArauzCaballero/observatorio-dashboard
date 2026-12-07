// Doble de `@/lib/abi-news`: 1.200 noticias con la forma que lee `abiCsv`.
export async function readAbiNews() {
  const articles = Array.from({ length: 1200 }, (_, i) => ({
    key: `N${i}`,
    publicationDay: '2026-01-01',
    title: `Noticia ${i}`,
    mentions: [],
    topics: [],
    edition: 'CURRENT',
    dateQuality: 'EXACT',
    url: 'https://x',
    evidenceSha256: 'a',
  }));
  return { articles, total: articles.length };
}
