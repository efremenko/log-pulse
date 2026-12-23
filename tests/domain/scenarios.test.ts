import { describe, expect, it } from 'vitest';
import type { LlmRequest } from '@/application/ports';
import { EVENT_TYPES, TERMS, type EventTypeCode, type TermCode } from '@/domain/catalogs';
import { parseMarkerText, renderDoc, type EditorDoc } from '@/domain/editor';
import { FACT_VALUE } from '@/domain/facts';
import { factsForEvent, planStreams, FALLBACK_REASON_TEXT } from '@/domain/messages';
import { FIXED_SIGNATURE, buildStreamTemplate, buildSubjectTemplate, defaultTemplateConfig } from '@/domain/templates';
import { computeDeadline, hasSupplierStream } from '@/domain/terms';
import { validateStreamDocument, type ValidationFact } from '@/domain/validation';
import type { DriverTrip, FilteredWmsRows, SupplierDelivery } from '@/domain/wms';
import { buildDemoLlmText } from '@/infrastructure/llm';

const EVENT_AT = new Date('2026-03-10T07:00:00.000Z'); // 10.03.2026 10:00 МСК

const driver = (over: Partial<DriverTrip> = {}): DriverTrip => ({
  id: 'd1',
  kind: 'driver',
  name: 'Соколов Алексей',
  phone: '+7 900 100-00-01',
  plannedAt: '2026-03-10T08:00:00.000Z',
  orderNumber: 'З-5101',
  ...over,
});

const supplier = (over: Partial<SupplierDelivery> = {}): SupplierDelivery => ({
  id: 's1',
  kind: 'supplier',
  name: 'ООО «Вектор-Тест»',
  email: 'sales01@example.test',
  plannedAt: '2026-03-10T08:30:00.000Z',
  supplyNumber: 'П-2101',
  amount: 12_500,
  ...over,
});

function renderScenario(eventType: EventTypeCode, termCode: TermCode) {
  const rows: FilteredWmsRows = {
    drivers: [driver()],
    suppliers: hasSupplierStream(termCode) ? [supplier()] : [],
  };
  const deadline = computeDeadline(termCode, EVENT_AT, new Date(EVENT_AT.getTime() + 5 * 86_400_000)).deadlineAt;
  const factDrafts = factsForEvent({
    eventType,
    termCode,
    eventAt: EVENT_AT,
    exactDeadlineAt: termCode === 'EXACT' ? new Date(EVENT_AT.getTime() + 5 * 86_400_000) : null,
    objectName: 'Южные ворота',
    contactName: 'Группа поддержки поставщиков',
    contactPhone: '+7 123 123-45-67',
    rows,
  });
  const facts: ValidationFact[] = factDrafts.map((f) => ({
    id: `f_${f.key}`,
    key: f.key,
    label: f.label,
    value: f.value,
  }));
  const resolve = (key: string) => facts.find((f) => f.key === key)?.id ?? null;
  const plans = planStreams({
    eventType,
    termCode,
    hasSupplierStream: hasSupplierStream(termCode),
    templateConfig: defaultTemplateConfig,
    facts: factDrafts,
  });
  const streams = plans.map((plan) => {
    const bodyDoc: EditorDoc = parseMarkerText(plan.bodyTemplate, resolve);
    const subjectDoc = plan.subjectTemplate !== null ? parseMarkerText(plan.subjectTemplate, resolve) : null;
    const validation = validateStreamDocument({
      audience: plan.audience,
      channel: plan.audience === 'DRIVER' ? 'SMS' : 'EMAIL',
      eventType,
      termCode,
      requiredKeys: plan.requiredKeys,
      allowedOptionalKeys: plan.optionalKeys,
      subjectRequiredKeys: plan.subjectRequiredKeys,
      facts,
      bodyDoc,
      subjectDoc,
      signature: FIXED_SIGNATURE,
    });
    return { plan, bodyDoc, subjectDoc, validation };
  });
  return { deadline, factDrafts, plans, streams, facts };
}

