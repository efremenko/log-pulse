import type { EventStatus } from './catalogs';

const MUTABLE_STEP1_STATUSES: EventStatus[] = ['draft', 'error', 'blocked', 'on_review'];
const CANCELLABLE_STATUSES: EventStatus[] = ['draft', 'on_review', 'blocked', 'error', 'cancelled'];
const GENERATABLE_STATUSES: EventStatus[] = ['draft', 'error', 'blocked', 'on_review'];
const STREAM_EDITABLE_STATUSES: EventStatus[] = ['on_review', 'blocked'];

export function canEditStep1(status: EventStatus): boolean {
  return MUTABLE_STEP1_STATUSES.includes(status);
}

export function canGenerate(status: EventStatus): boolean {
  return GENERATABLE_STATUSES.includes(status);
}

export function canEditStreams(status: EventStatus): boolean {
  return STREAM_EDITABLE_STATUSES.includes(status);
}

export function canConfirm(status: EventStatus): boolean {
  return status === 'on_review';
}

export function canCancel(status: EventStatus): boolean {
  return CANCELLABLE_STATUSES.includes(status);
}

export function isReadOnlyStatus(status: EventStatus): boolean {
  return status === 'confirmed' || status === 'cancelled';
}

/** Статус события по состояниям потоков и получателей. */
export function deriveReviewStatus(input: {
  anyStreamBlocked: boolean;
  requiredRecipientsMissing: boolean;
}): 'on_review' | 'blocked' {
  return input.anyStreamBlocked || input.requiredRecipientsMissing ? 'blocked' : 'on_review';
}
