import { errorResponse, ok } from '@/app/api/_shared/http';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const details = getRuntime().service.getEventDetails(id);
    return ok(details);
  } catch (error) {
    return errorResponse(error);
  }
}
