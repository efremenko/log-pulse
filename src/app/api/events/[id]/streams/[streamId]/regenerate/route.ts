import { errorResponse, ok, readOptionalJson } from '@/app/api/_shared/http';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; streamId: string }> },
): Promise<Response> {
  try {
    const { id, streamId } = await context.params;
    const body = await readOptionalJson(req);
    const details = await getRuntime().service.regenerateStream(body, id, streamId);
    return ok(details);
  } catch (error) {
    return errorResponse(error);
  }
}
