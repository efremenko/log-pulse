import { errorResponse, ok, readJson } from '@/app/api/_shared/http';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url);
    const query: Record<string, string | undefined> = {
      period: url.searchParams.get('period') ?? undefined,
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      type: url.searchParams.get('type') ?? undefined,
    };
    const events = getRuntime().service.listEvents(query);
    return ok({ events });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const body = await readJson(req);
    const details = getRuntime().service.createOrUpdateEvent(body);
    return ok(details);
  } catch (error) {
    return errorResponse(error);
  }
}
