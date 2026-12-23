import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditorDoc } from '@/domain/editor';
import { events, recipients, streams } from '@/infrastructure/db/schema';
import {
  closeAllHarnesses,
  createHarness,
  expectAppError,
  expectAppErrorAsync,
  sleep,
  stepOne,
} from './helpers';

afterEach(() => {
  closeAllHarnesses();
});

const DRIVER_TEXT_SUFFIX = ' Спасибо.';

function appendText(doc: EditorDoc, text: string): EditorDoc {
  return { nodes: [...doc.nodes, { type: 'text', text }] };
}

async function generatedHarness(options: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(options);
  const created = h.service.createOrUpdateEvent(stepOne());
  const details = await h.service.generate({}, created.event.id);
  const driver = details.streams.find((s) => s.audience === 'DRIVER')!;
  const supplier = details.streams.find((s) => s.audience === 'SUPPLIER')!;
  return { h, id: created.event.id, details, driver, supplier };
}

describe('PATCH потока: защищённое редактирование', () => {
  it('правка обычного текста SMS: версия потока и события растут, статус «На проверке», edited=true', async () => {
    const { h, id, driver, details } = await generatedHarness();
    const updated = h.service.updateStream(
      { bodyDoc: appendText(driver.bodyDoc, DRIVER_TEXT_SUFFIX), version: driver.version },
      id,
      driver.id,
    );
    expect(updated.event.status).toBe('on_review');
    expect(updated.event.version).toBe(details.event.version + 1);
    const editedDriver = updated.streams.find((s) => s.audience === 'DRIVER')!;
    expect(editedDriver.version).toBe(driver.version + 1);
    expect(editedDriver.edited).toBe(true);
    expect(editedDriver.status).toBe('draft');
    expect(editedDriver.finalText).toBe(driver.finalText + DRIVER_TEXT_SUFFIX);
    expect(editedDriver.validation.valid).toBe(true);
    expect(editedDriver.blockReasons).toEqual([]);
    // Неотредактированный поток сохранил версию и edited=false.
    const untouched = updated.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(untouched.version).toBe(details.streams.find((s) => s.audience === 'SUPPLIER')!.version);
    expect(untouched.edited).toBe(false);
    expect(updated.recipients.every((r) => r.status !== 'BLOCKED')).toBe(true);
  });

  it('правка темы и текста письма: finalSubject/finalText пересчитаны сервером, подпись на месте', async () => {
    const { h, id, supplier } = await generatedHarness();
    const updated = h.service.updateStream(
      {
        bodyDoc: appendText(supplier.bodyDoc, ' Дополнительная информация для партнёров.'),
        subjectDoc: { nodes: [{ type: 'text', text: 'Перенос поставок на СЦ Южные Ворота ' }, ...supplier.subjectDoc!.nodes.slice(1), { type: 'text', text: ' (уточнение)' }] },
        version: supplier.version,
      },
      id,
      supplier.id,
    );
    expect(updated.event.status).toBe('on_review');
    const edited = updated.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(edited.edited).toBe(true);
    expect(edited.finalSubject).toBe(supplier.finalSubject + ' (уточнение)');
    expect(edited.finalText).toContain('Дополнительная информация для партнёров.');
    expect(edited.finalText).toContain('С уважением,\nГруппа поддержки поставщиков\nСЦ «Южные ворота»');
    expect(edited.validation.valid).toBe(true);
  });

  it('сервер принимает только EditorDoc + version: HTML, готовый текст и лишние поля отклоняются 422', async () => {
    const { h, id, driver } = await generatedHarness();
    const base = { version: driver.version };

    const htmlString = expectAppError(
      () => h.service.updateStream({ ...base, bodyDoc: '<p>Готовый <b>HTML</b> текст</p>' }, id, driver.id),
      422,
      'VALIDATION_ERROR',
    );
    expect(htmlString.fields!.bodyDoc).toBe('Некорректный формат защищённого документа');

    const htmlNode = expectAppError(
      () =>
        h.service.updateStream(
          { ...base, bodyDoc: { nodes: [{ type: 'html', text: '<b>x</b>' }] } },
          id,
          driver.id,
        ),
      422,
      'VALIDATION_ERROR',
    );
    expect(htmlNode.fields!.bodyDoc).toBe('Некорректный формат защищённого документа');

    // Попытка подменить итоговый текст/статус/получателей — лишние поля запрещены strict-схемой.
    for (const extra of [
      { finalText: 'подмена' },
      { valid: true },
      { status: 'confirmed' },
      { recipients: [] },
      { edited: false },
    ]) {
      const err = expectAppError(
        () => h.service.updateStream({ ...base, bodyDoc: driver.bodyDoc, ...extra }, id, driver.id),
        422,
        'VALIDATION_ERROR',
      );
      expect(err.fields!._form).toBe('Можно передать только документ и версию');
    }

    // Вложенные лишние поля в узлах документа тоже запрещены.
    expectAppError(
      () =>
        h.service.updateStream(
          { ...base, bodyDoc: { nodes: [{ type: 'text', text: 'ok', html: '<b>' }] } },
          id,
          driver.id,
        ),
      422,
      'VALIDATION_ERROR',
    );
    // Без version — 422; без документа — 422.
    expectAppError(() => h.service.updateStream({ bodyDoc: driver.bodyDoc }, id, driver.id), 422, 'VALIDATION_ERROR');
    expectAppError(() => h.service.updateStream({ version: driver.version }, id, driver.id), 422, 'VALIDATION_ERROR');
    expect(h.service.getEventDetails(id).event.status).toBe('on_review');
  });

  it('ввод цифры в текст SMS → поток и событие «Заблокировано», получатели «Заблокирована» с причиной; исправление возвращает «На проверке»', async () => {
    const { h, id, driver } = await generatedHarness();
    const bad = h.service.updateStream(
      { bodyDoc: appendText(driver.bodyDoc, ' Код 123.'), version: driver.version },
      id,
      driver.id,
    );
    expect(bad.event.status).toBe('blocked');
    const blocked = bad.streams.find((s) => s.audience === 'DRIVER')!;
    expect(blocked.status).toBe('blocked');
    expect(blocked.validation.valid).toBe(false);
    expect(blocked.validation.issues.map((i) => i.code)).toContain('DIGIT_IN_TEXT');
    expect(blocked.blockReasons.join(' ')).toContain('Обнаружены незащищённые цифры: «123»');
    expect(blocked.finalText).toContain('123');
    const driverRecipients = bad.recipients.filter((r) => r.audience === 'DRIVER');
    expect(driverRecipients.length).toBeGreaterThan(0);
    for (const r of driverRecipients) {
      expect(r.status).toBe('BLOCKED');
      expect(r.blockReasons.join(' ')).toContain('Обнаружены незащищённые цифры');
    }
    // Остальные потоки не заблокированы.
    expect(bad.streams.find((s) => s.audience === 'SUPPLIER')!.status).toBe('draft');
    // Подтверждение заблокированного события недоступно.
    expectAppError(() => h.service.confirm({}, id), 409, 'INVALID_STATUS');

    // Исправляем текст (возвращаем корректный документ) — снова «На проверке».
    const fixed = h.service.updateStream(
      { bodyDoc: appendText(driver.bodyDoc, DRIVER_TEXT_SUFFIX), version: blocked.version },
      id,
      driver.id,
    );
    expect(fixed.event.status).toBe('on_review');
    const fixedDriver = fixed.streams.find((s) => s.audience === 'DRIVER')!;
    expect(fixedDriver.status).toBe('draft');
    expect(fixedDriver.blockReasons).toEqual([]);
    expect(fixed.recipients.filter((r) => r.audience === 'DRIVER').every((r) => r.status !== 'BLOCKED')).toBe(true);
    expect(h.service.confirm({}, id).event.status).toBe('confirmed');
  });

  it('попытка удалить защищённый токен или подменить факт через API → блокировка', async () => {
    const { h, id, driver } = await generatedHarness();
    const phoneFact = h.service.getEventDetails(id).facts.find((f) => f.key === 'contact_phone')!;
    // Удаляем токен телефона из документа.
    const withoutPhone: EditorDoc = { nodes: driver.bodyDoc.nodes.filter((n) => !(n.type === 'token' && n.factId === phoneFact.id)) };
    const removed = h.service.updateStream({ bodyDoc: withoutPhone, version: driver.version }, id, driver.id);
    expect(removed.event.status).toBe('blocked');
    const removedStream = removed.streams.find((s) => s.audience === 'DRIVER')!;
    expect(removedStream.status).toBe('blocked');
    expect(removedStream.validation.issues.some((i) => i.code === 'REQUIRED_FACT_MISSING')).toBe(true);
    expect(removedStream.blockReasons.join(' ')).toContain('Потерян обязательный факт: Телефон для вопросов');

    // Чужой/несуществующий факт.
    const foreign = h.service.updateStream(
      {
        bodyDoc: { nodes: [...driver.bodyDoc.nodes, { type: 'token', factId: 'unknown:fake' }] },
        version: removedStream.version,
      },
      id,
      driver.id,
    );
    expect(foreign.event.status).toBe('blocked');
    expect(foreign.streams.find((s) => s.audience === 'DRIVER')!.validation.issues.map((i) => i.code)).toContain('UNKNOWN_TOKEN');
  });

  it('редактирование темы письма: пустая тема, перенос строки, потеря даты TECH_CRASH и лишняя цифра блокируют поток', async () => {
    const { h, id, supplier } = await generatedHarness();
    const dateFact = h.service.getEventDetails(id).facts.find((f) => f.key === 'event_date')!;

    const empty = h.service.updateStream(
      { subjectDoc: { nodes: [{ type: 'text', text: '   ' }] }, version: supplier.version },
      id,
      supplier.id,
    );
    expect(empty.event.status).toBe('blocked');
    const emptyStream = empty.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(emptyStream.validation.issues.map((i) => i.code)).toContain('SUBJECT_EMPTY');
    expect(emptyStream.blockReasons.join(' ')).toContain('Тема письма не заполнена');
    expect(empty.streams.find((s) => s.audience === 'DRIVER')!.status).toBe('draft');
    expect(empty.recipients.filter((r) => r.audience === 'SUPPLIER').every((r) => r.status === 'BLOCKED')).toBe(true);

    const multiline = h.service.updateStream(
      {
        subjectDoc: { nodes: [{ type: 'text', text: 'Перенос поставок\nна СЦ Южные Ворота ' }, { type: 'token', factId: dateFact.id }] },
        version: emptyStream.version,
      },
      id,
      supplier.id,
    );
    const multilineStream = multiline.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(multilineStream.validation.issues.map((i) => i.code)).toContain('SUBJECT_MULTILINE');

    const noDate = h.service.updateStream(
      { subjectDoc: { nodes: [{ type: 'text', text: 'Перенос поставок на СЦ Южные Ворота — без штрафов' }] }, version: multilineStream.version },
      id,
      supplier.id,
    );
    const noDateStream = noDate.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(noDateStream.validation.issues.map((i) => i.code)).toContain('SUBJECT_DATE_MISSING');
    expect(noDateStream.status).toBe('blocked');

    const digit = h.service.updateStream(
      { subjectDoc: appendText({ nodes: supplier.subjectDoc!.nodes }, ' 2026'), version: noDateStream.version },
      id,
      supplier.id,
    );
    const digitStream = digit.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(digitStream.validation.issues.map((i) => i.code)).toContain('DIGIT_IN_TEXT');
    expect(digitStream.status).toBe('blocked');
  });

  it('SMS 161–320 → предупреждение (WARNING) и подтверждение доступно; >320 → блокировка', async () => {
    const { h, id, driver } = await generatedHarness();
    expect(driver.smsLength!).toBeLessThanOrEqual(320);
    const toWarning = Math.max(0, 300 - driver.smsLength!);
    const warning = h.service.updateStream(
      { bodyDoc: appendText(driver.bodyDoc, ' ' + 'а'.repeat(toWarning)), version: driver.version },
      id,
      driver.id,
    );
    expect(warning.event.status).toBe('on_review');
    const warningDriver = warning.streams.find((s) => s.audience === 'DRIVER')!;
    expect(warningDriver.smsLength!).toBeGreaterThanOrEqual(161);
    expect(warningDriver.smsLength!).toBeLessThanOrEqual(320);
    expect(warningDriver.smsSegments).toBe(2);
    expect(warningDriver.validation.smsStatus).toBe('warning');
    expect(warningDriver.status).toBe('draft');
    for (const r of warning.recipients.filter((x) => x.audience === 'DRIVER')) {
      expect(r.status).toBe('WARNING');
      expect(r.blockReasons.join(' ')).toContain('2 сегмента');
    }
    // Подтверждение с предупреждением разрешено.
    expect(h.service.confirm({}, id).event.status).toBe('confirmed');
  });

  it('SMS > 320 → SMS_TOO_LONG, поток и событие blocked, строки BLOCKED; сервер пересчитывает независимо от клиента', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    const generated = await h.service.generate({}, created.event.id);
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;
    const tooLong = h.service.updateStream(
      { bodyDoc: appendText(driver.bodyDoc, ' ' + 'а'.repeat(400)), version: driver.version },
      created.event.id,
      driver.id,
    );
    expect(tooLong.event.status).toBe('blocked');
    const stream = tooLong.streams.find((s) => s.audience === 'DRIVER')!;
    expect(stream.status).toBe('blocked');
    expect(stream.smsLength!).toBeGreaterThan(320);
    expect(stream.smsSegments).toBeGreaterThan(2);
    expect(stream.validation.smsStatus).toBe('blocked');
    expect(stream.validation.issues.find((i) => i.code === 'SMS_TOO_LONG')?.message).toBe(
      `Превышен лимит SMS: ${stream.smsLength} символов (максимум 320)`,
    );
    expect(stream.blockReasons.join(' ')).toContain(`Превышен лимит SMS: ${stream.smsLength} символов (максимум 320)`);
    for (const r of tooLong.recipients.filter((x) => x.audience === 'DRIVER')) {
      expect(r.status).toBe('BLOCKED');
    }
  });

  it('чужая/устаревшая версия → 409 VERSION_CONFLICT; чужой поток → 404 STREAM_NOT_FOUND', async () => {
    const { h, id, driver, supplier } = await generatedHarness();
    expectAppError(
      () => h.service.updateStream({ bodyDoc: driver.bodyDoc, version: driver.version + 5 }, id, driver.id),
      409,
      'VERSION_CONFLICT',
    );
    // Версия потока поставщиков не подходит для потока водителей.
    expectAppError(
      () => h.service.updateStream({ bodyDoc: driver.bodyDoc, version: supplier.version === driver.version ? supplier.version + 1 : supplier.version }, id, driver.id),
      409,
      'VERSION_CONFLICT',
    );
    expectAppError(() => h.service.updateStream({ bodyDoc: driver.bodyDoc, version: 1 }, id, 'missing-stream'), 404, 'STREAM_NOT_FOUND');
    expectAppError(() => h.service.updateStream({ bodyDoc: driver.bodyDoc, version: 1 }, 'missing-event', driver.id), 404, 'EVENT_NOT_FOUND');

    // После успешной правки старая версия недействительна.
    const updated = h.service.updateStream({ bodyDoc: appendText(driver.bodyDoc, ' Уточнение.'), version: driver.version }, id, driver.id);
    const newVersion = updated.streams.find((s) => s.audience === 'DRIVER')!.version;
    expect(newVersion).toBe(driver.version + 1);
    expectAppError(
      () => h.service.updateStream({ bodyDoc: appendText(driver.bodyDoc, ' Ещё уточнение.'), version: driver.version }, id, driver.id),
      409,
      'VERSION_CONFLICT',
    );
  });

  it('для SMS тема письма не принимается; для письма можно править только тему', async () => {
    const { h, id, driver, supplier } = await generatedHarness();
    const smsSubject = expectAppError(
      () => h.service.updateStream({ subjectDoc: { nodes: [{ type: 'text', text: 'Тема' }] }, version: driver.version }, id, driver.id),
      422,
      'VALIDATION_ERROR',
    );
    expect(smsSubject.fields!.subjectDoc).toBe('Для SMS тема письма не предусмотрена');

    const onlySubject = h.service.updateStream(
      { subjectDoc: { nodes: supplier.subjectDoc!.nodes }, version: supplier.version },
      id,
      supplier.id,
    );
    expect(onlySubject.event.status).toBe('on_review');
    expect(onlySubject.streams.find((s) => s.audience === 'SUPPLIER')!.edited).toBe(false);
  });
});

