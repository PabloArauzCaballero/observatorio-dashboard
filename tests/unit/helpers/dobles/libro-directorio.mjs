// Doble del libro de Excel: escribe una línea por empresa, para contar lo que salió.
export async function writeBusinessDirectoryWorkbook(stream, rows, meta) {
  stream.write(`NOTA:${meta.note}\n`);
  for (const fila of rows) stream.write(`${fila.id}\n`);
  stream.end();
}
