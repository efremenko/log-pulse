import { errorResponse, ok, readOptionalJson } from '@/app/api/_shared/http';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const body = await readOptionalJson(req);
    const details = getRuntime().service.confirm(body, id);
    return ok(details);
  } catch (error) {
    return errorResponse(error);
  }
}
