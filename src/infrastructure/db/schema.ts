import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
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
import type { FactKind } from '@/domain/facts';
import type { FallbackReason } from '@/domain/messages';
import type { LinkedNumber, WmsDataset, FilteredWmsRows } from '@/domain/wms';
import type { ValidationIssue } from '@/domain/validation';

export type FailureStage = 'wms' | 'generation';

export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    objectName: text('object_name').notNull(),
    eventType: text('event_type').$type<EventTypeCode>().notNull(),
    eventAt: integer('event_at').notNull(),
    termCode: text('term_code').$type<TermCode>().notNull(),
    exactDeadlineAt: integer('exact_deadline_at'),
    deadlineAt: integer('deadline_at'),
    contactName: text('contact_name').notNull(),
    contactPhone: text('contact_phone').notNull(),
    description: text('description').notNull(),
    status: text('status').$type<EventStatus>().notNull(),
    authorName: text('author_name').notNull(),
    authorRole: text('author_role').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    confirmedAt: integer('confirmed_at'),
    cancelledAt: integer('cancelled_at'),
    version: integer('version').notNull().default(1),
    failureStage: text('failure_stage').$type<FailureStage>(),
    failureCode: text('failure_code'),
    failureMessage: text('failure_message'),
    failureAt: integer('failure_at'),
  },
  (table) => [index('events_event_at_idx').on(table.eventAt)],
);

export const wmsSnapshots = sqliteTable(
  'wms_snapshots',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    fetchedAt: integer('fetched_at').notNull(),
    status: text('status').$type<'ok' | 'error'>().notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    rawData: text('raw_data', { mode: 'json' }).$type<WmsDataset>(),
    filteredData: text('filtered_data', { mode: 'json' }).$type<FilteredWmsRows>(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('wms_snapshots_event_idx').on(table.eventId, table.createdAt)],
);

export const facts = sqliteTable(
  'facts',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    kind: text('kind').$type<FactKind>().notNull(),
    label: text('label').notNull(),
    rawValue: text('raw_value').notNull(),
    normalizedValue: text('normalized_value').notNull(),
    displayValue: text('display_value').notNull(),
    requiredFor: text('required_for', { mode: 'json' }).$type<Audience[]>().notNull(),
    optionalFor: text('optional_for', { mode: 'json' }).$type<Audience[]>().notNull(),
    sortOrder: integer('sort_order').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [uniqueIndex('facts_event_key_uq').on(table.eventId, table.key)],
);

export const streams = sqliteTable(
  'streams',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    audience: text('audience').$type<Audience>().notNull(),
    channel: text('channel').$type<Channel>().notNull(),
    status: text('status').$type<StreamStatus>().notNull(),
    version: integer('version').notNull().default(1),
    templateKey: text('template_key').notNull(),
    subjectDoc: text('subject_doc', { mode: 'json' }).$type<EditorDoc>(),
    bodyDoc: text('body_doc', { mode: 'json' }).$type<EditorDoc>().notNull(),
    generatedSubjectDoc: text('generated_subject_doc', { mode: 'json' }).$type<EditorDoc>(),
    generatedBodyDoc: text('generated_body_doc', { mode: 'json' }).$type<EditorDoc>().notNull(),
    finalSubject: text('final_subject'),
    finalText: text('final_text').notNull(),
    smsLength: integer('sms_length'),
    smsSegments: integer('sms_segments'),
    validation: text('validation', { mode: 'json' }).$type<StreamValidationStored>().notNull(),
    blockReasons: text('block_reasons', { mode: 'json' }).$type<string[]>().notNull(),
    llmUsed: integer('llm_used', { mode: 'boolean' }).notNull(),
    fallbackReason: text('fallback_reason').$type<FallbackReason | null>(),
    errorMessage: text('error_message'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('streams_event_audience_uq').on(table.eventId, table.audience)],
);

export interface StreamValidationStored {
  valid: boolean;
  issues: ValidationIssue[];
  smsStatus: 'ok' | 'warning' | 'blocked' | 'not_applicable';
}

export const recipients = sqliteTable(
  'recipients',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    streamId: text('stream_id')
      .notNull()
      .references(() => streams.id, { onDelete: 'cascade' }),
    audience: text('audience').$type<Audience>().notNull(),
    channel: text('channel').$type<Channel>().notNull(),
    name: text('name').notNull(),
    contactNormalized: text('contact_normalized').notNull(),
    contactDisplay: text('contact_display').notNull(),
    linked: text('linked', { mode: 'json' }).$type<LinkedNumber[]>().notNull(),
    plannedTimes: text('planned_times', { mode: 'json' }).$type<string[]>().notNull(),
    status: text('status').$type<RecipientStatus>().notNull(),
    blockReasons: text('block_reasons', { mode: 'json' }).$type<string[]>().notNull(),
    sortOrder: integer('sort_order').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('recipients_stream_idx').on(table.streamId, table.sortOrder)],
);

export type EventRow = typeof events.$inferSelect;
export type NewEventRow = typeof events.$inferInsert;
export type WmsSnapshotRow = typeof wmsSnapshots.$inferSelect;
export type NewWmsSnapshotRow = typeof wmsSnapshots.$inferInsert;
export type FactRow = typeof facts.$inferSelect;
export type NewFactRow = typeof facts.$inferInsert;
export type StreamRow = typeof streams.$inferSelect;
export type NewStreamRow = typeof streams.$inferInsert;
export type RecipientRow = typeof recipients.$inferSelect;
export type NewRecipientRow = typeof recipients.$inferInsert;
