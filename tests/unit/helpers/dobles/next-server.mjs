// Doble mínimo de `next/server`: lo que usa `/api/transporte/precios`.
export class NextRequest extends Request {
  get nextUrl() {
    return new URL(this.url);
  }
}
export const NextResponse = { json: (cuerpo, init) => Response.json(cuerpo, init) };