describe('Перегенерация потока', () => {
  it('перегенерация заменяет черновик потока, сбрасывает правки, вызывает LLM заново; событие возвращается в «На проверке»', async () => {
    const { h, id, driver, supplier, details } = await generatedHarness();
    const callsBefore = h.llm.calls.length;
    expect(callsBefore).toBe(2);

    // Сначала правим поток.
    const edited = h.service.updateStream(
      { bodyDoc: appendText(supplier.bodyDoc, ' Правка перед перегенерацией.'), version: supplier.version },
      id,
      supplier.id,
    );
    const editedSupplier = edited.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(editedSupplier.edited).toBe(true);

    const regenerated = await h.service.regenerateStream({ version: editedSupplier.version }, id, supplier.id);
    expect(regenerated.event.status).toBe('on_review');
    expect(h.llm.calls.length).toBe(callsBefore + 1);
    expect(h.llm.calls[h.llm.calls.length - 1]!.audience).toBe('SUPPLIER');
    const fresh = regenerated.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(fresh.edited).toBe(false);
    expect(fresh.status).toBe('draft');
    expect(fresh.finalText).not.toContain('Правка перед перегенерацией.');
    expect(fresh.finalText).toBe(supplier.finalText);
    expect(fresh.version).toBe(editedSupplier.version + 1);
    // Поток водителей не тронут.
    const driverAfter = regenerated.streams.find((s) => s.audience === 'DRIVER')!;
    expect(driverAfter.version).toBe(driver.version);
    expect(driverAfter.finalText).toBe(driver.finalText);
    expect(regenerated.event.version).toBeGreaterThan(details.event.version);
  });

  it('перегенерация с испорченным ответом LLM → blocked; затем успешная перегенерация возвращает on_review', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    const first = await h.service.generate({}, created.event.id);
    const driver = first.streams.find((s) => s.audience === 'DRIVER')!;

    h.llm.mode = 'extra_number';
    const blocked = await h.service.regenerateStream({ version: driver.version }, created.event.id, driver.id);
    expect(blocked.event.status).toBe('blocked');
    const blockedDriver = blocked.streams.find((s) => s.audience === 'DRIVER')!;
    expect(blockedDriver.status).toBe('blocked');
    expect(blockedDriver.llmUsed).toBe(true);
    expect(blockedDriver.finalText).toContain('777');
    expect(blocked.recipients.filter((r) => r.audience === 'DRIVER').every((r) => r.status === 'BLOCKED')).toBe(true);

    h.llm.mode = 'ok';
    const restored = await h.service.regenerateStream({ version: blockedDriver.version }, created.event.id, driver.id);
    expect(restored.event.status).toBe('on_review');
    const restoredDriver = restored.streams.find((s) => s.audience === 'DRIVER')!;
    expect(restoredDriver.status).toBe('draft');
    expect(restoredDriver.finalText).not.toContain('777');
  });

  it('перегенерация при недоступной LLM даёт шаблонный фолбэк; версия и 404 проверяются', async () => {
    const { h, id, driver } = await generatedHarness();
    h.llm.mode = 'error';
    const fb = await h.service.regenerateStream({ version: driver.version }, id, driver.id);
    expect(fb.event.status).toBe('on_review');
    const stream = fb.streams.find((s) => s.audience === 'DRIVER')!;
    expect(stream.llmUsed).toBe(false);
    expect(stream.fallbackReason).toBe('llm_unavailable');
    expect(stream.status).toBe('draft');

    await expectAppErrorAsync(
      () => h.service.regenerateStream({ version: driver.version }, id, driver.id),
      409,
      'VERSION_CONFLICT',
    );
    await expectAppErrorAsync(
      () => h.service.regenerateStream({ version: 1 }, id, 'missing'),
      404,
      'STREAM_NOT_FOUND',
    );
  });

  it('регрессия п.4: «Перегенерировать» в потоке водителей обновляет только SMS водителей, не трогая письмо поставщиков', async () => {
    const { h, id, driver, supplier } = await generatedHarness();

    // Правим оба потока, чтобы отличить перегенерацию от простого сохранения.
    const afterDriverEdit = h.service.updateStream(
      { bodyDoc: appendText(driver.bodyDoc, ' ПРАВКА_ВОДИТЕЛЯ'), version: driver.version },
      id,
      driver.id,
    );
    const editedDriver = afterDriverEdit.streams.find((s) => s.audience === 'DRIVER')!;
    const supplierBeforeEdit = afterDriverEdit.streams.find((s) => s.audience === 'SUPPLIER')!;
    const afterSupplierEdit = h.service.updateStream(
      { bodyDoc: appendText(supplier.bodyDoc, ' ПРАВКА_ПОСТАВЩИКА'), version: supplierBeforeEdit.version },
      id,
      supplier.id,
    );
    const driverBeforeRegen = afterSupplierEdit.streams.find((s) => s.audience === 'DRIVER')!;
    const supplierBeforeRegen = afterSupplierEdit.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(driverBeforeRegen.finalText).toContain('ПРАВКА_ВОДИТЕЛЯ');
    expect(supplierBeforeRegen.finalText).toContain('ПРАВКА_ПОСТАВЩИКА');
    expect(supplierBeforeRegen.edited).toBe(true);
    expect(driverBeforeRegen.version).toBe(editedDriver.version);

    const callsBefore = h.llm.calls.length;
    const regenerated = await h.service.regenerateStream({ version: driverBeforeRegen.version }, id, driver.id);

    // LLM вызывается ровно один раз и именно для потока водителей.
    expect(h.llm.calls.length).toBe(callsBefore + 1);
    expect(h.llm.calls[h.llm.calls.length - 1]!.audience).toBe('DRIVER');

    const driverAfter = regenerated.streams.find((s) => s.audience === 'DRIVER')!;
    const supplierAfter = regenerated.streams.find((s) => s.audience === 'SUPPLIER')!;
    // SMS водителей сброшены к свежему черновику без пользовательской правки.
    expect(driverAfter.finalText).toBe(driver.finalText);
    expect(driverAfter.finalText).not.toContain('ПРАВКА_ВОДИТЕЛЯ');
    expect(driverAfter.edited).toBe(false);
    expect(driverAfter.version).toBe(driverBeforeRegen.version + 1);
    // Письмо поставщиков не изменилось: ни текст, ни версия, ни правка.
    expect(supplierAfter.finalText).toBe(supplierBeforeRegen.finalText);
    expect(supplierAfter.finalText).toContain('ПРАВКА_ПОСТАВЩИКА');
    expect(supplierAfter.bodyDoc).toEqual(supplierBeforeRegen.bodyDoc);
    expect(supplierAfter.subjectDoc).toEqual(supplierBeforeRegen.subjectDoc);
    expect(supplierAfter.version).toBe(supplierBeforeRegen.version);
    expect(supplierAfter.edited).toBe(true);

    // В БД и в деталях события то же состояние (поток поставщиков не переписан).
    const fresh = h.service.getEventDetails(id);
    expect(fresh.streams.find((s) => s.audience === 'DRIVER')!.finalText).toBe(driver.finalText);
    expect(fresh.streams.find((s) => s.audience === 'SUPPLIER')!.finalText).toBe(supplierBeforeRegen.finalText);
    const supplierRow = h.db.select().from(streams).where(eq(streams.id, supplier.id)).get()!;
    expect(supplierRow.version).toBe(supplierBeforeRegen.version);
    expect(supplierRow.finalText).toBe(supplierBeforeRegen.finalText);

    // И обратная проверка: перегенерация поставщиков обновляет только письма.
    const driverBeforeSupplierRegen = driverAfter;
    const callsBefore2 = h.llm.calls.length;
    const regeneratedSupplier = await h.service.regenerateStream(
      { version: supplierAfter.version },
      id,
      supplier.id,
    );
    expect(h.llm.calls.length).toBe(callsBefore2 + 1);
    expect(h.llm.calls[h.llm.calls.length - 1]!.audience).toBe('SUPPLIER');
    const driverFinal = regeneratedSupplier.streams.find((s) => s.audience === 'DRIVER')!;
    const supplierFinal = regeneratedSupplier.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(driverFinal.finalText).toBe(driverBeforeSupplierRegen.finalText);
    expect(driverFinal.version).toBe(driverBeforeSupplierRegen.version);
    expect(supplierFinal.finalText).toBe(supplier.finalText);
    expect(supplierFinal.finalText).not.toContain('ПРАВКА_ПОСТАВЩИКА');
    expect(supplierFinal.edited).toBe(false);
  });
});

