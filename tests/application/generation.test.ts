import { afterEach, describe, expect, it } from 'vitest';
import { formatMoscowDateTime } from '@/domain/datetime';
import { parseMarkerText, renderDoc } from '@/domain/editor';
import { buildStreamTemplate, FIXED_SIGNATURE } from '@/domain/templates';
import { WMS_ERROR_TEXT } from '@/infrastructure/wms';
import { buildDemoLlmText } from '@/infrastructure/llm';
import { buildTemplateConfig } from '@/infrastructure/container';
import { loadConfig } from '@/infrastructure/config';
import { events, facts, recipients, streams, wmsSnapshots } from '@/infrastructure/db/schema';
import type { DemoLlmFailure } from '@/infrastructure/config';
import {
  closeAllHarnesses,
  createHarness,
  expectAppError,
  expectAppErrorAsync,
  logsContain,
  stepOne,
} from './helpers';

afterEach(() => {
  closeAllHarnesses();
});

const EVENT_AT = new Date('2026-03-10T07:00:00.000Z'); // 10.03.2026 10:00 МСК
const H4_DEADLINE = new Date('2026-03-10T11:00:00.000Z'); // 14:00 МСК

function countRows(db: ReturnType<typeof createHarness>['db']) {
  return {
    events: db.select().from(events).all().length,
    snapshots: db.select().from(wmsSnapshots).all().length,
    facts: db.select().from(facts).all().length,
    streams: db.select().from(streams).all().length,
    recipients: db.select().from(recipients).all().length,
  };
}

