/**
 * Время в LogPulse: все даты хранятся в UTC, весь ввод/вывод — в московском времени.
 * Москва — фиксированный UTC+3 без перехода на летнее время, поэтому смещение — константа.
 */
export const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

export interface MoscowParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function assertValidDate(date: Date, label = 'Дата'): void {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error(`${label}: некорректное значение`);
  }
}

/** Компоненты «настенных часов» Москвы для момента времени. */
export function getMoscowParts(date: Date): MoscowParts {
  assertValidDate(date);
  const shifted = new Date(date.getTime() + MSK_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

/** Перевод московского «настенного» времени в UTC-момент. */
export function moscowPartsToUtc(parts: MoscowParts): Date {
  const { year, month, day, hour, minute, second } = parts;
  const result = new Date(Date.UTC(year, month - 1, day, hour, minute, second) - MSK_OFFSET_MS);
  assertValidDate(result);
  return result;
}

/** Разбор строки `YYYY-MM-DDTHH:mm` (или с секундами) как московского времени. */
export function parseMoscowDateTimeInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s ?? '0');
  if (
    year < 2000 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const date = moscowPartsToUtc({ year, month, day, hour, minute, second });
  // Проверка, что календарь не «перекатился» (например, 31 февраля).
  const check = getMoscowParts(date);
  if (
    check.year !== year ||
    check.month !== month ||
    check.day !== day ||
    check.hour !== hour ||
    check.minute !== minute
  ) {
    return null;
  }
  return date;
}

export function parseMoscowDateAndTime(dateValue: string, timeValue: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue.trim()) || !/^\d{2}:\d{2}$/.test(timeValue.trim())) {
    return null;
  }
  return parseMoscowDateTimeInput(`${dateValue.trim()}T${timeValue.trim()}`);
}

export function startOfMoscowDay(date: Date): Date {
  const p = getMoscowParts(date);
  return moscowPartsToUtc({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0, second: 0 });
}

/** Последняя секунда московских суток: 23:59:59.000 (включительно). */
export function endOfMoscowDay(date: Date): Date {
  return new Date(startOfMoscowDay(date).getTime() + 24 * 60 * 60 * 1000 - 1000);
}

export function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

export function formatMoscowDate(date: Date): string {
  const p = getMoscowParts(date);
  return `${pad2(p.day)}.${pad2(p.month)}.${p.year}`;
}

export function formatMoscowTime(date: Date): string {
  const p = getMoscowParts(date);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

export function formatMoscowDateTime(date: Date): string {
  return `${formatMoscowDate(date)} ${formatMoscowTime(date)}`;
}

export function formatMoscowDateTimeLong(date: Date): string {
  return `${formatMoscowDate(date)}, ${formatMoscowTime(date)} (МСК)`;
}

export function formatMoscowTimeLong(date: Date): string {
  return `${formatMoscowTime(date)} (МСК)`;
}

/** Значение для `<input type="datetime-local">` в московском времени. */
export function formatMoscowInputValue(date: Date): string {
  const p = getMoscowParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

export function moscowDateInputValue(date: Date): string {
  const p = getMoscowParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function moscowTimeInputValue(date: Date): string {
  const p = getMoscowParts(date);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** Пресеты периода для фильтра списка событий (в московском времени). */
export type PeriodPreset = 'all' | 'today' | '7d' | '30d';

export function periodRange(preset: PeriodPreset, now: Date): { from: Date | null; to: Date | null } {
  const todayStart = startOfMoscowDay(now);
  const dayMs = 24 * 60 * 60 * 1000;
  switch (preset) {
    case 'today':
      return { from: todayStart, to: new Date(todayStart.getTime() + dayMs - 1) };
    case '7d':
      return { from: new Date(todayStart.getTime() - 6 * dayMs), to: new Date(todayStart.getTime() + dayMs - 1) };
    case '30d':
      return { from: new Date(todayStart.getTime() - 29 * dayMs), to: new Date(todayStart.getTime() + dayMs - 1) };
    default:
      return { from: null, to: null };
  }
}

/** Нормализация российского телефона: +7 XXX XXX-XX-XX либо null. */
export function normalizeRussianPhone(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  let normalized = '';
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) {
    normalized = `7${digits.slice(1)}`;
  } else if (digits.length === 10 && digits.startsWith('9')) {
    normalized = `7${digits}`;
  } else if (digits.length === 11 && digits.startsWith('7')) {
    normalized = digits;
  }
  if (!/^7\d{10}$/.test(normalized)) return null;
  return `+7 ${normalized.slice(1, 4)} ${normalized.slice(4, 7)}-${normalized.slice(7, 9)}-${normalized.slice(9, 11)}`;
}

export function normalizePhoneDigits(input: string): string {
  const digits = input.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('8')) return `7${digits.slice(1)}`;
  if (digits.length === 10) return `7${digits}`;
  return digits;
}