describe('Инвариант: у каждого получателя-поставщика есть связанная поставка', () => {
  const MESSAGE = 'У получателя-поставщика нет связанной поставки в снимке WMS';

  it('перегенерация потока поставщиков с получателем без поставки → blocked с причиной и без подтверждения', async () => {
    const { h, id, supplier } = await generatedHarness();
    const supplierRecipients = h.db.select().from(recipients).where(eq(recipients.streamId, supplier.id)).all();
    expect(supplierRecipients.length).toBeGreaterThan(0);
    const victim = supplierRecipients[0]!;
    h.db.update(recipients).set({ linked: [] }).where(eq(recipients.id, victim.id)).run();

    const regenerated = await h.service.regenerateStream({ version: supplier.version }, id, supplier.id);
    const regenSupplier = regenerated.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(regenerated.event.status).toBe('blocked');
    expect(regenSupplier.status).toBe('blocked');
    expect(regenSupplier.blockReasons).toContain(MESSAGE);
    const regenVictim = regenerated.recipients.find((r) => r.id === victim.id)!;
    expect(regenVictim.status).toBe('BLOCKED');
    expect(regenVictim.blockReasons).toContain(MESSAGE);
    // Поток водителей не затронут инвариантом поставщиков.
    expect(regenerated.streams.find((s) => s.audience === 'DRIVER')!.status).toBe('draft');
  });

  it('повторная проверка при подтверждении: у получателя-поставщика нет связанной поставки → 422 CONFIRMATION_BLOCKED', async () => {
    const { h, id, supplier, details } = await generatedHarness();
    const supplierRecipients = h.db.select().from(recipients).where(eq(recipients.streamId, supplier.id)).all();
    const victim = supplierRecipients[0]!;
    // Имитируем повреждение данных в обход API: связь с поставкой потеряна, статус события ещё on_review.
    h.db.update(recipients).set({ linked: [] }).where(eq(recipients.id, victim.id)).run();
    expect(h.service.getEventDetails(id).event.status).toBe('on_review');

    const err = await expectAppErrorAsync(
      () => Promise.resolve().then(() => h.service.confirm({ version: details.event.version }, id)),
      422,
      'CONFIRMATION_BLOCKED',
    );
    expect(err.reasons).toContain(MESSAGE);
    const after = h.service.getEventDetails(id);
    expect(after.event.status).toBe('blocked');
    expect(after.event.confirmedAt).toBeNull();
    const blockedSupplier = after.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(blockedSupplier.status).toBe('blocked');
    expect(blockedSupplier.blockReasons).toContain(MESSAGE);
    expect(after.recipients.find((r) => r.id === victim.id)!.status).toBe('BLOCKED');
    // Поток водителей остаётся черновиком.
    expect(after.streams.find((s) => s.audience === 'DRIVER')!.status).toBe('draft');
  });

  it('правка потока поставщиков с получателем без поставки → blocked; восстановление linked возвращает on_review', async () => {
    const { h, id, supplier } = await generatedHarness();
    const supplierRecipients = h.db.select().from(recipients).where(eq(recipients.streamId, supplier.id)).all();
    const victim = supplierRecipients[0]!;
    const originalLinked = victim.linked;
    h.db.update(recipients).set({ linked: [] }).where(eq(recipients.id, victim.id)).run();

    const blocked = h.service.updateStream({ bodyDoc: supplier.bodyDoc, version: supplier.version }, id, supplier.id);
    const blockedSupplier = blocked.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(blocked.event.status).toBe('blocked');
    expect(blockedSupplier.status).toBe('blocked');
    expect(blockedSupplier.blockReasons).toContain(MESSAGE);
    expect(blocked.recipients.find((r) => r.id === victim.id)!.status).toBe('BLOCKED');

    // Восстанавливаем связь с поставкой — поток снова валиден.
    h.db.update(recipients).set({ linked: originalLinked }).where(eq(recipients.id, victim.id)).run();
    const restored = h.service.updateStream({ bodyDoc: supplier.bodyDoc, version: blockedSupplier.version }, id, supplier.id);
    const restoredSupplier = restored.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(restored.event.status).toBe('on_review');
    expect(restoredSupplier.status).toBe('draft');
    expect(restoredSupplier.blockReasons).toEqual([]);
    expect(restored.recipients.find((r) => r.id === victim.id)!.status).toBe('OK');
  });

  it('водитель без связанных заказов не нарушает инвариант поставщика', async () => {
    const { h, id, driver } = await generatedHarness();
    const driverRecipients = h.db.select().from(recipients).where(eq(recipients.streamId, driver.id)).all();
    const victim = driverRecipients[0]!;
    h.db.update(recipients).set({ linked: [] }).where(eq(recipients.id, victim.id)).run();

    const regenerated = await h.service.regenerateStream({ version: driver.version }, id, driver.id);
    const regenDriver = regenerated.streams.find((s) => s.audience === 'DRIVER')!;
    expect(regenerated.event.status).toBe('on_review');
    expect(regenDriver.status).toBe('draft');
    expect(regenDriver.blockReasons).not.toContain(MESSAGE);
    expect(regenerated.recipients.find((r) => r.id === victim.id)!.status).not.toBe('BLOCKED');
  });
});

