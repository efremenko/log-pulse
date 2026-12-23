import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import {
  AUDIENCE_CHANNEL,
  EVENT_STATUS_LABELS,
  OBJECT_NAME,
  DEMO_USER,
  isEventTypeCode,
  isTermCode,
  type Audience,
  type EventStatus,
} from '@/domain/catalogs';
import {
  endOfMoscowDay,
  formatMoscowDate,
  formatMoscowDateTime,
  parseMoscowDateAndTime,
  periodRange,
  normalizeRussianPhone,
  startOfMoscowDay,
  type PeriodPreset,
} from '@/domain/datetime';
import { docsEqual, normalizeDoc, parseMarkerText, type EditorDoc } from '@/domain/editor';
import { buildFacts } from '@/domain/facts';
import { FALLBACK_REASON_TEXT, planStreams, type FallbackReason, type StreamPlan } from '@/domain/messages';
import { personalizeFinalText } from '@/domain/personalization';
import { canCancel, canConfirm, canEditStep1, canEditStreams, canGenerate } from '@/domain/status';
import { computeDeadline, hasSupplierStream } from '@/domain/terms';
import {
  SMS_LIMIT,
  VALIDATION_MESSAGES,
  recipientStatusForValidation,
  validateStreamDocument,
  type ValidationResult,
} from '@/domain/validation';
import {
  buildRecipientGroups,
  filterWmsRows,
  linkedNumbersOfKind,
  type FilteredWmsRows,
  type LinkedNumber,
} from '@/domain/wms';
import type { TemplateConfig } from '@/domain/templates';
import type { Clock, LlmPort, LlmRequest, LlmUsage, WmsPort, AnonymizerPort, AppLogger } from './ports';
import { TimeoutError, withTimeout } from './timeout';
import type { GenerationUsageReport, StreamUsageReport, UsageReporter } from './usage';
import { AppError, validationError } from './errors';
import { emptyOrVersionSchema, parseIsoDate, stepOneSchema, streamPatchSchema } from './schemas';
import type {
  EventDetailsDto,
  EventDto,
  EventSummaryDto,
  FactDto,
  RecipientDto,
  SnapshotDto,
  StreamDto,
} from './dto';
import {
  events,
  facts,
  recipients,
  streams,
  wmsSnapshots,
  type EventRow,
  type FactRow,
  type NewFactRow,
  type NewRecipientRow,
  type NewStreamRow,
  type StreamRow,
  type WmsSnapshotRow,
} from '@/infrastructure/db/schema';
import type { AppDb } from '@/infrastructure/db/client';
import { AnonymizationError } from '@/infrastructure/anonymizer';
import { LlmError } from '@/infrastructure/llm';
import { WmsError, WMS_ERROR_TEXT, type WmsErrorCode } from '@/infrastructure/wms';
import type { WmsDataset } from '@/domain/wms';

export interface ServiceDeps {
  db: AppDb;
  clock: Clock;
  wms: WmsPort;
  llm: LlmPort;
  anonymizer: AnonymizerPort;
  templateConfig: TemplateConfig;
  logger: AppLogger;
  wmsTimeoutMs: number;
  llmTimeoutMs: number;
  generateId?: () => string;
  /** Необязательный приёмник отчётов о расходе токенов (например, ВК-бот). */
  usageReporter?: UsageReporter;
}

const WMS_SOURCE_NAME = 'Демо-WMS';
const GENERATION_FAILED_MESSAGE = 'Не удалось подготовить черновики сообщений. Попробуйте повторить.';
const SUPPLIER_WITHOUT_SUPPLY_MESSAGE = 'У получателя-поставщика нет связанной поставки в снимке WMS';
const EVENT_CONFIRMED_MESSAGE = 'Событие подтверждено: изменения запрещены';
const EVENT_CANCELLED_MESSAGE = 'Событие отменено: изменения запрещены';

function iso(ms: number | null | undefined): string | null {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

function noRecipientsMessage(audience: Audience): string {
  return audience === 'DRIVER'
    ? 'Получатели-водители не найдены: подтверждение недоступно'
    : 'Получатели-поставщики не найдены: подтверждение недоступно';
}

function uniqStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function linkedSupplyNumbers(linked: LinkedNumber[] | null | undefined): string[] {
  return linkedNumbersOfKind(linked, 'supply');
}

function supplierInvariantReason(audience: Audience, rows: Array<{ linked?: LinkedNumber[] | null }>): string | null {
  if (audience !== 'SUPPLIER') return null;
  return rows.some((row) => linkedSupplyNumbers(row.linked).length === 0) ? SUPPLIER_WITHOUT_SUPPLY_MESSAGE : null;
}

function factRowToValidationFact(row: Pick<FactRow, 'id' | 'key' | 'label' | 'displayValue'>) {
  return { id: row.id, key: row.key, label: row.label, value: row.displayValue };
}

function validationFromRow(row: StreamRow): StreamDto['validation'] {
  return row.validation;
}

function errorCodeOf(error: unknown): string {
  if (error instanceof TimeoutError) return 'TIMEOUT';
  if (error instanceof LlmError || error instanceof WmsError) return error.code;
  if (error instanceof AnonymizationError) return `ANONYMIZER_${error.stage.toUpperCase()}`;
  if (error instanceof Error) return error.name;
  return 'UNKNOWN';
}

function fallbackReasonFromError(error: unknown): FallbackReason {
  if (error instanceof TimeoutError) return 'llm_timeout';
  if (error instanceof LlmError) {
    if (error.code === 'LLM_TIMEOUT') return 'llm_timeout';
    if (error.code === 'LLM_UNAVAILABLE' || error.code === 'LLM_HTTP_ERROR') return 'llm_unavailable';
    return 'llm_error';
  }
  return 'llm_error';
}

function isValidDataset(value: unknown): value is WmsDataset {
  if (!value || typeof value !== 'object') return false;
  const data = value as { drivers?: unknown; suppliers?: unknown };
  if (!Array.isArray(data.drivers) || !Array.isArray(data.suppliers)) return false;
  const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(new Date(v).getTime());
  const driversOk = data.drivers.every((row) => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return (
      typeof r.id === 'string' &&
      typeof r.name === 'string' &&
      typeof r.phone === 'string' &&
      isIso(r.plannedAt) &&
      typeof r.orderNumber === 'string'
    );
  });
  const suppliersOk = data.suppliers.every((row) => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return (
      typeof r.id === 'string' &&
      typeof r.name === 'string' &&
      typeof r.email === 'string' &&
      isIso(r.plannedAt) &&
      typeof r.supplyNumber === 'string' &&
      (r.amount === undefined || typeof r.amount === 'number')
    );
  });
  return driversOk && suppliersOk;
}

interface StreamDraft {
  plan: StreamPlan;
  channel: 'SMS' | 'EMAIL';
  status: 'draft' | 'blocked';
  subjectDoc: EditorDoc | null;
  bodyDoc: EditorDoc;
  finalSubject: string | null;
  finalText: string;
  smsLength: number | null;
  smsSegments: number | null;
  validation: ValidationResult;
  blockReasons: string[];
  llmUsed: boolean;
  fallbackReason: FallbackReason | null;
  provider: string;
  model: string | null;
  usage: LlmUsage | null;
}

interface ParsedStepOne {
  id?: string;
  version?: number;
  eventType: EventRow['eventType'];
  termCode: EventRow['termCode'];
  eventAtMs: number;
  exactDeadlineMs: number | null;
  deadlineMs: number | null;
  contactName: string;
  contactPhone: string;
  description: string;
}

export class LogPulseService {
  private readonly generateId: () => string;
  private readonly db: AppDb;

  constructor(private readonly deps: ServiceDeps) {
    this.db = deps.db;
    this.generateId = deps.generateId ?? (() => randomUUID());
  }

  // ────────────────────────────── Чтение ──────────────────────────────

