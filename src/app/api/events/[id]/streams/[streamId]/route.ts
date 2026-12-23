import { errorResponse, ok, readJson } from '@/app/api/_shared/http';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; streamId: string }> },
): Promise<Response> {
  try {
    const { id, streamId } = await context.params;
    const body = await readJson(req);
    const details = getRuntime().service.updateStream(body, id, streamId);
    return ok(details);
  } catch (error) {
    return errorResponse(error);
  }
}