describe('Шаг 1 → генерация: полный успешный путь', () => {
  it('создаёт черновик события с фиксированными атрибутами MVP', () => {
    const h = createHarness();
    const details = h.service.createOrUpdateEvent(stepOne());
    expect(details.event).toMatchObject({
      objectName: 'Южные ворота',
      eventType: 'TECH_CRASH',
      termCode: 'H4',
      status: 'draft',
      authorName: 'Иванов И.И.',
      authorRole: 'Менеджер смены',
      contactName: 'Группа поддержки поставщиков',
      contactPhone: '+7 123 123-45-67',
      version: 1,
      confirmedAt: null,
      cancelledAt: null,
      failure: null,
    });
    expect(details.event.eventAt).toBe(EVENT_AT.toISOString());
    expect(details.event.deadlineAt).toBe(H4_DEADLINE.toISOString());
    expect(details.event.createdAt).toBe('2026-03-10T07:05:00.000Z');
    // Черновик не содержит сформированных потоков, фактов и получателей.
    expect(details.snapshot).toBeNull();
    expect(details.facts).toEqual([]);
    expect(details.streams).toEqual([]);
    expect(details.recipients).toEqual([]);
    expect(countRows(h.db)).toEqual({ events: 1, snapshots: 0, facts: 0, streams: 0, recipients: 0 });
  });

  it('POST /events/step1 → generate: WMS-снимок, факты, два потока и получатели', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    expect(created.event.status).toBe('draft');
    expect(h.service.getEventDetails(created.event.id).streams).toEqual([]);

    const generated = await h.service.generate({ version: created.event.version }, created.event.id);

    expect(generated.event.status).toBe('on_review');
    expect(generated.event.version).toBe(3); // 1 → claim(2) → final(3)
    expect(generated.event.failure).toBeNull();
    expect(generated.event.confirmedAt).toBeNull();

    // Снимок WMS: статус ok, источник «Демо-WMS», только отфильтрованные строки.
    expect(generated.snapshot).not.toBeNull();
    expect(generated.snapshot!.status).toBe('ok');
    expect(generated.snapshot!.source).toBe('Демо-WMS');
    expect(generated.snapshot!.errorCode).toBeNull();
    expect(generated.snapshot!.counts).toEqual({ drivers: 7, suppliers: 5 });
    expect(generated.snapshot!.filtered!.drivers).toHaveLength(7);
    expect(generated.snapshot!.filtered!.suppliers).toHaveLength(5);
    for (const row of [...generated.snapshot!.filtered!.drivers, ...generated.snapshot!.filtered!.suppliers]) {
      const t = new Date(row.plannedAt).getTime();
      expect(t).toBeGreaterThanOrEqual(EVENT_AT.getTime());
      expect(t).toBeLessThanOrEqual(H4_DEADLINE.getTime());
    }
    // Сырые данные WMS не попадают в DTO.
    expect(JSON.stringify(generated)).not.toContain('rawData');
    // В БД сохранены и полный, и отфильтрованный наборы.
    const snapshotRow = h.db.select().from(wmsSnapshots).get()!;
    expect(snapshotRow.rawData!.drivers.length).toBeGreaterThan(7);
    expect(snapshotRow.filteredData!.drivers).toHaveLength(7);
    expect(snapshotRow.fetchedAt).toBe(Date.parse('2026-03-10T07:05:00.000Z'));

    // Получатели: 7 уникальных водителей и 5 уникальных поставщиков (без дублей контактов).
    expect(generated.recipients).toHaveLength(12);
    const driverStream = generated.streams.find((s) => s.audience === 'DRIVER')!;
    const supplierStream = generated.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(generated.streams.map((s) => s.audience)).toEqual(['DRIVER', 'SUPPLIER']);
    const driverRecipients = generated.recipients.filter((r) => r.streamId === driverStream.id);
    const supplierRecipients = generated.recipients.filter((r) => r.streamId === supplierStream.id);
    expect(driverRecipients).toHaveLength(7);
    expect(supplierRecipients).toHaveLength(5);
    expect(new Set(driverRecipients.map((r) => r.contact)).size).toBe(7);
    expect(new Set(supplierRecipients.map((r) => r.contact)).size).toBe(5);
    for (const r of driverRecipients) {
      expect(r.channel).toBe('SMS');
      expect(r.contact).toMatch(/^\+7 900 100-00-\d{2}$/);
      expect(r.linked.length).toBeGreaterThan(0);
      expect(r.linked.every((l) => l.kind === 'order')).toBe(true);
      expect(r.plannedTimes.length).toBeGreaterThan(0);
      expect(r.personalizedText).not.toContain('П-');
    }
    for (const r of supplierRecipients) {
      expect(r.channel).toBe('EMAIL');
      expect(r.contact).toBe(r.contact.toLowerCase());
      expect(r.contact).toMatch(/@example\.test$/);
      expect(r.linked.length).toBeGreaterThan(0);
      expect(r.linked.every((l) => l.kind === 'supply')).toBe(true);
    }

    // Потоки: водители — SMS, поставщики — Email; черновики валидны, сгенерированы LLM.
    expect(generated.streams).toHaveLength(2);
    expect(driverStream).toMatchObject({ status: 'draft', channel: 'SMS', blockReasons: [], llmUsed: true, fallbackReason: null, edited: false, errorMessage: null });
    expect(supplierStream).toMatchObject({ status: 'draft', channel: 'EMAIL', smsSegments: null, blockReasons: [], llmUsed: true, fallbackReason: null, edited: false });
    expect(driverStream.subjectDoc).toBeNull();
    expect(supplierStream.subjectDoc).not.toBeNull();
    expect(supplierStream.finalSubject).toBe('Перенос поставок на СЦ Южные Ворота 10.03.2026 — без штрафов');
    expect(driverStream.validation.valid).toBe(true);
    expect(driverStream.validation.issues).toEqual([]);
    expect(driverStream.validation.smsStatus).toBe('ok');
    expect(driverStream.smsLength!).toBeLessThanOrEqual(160);
    expect(driverStream.smsSegments).toBe(1);
    expect(supplierStream.validation).toMatchObject({ valid: true, issues: [], smsStatus: 'not_applicable' });
    expect(driverStream.finalText).toContain('Южные ворота');
    expect(driverStream.finalText).toContain('10.03.2026 14:00');
    expect(driverStream.finalText).toContain('+7 123 123-45-67');
    expect(driverStream.finalText).toContain('Заезд на территорию запрещён');
    expect(driverStream.smsLength).toBe([...driverStream.finalText].length);
    expect(driverStream.smsSegments).toBe(1);
    expect(supplierStream.finalText).toContain('Штрафы за перенос поставки не начисляются');
    expect(supplierStream.finalText.endsWith(FIXED_SIGNATURE)).toBe(true);
    expect(supplierStream.finalText).toContain('П-2101');
    expect(supplierStream.finalText).not.toContain('П-1101');
    expect(supplierStream.finalText).toContain('Группа поддержки поставщиков');
    // Финальные тексты не содержат плейсхолдеров и «сырых» токенов.
    expect(driverStream.finalText).not.toContain('{{fact:');
    expect(supplierStream.finalText).not.toContain('{{fact:');

    // Статусы строк получателей: для SMS 161–320 — «Предупреждение» (WARNING), иначе «ОК».
    const expectedDriverStatus = driverStream.smsSegments === 2 ? 'WARNING' : 'OK';
    for (const r of driverRecipients) expect(r.status).toBe(expectedDriverStatus);
    for (const r of supplierRecipients) expect(r.status).toBe('OK');

    // Факты: значения из события и отфильтрованного снимка.
    const factByKey = new Map(generated.facts.map((f) => [f.key, f]));
    expect(factByKey.get('object_name')!.value).toBe('Южные ворота');
    expect(factByKey.get('event_date')!.value).toBe('10.03.2026');
    expect(factByKey.get('event_time')!.value).toBe('10:00');
    expect(factByKey.get('deadline_at')!.value).toBe(formatMoscowDateTime(H4_DEADLINE));
    expect(factByKey.get('deadline_at')!.value).toBe('10.03.2026 14:00');
    expect(factByKey.get('contact_phone')!.value).toBe('+7 123 123-45-67');
    expect(factByKey.get('contact_name')!.value).toBe('Группа поддержки поставщиков');
    expect(factByKey.get('penalty_block')!.value).toBe('Штрафы за перенос поставки не начисляются');
    expect(factByKey.get('penalty_block')!.requiredFor).toEqual(['SUPPLIER']);
    expect(factByKey.get('supplier_directive')!.requiredFor).toEqual(['SUPPLIER']);
    expect(factByKey.get('driver_directive')!.requiredFor).toEqual(['DRIVER']);
    // Общий факт поставок — только поставки поставщиков (водители в нём не участвуют).
    const supports = factByKey.get('affected_supplies')!.value.split(', ');
    const supplierSupplies = generated.snapshot!.filtered!.suppliers.map((s) => s.supplyNumber);
    expect(supports).toEqual(supplierSupplies);
    expect(factByKey.get('affected_orders')).toBeUndefined();
    expect(factByKey.get('total_amount')).toBeUndefined();
    // Персональный рендер: каждый поставщик видит только свои затронутые поставки.
    for (const r of supplierRecipients) {
      const own = r.linked.filter((l) => l.kind === 'supply').map((l) => l.number);
      expect(own.length).toBeGreaterThan(0);
      for (const supply of own) expect(r.personalizedText).toContain(supply);
      for (const foreign of supplierSupplies.filter((n) => !own.includes(n))) {
        expect(r.personalizedText, `поставщик ${r.contact} не должен видеть чужую поставку ${foreign}`).not.toContain(foreign);
      }
      expect(r.personalizedSubject).toBe(supplierStream.finalSubject);
      expect(r.personalizedText).toContain(FIXED_SIGNATURE);
    }
    // Общий шаблонный finalText потока поставщиков не персонализирован и содержит все поставки.
    expect(supplierStream.finalText).toContain(supplierSupplies.join(', '));

    // Персистентность: строки в БД в единственном экземпляре.
    const rows = countRows(h.db);
    expect(rows.snapshots).toBe(1);
    expect(rows.streams).toBe(2);
    expect(rows.facts).toBe(generated.facts.length);
    expect(rows.recipients).toBe(12);
  });

  it('делает отдельный вызов LLM на каждый поток и передаёт только обезличенное описание', async () => {
    const h = createHarness();
    const rawDescription =
      'Водитель Иванов Иван Иванович, тел. +7 (900) 123-45-67, почта ivan.petrov@example.test, просьба перенести приёмку.';
    const created = h.service.createOrUpdateEvent(stepOne({ description: rawDescription }));
    await h.service.generate({}, created.event.id);

    expect(h.llm.calls).toHaveLength(2);
    const [driverReq, supplierReq] = h.llm.calls;
    expect(driverReq!.audience).toBe('DRIVER');
    expect(driverReq!.channel).toBe('SMS');
    expect(supplierReq!.audience).toBe('SUPPLIER');
    expect(supplierReq!.channel).toBe('EMAIL');
    expect(driverReq!.eventId).toBe(created.event.id);
    expect(driverReq!.eventType).toBe('TECH_CRASH');
    expect(driverReq!.termCode).toBe('H4');

    const canaries = ['Иванов Иван Иванович', '+7 (900) 123-45-67', 'ivan.petrov@example.test'];
    for (const req of h.llm.calls) {
      expect(req.anonymizedDescription).toContain('[[PERSON_1]]');
      expect(req.anonymizedDescription).toContain('[[PHONE_1]]');
      expect(req.anonymizedDescription).toContain('[[EMAIL_1]]');
      for (const canary of canaries) {
        expect(req.anonymizedDescription, `canary «${canary}» не должен уходить в LLM`).not.toContain(canary);
      }
      // В запросе нет описания как поля description, только обезличенный текст.
      expect(Object.keys(req)).not.toContain('description');
    }
    expect(h.anonymizer.calls).toEqual([rawDescription, rawDescription]);
    expect(driverReq!.requiredFactKeys).not.toContain('supplier_directive');
    expect(supplierReq!.requiredFactKeys).toContain('supplier_directive');
    expect(supplierReq!.requiredFactKeys).toContain('penalty_block');

    // Сырые ПДн не попадают в логи (ни в текст сообщений, ни в метаданные).
    const logsJson = JSON.stringify(h.entries);
    for (const canary of canaries) expect(logsJson).not.toContain(canary);
    expect(logsJson).not.toContain('просьба перенести приёмку');
    expect(logsContain(h.entries, 'generation_finished')).toBe(true);
    expect(logsContain(h.entries, 'stream_generated')).toBe(true);
    expect(logsContain(h.entries, 'llm_call_succeeded')).toBe(true);
    // В логах нет промптов/ответов/текстов.
    expect(logsJson).not.toContain('{{fact:');
    expect(h.entries.every((e) => Object.keys(e.meta).every((k) => !/prompt|response|description|phone|email/i.test(k)))).toBe(true);
  });

  it('«До 2 часов»: поток водителей создаётся, поток поставщиков — нет (даже при 0 поставщиков в снимке)', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne({ termCode: 'H2' }));
    expect(created.event.deadlineAt).toBe('2026-03-10T09:00:00.000Z');
    const generated = await h.service.generate({}, created.event.id);

    expect(generated.event.status).toBe('on_review');
    expect(generated.streams).toHaveLength(1);
    expect(generated.streams[0]!.audience).toBe('DRIVER');
    expect(generated.streams[0]!.status).toBe('draft');
    expect(generated.facts.find((f) => f.key === 'supplier_directive')).toBeUndefined();
    expect(generated.facts.find((f) => f.key === 'penalty_block')).toBeUndefined();
    expect(generated.facts.find((f) => f.key === 'deadline_at')!.value).toBe('10.03.2026 12:00');
    // В окне 2 часов — 4 рейса водителей; поставки в снимке пусты.
    expect(generated.snapshot!.counts).toEqual({ drivers: 4, suppliers: 0 });
    expect(generated.snapshot!.filtered!.suppliers).toEqual([]);
    expect(generated.recipients.every((r) => r.audience === 'DRIVER' && r.channel === 'SMS')).toBe(true);
    expect(generated.recipients).toHaveLength(4);
    expect(h.llm.calls).toHaveLength(1);
    expect(h.llm.calls[0]!.audience).toBe('DRIVER');

    const confirmed = h.service.confirm({}, created.event.id);
    expect(confirmed.event.status).toBe('confirmed');
    expect(confirmed.streams).toHaveLength(1);
    expect(confirmed.streams[0]!.status).toBe('confirmed');

    const list = h.service.listEvents({});
    expect(list[0]!.recipientSummary).toEqual({ drivers: 4, suppliers: null, includeSuppliers: false });
  });

  it('«Более 48 часов»: без точной даты, с инструкцией «Северные ворота» и без штрафов; окно открыто сверху', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne({ termCode: 'OVER_48' }));
    expect(created.event.deadlineAt).toBeNull();
    const generated = await h.service.generate({}, created.event.id);
    expect(generated.event.status).toBe('on_review');
    expect(generated.facts.find((f) => f.key === 'deadline_at')).toBeUndefined();
    expect(generated.facts.find((f) => f.key === 'exact_term_note')!.value).toBe('Точный срок сообщим дополнительно.');
    expect(generated.facts.find((f) => f.key === 'north_gate_instruction')!.value).toContain('Северные ворота');
    const supplier = generated.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(supplier.finalText).toContain('Точный срок сообщим дополнительно.');
    expect(supplier.finalText).toContain('Северные ворота');
    expect(supplier.finalText).toContain('Штрафы за перенос поставки не начисляются');
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;
    expect(driver.finalText).toContain('сообщим дополнительно');
    // 24 рейса водителей и 17 поставок: единственное окно, где видны все строки Демо-WMS.
    expect(generated.snapshot!.counts).toEqual({ drivers: 24, suppliers: 17 });
    expect(generated.recipients.filter((r) => r.audience === 'DRIVER')).toHaveLength(16);
    expect(generated.recipients.filter((r) => r.audience === 'SUPPLIER')).toHaveLength(14);
    // 48 часов: 22 рейса (16 уникальных водителей) и 15 поставок (14 уникальных поставщиков).
  });

  it('«48 часов»: дедупликация 22 рейсов до 16 водителей и 17 строк до 14 поставщиков, дубли объединяют поставки', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne({ termCode: 'H48' }));
    const generated = await h.service.generate({}, created.event.id);
    expect(generated.snapshot!.counts).toEqual({ drivers: 22, suppliers: 15 });
    const drivers = generated.recipients.filter((r) => r.audience === 'DRIVER');
    const suppliers = generated.recipients.filter((r) => r.audience === 'SUPPLIER');
    expect(drivers).toHaveLength(16);
    expect(suppliers).toHaveLength(14);
    const duplicatedDriver = drivers.find((r) => r.linked.filter((l) => l.kind === 'order').length === 2);
    expect(duplicatedDriver).toBeDefined();
    expect(duplicatedDriver!.linked.every((l) => l.kind === 'order')).toBe(true);
    const duplicatedSupplier = suppliers.find((r) => r.linked.filter((l) => l.kind === 'supply').length === 2);
    expect(duplicatedSupplier).toBeDefined();
    expect(duplicatedSupplier!.linked.length).toBe(2);
    expect(duplicatedSupplier!.linked.every((l) => l.kind === 'supply')).toBe(true);
    // WMS-панель показывает только отфильтрованные строки (22 + 15), не все 24 + 17.
    expect(generated.snapshot!.filtered!.drivers).toHaveLength(22);
    expect(generated.snapshot!.filtered!.suppliers).toHaveLength(15);
  });

  it('«До конца текущих суток»: дедлайн 23:59:59 МСК дня события', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne({ termCode: 'END_OF_DAY' }));
    expect(created.event.deadlineAt).toBe('2026-03-10T20:59:59.000Z');
    const generated = await h.service.generate({}, created.event.id);
    expect(generated.facts.find((f) => f.key === 'deadline_at')!.value).toBe('10.03.2026 23:59');
    expect(generated.event.status).toBe('on_review');
  });
});