  listEvents(input: Record<string, string | undefined>): EventSummaryDto[] {
    const now = this.deps.clock.now();
    const conditions: SQL[] = [];
    const statusRaw = input.status?.trim();
    if (statusRaw && statusRaw !== 'all') {
      if (!(statusRaw in EVENT_STATUS_LABELS)) {
        throw validationError({ status: 'Некорректный статус события' });
      }
      conditions.push(eq(events.status, statusRaw as EventStatus));
    }
    const typeRaw = input.type?.trim();
    if (typeRaw && typeRaw !== 'all') {
      if (!isEventTypeCode(typeRaw)) {
        throw validationError({ type: 'Некорректный тип события' });
      }
      conditions.push(eq(events.eventType, typeRaw));
    }
    const periodFields: Record<string, string> = {};
    const fromRaw = input.from?.trim() || '';
    const toRaw = input.to?.trim() || '';
    const periodRaw = (input.period?.trim() || 'all') as PeriodPreset | 'custom';
    if (!['all', 'today', '7d', '30d', 'custom'].includes(periodRaw)) {
      periodFields.period = 'Некорректный период';
    }
    const parseDay = (raw: string, key: 'from' | 'to'): Date | null => {
      if (!raw) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        periodFields[key] = 'Укажите дату в формате ГГГГ-ММ-ДД';
        return null;
      }
      const parsed = parseMoscowDateAndTime(raw, '00:00');
      if (!parsed) {
        periodFields[key] = 'Некорректная дата';
        return null;
      }
      return parsed;
    };
    const fromDay = parseDay(fromRaw, 'from');
    const toDay = parseDay(toRaw, 'to');
    if (Object.keys(periodFields).length > 0) throw validationError(periodFields);

    if (fromDay || toDay) {
      const from = fromDay ? startOfMoscowDay(fromDay) : null;
      const to = toDay ? endOfMoscowDay(toDay) : null;
      if (from && to && from.getTime() > to.getTime()) {
        throw validationError({ from: 'Дата начала периода позже даты окончания' });
      }
      if (from) conditions.push(gte(events.eventAt, from.getTime()));
      if (to) conditions.push(lte(events.eventAt, to.getTime()));
    } else if (periodRaw !== 'all' && periodRaw !== 'custom') {
      const range = periodRange(periodRaw, now);
      if (range.from) conditions.push(gte(events.eventAt, range.from.getTime()));
      if (range.to) conditions.push(lte(events.eventAt, range.to.getTime()));
    }