describe('Подтверждение: идемпотентность, повторная проверка, запреты после подтверждения', () => {
  it('подтверждение переводит событие в «Подтверждено», потоки — в confirmed, фиксирует confirmedAt; повтор идемпотентен', async () => {
    const { h, id, details } = await generatedHarness();
    const confirmed = h.service.confirm({ version: details.event.version }, id);
    expect(confirmed.event.status).toBe('confirmed');
    expect(confirmed.event.confirmedAt).toBe('2026-03-10T07:05:00.000Z');
    expect(confirmed.event.version).toBe(details.event.version + 1);
    expect(confirmed.streams.every((s) => s.status === 'confirmed')).toBe(true);
    expect(confirmed.streams.every((s) => s.blockReasons.length === 0)).toBe(true);
    expect(confirmed.recipients.every((r) => r.status === 'OK' || r.status === 'WARNING')).toBe(true);

    // Повторный запрос возвращает то же состояние и не меняет версии.
    const again = h.service.confirm({}, id);
    expect(again.event.status).toBe('confirmed');
    expect(again.event.version).toBe(confirmed.event.version);
    expect(again.event.confirmedAt).toBe(confirmed.event.confirmedAt);
    expect(again.streams.map((s) => s.version)).toEqual(confirmed.streams.map((s) => s.version));
    expect(again.recipients.map((r) => r.id)).toEqual(confirmed.recipients.map((r) => r.id));
    const rows = h.db.select().from(events).all();
    expect(rows).toHaveLength(1);
  });

  it('после подтверждения любые правки, перегенерация, отмена и повторная генерация отклоняются 409 и не меняют БД', async () => {
    const { h, id, driver } = await generatedHarness();
    const confirmed = h.service.confirm({}, id);

    expectAppError(() => h.service.updateStream({ bodyDoc: appendText(driver.bodyDoc, ' Правка.'), version: driver.version }, id, driver.id), 409, 'EVENT_CONFIRMED');
    await expectAppErrorAsync(() => h.service.regenerateStream({}, id, driver.id), 409, 'EVENT_CONFIRMED');
    await expectAppErrorAsync(() => h.service.generate({}, id), 409, 'EVENT_CONFIRMED');
    expectAppError(() => h.service.cancel({}, id), 409, 'EVENT_CONFIRMED');
    expectAppError(() => h.service.createOrUpdateEvent(stepOne({ id, description: 'Новое описание после подтверждения.' })), 409, 'EVENT_CONFIRMED');
    // Даже неверная версия не должна маскировать запрет: проверяем, что статус не изменился.
    expectAppError(() => h.service.updateStream({ bodyDoc: driver.bodyDoc, version: 999 }, id, driver.id), 409, 'EVENT_CONFIRMED');

    const after = h.service.getEventDetails(id);
    expect(after.event.status).toBe('confirmed');
    expect(after.event.version).toBe(confirmed.event.version);
    expect(after.streams.map((s) => s.status)).toEqual(['confirmed', 'confirmed']);
    expect(after.streams.find((s) => s.audience === 'DRIVER')!.finalText).toBe(driver.finalText);
  });

  it('неверная версия события при подтверждении → 409 VERSION_CONFLICT, статус не меняется', async () => {
    const { h, id, details } = await generatedHarness();
    expectAppError(() => h.service.confirm({ version: details.event.version + 7 }, id), 409, 'VERSION_CONFLICT');
    expect(h.service.getEventDetails(id).event.status).toBe('on_review');
  });

  it('подтверждение черновика до генерации → 409 INVALID_STATUS', () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    expectAppError(() => h.service.confirm({}, created.event.id), 409, 'INVALID_STATUS');
    expect(h.service.getEventDetails(created.event.id).event.status).toBe('draft');
  });

  it('повторная проверка в транзакции: подмена текста потока в БД перед подтверждением → 422 CONFIRMATION_BLOCKED, статус blocked', async () => {
    const { h, id, driver, details } = await generatedHarness();
    // Имитируем обход API/повреждение данных: в БД у потока появляется незащищённая цифра, событие ещё on_review.
    const tamperedDoc: EditorDoc = { nodes: [...driver.bodyDoc.nodes, { type: 'text', text: ' Код 555.' }] };
    h.db.update(streams).set({ bodyDoc: tamperedDoc }).where(eq(streams.id, driver.id)).run();
    expect(h.service.getEventDetails(id).event.status).toBe('on_review');

    const err = await expectAppErrorAsync(
      () => Promise.resolve().then(() => h.service.confirm({ version: details.event.version }, id)),
      422,
      'CONFIRMATION_BLOCKED',
    );
    expect(err.reasons!.join(' ')).toContain('Обнаружены незащищённые цифры: «555»');
    const after = h.service.getEventDetails(id);
    expect(after.event.status).toBe('blocked');
    expect(after.event.confirmedAt).toBeNull();
    const blockedDriver = after.streams.find((s) => s.audience === 'DRIVER')!;
    expect(blockedDriver.status).toBe('blocked');
    expect(blockedDriver.blockReasons.join(' ')).toContain('555');
    expect(blockedDriver.finalText).toContain('555');
    expect(after.recipients.filter((r) => r.audience === 'DRIVER').every((r) => r.status === 'BLOCKED')).toBe(true);
    expect(after.recipients.filter((r) => r.audience === 'DRIVER').every((r) => r.blockReasons.join(' ').includes('555'))).toBe(true);
    // Поток поставщиков при этом валиден и не заблокирован.
    expect(after.streams.find((s) => s.audience === 'SUPPLIER')!.status).toBe('draft');
  });

  it('повторная проверка в транзакции: удалённые получатели → 422 CONFIRMATION_BLOCKED с причиной, поток blocked', async () => {
    const { h, id, supplier, details } = await generatedHarness();
    h.db.delete(recipients).where(eq(recipients.streamId, supplier.id)).run();
    const err = await expectAppErrorAsync(
      () => Promise.resolve().then(() => h.service.confirm({ version: details.event.version }, id)),
      422,
      'CONFIRMATION_BLOCKED',
    );
    expect(err.reasons).toContain('Получатели-поставщики не найдены: подтверждение недоступно');
    const after = h.service.getEventDetails(id);
    expect(after.event.status).toBe('blocked');
    expect(after.streams.find((s) => s.audience === 'SUPPLIER')!.status).toBe('blocked');
    expect(after.streams.find((s) => s.audience === 'SUPPLIER')!.blockReasons).toContain(
      'Получатели-поставщики не найдены: подтверждение недоступно',
    );
    expect(after.streams.find((s) => s.audience === 'DRIVER')!.status).toBe('draft');
  });

  it('повторная проверка: потерянный обязательный факт в теме TECH_CRASH → 422 и блокировка только потока поставщиков', async () => {
    const { h, id, supplier, details } = await generatedHarness();
    const noDateDoc: EditorDoc = { nodes: [{ type: 'text', text: 'Перенос поставок на СЦ Южные Ворота — без штрафов' }] };
    h.db.update(streams).set({ subjectDoc: noDateDoc }).where(eq(streams.id, supplier.id)).run();
    const err = await expectAppErrorAsync(
      () => Promise.resolve().then(() => h.service.confirm({ version: details.event.version }, id)),
      422,
      'CONFIRMATION_BLOCKED',
    );
    expect(err.reasons).toContain('В теме письма должен остаться защищённый факт: дата события');
    const after = h.service.getEventDetails(id);
    expect(after.event.status).toBe('blocked');
    expect(after.streams.find((s) => s.audience === 'SUPPLIER')!.status).toBe('blocked');
    expect(after.streams.find((s) => s.audience === 'SUPPLIER')!.validation.issues.map((i) => i.code)).toContain('SUBJECT_DATE_MISSING');
    expect(after.recipients.filter((r) => r.audience === 'SUPPLIER').every((r) => r.status === 'BLOCKED')).toBe(true);
  });
});

