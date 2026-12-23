import { NextResponse } from 'next/server';
import { AppError } from '@/application/errors';
import { getRuntime } from '@/infrastructure/container';

export function ok<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof AppError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields ? { fields: error.fields } : {}),
          ...(error.reasons ? { reasons: error.reasons } : {}),
          ...(error.meta ? { details: error.meta } : {}),
        },
      },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  // Не раскрываем стектрейсы, тексты исключений и данные запроса.
  const name = error instanceof Error ? error.name : 'UnknownError';
  try {
    getRuntime().logger.error('api_internal_error', { code: name });
  } catch {
    // логгер недоступен — не раскрываем детали клиенту
  }
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервера. Повторите попытку.' } },
    { status: 500, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    const text = await req.text();
    if (!text.trim()) throw new Error('empty');
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Некорректный JSON в теле запроса');
  }
}

export async function readOptionalJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Некорректный JSON в теле запроса');
  }
}
