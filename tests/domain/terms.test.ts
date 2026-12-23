import { describe, expect, it } from 'vitest';
import {
  addHours,
  endOfMoscowDay,
  formatMoscowDateTime,
  formatMoscowDate,
  formatMoscowTime,
  normalizeRussianPhone,
  parseMoscowDateTimeInput,
  periodRange,
  startOfMoscowDay,
} from '@/domain/datetime';
import { computeDeadline, hasSupplierStream, isDeadlineInclusive } from '@/domain/terms';

const at = (iso: string) => new Date(iso);

describe('computeDeadline: сроки отсчитываются от eventAt', () => {
  const eventAt = at('2026-03-10T07:00:00.000Z'); // 10:00 МСК

  it('H2 = +2 часа', () => {
    expect(computeDeadline('H2', eventAt).deadlineAt?.toISOString()).toBe('2026-03-10T09:00:00.000Z');
  });

  it('H4 = +4 часа', () => {
    expect(computeDeadline('H4', eventAt).deadlineAt?.toISOString()).toBe('2026-03-10T11:00:00.000Z');
  });

  it('END_OF_DAY = 23:59:59 МСК дня события', () => {
    expect(computeDeadline('END_OF_DAY', eventAt).deadlineAt?.toISOString()).toBe('2026-03-10T20:59:59.000Z');
  });

  it('H24 = +24 часа', () => {
    expect(computeDeadline('H24', eventAt).deadlineAt?.toISOString()).toBe('2026-03-11T07:00:00.000Z');
  });

  it('H48 = +48 часов', () => {
    expect(computeDeadline('H48', eventAt).deadlineAt?.toISOString()).toBe('2026-03-12T07:00:00.000Z');
  });

  it('OVER_48 = без точной даты', () => {
    const result = computeDeadline('OVER_48', eventAt);
    expect(result.deadlineAt).toBeNull();
    expect(result.error).toBeNull();
  });

  it('EXACT = указанная дата, если она позже события', () => {
    const exact = at('2026-03-12T15:30:00.000Z');
    const result = computeDeadline('EXACT', eventAt, exact);
    expect(result.deadlineAt?.toISOString()).toBe(exact.toISOString());
    expect(result.error).toBeNull();
  });

  it('EXACT без даты — ошибка EXACT_REQUIRED', () => {
    expect(computeDeadline('EXACT', eventAt, null).error).toBe('EXACT_REQUIRED');
  });

  it('EXACT равный или раньше eventAt — ошибка EXACT_NOT_AFTER_EVENT', () => {
    expect(computeDeadline('EXACT', eventAt, eventAt).error).toBe('EXACT_NOT_AFTER_EVENT');
    expect(computeDeadline('EXACT', eventAt, new Date(eventAt.getTime() - 1)).error).toBe('EXACT_NOT_AFTER_EVENT');
  });

  it('END_OF_DAY в 23:30 МСК того же дня = 23:59:59 МСК', () => {
    const late = at('2026-03-10T20:30:00.000Z');
    expect(computeDeadline('END_OF_DAY', late).deadlineAt?.toISOString()).toBe('2026-03-10T20:59:59.000Z');
  });

  it('END_OF_DAY в 00:00:01 МСК = конец тех же суток', () => {
    const early = at('2026-03-09T21:00:01.000Z');
    expect(computeDeadline('END_OF_DAY', early).deadlineAt?.toISOString()).toBe('2026-03-10T20:59:59.000Z');
  });

  it('поток поставщиков не создаётся только для H2', () => {
    expect(hasSupplierStream('H2')).toBe(false);
    for (const term of ['H4', 'END_OF_DAY', 'H24', 'H48', 'OVER_48', 'EXACT'] as const) {
      expect(hasSupplierStream(term)).toBe(true);
    }
  });
});