describe('подбор потоков, фактов и шаблонов: матрица 5 типов × 7 сроков (35 сценариев)', () => {
  for (const type of EVENT_TYPES) {
    for (const term of TERMS) {
      it(`${type.code} + ${term.code}:${term.code === 'H2' ? ' только водители (SMS), шаблоны валидны' : ' водители (SMS) + поставщики (Email), шаблоны валидны'}`, () => {
        const { factDrafts, plans, streams, facts } = renderScenario(type.code, term.code);

        // Потоки: водители всегда; поставщики — для всех сроков, кроме «До 2 часов».
        if (term.code === 'H2') {
          expect(plans.map((p) => p.audience)).toEqual(['DRIVER']);
        } else {
          expect(plans.map((p) => p.audience)).toEqual(['DRIVER', 'SUPPLIER']);
        }

        for (const stream of streams) {
          expect(stream.validation.issues, `${type.code}/${term.code}/${stream.plan.audience}: ${stream.validation.issues.map((i) => i.message).join('; ')}`).toEqual([]);
          expect(stream.validation.valid).toBe(true);
        }

        // Рендер подставляет значения фактов и не оставляет маркеров.
        for (const stream of streams) {
          const valueOf = (id: string) => facts.find((f) => f.id === id)?.value;
          const text = renderDoc(stream.bodyDoc, valueOf);
          expect(text).not.toContain('{{fact:');
          expect(text).not.toContain('⟦');
          if (stream.plan.audience === 'DRIVER') {
            expect(stream.validation.charCount).toBeLessThanOrEqual(160);
            expect(stream.validation.smsStatus).toBe('ok');
            expect(text).toContain('Южные ворота');
            expect(text).toContain('10.03.2026');
            expect(text).toContain('10:00');
            expect(text).toContain('+7 123 123-45-67');
          } else {
            const renderedSubject = renderDoc(stream.subjectDoc as EditorDoc, valueOf);
            expect(renderedSubject.trim().length).toBeGreaterThan(0);
            expect(stream.validation.finalText).toContain(FIXED_SIGNATURE);
            expect(text).toContain('П-2101');
            // Заказы и поставки водителей в письмо поставщику не попадают: только его поставки.
            expect(text).not.toContain('П-1101');
            expect(text).not.toContain('З-5101');
            expect(text).toContain('Группа поддержки поставщиков');
          }
        }

        // «Более 48 часов»: без точной даты, с инструкцией «Северные ворота» и «сообщим дополнительно».
        if (term.code === 'OVER_48') {
          const deadlineFact = factDrafts.find((f) => f.key === 'deadline_at');
          expect(deadlineFact).toBeUndefined();
          const exact = factDrafts.find((f) => f.key === 'exact_term_note');
          expect(exact?.value).toBe(FACT_VALUE.exactTermNote);
          const supplierStream = streams.find((s) => s.plan.audience === 'SUPPLIER');
          expect(supplierStream).toBeDefined();
          const north = factDrafts.find((f) => f.key === 'north_gate_instruction');
          expect(north?.value).toContain('Северные ворота');
          expect(supplierStream!.validation.finalText).toContain('Северные ворота');
          expect(supplierStream!.validation.finalText).toContain('сообщим дополнительно');
          for (const stream of streams) {
            expect(stream.validation.finalText).not.toMatch(/\b(1[1-9]|2\d|3[01])\.03\.2026\b/);
          }
        } else {
          expect(factDrafts.find((f) => f.key === 'deadline_at')).toBeDefined();
        }

        // TECH_CRASH: блок штрафов — для поставщиков при любом сроке, где поток поставщиков есть.
        if (type.code === 'TECH_CRASH' && term.code !== 'H2') {
          const penalty = factDrafts.find((f) => f.key === 'penalty_block');
          expect(penalty?.value).toBe('Штрафы за перенос поставки не начисляются');
          const supplierStream = streams.find((s) => s.plan.audience === 'SUPPLIER')!;
          expect(supplierStream.validation.finalText).toContain('Штрафы за перенос поставки не начисляются');
          expect(supplierStream.plan.requiredKeys).toContain('penalty_block');
        } else {
          expect(factDrafts.find((f) => f.key === 'penalty_block')).toBeUndefined();
        }

        // Для H2 факты поставщиков не создаются.
        if (term.code === 'H2') {
          expect(factDrafts.find((f) => f.key === 'supplier_directive')).toBeUndefined();
          expect(factDrafts.find((f) => f.key === 'affected_supplies')).toBeUndefined();
        }
      });
    }
  }
});

