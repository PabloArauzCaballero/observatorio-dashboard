import { adminError, adminOk, coreRefusal, listEvents, operatorForRead } from '@/lib/cuenta/admin';
import { isUuid } from '@/lib/cuenta/puro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** El historial de la cuenta: cambios de plan y de estado, pagos registrados y anulados. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await operatorForRead();
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!isUuid(id)) return adminError(400, 'VALIDATION_ERROR', 'La cuenta no es válida.');

  const result = await listEvents(session, id);
  if (!result.ok) return coreRefusal('listar historial', result);
  return adminOk({ items: result.body.data?.items ?? [] });
}
