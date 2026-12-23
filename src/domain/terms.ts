import { addHours, endOfMoscowDay } from './datetime';
import type { TermCode } from './catalogs';

export type { TermCode };

export interface DeadlineResult {
  deadlineAt: Date | null;
  error: 'EXACT_REQUIRED' | 'EXACT_NOT_AFTER_EVENT' | null;
}

/**
 * Расчёт срока устранения. База относительных сроков — время события (eventAt), не «сейчас».
 * Для «Более 48 часов» точного срока нет (deadlineAt = null).
 */
export function computeDeadline(termCode: TermCode, eventAt: Date, exactDeadlineAt?: Date | null): DeadlineResult {
  switch (termCode) {
    case 'H2':
      return { deadlineAt: addHours(eventAt, 2), error: null };
    case 'H4':
      return { deadlineAt: addHours(eventAt, 4), error: null };
    case 'END_OF_DAY':
      return { deadlineAt: endOfMoscowDay(eventAt), error: null };
    case 'H24':
      return { deadlineAt: addHours(eventAt, 24), error: null };
    case 'H48':
      return { deadlineAt: addHours(eventAt, 48), error: null };
    case 'OVER_48':
      return { deadlineAt: null, error: null };
    case 'EXACT': {
      if (!exactDeadlineAt || Number.isNaN(exactDeadlineAt.getTime())) {
        return { deadlineAt: null, error: 'EXACT_REQUIRED' };
      }
      if (exactDeadlineAt.getTime() <= eventAt.getTime()) {
        return { deadlineAt: null, error: 'EXACT_NOT_AFTER_EVENT' };
      }
      return { deadlineAt: exactDeadlineAt, error: null };
    }
    default:
      return { deadlineAt: null, error: 'EXACT_REQUIRED' };
  }
}

/** Поток поставщиков не создаётся только для срока «До 2 часов». */
export function hasSupplierStream(termCode: TermCode): boolean {
  return termCode !== 'H2';
}

export function isDeadlineInclusive(plannedAt: Date, eventAt: Date, deadlineAt: Date | null): boolean {
  if (plannedAt.getTime() < eventAt.getTime()) return false;
  if (deadlineAt && plannedAt.getTime() > deadlineAt.getTime()) return false;
  return true;
}