describe('Отмена и обновление шага 1', () => {
  it('отмена черновика → «Отменено», идемпотентна; после отмены запрещены генерация, правки и подтверждение', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    const cancelled = h.service.cancel({ version: created.event.version }, created.event.id);
    expect(cancelled.event.status).toBe('cancelled');
    expect(cancelled.event.cancelledAt).toBe('2026-03-10T07:05:00.000Z');
    expect(cancelled.event.version).toBe(created.event.version + 1);

    const again = h.service.cancel({}, created.event.id);
    expect(again.event.status).toBe('cancelled');
    expect(again.event.version).toBe(cancelled.event.version);

    await expectAppErrorAsync(() => h.service.generate({}, created.event.id), 409, 'EVENT_CANCELLED');
    expectAppError(() => h.service.confirm({}, created.event.id), 409, 'EVENT_CANCELLED');
    expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ id: created.event.id, description: 'Попытка изменить отменённое событие.' })),
      409,
      'EVENT_CANCELLED',
    );
  });

  it('отмена после генерации доступна из on_review/blocked/error; потоки остаются для чтения, статусы не меняются', async () => {
    const { h, id, details } = await generatedHarness();
    const cancelled = h.service.cancel({ version: details.event.version }, id);
    expect(cancelled.event.status).toBe('cancelled');
    expect(cancelled.streams.map((s) => s.status)).toEqual(['draft', 'draft']);
    expect(cancelled.recipients).toHaveLength(12);
    expectAppError(() => h.service.updateStream({ bodyDoc: details.streams[0]!.bodyDoc, version: details.streams[0]!.version }, id, details.streams[0]!.id), 409, 'EVENT_CANCELLED');
    await expectAppErrorAsync(() => h.service.regenerateStream({}, id, details.streams[0]!.id), 409, 'EVENT_CANCELLED');
  });

  it('отмена заблокированного и ошибочного события доступна, отмену можно запросить по версии и получить 409 при конфликте', async () => {
    const h = createHarness({ wmsMode: 'error' });
    const created = h.service.createOrUpdateEvent(stepOne());
    const failed = await h.service.generate({}, created.event.id);
    expect(failed.event.status).toBe('error');
    expectAppError(() => h.service.cancel({ version: failed.event.version + 3 }, created.event.id), 409, 'VERSION_CONFLICT');
    const cancelled = h.service.cancel({ version: failed.event.version }, created.event.id);
    expect(cancelled.event.status).toBe('cancelled');
  });

  it('обновление шага 1 после генерации очищает потоки/факты/получателей, возвращает draft и повышает версию; неизменённые данные — no-op', async () => {
    const { h, id, details } = await generatedHarness();
    const countBefore = {
      streams: h.db.select().from(streams).all().length,
      recipients: h.db.select().from(recipients).all().length,
    };
    expect(countBefore).toEqual({ streams: 2, recipients: 12 });

    // Те же данные — ничего не меняется.
    const same = h.service.createOrUpdateEvent(stepOne({ id, version: details.event.version }));
    expect(same.event.version).toBe(details.event.version);
    expect(same.event.status).toBe('on_review');
    expect(same.streams).toHaveLength(2);

    // Меняем описание — потоки и получатели удаляются, событие снова черновик.
    const changed = h.service.createOrUpdateEvent(
      stepOne({ id, version: details.event.version, description: 'Обновлённое описание события для повторной генерации.' }),
    );
    expect(changed.event.status).toBe('draft');
    expect(changed.event.version).toBe(details.event.version + 1);
    expect(changed.event.description).toBe('Обновлённое описание события для повторной генерации.');
    expect(changed.streams).toEqual([]);
    expect(changed.facts).toEqual([]);
    expect(changed.recipients).toEqual([]);
    expect(changed.snapshot).not.toBeNull(); // прошлый снимок WMS остаётся в истории
    expect(h.db.select().from(streams).all()).toHaveLength(0);
    expect(h.db.select().from(recipients).all()).toHaveLength(0);

    // Новая генерация создаёт свежие потоки без дублей.
    const regenerated = await h.service.generate({ version: changed.event.version }, id);
    expect(regenerated.event.status).toBe('on_review');
    expect(regenerated.streams).toHaveLength(2);
    expect(regenerated.recipients).toHaveLength(12);
    expect(h.db.select().from(streams).all()).toHaveLength(2);
  });

  it('смена срока/типа через шаг 1 пересчитывает дедлайн и потоки (H4 → H2: только водители)', async () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    await h.service.generate({}, created.event.id);
    const current = h.service.getEventDetails(created.event.id);
    const updated = h.service.createOrUpdateEvent(
      stepOne({ id: created.event.id, version: current.event.version, termCode: 'H2' }),
    );
    expect(updated.event.termCode).toBe('H2');
    expect(updated.event.deadlineAt).toBe('2026-03-10T09:00:00.000Z');
    expect(updated.event.status).toBe('draft');
    const regenerated = await h.service.generate({}, created.event.id);
    expect(regenerated.streams.map((s) => s.audience)).toEqual(['DRIVER']);
    expect(regenerated.recipients.every((r) => r.audience === 'DRIVER')).toBe(true);
    expect(regenerated.facts.some((f) => f.key === 'penalty_block')).toBe(false);
  });

  it('шаг 1: неверная версия/неизвестное событие → 404/409; ошибки полей — 422 с причинами', () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(stepOne());
    expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ id: 'missing', version: 1 })),
      404,
      'EVENT_NOT_FOUND',
    );
    expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ id: created.event.id, version: created.event.version + 2 })),
      409,
      'VERSION_CONFLICT',
    );

    const blank = expectAppError(
      () =>
        h.service.createOrUpdateEvent({
          eventType: 'NOPE',
          eventAt: '2026-03-10T10:00',
          termCode: 'NOPE',
          contactName: '   ',
          contactPhone: '123',
          description: '   коротко   ',
        }),
      422,
      'VALIDATION_ERROR',
    );
    expect(blank.fields).toMatchObject({
      eventType: 'Выберите тип события из справочника',
      eventAt: 'Укажите корректные дату и время события',
      termCode: 'Выберите срок устранения из справочника',
      contactName: 'Укажите название контакта',
      contactPhone: 'Укажите корректный российский номер телефона',
      description: 'Описание должно содержать не менее 10 символов',
    });

    const longDesc = expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ description: 'а'.repeat(4001) })),
      422,
      'VALIDATION_ERROR',
    );
    expect(longDesc.fields!.description).toBe('Описание должно содержать не более 4000 символов');

    const missingFields = expectAppError(
      () => h.service.createOrUpdateEvent({ eventType: 'TECH_CRASH' }),
      422,
      'VALIDATION_ERROR',
    );
    expect(missingFields.fields).toMatchObject({
      termCode: 'Выберите срок устранения',
      eventAt: 'Укажите дату и время события',
      contactName: 'Укажите название контакта',
      contactPhone: 'Укажите телефон контакта',
      description: 'Опишите событие',
    });

    const extraField = expectAppError(
      () => h.service.createOrUpdateEvent({ ...stepOne(), status: 'confirmed', objectName: 'Другой объект' }),
      422,
      'VALIDATION_ERROR',
    );
    expect(extraField.fields!._form).toBe('Некорректный формат запроса');
  });

  it('EXACT: точная дата и время обязательны и должны быть позже события; deadlineAt = exactDeadlineAt', () => {
    const h = createHarness();
    const noExact = expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ termCode: 'EXACT' })),
      422,
      'VALIDATION_ERROR',
    );
    expect(noExact.fields!.exactDeadlineAt).toBe('Укажите точную дату и время (МСК)');

    const sameTime = expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ termCode: 'EXACT', exactDeadlineAt: '2026-03-10T07:00:00.000Z' })),
      422,
      'VALIDATION_ERROR',
    );
    expect(sameTime.fields!.exactDeadlineAt).toBe('Срок устранения должен быть позже времени события');

    const earlier = expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ termCode: 'EXACT', exactDeadlineAt: '2026-03-10T06:59:59.000Z' })),
      422,
      'VALIDATION_ERROR',
    );
    expect(earlier.fields!.exactDeadlineAt).toBe('Срок устранения должен быть позже времени события');

    const ok = h.service.createOrUpdateEvent(
      stepOne({ termCode: 'EXACT', exactDeadlineAt: '2026-03-12T15:30:00.000Z' }),
    );
    expect(ok.event.exactDeadlineAt).toBe('2026-03-12T15:30:00.000Z');
    expect(ok.event.deadlineAt).toBe('2026-03-12T15:30:00.000Z');
  });

  it('телефон контакта нормализуется к российскому формату; описание обрезается по краям', () => {
    const h = createHarness();
    const created = h.service.createOrUpdateEvent(
      stepOne({
        contactPhone: '8 (123) 123-45-67',
        contactName: '  Группа поддержки поставщиков  ',
        description: '  Описание события с пробелами по краям.  ',
      }),
    );
    expect(created.event.contactPhone).toBe('+7 123 123-45-67');
    expect(created.event.contactName).toBe('Группа поддержки поставщиков');
    expect(created.event.description).toBe('Описание события с пробелами по краям.');
  });
});

