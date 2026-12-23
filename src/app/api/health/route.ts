import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return NextResponse.json({ status: 'ok', service: 'LogPulse' }, { headers: { 'Cache-Control': 'no-store' } });
}