describe('окно срока: верхняя граница включается', () => {
  const eventAt = at('2026-03-10T07:00:00.000Z');
  const deadline = addHours(eventAt, 2);

  it('plannedAt = eventAt включается', () => {
    expect(isDeadlineInclusive(eventAt, eventAt, deadline)).toBe(true);
  });
  it('plannedAt = deadline включается', () => {
    expect(isDeadlineInclusive(deadline, eventAt, deadline)).toBe(true);
  });
  it('plannedAt = deadline + 1 мс исключается', () => {
    expect(isDeadlineInclusive(new Date(deadline.getTime() + 1), eventAt, deadline)).toBe(false);
  });
  it('plannedAt = eventAt − 1 мс исключается', () => {
    expect(isDeadlineInclusive(new Date(eventAt.getTime() - 1), eventAt, deadline)).toBe(false);
  });
  it('для OVER_48 (deadline = null) включаются все plannedAt >= eventAt', () => {
    expect(isDeadlineInclusive(eventAt, eventAt, null)).toBe(true);
    expect(isDeadlineInclusive(new Date(eventAt.getTime() + 365 * 86_400_000), eventAt, null)).toBe(true);
    expect(isDeadlineInclusive(new Date(eventAt.getTime() - 1), eventAt, null)).toBe(false);
  });
});

describe('московское время (UTC+3, без DST)', () => {
  it('форматирует DD.MM.YYYY HH:MM в МСК независимо от UTC', () => {
    const date = at('2026-12-31T21:05:00.000Z');
    expect(formatMoscowDate(date)).toBe('01.01.2027');
    expect(formatMoscowTime(date)).toBe('00:05');
    expect(formatMoscowDateTime(date)).toBe('01.01.2027 00:05');
  });

  it('июль и январь имеют одинаковое смещение UTC+3', () => {
    expect(formatMoscowDateTime(at('2026-07-01T00:00:00.000Z'))).toBe('01.07.2026 03:00');
    expect(formatMoscowDateTime(at('2026-01-01T00:00:00.000Z'))).toBe('01.01.2026 03:00');
  });

  it('startOfMoscowDay и endOfMoscowDay дают границы суток МСК', () => {
    const date = at('2026-03-10T20:30:00.000Z'); // 23:30 МСК 10 марта
    expect(startOfMoscowDay(date).toISOString()).toBe('2026-03-09T21:00:00.000Z');
    expect(endOfMoscowDay(date).toISOString()).toBe('2026-03-10T20:59:59.000Z');
  });

  it('parseMoscowDateTimeInput трактует строку как МСК и отклоняет несуществующие даты', () => {
    expect(parseMoscowDateTimeInput('2026-03-10T10:00')?.toISOString()).toBe('2026-03-10T07:00:00.000Z');
    expect(parseMoscowDateTimeInput('2026-02-30T10:00')).toBeNull();
    expect(parseMoscowDateTimeInput('2026-03-10 10:00')).not.toBeNull();
    expect(parseMoscowDateTimeInput('10.03.2026 10:00')).toBeNull();
  });

  it('periodRange: today/7d/30d в московских сутках', () => {
    const now = at('2026-03-10T07:00:00.000Z'); // 10.03.2026 10:00 МСК
    expect(periodRange('today', now).from?.toISOString()).toBe('2026-03-09T21:00:00.000Z');
    expect(periodRange('today', now).to?.toISOString()).toBe('2026-03-10T20:59:59.999Z');
    expect(periodRange('7d', now).from?.toISOString()).toBe('2026-03-03T21:00:00.000Z');
    expect(periodRange('30d', now).from?.toISOString()).toBe('2026-02-08T21:00:00.000Z');
    expect(periodRange('all', now)).toEqual({ from: null, to: null });
  });

  it('normalizeRussianPhone принимает 8/7/+7 и 10 цифр с 9', () => {
    expect(normalizeRussianPhone('8 (900) 123-45-67')).toBe('+7 900 123-45-67');
    expect(normalizeRussianPhone('+7 900 123 45 67')).toBe('+7 900 123-45-67');
    expect(normalizeRussianPhone('9001234567')).toBe('+7 900 123-45-67');
    expect(normalizeRussianPhone('12345')).toBeNull();
    expect(normalizeRussianPhone('+1 900 123-45-67')).toBeNull();
  });
});