describe('Список событий: фильтры, сортировка, сводка получателей', () => {
  function seedEvents(h: ReturnType<typeof createHarness>) {
    const mk = (eventAt: string, eventType: string, description: string, termCode = 'H4') =>
      h.service.createOrUpdateEvent(stepOne({ eventAt, eventType, description, termCode }));
    const a = mk('2026-03-09T09:00:00.000Z', 'TECH_CRASH', 'Событие вчера в полдень по Москве.'); // 09.03 12:00 МСК
    const b = mk('2026-03-10T06:00:00.000Z', 'IT_OUTAGE', 'Событие сегодня утром по Москве.'); // 10.03 09:00 МСК
    const c = mk('2026-03-10T08:00:00.000Z', 'OVERLOAD', 'Событие сегодня в одиннадцать утра.'); // 10.03 11:00 МСК
    const d = mk('2026-02-20T09:00:00.000Z', 'WEATHER_FORCE', 'Событие в феврале этого года.'); // 20.02 12:00 МСК
    // Одинаковое eventAt у b и e: порядок решает createdAt (у e — позже).
    const e = mk('2026-03-10T06:00:00.000Z', 'SECURITY_CHECK', 'Второе событие сегодня в девять утра.');
    h.db.update(events).set({ createdAt: Date.parse('2026-03-10T06:30:00.000Z') }).where(eq(events.id, e.event.id)).run();
    h.db.update(events).set({ createdAt: Date.parse('2026-03-10T06:10:00.000Z') }).where(eq(events.id, b.event.id)).run();
    return { a: a.event, b: b.event, c: c.event, d: d.event, e: e.event };
  }

  it('сортировка по eventAt убыв., затем по createdAt убыв.; пустой список → []', () => {
    const h = createHarness();
    expect(h.service.listEvents({})).toEqual([]);
    const { a, b, c, d, e } = seedEvents(h);
    const list = h.service.listEvents({});
    expect(list.map((x) => x.id)).toEqual([c.id, e.id, b.id, a.id, d.id]);
    expect(list[0]!.recipientSummary).toBeNull(); // черновик: сводки нет
  });

  it('фильтры по статусу и типу; фильтр по типу не скрывает строки других типов при сбросе', () => {
    const h = createHarness();
    const { a, b, c, d, e } = seedEvents(h);
    h.db.update(events).set({ status: 'cancelled', cancelledAt: Date.parse('2026-03-10T06:40:00.000Z') }).where(eq(events.id, a.id)).run();
    h.db.update(events).set({ status: 'confirmed', confirmedAt: Date.parse('2026-03-10T06:40:00.000Z') }).where(eq(events.id, c.id)).run();

    expect(h.service.listEvents({ status: 'cancelled' }).map((x) => x.id)).toEqual([a.id]);
    expect(h.service.listEvents({ status: 'confirmed' }).map((x) => x.id)).toEqual([c.id]);
    expect(h.service.listEvents({ status: 'draft' }).map((x) => x.id)).toEqual([e.id, b.id, d.id]);
    expect(h.service.listEvents({ status: 'all' })).toHaveLength(5);
    expect(h.service.listEvents({ type: 'IT_OUTAGE' }).map((x) => x.id)).toEqual([b.id]);
    expect(h.service.listEvents({ type: 'TECH_CRASH', status: 'cancelled' }).map((x) => x.id)).toEqual([a.id]);
    expect(h.service.listEvents({ type: 'TECH_CRASH', status: 'confirmed' })).toEqual([]);
  });

  it('периоды today / 7d / 30d / all и произвольный диапазон дат в московских сутках', () => {
    const h = createHarness();
    const { a, b, c, d, e } = seedEvents(h);
    // Сейчас 10.03.2026 10:05 МСК.
    expect(h.service.listEvents({ period: 'today' }).map((x) => x.id)).toEqual([c.id, e.id, b.id]);
    expect(h.service.listEvents({ period: '7d' }).map((x) => x.id)).toEqual([c.id, e.id, b.id, a.id]);
    expect(h.service.listEvents({ period: '30d' }).map((x) => x.id)).toEqual([c.id, e.id, b.id, a.id, d.id]);
    expect(h.service.listEvents({ period: 'all' })).toHaveLength(5);

    expect(h.service.listEvents({ period: 'custom', from: '2026-03-09', to: '2026-03-09' }).map((x) => x.id)).toEqual([a.id]);
    // Явные from/to имеют приоритет над period.
    expect(h.service.listEvents({ period: 'today', from: '2026-02-01', to: '2026-02-28' }).map((x) => x.id)).toEqual([d.id]);
    // Верхняя граница суток включает 23:59:59.000 МСК.
    expect(h.service.listEvents({ from: '2026-03-10', to: '2026-03-10' }).map((x) => x.id)).toEqual([c.id, e.id, b.id]);
  });

  it('некорректные фильтры → 422 VALIDATION_ERROR с полями', () => {
    const h = createHarness();
    const badStatus = expectAppError(() => h.service.listEvents({ status: 'nope' }), 422, 'VALIDATION_ERROR');
    expect(badStatus.fields!.status).toBe('Некорректный статус события');
    const badType = expectAppError(() => h.service.listEvents({ type: 'nope' }), 422, 'VALIDATION_ERROR');
    expect(badType.fields!.type).toBe('Некорректный тип события');
    const badPeriod = expectAppError(() => h.service.listEvents({ period: 'year' }), 422, 'VALIDATION_ERROR');
    expect(badPeriod.fields!.period).toBe('Некорректный период');
    const badDates = expectAppError(() => h.service.listEvents({ from: '10.03.2026', to: '2026-03-10' }), 422, 'VALIDATION_ERROR');
    expect(badDates.fields!.from).toBe('Укажите дату в формате ГГГГ-ММ-ДД');
    const badRange = expectAppError(() => h.service.listEvents({ from: '2026-03-11', to: '2026-03-10' }), 422, 'VALIDATION_ERROR');
    expect(badRange.fields!.from).toBe('Дата начала периода позже даты окончания');
    const badCalendar = expectAppError(() => h.service.listEvents({ from: '2026-02-31' }), 422, 'VALIDATION_ERROR');
    expect(badCalendar.fields!.from).toBe('Некорректная дата');
  });

  it('сводка получателей: «Водители: N · Поставщики: M», для H2 — только водители; при ошибке/черновике — null', async () => {
    const h = createHarness();
    const h4 = h.service.createOrUpdateEvent(stepOne());
    const h4gen = await h.service.generate({}, h4.event.id);
    const h2 = h.service.createOrUpdateEvent(stepOne({ termCode: 'H2' }));
    await h.service.generate({}, h2.event.id);
    const err = createHarness;
    void err;
    h.wms.mode = 'error';
    const failed = h.service.createOrUpdateEvent(stepOne({ termCode: 'H24' }));
    await h.service.generate({}, failed.event.id);

    const list = h.service.listEvents({});
    const byId = new Map(list.map((e) => [e.id, e]));
    const d4 = h4gen.recipients.filter((r) => r.audience === 'DRIVER').length;
    const s4 = h4gen.recipients.filter((r) => r.audience === 'SUPPLIER').length;
    expect(byId.get(h4.event.id)!.recipientSummary).toEqual({ drivers: d4, suppliers: s4, includeSuppliers: true });
    expect(byId.get(h2.event.id)!.recipientSummary).toEqual({ drivers: 4, suppliers: null, includeSuppliers: false });
    expect(byId.get(failed.event.id)!.recipientSummary).toBeNull();
    expect(byId.get(failed.event.id)!.status).toBe('error');
  });

  it('getEventDetails: 404 для неизвестного события; черновик/ошибка скрывают потоки, факты и получателей', async () => {
    const h = createHarness({ wmsMode: 'error' });
    expectAppError(() => h.service.getEventDetails('missing'), 404, 'EVENT_NOT_FOUND');
    const created = h.service.createOrUpdateEvent(stepOne());
    expect(h.service.getEventDetails(created.event.id)).toMatchObject({ streams: [], facts: [], recipients: [], snapshot: null });
    const failed = await h.service.generate({}, created.event.id);
    expect(failed.event.status).toBe('error');
    expect(failed.streams).toEqual([]);
    expect(failed.facts).toEqual([]);
    expect(failed.recipients).toEqual([]);
    expect(failed.snapshot!.status).toBe('error');
  });
});