describe('отдельные сценарии подбора', () => {
  it('сроки считаются от eventAt: H2 = +2ч, H4 = +4ч, END_OF_DAY = 23:59:59 МСК, H24, H48, OVER_48 = null', () => {
    const d = (term: TermCode) => computeDeadline(term, EVENT_AT).deadlineAt?.toISOString() ?? null;
    expect(d('H2')).toBe('2026-03-10T09:00:00.000Z');
    expect(d('H4')).toBe('2026-03-10T11:00:00.000Z');
    expect(d('END_OF_DAY')).toBe('2026-03-10T20:59:59.000Z');
    expect(d('H24')).toBe('2026-03-11T07:00:00.000Z');
    expect(d('H48')).toBe('2026-03-12T07:00:00.000Z');
    expect(d('OVER_48')).toBeNull();
  });

  it('«До 2 часов»: поток водителей создаётся, поток поставщиков — нет, даже при наличии поставок в WMS', () => {
    const rows: FilteredWmsRows = { drivers: [driver()], suppliers: [supplier()] };
    const facts = factsForEvent({
      eventType: 'TECH_CRASH',
      termCode: 'H2',
      eventAt: EVENT_AT,
      objectName: 'Южные ворота',
      contactName: 'Группа поддержки поставщиков',
      contactPhone: '+7 123 123-45-67',
      rows,
    });
    const plans = planStreams({
      eventType: 'TECH_CRASH',
      termCode: 'H2',
      hasSupplierStream: hasSupplierStream('H2'),
      templateConfig: defaultTemplateConfig,
      facts,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]!.audience).toBe('DRIVER');
    expect(plans[0]!.subjectTemplate).toBeNull();
    // Для H2 поток поставщиков не создаётся, поэтому поставки и факты поставщиков не формируются.
    expect(facts.find((f) => f.key === 'affected_supplies')).toBeUndefined();
    expect(facts.find((f) => f.key === 'supplier_directive')).toBeUndefined();
  });

  it('пустой снимок WMS: общий факт поставок получает текстовую заглушку, шаблоны остаются валидными', () => {
    const facts = factsForEvent({
      eventType: 'IT_OUTAGE',
      termCode: 'H4',
      eventAt: EVENT_AT,
      objectName: 'Южные ворота',
      contactName: 'Группа поддержки поставщиков',
      contactPhone: '+7 123 123-45-67',
      rows: { drivers: [], suppliers: [] },
    });
    expect(facts.find((f) => f.key === 'affected_supplies')?.value).toBe(FACT_VALUE.noSupplies);
    expect(facts.find((f) => f.key === 'affected_orders')).toBeUndefined();
  });

  it('удалены персональные факты (заказы, плановые времена, суммы); affected_supplies — только поставки поставщиков', () => {
    const rows: FilteredWmsRows = {
      drivers: [driver({ plannedAt: '2026-03-10T09:30:00.000Z' })],
      suppliers: [
        supplier({ supplyNumber: 'П-2101', plannedAt: '2026-03-10T08:30:00.000Z', amount: 12_500 }),
        supplier({ id: 's2', supplyNumber: 'П-2102', email: 'sales02@example.test', plannedAt: '2026-03-10T09:00:00.000Z', amount: 7_300.4 }),
      ],
    };
    const facts = factsForEvent({
      eventType: 'OVERLOAD',
      termCode: 'H4',
      eventAt: EVENT_AT,
      objectName: 'Южные ворота',
      contactName: 'Группа поддержки поставщиков',
      contactPhone: '+7 123 123-45-67',
      rows,
    });
    expect(facts.find((f) => f.key === 'affected_supplies')?.value).toBe('П-2101, П-2102');
    expect(facts.find((f) => f.key === 'affected_supplies')?.requiredFor).toEqual(['SUPPLIER']);
    for (const key of ['affected_orders', 'planned_1', 'planned_2', 'amount_1', 'total_amount']) {
      expect(facts.find((f) => f.key === key)).toBeUndefined();
    }
  });

  it('обязательные факты потоков совпадают с шаблонами и требованиями ТЗ', () => {
    const driver = buildStreamTemplate('DRIVER', 'IT_OUTAGE', 'H4');
    expect(driver.requiredKeys).toEqual(
      expect.arrayContaining(['object_name', 'event_date', 'event_time', 'driver_directive', 'deadline_at', 'contact_phone']),
    );
    const supplierOver = buildStreamTemplate('SUPPLIER', 'TECH_CRASH', 'OVER_48');
    expect(supplierOver.requiredKeys).toEqual(
      expect.arrayContaining([
        'object_name',
        'event_date',
        'event_time',
        'supplier_directive',
        'affected_supplies',
        'contact_name',
        'contact_phone',
        'exact_term_note',
        'north_gate_instruction',
        'penalty_block',
      ]),
    );
    expect(supplierOver.requiredKeys).not.toContain('deadline_at');
    const supplierH4 = buildStreamTemplate('SUPPLIER', 'OVERLOAD', 'H4');
    expect(supplierH4.requiredKeys).not.toContain('penalty_block');
    expect(supplierH4.requiredKeys).toContain('deadline_at');
  });

  it('темы писем: ровно 5 формулировок из таблицы 4.3; только TECH_CRASH требует дату в теме', () => {
    expect(buildSubjectTemplate('TECH_CRASH').template).toBe(
      'Перенос поставок на СЦ Южные Ворота {{fact:event_date}} — без штрафов',
    );
    expect(buildSubjectTemplate('TECH_CRASH').requiredKeys).toEqual(['event_date']);
    expect(buildSubjectTemplate('IT_OUTAGE').template).toBe(
      'Временная задержка приёмки по поставкам на СЦ Южные Ворота',
    );
    expect(buildSubjectTemplate('OVERLOAD').template).toBe(
      'Важно: смещение слота приёмки по поставкам (СЦ Южные Ворота)',
    );
    expect(buildSubjectTemplate('WEATHER_FORCE').template).toBe(
      'Ограничение подъезда к СЦ Южные Ворота: перенос поставок',
    );
    expect(buildSubjectTemplate('SECURITY_CHECK').template).toBe(
      'Приёмка приостановлена по техническим причинам, слот перенесён без штрафов',
    );
    for (const type of ['IT_OUTAGE', 'OVERLOAD', 'WEATHER_FORCE', 'SECURITY_CHECK'] as const) {
      expect(buildSubjectTemplate(type).requiredKeys).toEqual([]);
    }
  });

  it('фиксированная подпись и тексты причин фолбэка заданы в домене', () => {
    expect(FIXED_SIGNATURE).toBe('С уважением,\nГруппа поддержки поставщиков\nСЦ «Южные ворота»');
    expect(FALLBACK_REASON_TEXT.llm_disabled).toMatch(/LLM/);
    expect(FALLBACK_REASON_TEXT.llm_unavailable).toMatch(/недоступна/);
    expect(FALLBACK_REASON_TEXT.llm_timeout).toMatch(/ожидания/);
    expect(FALLBACK_REASON_TEXT.anonymization_failed).toMatch(/обезличить/);
  });

  it('шаблоны не содержат незащищённых цифр (только плейсхолдеры фактов)', () => {
    for (const type of EVENT_TYPES) {
      for (const term of TERMS) {
        const driverTpl = buildStreamTemplate('DRIVER', type.code, term.code);
        const supplierTpl = buildStreamTemplate('SUPPLIER', type.code, term.code);
        for (const text of [driverTpl.bodyTemplate, supplierTpl.bodyTemplate]) {
          expect(text.replace(/\{\{fact:[A-Za-z0-9_-]+\}\}/g, '')).not.toMatch(/\p{Nd}/u);
        }
      }
    }
  });
});

