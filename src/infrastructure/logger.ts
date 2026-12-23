import type { AppLogger } from '@/application/ports';

const FORBIDDEN_KEY_RE =
  /(descript|prompt|response|phone|email|mail|name|text|subject|body|doc|payload|value|contact|address|fio|token|secret|key)/i;
const MAX_STRING_LENGTH = 160;

type Sink = Pick<Console, 'info' | 'warn' | 'error'>;

export interface LogEntry {
  level: 'info' | 'warn' | 'error';
  event: string;
  meta: Record<string, string | number | boolean | null>;
  timestamp: string;
}

function sanitizeMeta(meta: Record<string, unknown> | undefined): Record<string, string | number | boolean | null> {
  const result: Record<string, string | number | boolean | null> = {};
  if (!meta) return result;
  for (const [key, value] of Object.entries(meta)) {
    if (FORBIDDEN_KEY_RE.test(key)) continue;
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = typeof value === 'number' && !Number.isFinite(value) ? null : value;
    } else if (typeof value === 'string') {
      result[key] = value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
    }
  }
  return result;
}

/**
 * Логгер без ПДн: принимает только идентификаторы, этапы, длительности и классы ошибок.
 * Ключи с потенциальными данными (prompt/response/phone/email/name/text/...) отбрасываются.
 */
export function createLogger(sink: Sink = console, entries?: LogEntry[]): AppLogger {
  const write = (level: LogEntry['level'], event: string, meta?: Record<string, unknown>) => {
    const entry: LogEntry = { level, event, meta: sanitizeMeta(meta), timestamp: new Date().toISOString() };
    entries?.push(entry);
    sink[level](JSON.stringify(entry));
  };
  return {
    info: (event, meta) => write('info', event, meta),
    warn: (event, meta) => write('warn', event, meta),
    error: (event, meta) => write('error', event, meta),
  };
}

export const nullLogger: AppLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