describe('Гонки и параллельные запросы', () => {
  it('во время генерации повторный запуск, правка, подтверждение, отмена и шаг 1 отклоняются 409 GENERATION_IN_PROGRESS', async () => {
    const h = createHarness({ wmsDelayMs: 120 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const pending = h.service.generate({}, created.event.id);
    // Даём дойти до асинхронного ожидания WMS.
    await sleep(10);
    const generating = h.service.getEventDetails(created.event.id);
    expect(generating.event.status).toBe('generating');
    // Во время генерации потоки скрыты.
    expect(generating.streams).toEqual([]);

    await expectAppErrorAsync(() => h.service.generate({}, created.event.id), 409, 'GENERATION_IN_PROGRESS');
    expectAppError(() => h.service.confirm({}, created.event.id), 409, 'GENERATION_IN_PROGRESS');
    expectAppError(() => h.service.cancel({}, created.event.id), 409, 'GENERATION_IN_PROGRESS');
    expectAppError(
      () => h.service.createOrUpdateEvent(stepOne({ id: created.event.id, description: 'Правка во время генерации события.' })),
      409,
      'GENERATION_IN_PROGRESS',
    );

    const done = await pending;
    expect(done.event.status).toBe('on_review');
    expect(done.streams).toHaveLength(2);
    expect(done.snapshot!.counts).toEqual({ drivers: 7, suppliers: 5 });
    expect(h.wms.calls).toBe(1);
  });

  it('правка потока во время перегенерации другого потока отклоняется 409 GENERATION_IN_PROGRESS', async () => {
    const h = createHarness({ llmDelayMs: 0 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const generated = await h.service.generate({}, created.event.id);
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;
    const supplier = generated.streams.find((s) => s.audience === 'SUPPLIER')!;
    h.llm.delayMs = 120;
    h.llm.mode = 'ok';
    // FakeLlm применяет delayMs только для ok-режима после проверки таймаута; таймаут должен быть больше задержки.
    const pending = h.service.regenerateStream({ version: driver.version }, created.event.id, driver.id);
    await sleep(10);
    expect(h.service.getEventDetails(created.event.id).event.status).toBe('generating');
    expectAppError(
      () => h.service.updateStream({ bodyDoc: supplier.bodyDoc, version: supplier.version }, created.event.id, supplier.id),
      409,
      'GENERATION_IN_PROGRESS',
    );
    await expectAppErrorAsync(
      () => h.service.regenerateStream({ version: supplier.version }, created.event.id, supplier.id),
      409,
      'GENERATION_IN_PROGRESS',
    );
    expectAppError(() => h.service.confirm({}, created.event.id), 409, 'GENERATION_IN_PROGRESS');
    const done = await pending;
    expect(done.event.status).toBe('on_review');
    expect(done.streams.find((s) => s.audience === 'DRIVER')!.version).toBe(driver.version + 1);
  });

  it('два одновременных запуска генерации: один проходит, второй получает 409; дублей потоков и получателей нет', async () => {
    const h = createHarness({ wmsDelayMs: 60 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const results = await Promise.allSettled([
      h.service.generate({}, created.event.id),
      h.service.generate({}, created.event.id),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ status: 409, code: 'GENERATION_IN_PROGRESS' });
    expect(h.db.select().from(streams).all()).toHaveLength(2);
    expect(h.db.select().from(recipients).all()).toHaveLength(12);
    expect(h.wms.calls).toBe(1);
    expect(h.service.getEventDetails(created.event.id).event.status).toBe('on_review');
  });

  it('два одновременных подтверждения: одно подтверждает, второе идемпотентно возвращает confirmed без дублей', async () => {
    const { h, id, details } = await generatedHarness();
    const results = await Promise.allSettled([
      Promise.resolve().then(() => h.service.confirm({ version: details.event.version }, id)),
      Promise.resolve().then(() => h.service.confirm({ version: details.event.version }, id)),
    ]);
    for (const r of results) {
      expect(r.status).toBe('fulfilled');
      if (r.status === 'fulfilled') {
        expect(r.value.event.status).toBe('confirmed');
      }
    }
    const final = h.service.getEventDetails(id);
    expect(final.event.confirmedAt).toBe('2026-03-10T07:05:00.000Z');
    expect(final.event.version).toBe(details.event.version + 1);
    expect(h.db.select().from(recipients).all()).toHaveLength(12);
    expect(h.db.select().from(streams).all()).toHaveLength(2);
  });

  it('изменение статуса события во время генерации (внешнее вмешательство) → генерация прерывается, потоки не записываются', async () => {
    const h = createHarness({ wmsDelayMs: 80 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const pending = h.service.generate({}, created.event.id);
    await sleep(10);
    h.db.update(events).set({ status: 'cancelled', cancelledAt: Date.now() }).where(eq(events.id, created.event.id)).run();
    const result = await pending;
    expect(result.event.status).toBe('cancelled');
    expect(result.streams).toEqual([]);
    expect(result.recipients).toEqual([]);
    expect(h.db.select().from(streams).all()).toHaveLength(0);
    // Снимок WMS зафиксирован, но потоки/факты не созданы.
    expect(h.db.select().from(events).all()).toHaveLength(1);
    expect(result.snapshot).not.toBeNull();
    expect(result.snapshot!.status).toBe('ok');
  });

  it('отмена во время генерации запрещена; после завершения генерации отмена проходит', async () => {
    const h = createHarness({ wmsDelayMs: 60 });
    const created = h.service.createOrUpdateEvent(stepOne());
    const pending = h.service.generate({}, created.event.id);
    await sleep(10);
    expectAppError(() => h.service.cancel({}, created.event.id), 409, 'GENERATION_IN_PROGRESS');
    const generated = await pending;
    expect(generated.event.status).toBe('on_review');
    const cancelled = h.service.cancel({ version: generated.event.version }, created.event.id);
    expect(cancelled.event.status).toBe('cancelled');
    // Отменённое событие отображается в списке.
    const list = h.service.listEvents({ status: 'cancelled' });
    expect(list.map((e) => e.id)).toContain(created.event.id);
  });
});