describe('SMS водителям: демо-ответ LLM укладывается в 160 символов (1 сегмент) для всех 5 типов × 7 сроков', () => {
  for (const type of EVENT_TYPES) {
    for (const term of TERMS) {
      it(`${type.code} + ${term.code} → ≤160 символов, один сегмент, валиден`, () => {
        const { facts, plans } = renderScenario(type.code, term.code);
        const plan = plans.find((p) => p.audience === 'DRIVER')!;
        const request: LlmRequest = {
          eventId: 'evt-sms-matrix',
          audience: 'DRIVER',
          channel: 'SMS',
          eventType: type.code,
          termCode: term.code,
          anonymizedDescription: 'Обезличенное описание события для проверки длины SMS.',
          requiredFactKeys: plan.requiredKeys,
          optionalFactKeys: plan.optionalKeys,
        };
        const bodyDoc = parseMarkerText(buildDemoLlmText(request), (key) => facts.find((f) => f.key === key)?.id ?? null);
        const validation = validateStreamDocument({
          audience: 'DRIVER',
          channel: 'SMS',
          eventType: type.code,
          termCode: term.code,
          requiredKeys: plan.requiredKeys,
          allowedOptionalKeys: plan.optionalKeys,
          subjectRequiredKeys: [],
          facts,
          bodyDoc,
          subjectDoc: null,
          signature: FIXED_SIGNATURE,
        });
        expect(validation.issues).toEqual([]);
        expect(validation.valid).toBe(true);
        expect(validation.charCount, `${type.code}/${term.code}: ${validation.finalText}`).toBeLessThanOrEqual(160);
        expect(validation.segments).toBe(1);
        expect(validation.smsStatus).toBe('ok');
        // Водительская SMS не содержит подписи и строки «Тема:».
        expect(validation.finalText).not.toContain('С уважением');
        expect(validation.finalText).not.toContain('Тема:');
      });
    }
  }
});