    const rows = this.db
      .select()
      .from(events)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(events.eventAt), desc(events.createdAt))
      .all();
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const streamRows = this.db.select().from(streams).where(inArray(streams.eventId, ids)).all();
    const recipientRows = this.db
      .select({ eventId: recipients.eventId, streamId: recipients.streamId })
      .from(recipients)
      .where(inArray(recipients.eventId, ids))
      .all();
    const countByStream = new Map<string, number>();
    for (const row of recipientRows) {
      countByStream.set(row.streamId, (countByStream.get(row.streamId) ?? 0) + 1);
    }
    return rows.map((row) => {
      const evStreams = streamRows.filter((s) => s.eventId === row.id);
      const includeSuppliers = hasSupplierStream(row.termCode);
      let summary: EventSummaryDto['recipientSummary'] = null;
      if (evStreams.length > 0 && row.status !== 'error' && row.status !== 'generating') {
        const driverStream = evStreams.find((s) => s.audience === 'DRIVER');
        const supplierStream = evStreams.find((s) => s.audience === 'SUPPLIER');
        summary = {
          drivers: driverStream ? countByStream.get(driverStream.id) ?? 0 : 0,
          suppliers: includeSuppliers ? (supplierStream ? countByStream.get(supplierStream.id) ?? 0 : 0) : null,
          includeSuppliers,
        };
      }
      return {
        id: row.id,
        eventAt: new Date(row.eventAt).toISOString(),
        objectName: row.objectName,
        eventType: row.eventType,
        termCode: row.termCode,
        description: row.description,
        status: row.status,
        authorName: row.authorName,
        createdAt: new Date(row.createdAt).toISOString(),
        recipientSummary: summary,
      };
    });
  }

  getEventDetails(eventId: string): EventDetailsDto {
    const row = this.requireEvent(this.db, eventId);
    return this.buildDetails(this.db, row);
  }

  // ────────────────────────────── Шаг 1 ──────────────────────────────

  createOrUpdateEvent(raw: unknown): EventDetailsDto {
    const parsed = this.parseStepOne(raw);
    const nowMs = this.deps.clock.now().getTime();
    if (!parsed.id) {
      const id = this.generateId();
      this.db
        .insert(events)
        .values({
          id,
          objectName: OBJECT_NAME,
          eventType: parsed.eventType,
          eventAt: parsed.eventAtMs,
          termCode: parsed.termCode,
          exactDeadlineAt: parsed.exactDeadlineMs,
          deadlineAt: parsed.deadlineMs,
          contactName: parsed.contactName,
          contactPhone: parsed.contactPhone,
          description: parsed.description,
          status: 'draft',
          authorName: DEMO_USER.name,
          authorRole: DEMO_USER.role,
          createdAt: nowMs,
          updatedAt: nowMs,
          version: 1,
        })
        .run();
      this.deps.logger.info('event_created', { eventId: id, termCode: parsed.termCode, eventType: parsed.eventType });
      return this.getEventDetails(id);
    }

    const eventId = parsed.id;
    const statusRef: { value: 'unchanged' | 'updated' } = { value: 'unchanged' };
    this.db.transaction((tx) => {
      const db = tx as unknown as AppDb;
      const current = this.requireEvent(db, eventId);
      if (parsed.version !== undefined && parsed.version !== current.version) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Событие уже изменено. Обновите данные и повторите действие.');
      }
      if (current.status === 'confirmed') throw new AppError(409, 'EVENT_CONFIRMED', EVENT_CONFIRMED_MESSAGE);
      if (current.status === 'cancelled') throw new AppError(409, 'EVENT_CANCELLED', EVENT_CANCELLED_MESSAGE);
      if (current.status === 'generating') {
        throw new AppError(409, 'GENERATION_IN_PROGRESS', 'Дождитесь завершения генерации');
      }
      if (!canEditStep1(current.status)) {
        throw new AppError(409, 'INVALID_STATUS', `Редактирование недоступно в статусе «${EVENT_STATUS_LABELS[current.status]}»`);
      }
      const changed =
        current.eventType !== parsed.eventType ||
        current.eventAt !== parsed.eventAtMs ||
        current.termCode !== parsed.termCode ||
        (current.exactDeadlineAt ?? null) !== parsed.exactDeadlineMs ||
        (current.deadlineAt ?? null) !== parsed.deadlineMs ||
        current.contactName !== parsed.contactName ||
        current.contactPhone !== parsed.contactPhone ||
        current.description !== parsed.description;
      if (!changed) return;
      db.delete(recipients).where(eq(recipients.eventId, eventId)).run();
      db.delete(streams).where(eq(streams.eventId, eventId)).run();
      db.delete(facts).where(eq(facts.eventId, eventId)).run();
      db.update(events)
        .set({
          eventType: parsed.eventType,
          eventAt: parsed.eventAtMs,
          termCode: parsed.termCode,
          exactDeadlineAt: parsed.exactDeadlineMs,
          deadlineAt: parsed.deadlineMs,
          contactName: parsed.contactName,
          contactPhone: parsed.contactPhone,
          description: parsed.description,
          status: 'draft',
          failureStage: null,
          failureCode: null,
          failureMessage: null,
          failureAt: null,
          version: current.version + 1,
          updatedAt: nowMs,
        })
        .where(eq(events.id, eventId))
        .run();
      statusRef.value = 'updated';
    });
    if (statusRef.value === 'updated') {
      this.deps.logger.info('event_step1_updated', { eventId, termCode: parsed.termCode, eventType: parsed.eventType });
    }
    return this.getEventDetails(eventId);
  }

  private parseStepOne(raw: unknown): ParsedStepOne {
    const parsed = stepOneSchema.safeParse(raw);
    if (!parsed.success) {
      const fields: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? '_form');
        if (key === 'id') fields.id = 'Некорректный идентификатор события';
        else if (key === 'version') fields.version = 'Некорректная версия события';
        else if (key === 'eventType') fields.eventType = 'Выберите тип события';
        else if (key === 'termCode') fields.termCode = 'Выберите срок устранения';
        else if (key === 'eventAt') fields.eventAt = 'Укажите дату и время события';
        else if (key === 'exactDeadlineAt') fields.exactDeadlineAt = 'Укажите точную дату и время (МСК)';
        else if (key === 'contactName') fields.contactName = 'Укажите название контакта';
        else if (key === 'contactPhone') fields.contactPhone = 'Укажите телефон контакта';
        else if (key === 'description') fields.description = 'Опишите событие';
        else fields._form = 'Некорректный формат запроса';
      }
      throw validationError(fields);
    }
    const data = parsed.data;
    const fields: Record<string, string> = {};
    if (!isEventTypeCode(data.eventType)) fields.eventType = 'Выберите тип события из справочника';
    if (!isTermCode(data.termCode)) fields.termCode = 'Выберите срок устранения из справочника';
    const eventAt = parseIsoDate(data.eventAt);
    if (!eventAt) fields.eventAt = 'Укажите корректные дату и время события';
    const contactName = data.contactName.trim();
    if (!contactName) fields.contactName = 'Укажите название контакта';
    else if (contactName.length > 120) fields.contactName = 'Название контакта не должно превышать 120 символов';
    let contactPhone = '';
    if (!data.contactPhone.trim()) fields.contactPhone = 'Укажите телефон контакта';
    else {
      const normalized = normalizeRussianPhone(data.contactPhone);
      if (!normalized) fields.contactPhone = 'Укажите корректный российский номер телефона';
      else contactPhone = normalized;
    }
    const description = data.description.trim();
    if (description.length < 10) fields.description = 'Описание должно содержать не менее 10 символов';
    else if (description.length > 4000) fields.description = 'Описание должно содержать не более 4000 символов';

    let exactDeadlineMs: number | null = null;
    if (isTermCode(data.termCode) && data.termCode === 'EXACT' && eventAt) {
      const exactRaw = data.exactDeadlineAt ?? '';
      const exact = exactRaw ? parseIsoDate(exactRaw) : null;
      if (!exact) fields.exactDeadlineAt = 'Укажите точную дату и время (МСК)';
      else if (exact.getTime() <= eventAt.getTime()) {
        fields.exactDeadlineAt = 'Срок устранения должен быть позже времени события';
      } else {
        exactDeadlineMs = exact.getTime();
      }
    }
    if (Object.keys(fields).length > 0 || !eventAt || !isTermCode(data.termCode) || !isEventTypeCode(data.eventType)) {
      throw validationError(fields);
    }
    const deadline = computeDeadline(data.termCode, eventAt, exactDeadlineMs ? new Date(exactDeadlineMs) : null);
    return {
      id: data.id,
      version: data.version,
      eventType: data.eventType,
      termCode: data.termCode,
      eventAtMs: eventAt.getTime(),
      exactDeadlineMs,
      deadlineMs: deadline.deadlineAt ? deadline.deadlineAt.getTime() : null,
      contactName,
      contactPhone,
      description,
    };
  }

  // ────────────────────────────── Генерация ──────────────────────────────

  async generate(raw: unknown, eventId: string): Promise<EventDetailsDto> {
    const parsed = emptyOrVersionSchema.safeParse(raw ?? {});
    if (!parsed.success) throw validationError({ version: 'Некорректная версия события' });
    const requestedVersion = parsed.data.version;
    const startMs = Date.now();
    const claim = this.db.transaction((tx) => {
      const db = tx as unknown as AppDb;
      const current = this.requireEvent(db, eventId);
      if (requestedVersion !== undefined && requestedVersion !== current.version) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Событие уже изменено. Обновите данные и повторите действие.');
      }
      if (current.status === 'confirmed') throw new AppError(409, 'EVENT_CONFIRMED', EVENT_CONFIRMED_MESSAGE);
      if (current.status === 'cancelled') throw new AppError(409, 'EVENT_CANCELLED', EVENT_CANCELLED_MESSAGE);
      if (current.status === 'generating') {
        throw new AppError(409, 'GENERATION_IN_PROGRESS', 'Генерация уже выполняется. Дождитесь завершения.');
      }
      if (!canGenerate(current.status)) {
        throw new AppError(409, 'INVALID_STATUS', `Генерация недоступна в статусе «${EVENT_STATUS_LABELS[current.status]}»`);
      }
      const nowMs = this.deps.clock.now().getTime();
      db.update(events)
        .set({
          status: 'generating',
          failureStage: null,
          failureCode: null,
          failureMessage: null,
          failureAt: null,
          version: current.version + 1,
          updatedAt: nowMs,
        })
        .where(eq(events.id, eventId))
        .run();
      return current;
    });

    this.deps.logger.info('generation_started', { eventId, eventType: claim.eventType, termCode: claim.termCode });
    const eventAt = new Date(claim.eventAt);
    const deadlineAt = computeDeadline(claim.termCode, eventAt, claim.exactDeadlineAt ? new Date(claim.exactDeadlineAt) : null).deadlineAt;
    const includeSuppliers = hasSupplierStream(claim.termCode);

    let dataset: WmsDataset;
    const wmsStarted = Date.now();
    try {
      const fetched = await withTimeout(
        this.deps.wms.fetchDataset({ eventAt, now: this.deps.clock.now() }),
        this.deps.wmsTimeoutMs,
        'WMS',
      );
      if (!isValidDataset(fetched)) {
        throw new WmsError('WMS_BAD_RESPONSE', WMS_ERROR_TEXT.WMS_BAD_RESPONSE);
      }
      dataset = fetched;
    } catch (error) {
      const code: WmsErrorCode =
        error instanceof TimeoutError ? 'WMS_TIMEOUT' : error instanceof WmsError ? error.code : 'WMS_UNAVAILABLE';
      const message = WMS_ERROR_TEXT[code];
      const failedAt = this.deps.clock.now().getTime();
      this.deps.logger.warn('wms_fetch_failed', { eventId, code, durationMs: Date.now() - wmsStarted });
      this.db.transaction((tx) => {
        const db = tx as unknown as AppDb;
        const current = db.select().from(events).where(eq(events.id, eventId)).get();
        if (!current || current.status !== 'generating') return;
        db.insert(wmsSnapshots)
          .values({
            id: this.generateId(),
            eventId,
            fetchedAt: failedAt,
            status: 'error',
            errorCode: code,
            errorMessage: message,
            rawData: null,
            filteredData: null,
            createdAt: failedAt,
          })
          .run();
        db.update(events)
          .set({
            status: 'error',
            failureStage: 'wms',
            failureCode: code,
            failureMessage: message,
            failureAt: failedAt,
            version: current.version + 1,
            updatedAt: failedAt,
          })
          .where(eq(events.id, eventId))
          .run();
      });
      this.deps.logger.info('generation_finished', { eventId, status: 'error', durationMs: Date.now() - startMs });
      return this.getEventDetails(eventId);
    }

    try {
      const fetchedAt = this.deps.clock.now().getTime();
      const filteredAll = filterWmsRows(dataset, eventAt, deadlineAt);
      const filtered: FilteredWmsRows = {
        drivers: filteredAll.drivers,
        suppliers: includeSuppliers ? filteredAll.suppliers : [],
      };
      this.deps.logger.info('wms_fetch_succeeded', {
        eventId,
        durationMs: Date.now() - wmsStarted,
        driverRows: filtered.drivers.length,
        supplierRows: filtered.suppliers.length,
      });

      const snapshotId = this.generateId();
      this.db
        .insert(wmsSnapshots)
        .values({
          id: snapshotId,
          eventId,
          fetchedAt,
          status: 'ok',
          errorCode: null,
          errorMessage: null,
          rawData: dataset,
          filteredData: filtered,
          createdAt: fetchedAt,
        })
        .run();

      const factDrafts = buildFacts({
        eventType: claim.eventType,
        termCode: claim.termCode,
        eventAt,
        deadlineAt,
        objectName: claim.objectName,
        contactName: claim.contactName,
        contactPhone: claim.contactPhone,
        driverRows: filtered.drivers,
        supplierRows: filtered.suppliers,
        includeSuppliers,
      });
      const factRows: NewFactRow[] = factDrafts.map((fact, index) => ({
        id: this.generateId(),
        eventId,
        key: fact.key,
        kind: fact.kind,
        label: fact.label,
        rawValue: fact.value,
        normalizedValue: fact.value,
        displayValue: fact.value,
        requiredFor: fact.requiredFor,
        optionalFor: fact.optionalFor,
        sortOrder: index,
        createdAt: fetchedAt,
      }));
      const insertedFacts: FactRow[] = factRows.map((row) => ({
        ...row,
        id: row.id as string,
        eventId: row.eventId as string,
        key: row.key as string,
        kind: row.kind as FactRow['kind'],
        label: row.label as string,
        rawValue: row.rawValue as string,
        normalizedValue: row.normalizedValue as string,
        displayValue: row.displayValue as string,
        requiredFor: row.requiredFor as Audience[],
        optionalFor: row.optionalFor as Audience[],
        sortOrder: row.sortOrder as number,
        createdAt: row.createdAt as number,
      }));

      const plans = planStreams({
        eventType: claim.eventType,
        termCode: claim.termCode,
        hasSupplierStream: includeSuppliers,
        templateConfig: this.deps.templateConfig,
        facts: factDrafts,
      });
      const groups = buildRecipientGroups(filtered.drivers, filtered.suppliers, includeSuppliers);
      const drafts: Array<StreamDraft & { streamId: string; groups: typeof groups }> = [];
      for (const plan of plans) {
        const streamId = this.generateId();
        const planGroups = groups.filter((g) => g.audience === plan.audience);
        const draft = await this.createStreamDraft({
          event: claim,
          plan,
          facts: insertedFacts,
          recipientLinked: planGroups.map((group) => ({ linked: group.linkedNumbers })),
          streamId,
        });
        drafts.push({ ...draft, streamId, groups: planGroups });
      }

      const finalAt = this.deps.clock.now().getTime();
      this.db.transaction((tx) => {
        const db = tx as unknown as AppDb;
        const current = this.requireEvent(db, eventId);
        if (current.status !== 'generating') {
          throw new AppError(409, 'GENERATION_ABORTED', 'Состояние события изменилось во время генерации');
        }
        db.delete(recipients).where(eq(recipients.eventId, eventId)).run();
        db.delete(streams).where(eq(streams.eventId, eventId)).run();
        db.delete(facts).where(eq(facts.eventId, eventId)).run();
        if (factRows.length > 0) db.insert(facts).values(factRows).run();
        for (const draft of drafts) {
          const streamRow: NewStreamRow = {
            id: draft.streamId,
            eventId,
            audience: draft.plan.audience,
            channel: draft.channel,
            status: draft.status,
            version: 1,
            templateKey: draft.plan.templateKey,
            subjectDoc: draft.subjectDoc,
            bodyDoc: draft.bodyDoc,
            generatedSubjectDoc: draft.subjectDoc,
            generatedBodyDoc: draft.bodyDoc,
            finalSubject: draft.finalSubject,
            finalText: draft.finalText,
            smsLength: draft.smsLength,
            smsSegments: draft.smsSegments,
            validation: {
              valid: draft.validation.valid,
              issues: draft.validation.issues,
              smsStatus: draft.validation.smsStatus,
            },
            blockReasons: draft.blockReasons,
            llmUsed: draft.llmUsed,
            fallbackReason: draft.fallbackReason,
            errorMessage: null,
            createdAt: finalAt,
            updatedAt: finalAt,
          };
          db.insert(streams).values(streamRow).run();
          if (draft.groups.length > 0) {
            const rs =
              draft.status === 'blocked'
                ? { status: 'BLOCKED' as const, reasons: draft.blockReasons }
                : recipientStatusForValidation(draft.channel, draft.validation);
            const recipientRows: NewRecipientRow[] = draft.groups.map((group, index) => ({
              id: this.generateId(),
              eventId,
              streamId: draft.streamId,
              audience: group.audience,
              channel: group.channel,
              name: group.name,
              contactNormalized: group.contactNormalized,
              contactDisplay: group.contact,
              linked: group.linkedNumbers,
              plannedTimes: group.plannedTimes,
              status: rs.status,
              blockReasons: rs.reasons,
              sortOrder: index,
              createdAt: finalAt,
            }));
            db.insert(recipients).values(recipientRows).run();
          }
        }
        const anyBlocked = drafts.some((d) => d.status === 'blocked');
        db.update(events)
          .set({
            status: anyBlocked ? 'blocked' : 'on_review',
            version: current.version + 1,
            updatedAt: finalAt,
            failureStage: null,
            failureCode: null,
            failureMessage: null,
            failureAt: null,
          })
          .where(eq(events.id, eventId))
          .run();
      });
      const finalEvent = this.requireEvent(this.db, eventId);
      this.deps.logger.info('generation_finished', {
        eventId,
        status: finalEvent.status,
        durationMs: Date.now() - startMs,
      });
      this.reportUsage({ event: finalEvent, action: 'generate', drafts });
      return this.getEventDetails(eventId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'GENERATION_ABORTED') {
        return this.getEventDetails(eventId);
      }
      this.deps.logger.error('generation_failed', {
        eventId,
        code: errorCodeOf(error),
        durationMs: Date.now() - startMs,
      });
      this.failGeneration(eventId);
      return this.getEventDetails(eventId);
    }
  }

  private failGeneration(eventId: string): void {
    const failedAt = this.deps.clock.now().getTime();
    this.db.transaction((tx) => {
      const db = tx as unknown as AppDb;
      const current = db.select().from(events).where(eq(events.id, eventId)).get();
      if (!current || current.status !== 'generating') return;
      db.update(events)
        .set({
          status: 'error',
          failureStage: 'generation',
          failureCode: 'GENERATION_FAILED',
          failureMessage: GENERATION_FAILED_MESSAGE,
          failureAt: failedAt,
          version: current.version + 1,
          updatedAt: failedAt,
        })
        .where(eq(events.id, eventId))
        .run();
    });
  }

  private reportUsage(input: {
    event: EventRow;
    action: 'generate' | 'regenerate';
    drafts: StreamDraft[];
  }): void {
    const reporter = this.deps.usageReporter;
    if (!reporter) return;
    const streams: StreamUsageReport[] = input.drafts.map((draft) => ({
      audience: draft.plan.audience,
      channel: draft.channel,
      llmUsed: draft.llmUsed,
      fallbackReason: draft.fallbackReason,
      provider: draft.provider,
      model: draft.model,
      usage: draft.usage,
    }));
    const report: GenerationUsageReport = {
      eventId: input.event.id,
      eventType: input.event.eventType,
      termCode: input.event.termCode,
      action: input.action,
      at: this.deps.clock.now(),
      streams,
    };
    try {
      reporter.report(report);
    } catch (error) {
      // Отчёт о токенах не должен ломать генерацию.
      this.deps.logger.warn('usage_report_failed', { eventId: input.event.id, code: errorCodeOf(error) });
    }
  }

  private validationFor(
    plan: StreamPlan,
    facts: FactRow[],
    eventType: EventRow['eventType'],
    termCode: EventRow['termCode'],
    bodyDoc: EditorDoc,
    subjectDoc: EditorDoc | null,
  ): ValidationResult {
    return validateStreamDocument({
      audience: plan.audience,
      channel: AUDIENCE_CHANNEL[plan.audience],
      eventType,
      termCode,
      requiredKeys: plan.requiredKeys,
      allowedOptionalKeys: plan.optionalKeys,
      subjectRequiredKeys: plan.subjectRequiredKeys,
      facts: facts.map(factRowToValidationFact),
      bodyDoc,
      subjectDoc,
      signature: this.deps.templateConfig.signature,
    });
  }

  private async createStreamDraft(args: {
    event: EventRow;
    plan: StreamPlan;
    facts: FactRow[];
    recipientLinked: Array<{ linked?: LinkedNumber[] | null }>;
    streamId: string;
  }): Promise<StreamDraft> {
    const { event, plan, facts, recipientLinked, streamId } = args;
    const channel = AUDIENCE_CHANNEL[plan.audience];
    const factsByKey = new Map(facts.map((f) => [f.key, f]));
    const resolveKey = (key: string): string | null => factsByKey.get(key)?.id ?? null;

    const subjectDoc: EditorDoc | null =
      channel === 'EMAIL' && plan.subjectTemplate !== null
        ? parseMarkerText(plan.subjectTemplate, resolveKey)
        : null;
    const fallbackBodyDoc = parseMarkerText(plan.bodyTemplate, resolveKey);

    let bodyDoc = fallbackBodyDoc;
    let llmUsed = false;
    let fallbackReason: FallbackReason | null = null;
    let provider = this.deps.llm.providerName;
    let model: string | null = null;
    let usage: LlmUsage | null = null;

    if (this.deps.llm.providerName === 'disabled') {
      fallbackReason = 'llm_disabled';
    } else {
      let anonymizedDescription: string | null = null;
      try {
        anonymizedDescription = this.deps.anonymizer.anonymize(event.description).text;
      } catch (error) {
        fallbackReason = 'anonymization_failed';
        this.deps.logger.warn('anonymization_failed', {
          eventId: event.id,
          streamId,
          audience: plan.audience,
          stage: error instanceof AnonymizationError ? error.stage : 'unknown',
        });
      }
      if (anonymizedDescription !== null) {
        const request: LlmRequest = {
          eventId: event.id,
          audience: plan.audience,
          channel,
          eventType: event.eventType,
          termCode: event.termCode,
          anonymizedDescription,
          requiredFactKeys: plan.requiredKeys,
          optionalFactKeys: plan.optionalKeys,
        };
        const llmStarted = Date.now();
        try {
          const response = await withTimeout(
            this.deps.llm.generateStream(request, { timeoutMs: this.deps.llmTimeoutMs }),
            this.deps.llmTimeoutMs,
            'LLM',
          );
          const candidateDoc = parseMarkerText(response.text, resolveKey);
          provider = response.provider;
          model = response.model ?? null;
          // Токены потрачены независимо от того, принят ответ или отклонён валидатором.
          usage = response.usage ?? null;
          const externalProvider = this.deps.llm.providerName !== 'demo';
          const candidateValidation = externalProvider
            ? this.validationFor(plan, facts, event.eventType, event.termCode, candidateDoc, subjectDoc)
            : null;
          const candidateSmsTooLong =
            candidateValidation !== null && channel === 'SMS' && candidateValidation.charCount > SMS_LIMIT;
          if (externalProvider && candidateValidation && (!candidateValidation.valid || candidateSmsTooLong)) {
            // Внешняя модель часто дублирует факты, добавляет подпись/тему или превышает лимит SMS.
            // Не оставляем поток заблокированным из-за ответа модели — используем детерминированный шаблон.
            bodyDoc = fallbackBodyDoc;
            llmUsed = false;
            fallbackReason = 'llm_invalid_output';
            this.deps.logger.warn('llm_output_rejected', {
              eventId: event.id,
              streamId,
              audience: plan.audience,
              provider: response.provider,
              durationMs: Date.now() - llmStarted,
              issueCount: candidateValidation.issues.length,
              smsTooLong: candidateSmsTooLong,
            });
          } else {
            bodyDoc = candidateDoc;
            llmUsed = true;
            fallbackReason = null;
            this.deps.logger.info('llm_call_succeeded', {
              eventId: event.id,
              streamId,
              audience: plan.audience,
              provider: response.provider,
              durationMs: Date.now() - llmStarted,
            });
          }
        } catch (error) {
          fallbackReason = fallbackReasonFromError(error);
          bodyDoc = fallbackBodyDoc;
          llmUsed = false;
          this.deps.logger.warn('llm_call_failed', {
            eventId: event.id,
            streamId,
            audience: plan.audience,
            provider: this.deps.llm.providerName,
            code: errorCodeOf(error),
            durationMs: Date.now() - llmStarted,
          });
        }
      }
    }

    const validation = this.validationFor(plan, facts, event.eventType, event.termCode, bodyDoc, subjectDoc);
    const noRecipients = recipientLinked.length === 0;
    const invariantReason = supplierInvariantReason(plan.audience, recipientLinked);
    const blockReasons = uniqStrings([
      ...validation.issues.map((i) => i.message),
      ...(noRecipients ? [noRecipientsMessage(plan.audience)] : []),
      ...(invariantReason ? [invariantReason] : []),
    ]);
    const status: StreamDraft['status'] =
      validation.valid && !noRecipients && !invariantReason ? 'draft' : 'blocked';
    const draft: StreamDraft = {
      plan,
      channel,
      status,
      subjectDoc,
      bodyDoc,
      finalSubject: validation.finalSubject,
      finalText: validation.finalText,
      smsLength: channel === 'SMS' ? validation.charCount : null,
      smsSegments: channel === 'SMS' ? validation.segments : null,
      validation,
      blockReasons,
      llmUsed,
      fallbackReason,
      provider,
      model,
      usage,
    };
    this.deps.logger.info('stream_generated', {
      eventId: event.id,
      streamId,
      audience: plan.audience,
      status,
      llmUsed,
      fallbackReason: fallbackReason ? FALLBACK_REASON_TEXT[fallbackReason] : null,
      issueCount: validation.issues.length,
    });
    return draft;
  }

  // ────────────────────────────── Правка и перегенерация ──────────────────────────────

  updateStream(raw: unknown, eventId: string, streamId: string): EventDetailsDto {
    const parsed = streamPatchSchema.safeParse(raw);
    if (!parsed.success) {
      const fields: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? '_form');
        if (key === 'bodyDoc' || key === 'subjectDoc') fields[key] = 'Некорректный формат защищённого документа';
        else if (key === 'version') fields.version = 'Укажите версию документа';
        else fields._form = 'Можно передать только документ и версию';
      }
      throw validationError(fields);
    }
    const input = parsed.data;
    const nowMs = this.deps.clock.now().getTime();
    let outcome: 'updated' | 'unchanged' = 'unchanged';
    this.db.transaction((tx) => {
      const db = tx as unknown as AppDb;
      const event = this.requireEvent(db, eventId);
      const streamRow = db.select().from(streams).where(and(eq(streams.id, streamId), eq(streams.eventId, eventId))).get();
      if (!streamRow) throw new AppError(404, 'STREAM_NOT_FOUND', 'Поток не найден');
      if (event.status === 'confirmed') throw new AppError(409, 'EVENT_CONFIRMED', EVENT_CONFIRMED_MESSAGE);
      if (event.status === 'cancelled') throw new AppError(409, 'EVENT_CANCELLED', EVENT_CANCELLED_MESSAGE);
      if (event.status === 'generating' || streamRow.status === 'generating') {
        throw new AppError(409, 'GENERATION_IN_PROGRESS', 'Идёт генерация: редактирование временно недоступно');
      }
      if (!canEditStreams(event.status)) {
        throw new AppError(
          409,
          'INVALID_STATUS',
          `Редактирование недоступно в статусе «${EVENT_STATUS_LABELS[event.status]}»`,
        );
      }
      if (input.version !== streamRow.version) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Черновик уже изменён. Обновите страницу и повторите правку.', {
          meta: { currentVersion: streamRow.version },
        });
      }
      if (streamRow.channel === 'SMS' && input.subjectDoc !== undefined) {
        throw validationError({ subjectDoc: 'Для SMS тема письма не предусмотрена' });
      }
      if (streamRow.channel === 'EMAIL' && input.bodyDoc === undefined && input.subjectDoc === undefined) {
        throw validationError({ bodyDoc: 'Передайте текст письма или тему' });
      }

      const bodyDoc = input.bodyDoc !== undefined ? normalizeDoc(input.bodyDoc) : streamRow.bodyDoc;
      const subjectDoc =
        streamRow.channel === 'EMAIL'
          ? input.subjectDoc !== undefined
            ? normalizeDoc(input.subjectDoc)
            : streamRow.subjectDoc
          : null;

      const factRows = db.select().from(facts).where(eq(facts.eventId, eventId)).orderBy(facts.sortOrder).all();
      const plan = planStreams({
        eventType: event.eventType,
        termCode: event.termCode,
        hasSupplierStream: hasSupplierStream(event.termCode),
        templateConfig: this.deps.templateConfig,
        facts: factRows.map((f) => ({
          key: f.key,
          kind: f.kind,
          label: f.label,
          value: f.displayValue,
          requiredFor: f.requiredFor,
          optionalFor: f.optionalFor,
        })),
      }).find((p) => p.audience === streamRow.audience);
      if (!plan) throw new AppError(500, 'TEMPLATE_MISSING', 'Шаблон потока не найден');
      const validation = this.validationFor(plan, factRows, event.eventType, event.termCode, bodyDoc, subjectDoc);
      const recipientRows = db.select().from(recipients).where(eq(recipients.streamId, streamId)).all();
      const noRecipients = recipientRows.length === 0;
      const invariantReason = supplierInvariantReason(streamRow.audience, recipientRows);
      const blockReasons = uniqStrings([
        ...validation.issues.map((i) => i.message),
        ...(noRecipients ? [noRecipientsMessage(streamRow.audience)] : []),
        ...(invariantReason ? [invariantReason] : []),
      ]);
      const valid = validation.valid && !noRecipients && !invariantReason;
      const newStatus = valid ? 'draft' : 'blocked';
      if (valid) {
        const rs = recipientStatusForValidation(streamRow.channel, validation);
        db.update(recipients)
          .set({ status: rs.status, blockReasons: rs.reasons })
          .where(eq(recipients.streamId, streamId))
          .run();
      } else {
        db.update(recipients)
          .set({ status: 'BLOCKED', blockReasons })
          .where(eq(recipients.streamId, streamId))
          .run();
      }
      db.update(streams)
        .set({
          bodyDoc,
          subjectDoc,
          finalSubject: validation.finalSubject,
          finalText: validation.finalText,
          smsLength: streamRow.channel === 'SMS' ? validation.charCount : null,
          smsSegments: streamRow.channel === 'SMS' ? validation.segments : null,
          validation: { valid: validation.valid, issues: validation.issues, smsStatus: validation.smsStatus },
          blockReasons,
          status: newStatus,
          version: streamRow.version + 1,
          updatedAt: nowMs,
        })
        .where(eq(streams.id, streamId))
        .run();
      const allStreams = db.select().from(streams).where(eq(streams.eventId, eventId)).all();
      const anyBlocked = allStreams.some((s) => s.status !== 'draft');
      db.update(events)
        .set({
          status: anyBlocked ? 'blocked' : 'on_review',
          version: event.version + 1,
          updatedAt: nowMs,
        })
        .where(eq(events.id, eventId))
        .run();
      outcome = 'updated';
    });
    void outcome;
    this.deps.logger.info('stream_updated', { eventId, streamId });
    return this.getEventDetails(eventId);
  }

  async regenerateStream(raw: unknown, eventId: string, streamId: string): Promise<EventDetailsDto> {
    const parsed = emptyOrVersionSchema.safeParse(raw ?? {});
    if (!parsed.success) throw validationError({ version: 'Некорректная версия документа' });
    const requestedVersion = parsed.data.version;
    const startMs = Date.now();
    const claim = this.db.transaction((tx) => {
      const db = tx as unknown as AppDb;
      const event = this.requireEvent(db, eventId);
      const streamRow = db.select().from(streams).where(and(eq(streams.id, streamId), eq(streams.eventId, eventId))).get();
      if (!streamRow) throw new AppError(404, 'STREAM_NOT_FOUND', 'Поток не найден');
      if (event.status === 'confirmed') throw new AppError(409, 'EVENT_CONFIRMED', EVENT_CONFIRMED_MESSAGE);
      if (event.status === 'cancelled') throw new AppError(409, 'EVENT_CANCELLED', EVENT_CANCELLED_MESSAGE);
      if (event.status === 'generating') {
        throw new AppError(409, 'GENERATION_IN_PROGRESS', 'Генерация уже выполняется. Дождитесь завершения.');
      }
      if (!canEditStreams(event.status)) {
        throw new AppError(409, 'INVALID_STATUS', `Перегенерация недоступна в статусе «${EVENT_STATUS_LABELS[event.status]}»`);
      }
      if (requestedVersion !== undefined && requestedVersion !== streamRow.version) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Черновик уже изменён. Обновите страницу и повторите действие.');
      }
      const nowMs = this.deps.clock.now().getTime();
      db.update(streams)
        .set({ status: 'generating', version: streamRow.version + 1, updatedAt: nowMs })
        .where(eq(streams.id, streamId))
        .run();
      db.update(events)
        .set({ status: 'generating', version: event.version + 1, updatedAt: nowMs })
        .where(eq(events.id, eventId))
        .run();
      const factRows = db.select().from(facts).where(eq(facts.eventId, eventId)).orderBy(facts.sortOrder).all();
      const recipientRows = db.select().from(recipients).where(eq(recipients.streamId, streamId)).all();
      return { event, streamRow, factRows, recipientRows };
    });

    this.deps.logger.info('stream_regeneration_started', { eventId, streamId, audience: claim.streamRow.audience });
    try {
      const factsDraftsForPlan = claim.factRows.map((f) => ({
        key: f.key,
        kind: f.kind,
        label: f.label,
        value: f.displayValue,
        requiredFor: f.requiredFor,
        optionalFor: f.optionalFor,
      }));
      const plans = planStreams({
        eventType: claim.event.eventType,
        termCode: claim.event.termCode,
        hasSupplierStream: hasSupplierStream(claim.event.termCode),
        templateConfig: this.deps.templateConfig,
        facts: factsDraftsForPlan,
      });
      const plan = plans.find((p) => p.audience === claim.streamRow.audience);
      if (!plan) throw new AppError(500, 'TEMPLATE_MISSING', 'Шаблон потока не найден');
      const draft = await this.createStreamDraft({
        event: claim.event,
        plan,
        facts: claim.factRows,
        recipientLinked: claim.recipientRows,
        streamId,
      });
      const finalAt = this.deps.clock.now().getTime();
      this.db.transaction((tx) => {
        const db = tx as unknown as AppDb;
        const currentEvent = this.requireEvent(db, eventId);
        const currentStream = db.select().from(streams).where(eq(streams.id, streamId)).get();
        if (!currentStream || currentEvent.status !== 'generating') {
          throw new AppError(409, 'GENERATION_ABORTED', 'Состояние события изменилось во время генерации');
        }
        db.update(streams)
          .set({
            status: draft.status,
            subjectDoc: draft.subjectDoc,
            bodyDoc: draft.bodyDoc,
            generatedSubjectDoc: draft.subjectDoc,
            generatedBodyDoc: draft.bodyDoc,
            finalSubject: draft.finalSubject,
            finalText: draft.finalText,
            smsLength: draft.smsLength,
            smsSegments: draft.smsSegments,
            validation: {
              valid: draft.validation.valid,
              issues: draft.validation.issues,
              smsStatus: draft.validation.smsStatus,
            },
            blockReasons: draft.blockReasons,
            llmUsed: draft.llmUsed,
            fallbackReason: draft.fallbackReason,
            errorMessage: null,
            version: currentStream.version,
            updatedAt: finalAt,
          })
          .where(eq(streams.id, streamId))
          .run();
        if (draft.status === 'blocked') {
          db.update(recipients)
            .set({ status: 'BLOCKED', blockReasons: draft.blockReasons })
            .where(eq(recipients.streamId, streamId))
            .run();
        } else {
          const rs = recipientStatusForValidation(draft.channel, draft.validation);
          db.update(recipients)
            .set({ status: rs.status, blockReasons: rs.reasons })
            .where(eq(recipients.streamId, streamId))
            .run();
        }
        const allStreams = db.select().from(streams).where(eq(streams.eventId, eventId)).all();
        const anyBlocked = allStreams.some((s) => s.status === 'blocked');
        db.update(events)
          .set({
            status: anyBlocked ? 'blocked' : 'on_review',
            version: currentEvent.version + 1,
            updatedAt: finalAt,
            failureStage: null,
            failureCode: null,
            failureMessage: null,
            failureAt: null,
          })
          .where(eq(events.id, eventId))
          .run();
      });
      const finalEvent = this.requireEvent(this.db, eventId);
      this.deps.logger.info('stream_regenerated', {
        eventId,
        streamId,
        audience: claim.streamRow.audience,
        status: finalEvent.status,
        durationMs: Date.now() - startMs,
      });
      this.reportUsage({ event: finalEvent, action: 'regenerate', drafts: [draft] });
      return this.getEventDetails(eventId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'GENERATION_ABORTED') {
        return this.getEventDetails(eventId);
      }
      this.deps.logger.error('stream_regeneration_failed', {
        eventId,
        streamId,
        code: errorCodeOf(error),
        durationMs: Date.now() - startMs,
      });
      const failedAt = this.deps.clock.now().getTime();
      this.db.transaction((tx) => {
        const db = tx as unknown as AppDb;
        const currentEvent = db.select().from(events).where(eq(events.id, eventId)).get();
        if (!currentEvent || currentEvent.status !== 'generating') return;
        db.update(streams)
          .set({ status: 'error', errorMessage: GENERATION_FAILED_MESSAGE, updatedAt: failedAt })
          .where(eq(streams.id, streamId))
          .run();
        db.update(events)
          .set({
            status: 'error',
            failureStage: 'generation',
            failureCode: 'GENERATION_FAILED',
            failureMessage: GENERATION_FAILED_MESSAGE,
            failureAt: failedAt,
            version: currentEvent.version + 1,
            updatedAt: failedAt,
          })
          .where(eq(events.id, eventId))
          .run();
      });
      return this.getEventDetails(eventId);
    }
  }

  // ────────────────────────────── Подтверждение и отмена ──────────────────────────────

  confirm(raw: unknown, eventId: string): EventDetailsDto {
    const parsed = emptyOrVersionSchema.safeParse(raw ?? {});
    if (!parsed.success) throw validationError({ version: 'Некорректная версия события' });
    const requestedVersion = parsed.data.version;
    const nowMs = this.deps.clock.now().getTime();

    type TxResult = { kind: 'confirmed' } | { kind: 'blocked'; reasons: string[] };
    const txResult: TxResult = this.db.transaction((tx): TxResult => {
      const db = tx as unknown as AppDb;
      const event = this.requireEvent(db, eventId);
      if (event.status === 'confirmed') return { kind: 'confirmed' };
      if (event.status === 'cancelled') throw new AppError(409, 'EVENT_CANCELLED', EVENT_CANCELLED_MESSAGE);
      if (event.status === 'generating') {
        throw new AppError(409, 'GENERATION_IN_PROGRESS', 'Дождитесь завершения генерации');
      }
      if (event.status === 'error') {
        throw new AppError(409, 'INVALID_STATUS', 'Событие в статусе ошибки: подтверждение недоступно, повторите генерацию');
      }
      if (requestedVersion !== undefined && requestedVersion !== event.version) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Состояние события изменилось. Обновите страницу и проверьте черновики.');
      }
      if (!canConfirm(event.status)) {
        throw new AppError(
          409,
          'INVALID_STATUS',
          `Подтверждение недоступно в статусе «${EVENT_STATUS_LABELS[event.status]}»`,
        );
      }

      const factsRows = db.select().from(facts).where(eq(facts.eventId, eventId)).orderBy(facts.sortOrder).all();
      const streamRows = db.select().from(streams).where(eq(streams.eventId, eventId)).all();
      const allRecipientRows = db.select().from(recipients).where(eq(recipients.eventId, eventId)).all();
      const includeSuppliers = hasSupplierStream(event.termCode);
      const expected: Audience[] = includeSuppliers ? ['DRIVER', 'SUPPLIER'] : ['DRIVER'];
      const reasons: string[] = [];
      const factDrafts = factsRows.map((f) => ({
        key: f.key,
        kind: f.kind,
        label: f.label,
        value: f.displayValue,
        requiredFor: f.requiredFor,
        optionalFor: f.optionalFor,
      }));
      const plans = planStreams({
        eventType: event.eventType,
        termCode: event.termCode,
        hasSupplierStream: includeSuppliers,
        templateConfig: this.deps.templateConfig,
        facts: factDrafts,
      });

      const evaluated: Array<{
        stream: StreamRow;
        valid: boolean;
        validation: ValidationResult | null;
        blockReasons: string[];
        recipientStatus: { status: 'OK' | 'WARNING' | 'BLOCKED'; reasons: string[] };
      }> = [];

      for (const audience of expected) {
        const plan = plans.find((p) => p.audience === audience);
        const streamRow = streamRows.find((s) => s.audience === audience);
        if (!plan || !streamRow) {
          reasons.push(
            audience === 'DRIVER'
              ? 'Поток «Водители — SMS» не сформирован'
              : 'Поток «Поставщики — Email» не сформирован',
          );
          continue;
        }
        const validation = this.validationFor(
          plan,
          factsRows,
          event.eventType,
          event.termCode,
          streamRow.bodyDoc,
          streamRow.subjectDoc,
        );
        const recRows = allRecipientRows.filter((r) => r.streamId === streamRow.id);
        const noRecipients = recRows.length === 0;
        const invariantReason = supplierInvariantReason(audience, recRows);
        const blockReasons = uniqStrings([
          ...validation.issues.map((i) => i.message),
          ...(noRecipients ? [noRecipientsMessage(audience)] : []),
          ...(invariantReason ? [invariantReason] : []),
        ]);
        const valid = validation.valid && !noRecipients && !invariantReason;
        if (!valid) reasons.push(...blockReasons);
        const recipientStatus = valid
          ? recipientStatusForValidation(streamRow.channel, validation)
          : { status: 'BLOCKED' as const, reasons: blockReasons };
        evaluated.push({ stream: streamRow, valid, validation, blockReasons, recipientStatus });
      }
      // Лишние/неожиданные потоки (например, поставщики для «До 2 часов») блокируют подтверждение.
      const unexpected = streamRows.filter((s) => !expected.includes(s.audience));
      for (const row of unexpected) {
        reasons.push(`Поток «${row.audience === 'DRIVER' ? 'Водители — SMS' : 'Поставщики — Email'}» не предусмотрен для этого срока`);
        evaluated.push({
          stream: row,
          valid: false,
          validation: null,
          blockReasons: ['Поток не предусмотрен для этого срока'],
          recipientStatus: { status: 'BLOCKED', reasons: ['Поток не предусмотрен для этого срока'] },
        });
      }

      if (reasons.length > 0) {
        // Фиксируем повторную проверку в БД: блокируем только потоки с причинами и их получателей.
        for (const item of evaluated) {
          if (item.valid) continue;
          const validation = item.validation;
          db.update(streams)
            .set({
              status: 'blocked',
              ...(validation
                ? {
                    finalSubject: validation.finalSubject,
                    finalText: validation.finalText,
                    smsLength: item.stream.channel === 'SMS' ? validation.charCount : null,
                    smsSegments: item.stream.channel === 'SMS' ? validation.segments : null,
                    validation: {
                      valid: validation.valid,
                      issues: validation.issues,
                      smsStatus: validation.smsStatus,
                    },
                  }
                : {}),
              blockReasons: item.blockReasons,
              updatedAt: nowMs,
            })
            .where(eq(streams.id, item.stream.id))
            .run();
          db.update(recipients)
            .set({
              status: 'BLOCKED',
              blockReasons: item.recipientStatus.reasons,
            })
            .where(eq(recipients.streamId, item.stream.id))
            .run();
        }
        db.update(events)
          .set({ status: 'blocked', version: event.version + 1, updatedAt: nowMs })
          .where(eq(events.id, eventId))
          .run();
        this.deps.logger.warn('confirmation_blocked', { eventId, reasonCount: uniqStrings(reasons).length });
        return { kind: 'blocked', reasons: uniqStrings(reasons) };
      }

      for (const item of evaluated) {
        const validation = item.validation as ValidationResult;
        const recRows = allRecipientRows.filter((r) => r.streamId === item.stream.id);
        const valid = item.valid || recRows.length > 0; // reasons.length === 0 => все валидны
        void valid;
        db.update(streams)
          .set({
            status: 'confirmed',
            finalSubject: validation.finalSubject,
            finalText: validation.finalText,
            smsLength: item.stream.channel === 'SMS' ? validation.charCount : null,
            smsSegments: item.stream.channel === 'SMS' ? validation.segments : null,
            validation: {
              valid: validation.valid,
              issues: validation.issues,
              smsStatus: validation.smsStatus,
            },
            blockReasons: [],
            version: item.stream.version + 1,
            updatedAt: nowMs,
          })
          .where(eq(streams.id, item.stream.id))
          .run();
        db.update(recipients)
          .set({ status: item.recipientStatus.status, blockReasons: item.recipientStatus.reasons })
          .where(eq(recipients.streamId, item.stream.id))
          .run();
      }
      db.update(events)
        .set({
          status: 'confirmed',
          confirmedAt: nowMs,
          version: event.version + 1,
          updatedAt: nowMs,
          failureStage: null,
          failureCode: null,
          failureMessage: null,
          failureAt: null,
        })
        .where(eq(events.id, eventId))
        .run();
      this.deps.logger.info('event_confirmed', { eventId, streamCount: evaluated.length });
      return { kind: 'confirmed' };
    });

    if (txResult.kind === 'blocked') {
      throw new AppError(
        422,
        'CONFIRMATION_BLOCKED',
        'Подтверждение недоступно: обнаружены блокирующие причины. Исправьте черновики и повторите проверку.',
        { reasons: txResult.reasons },
      );
    }
    return this.getEventDetails(eventId);
  }

  cancel(raw: unknown, eventId: string): EventDetailsDto {
    const parsed = emptyOrVersionSchema.safeParse(raw ?? {});
    if (!parsed.success) throw validationError({ version: 'Некорректная версия события' });
    const requestedVersion = parsed.data.version;
    const nowMs = this.deps.clock.now().getTime();
    this.db.transaction((tx) => {
      const db = tx as unknown as AppDb;
      const event = this.requireEvent(db, eventId);
      if (event.status === 'confirmed') {
        throw new AppError(409, 'EVENT_CONFIRMED', 'Событие подтверждено: отмена невозможна');
      }
      if (event.status === 'cancelled') return;
      if (event.status === 'generating') {
        throw new AppError(409, 'GENERATION_IN_PROGRESS', 'Дождитесь завершения генерации, затем повторите отмену');
      }
      if (requestedVersion !== undefined && requestedVersion !== event.version) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Состояние события изменилось. Обновите страницу и повторите действие.');
      }
      if (!canCancel(event.status)) {
        throw new AppError(409, 'INVALID_STATUS', `Отмена недоступна в статусе «${EVENT_STATUS_LABELS[event.status]}»`);
      }
      db.update(events)
        .set({ status: 'cancelled', cancelledAt: nowMs, version: event.version + 1, updatedAt: nowMs })
        .where(eq(events.id, eventId))
        .run();
    });
    this.deps.logger.info('event_cancelled', { eventId });
    return this.getEventDetails(eventId);
  }

  // ────────────────────────────── Сборка DTO ──────────────────────────────

  private requireEvent(db: AppDb, eventId: string): EventRow {
    const row = db.select().from(events).where(eq(events.id, eventId)).get();
    if (!row) throw new AppError(404, 'EVENT_NOT_FOUND', 'Событие не найдено');
    return row;
  }

  private toEventDto(row: EventRow): EventDto {
    return {
      id: row.id,
      objectName: row.objectName,
      eventType: row.eventType,
      eventAt: new Date(row.eventAt).toISOString(),
      termCode: row.termCode,
      exactDeadlineAt: iso(row.exactDeadlineAt),
      deadlineAt: iso(row.deadlineAt),
      contactName: row.contactName,
      contactPhone: row.contactPhone,
      description: row.description,
      status: row.status,
      authorName: row.authorName,
      authorRole: row.authorRole,
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
      confirmedAt: iso(row.confirmedAt),
      cancelledAt: iso(row.cancelledAt),
      version: row.version,
      failure:
        row.failureStage && row.failureCode && row.failureMessage && row.failureAt !== null
          ? {
              stage: row.failureStage,
              code: row.failureCode,
              message: row.failureMessage,
              at: new Date(row.failureAt).toISOString(),
            }
          : null,
    };
  }

  private toSnapshotDto(row: WmsSnapshotRow | undefined): SnapshotDto | null {
    if (!row) return null;
    const filtered = row.status === 'ok' ? row.filteredData ?? null : null;
    return {
      id: row.id,
      fetchedAt: new Date(row.fetchedAt).toISOString(),
      status: row.status,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      source: WMS_SOURCE_NAME,
      filtered: filtered
        ? { drivers: filtered.drivers, suppliers: filtered.suppliers }
        : null,
      counts: {
        drivers: filtered?.drivers.length ?? 0,
        suppliers: filtered?.suppliers.length ?? 0,
      },
    };
  }

  private buildDetails(db: AppDb, row: EventRow): EventDetailsDto {
    const streamRows = db.select().from(streams).where(eq(streams.eventId, row.id)).all();
    const factRows = db.select().from(facts).where(eq(facts.eventId, row.id)).orderBy(facts.sortOrder).all();
    const recipientRows = db.select().from(recipients).where(eq(recipients.eventId, row.id)).all();
    const snapshotRow = db
      .select()
      .from(wmsSnapshots)
      .where(eq(wmsSnapshots.eventId, row.id))
      .orderBy(desc(wmsSnapshots.createdAt), sql`wms_snapshots.rowid desc`)
      .limit(1)
      .get();

    const hideStreams =
      row.status === 'draft' || row.status === 'error' || row.status === 'generating';
    const sortedStreams = [...streamRows].sort((a, b) => (a.audience === 'DRIVER' ? -1 : b.audience === 'DRIVER' ? 1 : 0));
    const visibleStreams = hideStreams ? [] : sortedStreams;
    const visibleFacts = hideStreams ? [] : factRows;
    const visibleRecipients = hideStreams ? [] : recipientRows;

    const streamDtos: StreamDto[] = visibleStreams.map((s) => {
      const edited =
        !docsEqual(s.bodyDoc, s.generatedBodyDoc) ||
        (s.channel === 'EMAIL' && !docsEqual(s.subjectDoc, s.generatedSubjectDoc));
      return {
        id: s.id,
        eventId: s.eventId,
        audience: s.audience,
        channel: s.channel,
        status: s.status,
        version: s.version,
        templateKey: s.templateKey,
        subjectDoc: s.subjectDoc,
        bodyDoc: s.bodyDoc,
        finalSubject: s.finalSubject,
        finalText: s.finalText,
        smsLength: s.smsLength,
        smsSegments: s.smsSegments,
        validation: validationFromRow(s),
        blockReasons: s.blockReasons,
        llmUsed: s.llmUsed,
        fallbackReason: s.fallbackReason,
        edited,
        errorMessage: s.errorMessage,
        updatedAt: new Date(s.updatedAt).toISOString(),
      };
    });
    const visibleStreamsById = new Map(visibleStreams.map((s) => [s.id, s]));
    const personalizationFacts = visibleFacts.map((f) => ({ id: f.id, key: f.key, value: f.displayValue }));
    const recipientDtos: RecipientDto[] = visibleRecipients
      .map((r) => {
        const stream = visibleStreamsById.get(r.streamId);
        const personalized = stream
          ? personalizeFinalText({
              audience: r.audience,
              channel: r.channel,
              bodyDoc: stream.bodyDoc,
              subjectDoc: stream.subjectDoc,
              facts: personalizationFacts,
              linked: r.linked,
              signature: this.deps.templateConfig.signature,
            })
          : { finalText: '', finalSubject: null };
        return {
          id: r.id,
          streamId: r.streamId,
          eventId: r.eventId,
          audience: r.audience,
          channel: r.channel,
          name: r.name,
          contact: r.contactDisplay,
          linked: r.linked,
          plannedTimes: r.plannedTimes,
          status: r.status,
          blockReasons: r.blockReasons,
          personalizedText: personalized.finalText,
          personalizedSubject: personalized.finalSubject,
        };
      })
      .sort((a, b) => {
        const sa = visibleStreams.findIndex((s) => s.id === a.streamId);
        const sb = visibleStreams.findIndex((s) => s.id === b.streamId);
        if (sa !== sb) return sa - sb;
        const ra = visibleRecipients.find((r) => r.id === a.id)?.sortOrder ?? 0;
        const rb = visibleRecipients.find((r) => r.id === b.id)?.sortOrder ?? 0;
        return ra - rb;
      });
    const factDtos: FactDto[] = visibleFacts.map((f) => ({
      id: f.id,
      key: f.key,
      kind: f.kind,
      label: f.label,
      value: f.displayValue,
      requiredFor: f.requiredFor,
      optionalFor: f.optionalFor,
    }));

    return {
      event: this.toEventDto(row),
      snapshot: this.toSnapshotDto(snapshotRow),
      facts: factDtos,
      streams: streamDtos,
      recipients: recipientDtos,
    };
  }
}

/** Экспорт для тестов и документации: подпись пустой ошибки не используется в рантайме. */
export const SERVICE_CONSTANTS = {
  WMS_SOURCE_NAME,
  GENERATION_FAILED_MESSAGE,
  VALIDATION_MESSAGES,
  formatMoscowDate,
  formatMoscowDateTime,
} as const;