describe('WMS-сбои: таймаут, ошибка, пустой/некорректный ответ', () => {
  it('WMS недоступна → статус «Ошибка», причина и время попытки, черновиков нет', async () => {
    const h = createHarness({ wmsMode: 'error' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({ version: created.event.version }, created.event.id);

    expect(result.event.status).toBe('error');
    expect(result.event.failure).toEqual({
      stage: 'wms',
      code: 'WMS_UNAVAILABLE',
      message: WMS_ERROR_TEXT.WMS_UNAVAILABLE,
      at: '2026-03-10T07:05:00.000Z',
    });
    expect(result.snapshot).toMatchObject({
      status: 'error',
      errorCode: 'WMS_UNAVAILABLE',
      errorMessage: WMS_ERROR_TEXT.WMS_UNAVAILABLE,
      source: 'Демо-WMS',
      filtered: null,
      counts: { drivers: 0, suppliers: 0 },
      fetchedAt: '2026-03-10T07:05:00.000Z',
    });
    expect(result.streams).toEqual([]);
    expect(result.facts).toEqual([]);
    expect(result.recipients).toEqual([]);
    expect(countRows(h.db)).toMatchObject({ snapshots: 1, facts: 0, streams: 0, recipients: 0 });
    const snap = h.db.select().from(wmsSnapshots).get()!;
    expect(snap.rawData).toBeNull();
    expect(snap.filteredData).toBeNull();
    // В статусе ошибки нельзя подтвердить или отредактировать поток.
    expectAppError(() => h.service.confirm({}, created.event.id), 409, 'INVALID_STATUS');
    expect(logsContain(h.entries, 'wms_fetch_failed')).toBe(true);
    expect(logsContain(h.entries, 'generation_finished')).toBe(true);
  });

  it('WMS таймаут → WMS_TIMEOUT, ожидание ограничено таймаутом, без дублей потоков и фактов', async () => {
    const h = createHarness({ wmsMode: 'timeout', wmsTimeoutMs: 25 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const started = Date.now();
    const result = await h.service.generate({}, created.event.id);
    expect(Date.now() - started).toBeLessThan(250);

    expect(result.event.status).toBe('error');
    expect(result.event.failure).toMatchObject({ stage: 'wms', code: 'WMS_TIMEOUT', message: WMS_ERROR_TEXT.WMS_TIMEOUT });
    expect(result.snapshot).toMatchObject({ status: 'error', errorCode: 'WMS_TIMEOUT', filtered: null });
    expect(countRows(h.db)).toMatchObject({ snapshots: 1, facts: 0, streams: 0, recipients: 0 });
  });

  it('WMS вернула некорректный ответ → WMS_BAD_RESPONSE', async () => {
    const h = createHarness({ wmsMode: 'bad' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('error');
    expect(result.event.failure).toMatchObject({ stage: 'wms', code: 'WMS_BAD_RESPONSE', message: WMS_ERROR_TEXT.WMS_BAD_RESPONSE });
    expect(countRows(h.db)).toMatchObject({ streams: 0, facts: 0, recipients: 0 });
  });

  it('повтор после восстановления WMS: новый снимок, единственный комплект потоков/фактов/получателей, новый снимок — последний', async () => {
    const h = createHarness({ wmsMode: 'error' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const failed = await h.service.generate({}, created.event.id);
    expect(failed.event.status).toBe('error');

    h.wms.mode = 'ok';
    const retried = await h.service.generate({ version: failed.event.version }, created.event.id);
    expect(retried.event.status).toBe('on_review');
    expect(retried.event.failure).toBeNull();
    expect(retried.snapshot).toMatchObject({ status: 'ok', counts: { drivers: 7, suppliers: 5 } });
    expect(retried.streams).toHaveLength(2);
    expect(retried.recipients).toHaveLength(12);
    const rows = countRows(h.db);
    expect(rows.snapshots).toBe(2);
    expect(rows.streams).toBe(2);
    expect(rows.recipients).toBe(12);
    expect(rows.facts).toBe(retried.facts.length);
  });

  it('повторная генерация из on_review заменяет потоки, а не дублирует их', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    const first = await h.service.generate({}, created.event.id);
    expect(first.streams).toHaveLength(2);
    const factsCount = first.facts.length;

    const second = await h.service.generate({}, created.event.id);
    expect(second.event.status).toBe('on_review');
    expect(second.streams).toHaveLength(2);
    expect(countRows(h.db)).toMatchObject({ snapshots: 2, streams: 2, facts: factsCount, recipients: 12 });
    expect(second.streams.map((s) => s.id)).not.toEqual(first.streams.map((s) => s.id));
  });
});

describe('Получатели не найдены (пустой/частичный снимок WMS)', () => {
  it('пустой снимок: оба потока заблокированы с причиной, подтверждение недоступно (422)', async () => {
    const h = createHarness({ wmsMode: 'empty' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('blocked');
    expect(result.streams).toHaveLength(2);
    for (const stream of result.streams) {
      expect(stream.status).toBe('blocked');
      expect(stream.blockReasons.join(' ')).toMatch(/Получатели-(водители|поставщики) не найдены/);
      expect(stream.validation.valid).toBe(true); // сам шаблон валиден, блокирует отсутствие получателей
    }
    expect(result.recipients).toEqual([]);
    expect(result.facts.find((f) => f.key === 'affected_supplies')!.value).toBe('поставки в окне отсутствуют');
    expect(result.facts.find((f) => f.key === 'affected_orders')).toBeUndefined();
    expect(result.snapshot!.counts).toEqual({ drivers: 0, suppliers: 0 });

    // Подтверждение доступно только в статусе «На проверке»: для заблокированного события — 409.
    await expectAppErrorAsync(() => Promise.resolve().then(() => h.service.confirm({}, created.event.id)), 409, 'INVALID_STATUS');
    const after = h.service.getEventDetails(created.event.id);
    expect(after.event.status).toBe('blocked');
    expect(after.streams.every((s) => s.status === 'blocked')).toBe(true);
    expect(after.streams.map((s) => s.blockReasons.join(' ')).join(' | ')).toContain('Получатели-водители не найдены');
    expect(after.streams.map((s) => s.blockReasons.join(' ')).join(' | ')).toContain('Получатели-поставщики не найдены');
  });

  it('нет водителей в окне: поток водителей заблокирован, поставщики — черновик, событие заблокировано', async () => {
    const h = createHarness({ wmsMode: 'no_drivers' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('blocked');
    const driver = result.streams.find((s) => s.audience === 'DRIVER')!;
    const supplier = result.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(driver.status).toBe('blocked');
    expect(driver.blockReasons).toContain('Получатели-водители не найдены: подтверждение недоступно');
    expect(supplier.status).toBe('draft');
    expect(result.recipients.every((r) => r.audience === 'SUPPLIER')).toBe(true);
    expect(result.recipients).toHaveLength(5);
    await expectAppErrorAsync(() => Promise.resolve().then(() => h.service.confirm({}, created.event.id)), 409, 'INVALID_STATUS');
    expect(h.service.getEventDetails(created.event.id).event.status).toBe('blocked');
  });

  it('нет поставщиков в окне для срока с письмами: поток поставщиков заблокирован', async () => {
    const h = createHarness({ wmsMode: 'no_suppliers' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('blocked');
    const supplier = result.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(supplier.status).toBe('blocked');
    expect(supplier.blockReasons).toContain('Получатели-поставщики не найдены: подтверждение недоступно');
    const driver = result.streams.find((s) => s.audience === 'DRIVER')!;
    expect(driver.status).toBe('draft');
  });
});

describe('LLM: фолбэк по шаблону и испорченные ответы', () => {
  function expectedTemplateText(
    generated: Awaited<ReturnType<ReturnType<typeof createHarness>['service']['generate']>>,
    audience: 'DRIVER' | 'SUPPLIER',
  ): { body: string; subject: string | null } {
    const stream = generated.streams.find((s) => s.audience === audience)!;
    const factsById = new Map(generated.facts.map((f) => [f.id, f.value]));
    const resolve = (key: string) => generated.facts.find((f) => f.key === key)?.id ?? null;
    const tpl = buildStreamTemplate(audience, generated.event.eventType, generated.event.termCode);
    const body = renderDoc(parseMarkerText(tpl.bodyTemplate, resolve), (id) => factsById.get(id));
    const subject =
      audience === 'SUPPLIER'
        ? renderDoc(parseMarkerText(buildStreamTemplate('SUPPLIER', generated.event.eventType, generated.event.termCode).key ? (stream.subjectDoc ? '' : '') : '', resolve), (id) => factsById.get(id))
        : null;
    return { body, subject };
  }

  it('LLM недоступна → оба потока по шаблону с пометкой llm_unavailable, статус on_review', async () => {
    const h = createHarness({ llmMode: 'error' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('on_review');
    expect(h.llm.calls).toHaveLength(2);
    for (const stream of result.streams) {
      expect(stream.status).toBe('draft');
      expect(stream.llmUsed).toBe(false);
      expect(stream.fallbackReason).toBe('llm_unavailable');
      expect(stream.validation.valid).toBe(true);
    }
    const driver = result.streams.find((s) => s.audience === 'DRIVER')!;
    const supplier = result.streams.find((s) => s.audience === 'SUPPLIER')!;
    const factsById = new Map(result.facts.map((f) => [f.id, f.value]));
    const resolve = (key: string) => result.facts.find((f) => f.key === key)?.id ?? null;
    const driverTpl = buildStreamTemplate('DRIVER', 'TECH_CRASH', 'H4');
    const supplierTpl = buildStreamTemplate('SUPPLIER', 'TECH_CRASH', 'H4');
    const driverRendered = renderDoc(parseMarkerText(driverTpl.bodyTemplate, resolve), (id) => factsById.get(id));
    const supplierRendered = renderDoc(parseMarkerText(supplierTpl.bodyTemplate, resolve), (id) => factsById.get(id));
    expect(driver.finalText).toBe(driverRendered);
    // Письмо поставщикам получает неизменяемую подпись после текста.
    expect(supplier.finalText).toBe(`${supplierRendered}\n\n${FIXED_SIGNATURE}`);
    expect(supplier.bodyDoc).not.toBeNull();
    // Фолбэк подтверждается как обычный черновик.
    const confirmed = h.service.confirm({}, created.event.id);
    expect(confirmed.event.status).toBe('confirmed');
    expect(logsContain(h.entries, 'llm_call_failed')).toBe(true);
    void expectedTemplateText;
  });

  it('таймаут LLM (20–30 с в проде; здесь 30 мс) → фолбэк llm_timeout без зависания', async () => {
    const h = createHarness({ llmMode: 'timeout', llmTimeoutMs: 30 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const started = Date.now();
    const result = await h.service.generate({}, created.event.id);
    expect(Date.now() - started).toBeLessThan(220);
    expect(result.event.status).toBe('on_review');
    for (const stream of result.streams) {
      expect(stream.status).toBe('draft');
      expect(stream.fallbackReason).toBe('llm_timeout');
      expect(stream.llmUsed).toBe(false);
    }
  });

  it('LLM отключена (LLM_PROVIDER=disabled) → шаблон, пометка llm_disabled, без вызовов LLM и обезличивателя', async () => {
    const h = createHarness({ llmMode: 'disabled' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('on_review');
    expect(h.llm.calls).toHaveLength(0);
    expect(h.anonymizer.calls).toHaveLength(0);
    for (const stream of result.streams) {
      expect(stream.status).toBe('draft');
      expect(stream.llmUsed).toBe(false);
      expect(stream.fallbackReason).toBe('llm_disabled');
    }
  });

  it('сбой обезличивания (fail-closed): LLM не вызывается, шаблон + пометка anonymization_failed', async () => {
    for (const failure of ['regex', 'ner', 'scan'] as const) {
      const h = createHarness({ anonymizerFailure: failure });
      const created = h.service.createOrUpdateEvent(stepOne());
      const result = await h.service.generate({}, created.event.id);
      expect(result.event.status).toBe('on_review');
      expect(h.llm.calls).toHaveLength(0);
      // Обезличивание вызывается для каждого потока до LLM и падает fail-closed: LLM не вызывается ни разу.
      expect(h.anonymizer.calls).toHaveLength(2);
      expect(h.llm.calls).toHaveLength(0);
      for (const stream of result.streams) {
        expect(stream.status).toBe('draft');
        expect(stream.llmUsed).toBe(false);
        expect(stream.fallbackReason).toBe('anonymization_failed');
        expect(stream.validation.valid).toBe(true);
      }
      expect(logsContain(h.entries, 'anonymization_failed')).toBe(true);
      closeAllHarnesses();
    }
  });

  const corruptCases: Array<[DemoLlmFailure, string]> = [
    ['drop_number', 'REQUIRED_FACT_MISSING'],
    ['drop_date', 'REQUIRED_FACT_MISSING'],
    ['drop_phone', 'REQUIRED_FACT_MISSING'],
    ['swap_digit', 'DIGIT_IN_TEXT'],
    ['extra_number', 'DIGIT_IN_TEXT'],
    ['duplicate_token', 'TOKEN_DUPLICATED'],
    ['unknown_token', 'UNKNOWN_TOKEN'],
  ];

  for (const [failure, expectedIssue] of corruptCases) {
    it(`испорченный ответ LLM (${failure}) → блокировка потока и события, строки «Заблокирована», подтверждение 409`, async () => {
      const h = createHarness({ llmMode: failure });
      const created = h.service.createOrUpdateEvent(stepOne());
      const result = await h.service.generate({}, created.event.id);

      expect(result.event.status).toBe('blocked');
      expect(result.streams).toHaveLength(2);
      for (const stream of result.streams) {
        expect(stream.status, `${failure}/${stream.audience}`).toBe('blocked');
        expect(stream.llmUsed).toBe(true);
        expect(stream.fallbackReason).toBeNull(); // молчаливой замены шаблоном нет
        expect(stream.validation.valid).toBe(false);
        expect(stream.validation.issues.map((i) => i.code), `${failure}/${stream.audience}`).toContain(expectedIssue);
        expect(stream.blockReasons.length).toBeGreaterThan(0);
        expect(stream.blockReasons.join(' ')).toContain(stream.validation.issues[0]!.message);
      }
      for (const recipient of result.recipients) {
        expect(recipient.status).toBe('BLOCKED');
        expect(recipient.blockReasons.length).toBeGreaterThan(0);
      }
      await expectAppErrorAsync(
        () => Promise.resolve().then(() => h.service.confirm({}, created.event.id)),
        409,
        'INVALID_STATUS',
      );
      const after = h.service.getEventDetails(created.event.id);
      expect(after.event.status).toBe('blocked');
      expect(after.streams.every((s) => s.status === 'blocked')).toBe(true);
      expect(after.recipients.every((r) => r.status === 'BLOCKED')).toBe(true);
      closeAllHarnesses();
    });
  }

  it('испорченный ответ не подменяется шаблоном: текст с лишним числом остаётся в редакторе', async () => {
    const h = createHarness({ llmMode: 'extra_number' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    for (const stream of result.streams) {
      expect(stream.finalText).toContain('777');
      expect(stream.validation.issues.find((i) => i.code === 'DIGIT_IN_TEXT')?.fragment).toContain('777');
    }
  });

  it('ошибка шаблона (пустая тема / пустая подпись) блокирует поток поставщиков с причиной', async () => {
    const emptySubjectConfig = buildTemplateConfig(
      loadConfig({ DATABASE_PATH: ':memory:', DEMO_TEMPLATE_FAILURE: 'empty_subject' }),
    );
    const h1 = createHarness({ templateConfig: emptySubjectConfig });
    const created1 = h1.service.createOrUpdateEvent(stepOne());
    const r1 = await h1.service.generate({}, created1.event.id);
    expect(r1.event.status).toBe('blocked');
    const sup1 = r1.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(sup1.status).toBe('blocked');
    expect(sup1.blockReasons.join(' ')).toContain('Тема письма не заполнена');
    expect(sup1.validation.issues.map((i) => i.code)).toContain('SUBJECT_EMPTY');
    expect(r1.streams.find((s) => s.audience === 'DRIVER')!.status).toBe('draft');
    closeAllHarnesses();

    const noSignatureConfig = buildTemplateConfig(
      loadConfig({ DATABASE_PATH: ':memory:', DEMO_TEMPLATE_FAILURE: 'missing_signature' }),
    );
    const h2 = createHarness({ templateConfig: noSignatureConfig });
    const created2 = h2.service.createOrUpdateEvent(stepOne());
    const r2 = await h2.service.generate({}, created2.event.id);
    expect(r2.event.status).toBe('blocked');
    const sup2 = r2.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(sup2.status).toBe('blocked');
    expect(sup2.validation.issues.map((i) => i.code)).toContain('SIGNATURE_MISSING');
    expect(sup2.blockReasons.join(' ')).toContain('Ошибка шаблона');
  });
});

describe('LLM: внешние провайдеры — невалидный ответ автоматически заменяется шаблоном', () => {
  function templateText(
    result: Awaited<ReturnType<ReturnType<typeof createHarness>['service']['generate']>>,
    audience: 'DRIVER' | 'SUPPLIER',
  ): string {
    const factsById = new Map(result.facts.map((f) => [f.id, f.value]));
    const resolve = (key: string) => result.facts.find((f) => f.key === key)?.id ?? null;
    const tpl = buildStreamTemplate(audience, result.event.eventType, result.event.termCode);
    const body = renderDoc(parseMarkerText(tpl.bodyTemplate, resolve), (id) => factsById.get(id));
    return audience === 'SUPPLIER' ? `${body}\n\n${FIXED_SIGNATURE}` : body;
  }

  const externalCorruptCases: DemoLlmFailure[] = [
    'drop_number',
    'drop_date',
    'drop_phone',
    'swap_digit',
    'extra_number',
    'duplicate_token',
    'unknown_token',
  ];

  for (const failure of externalCorruptCases) {
    it(`${failure}: ответ gigachat отклонён → шаблон, llm_invalid_output, «Сгенерировано по шаблону», on_review`, async () => {
      const h = createHarness({ llmMode: failure });
      h.llm.providerName = 'gigachat';
      const created = h.service.createOrUpdateEvent(stepOne());
      const result = await h.service.generate({}, created.event.id);

      // Внешняя LLM не блокирует событие: оба потока детерминированно собираются по шаблону.
      expect(result.event.status).toBe('on_review');
      expect(result.streams).toHaveLength(2);
      for (const stream of result.streams) {
        expect(stream.status, `${failure}/${stream.audience}`).toBe('draft');
        expect(stream.llmUsed).toBe(false);
        expect(stream.fallbackReason).toBe('llm_invalid_output');
        expect(stream.validation.valid).toBe(true);
        expect(stream.validation.issues).toEqual([]);
        expect(stream.blockReasons).toEqual([]);
        expect(stream.finalText).toBe(templateText(result, stream.audience));
      }
      const supplier = result.streams.find((s) => s.audience === 'SUPPLIER')!;
      expect(supplier.finalText.endsWith(FIXED_SIGNATURE)).toBe(true);
      expect(supplier.finalText).not.toContain('777');
      expect(supplier.finalText).not.toContain('П-0000');
      for (const recipient of result.recipients) {
        expect(recipient.status).not.toBe('BLOCKED');
        expect(recipient.blockReasons).toEqual([]);
      }

      // Логи содержат только причину и счётчики, без тела ответа модели и ключей.
      expect(logsContain(h.entries, 'llm_output_rejected')).toBe(true);
      const logsJson = JSON.stringify(h.entries);
      expect(logsJson).not.toContain('777');
      expect(logsJson).not.toContain('{{fact:');
      expect(h.entries.every((e) => Object.keys(e.meta).every((k) => !/prompt|response|text|key|secret/i.test(k)))).toBe(true);

      // Черновик подтверждается как обычный.
      const confirmed = h.service.confirm({}, created.event.id);
      expect(confirmed.event.status).toBe('confirmed');
    });
  }

  it('openai-compatible: дубли и лишние цифры → шаблон, llm_invalid_output', async () => {
    for (const failure of externalCorruptCases) {
      const h = createHarness({ llmMode: failure });
      h.llm.providerName = 'openai-compatible';
      const created = h.service.createOrUpdateEvent(stepOne());
      const result = await h.service.generate({}, created.event.id);
      expect(result.event.status, failure).toBe('on_review');
      for (const stream of result.streams) {
        expect(stream.fallbackReason, `${failure}/${stream.audience}`).toBe('llm_invalid_output');
        expect(stream.llmUsed).toBe(false);
        expect(stream.status).toBe('draft');
        expect(stream.finalText).toBe(templateText(result, stream.audience));
      }
      closeAllHarnesses();
    }
  });

  it('своя подпись и строка «Тема:» в теле письма → письмо по шаблону, llm_invalid_output; SMS не тронут', async () => {
    const badSuffixes = [
      '\nС уважением, Иван Петров',
      '\nТема: Важное уведомление о переносе',
      '\nСлужба поддержки LogPulse',
      `\n${FIXED_SIGNATURE}`,
    ];
    for (const suffix of badSuffixes) {
      for (const providerName of ['gigachat', 'openai-compatible'] as const) {
        const h = createHarness();
        h.llm.providerName = providerName;
        h.llm.generateStream = async (req) => ({
          text: req.channel === 'EMAIL' ? `${buildDemoLlmText(req)}${suffix}` : buildDemoLlmText(req),
          provider: providerName,
          model: 'test-model',
        });
        const created = h.service.createOrUpdateEvent(stepOne());
        const result = await h.service.generate({}, created.event.id);

        expect(result.event.status, `${providerName}:${suffix}`).toBe('on_review');
        const supplier = result.streams.find((s) => s.audience === 'SUPPLIER')!;
        const driver = result.streams.find((s) => s.audience === 'DRIVER')!;
        expect(supplier.fallbackReason, `${providerName}:${suffix}`).toBe('llm_invalid_output');
        expect(supplier.llmUsed).toBe(false);
        expect(supplier.status).toBe('draft');
        expect(supplier.finalText).toBe(templateText(result, 'SUPPLIER'));
        expect(supplier.finalText).not.toContain('Иван Петров');
        expect(supplier.finalText).not.toContain('Тема:');
        // Водительский SMS не содержит подписи/темы и остаётся ответом LLM.
        expect(driver.fallbackReason).toBeNull();
        expect(driver.llmUsed).toBe(true);
        expect(driver.status).toBe('draft');
        expect(driver.finalText).not.toContain('С уважением');
        closeAllHarnesses();
      }
    }
  });

  it('SMS длиннее 160 символов от внешней LLM → короткий шаблон и llm_invalid_output; письмо остаётся от LLM', async () => {
    for (const providerName of ['gigachat', 'openai-compatible'] as const) {
      const h = createHarness();
      h.llm.providerName = providerName;
      h.llm.generateStream = async (req) => ({
        text:
          req.channel === 'SMS'
            ? `Уважаемые водители, обратите внимание на важную информацию. ${buildDemoLlmText(req)}`
            : buildDemoLlmText(req),
        provider: providerName,
        model: 'test-model',
      });
      const created = h.service.createOrUpdateEvent(stepOne());
      const result = await h.service.generate({}, created.event.id);

      expect(result.event.status).toBe('on_review');
      const driver = result.streams.find((s) => s.audience === 'DRIVER')!;
      const supplier = result.streams.find((s) => s.audience === 'SUPPLIER')!;
      expect(driver.fallbackReason).toBe('llm_invalid_output');
      expect(driver.llmUsed).toBe(false);
      expect(driver.status).toBe('draft');
      expect(driver.smsLength).toBeLessThanOrEqual(160);
      expect(driver.smsSegments).toBe(1);
      expect(driver.validation.smsStatus).toBe('ok');
      expect(driver.finalText).toBe(templateText(result, 'DRIVER'));
      expect(driver.finalText).not.toContain('Уважаемые водители');
      expect(logsContain(h.entries, 'smsTooLong')).toBe(true);
      // Письмо поставщикам не ограничено лимитом SMS и остаётся сгенерированным LLM.
      expect(supplier.fallbackReason).toBeNull();
      expect(supplier.llmUsed).toBe(true);
      expect(supplier.status).toBe('draft');
      closeAllHarnesses();
    }
  });

  it('валидный ответ внешней LLM используется как есть (без принудительного шаблона)', async () => {
    const h = createHarness();
    h.llm.providerName = 'gigachat';
    h.llm.generateStream = async (req) => ({
      text: buildDemoLlmText(req),
      provider: 'gigachat',
      model: 'GigaChat-3-Ultra',
    });
    const created = h.service.createOrUpdateEvent(stepOne());
    const result = await h.service.generate({}, created.event.id);
    expect(result.event.status).toBe('on_review');
    for (const stream of result.streams) {
      expect(stream.status).toBe('draft');
      expect(stream.llmUsed).toBe(true);
      expect(stream.fallbackReason).toBeNull();
      expect(stream.validation.valid).toBe(true);
      // Текст отличается от шаблона (LLM дала свою формулировку без цифр).
      const tpl = templateText(result, stream.audience);
      if (stream.audience === 'DRIVER') expect(stream.finalText).not.toBe(tpl);
    }
    expect(logsContain(h.entries, 'llm_call_succeeded')).toBe(true);
    expect(logsContain(h.entries, 'llm_output_rejected')).toBe(false);
  });
});
