import type {
  Audience,
  Channel,
  EventStatus,
  EventTypeCode,
  RecipientStatus,
  StreamStatus,
  TermCode,
} from '@/domain/catalogs';
import type { EditorDoc } from '@/domain/editor';
import type { FallbackReason } from '@/domain/messages';
import type { FailureStage } from '@/infrastructure/db/schema';
import type { ValidationIssue } from '@/domain/validation';
import type { FilteredWmsRows, LinkedNumber } from '@/domain/wms';

export interface EventDto {
  id: string;
  objectName: string;
  eventType: EventTypeCode;
  eventAt: string;
  termCode: TermCode;
  exactDeadlineAt: string | null;
  deadlineAt: string | null;
  contactName: string;
  contactPhone: string;
  description: string;
  status: EventStatus;
  authorName: string;
  authorRole: string;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  version: number;
  failure: {
    stage: FailureStage;
    code: string;
    message: string;
    at: string;
  } | null;
}

export interface EventSummaryDto {
  id: string;
  eventAt: string;
  objectName: string;
  eventType: EventTypeCode;
  termCode: TermCode;
  description: string;
  status: EventStatus;
  authorName: string;
  createdAt: string;
  recipientSummary: {
    drivers: number;
    suppliers: number | null;
    includeSuppliers: boolean;
  } | null;
}

export interface SnapshotDto {
  id: string;
  fetchedAt: string;
  status: 'ok' | 'error';
  errorCode: string | null;
  errorMessage: string | null;
  source: string;
  filtered: FilteredWmsRows | null;
  counts: { drivers: number; suppliers: number };
}

export interface FactDto {
  id: string;
  key: string;
  kind: string;
  label: string;
  value: string;
  requiredFor: Audience[];
  optionalFor: Audience[];
}

export interface StreamDto {
  id: string;
  eventId: string;
  audience: Audience;
  channel: Channel;
  status: StreamStatus;
  version: number;
  templateKey: string;
  subjectDoc: EditorDoc | null;
  bodyDoc: EditorDoc;
  finalSubject: string | null;
  finalText: string;
  smsLength: number | null;
  smsSegments: number | null;
  validation: {
    valid: boolean;
    issues: ValidationIssue[];
    smsStatus: 'ok' | 'warning' | 'blocked' | 'not_applicable';
  };
  blockReasons: string[];
  llmUsed: boolean;
  fallbackReason: FallbackReason | null;
  edited: boolean;
  errorMessage: string | null;
  updatedAt: string;
}

export interface RecipientDto {
  id: string;
  streamId: string;
  eventId: string;
  audience: Audience;
  channel: Channel;
  name: string;
  contact: string;
  linked: LinkedNumber[];
  plannedTimes: string[];
  status: RecipientStatus;
  blockReasons: string[];
  /** Итоговый текст с подставленными фактами и персонализацией получателя. */
  personalizedText: string;
  /** Итоговая тема письма (только EMAIL; для SMS — null). */
  personalizedSubject: string | null;
}

export interface EventDetailsDto {
  event: EventDto;
  snapshot: SnapshotDto | null;
  facts: FactDto[];
  streams: StreamDto[];
  recipients: RecipientDto[];
}

export interface ListEventsResponse {
  events: EventSummaryDto[];
}
