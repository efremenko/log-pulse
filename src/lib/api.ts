export interface ApiErrorPayload {
  code: string;
  message: string;
  fields?: Record<string, string>;
  reasons?: string[];
  details?: Record<string, string | number | boolean | null>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: Record<string, string>;
  readonly reasons?: string[];
  readonly details?: Record<string, string | number | boolean | null>;

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message || 'Ошибка запроса');
    this.name = 'ApiError';
    this.status = status;
    this.code = payload.code ?? 'UNKNOWN';
    this.fields = payload.fields;
    this.reasons = payload.reasons;
    this.details = payload.details;
  }
}

export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Нет связи с сервером. Проверьте подключение и повторите.' });
  }
  let data: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const payload = (data as { error?: ApiErrorPayload } | null)?.error;
    throw new ApiError(
      response.status,
      payload ?? { code: 'HTTP_ERROR', message: `Ошибка сервера (${response.status}). Повторите попытку.` },
    );
  }
  return data as T;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
