import { afterEach, describe, expect, it } from 'vitest';
import { formatUsageReport, type GenerationUsageReport } from '@/application/usage';
import { closeAllHarnesses, createHarness, stepOne } from './helpers';

afterEach(() => {
  closeAllHarnesses();
});

const SAMPLE: GenerationUsageReport = {
  eventId: 'e-1',
  eventType: 'TECH_CRASH',
  termCode: 'H4',
  action: 'generate',
  at: new Date('2026-03-10T07:05:00.000Z'), // 10.03.2026 10:05 МСК
  streams: [
    {
      audience: 'DRIVER',
      channel: 'SMS',
      llmUsed: true,
      fallbackReason: null,
      provider: 'gigachat',
      model: 'GigaChat-2',
      usage: { promptTokens: 300, completionTokens: 112, totalTokens: 412 },
    },
    {
      audience: 'SUPPLIER',
      channel: 'EMAIL',
      llmUsed: false,
      fallbackReason: 'llm_timeout',
      provider: 'gigachat',
      model: 'GigaChat-2',
      usage: null,
    },
  ],
};

describe('formatUsageReport', () => {
  it('включает действие, событие, время (МСК), провайдера и токены по потокам', () => {
    const text = formatUsageReport(SAMPLE);
    expect(text).toContain('Действие: генерация черновиков');
    expect(text).toContain('срок: До 4 часов');
    expect(text).toContain('Время: 10.03.2026 10:05 (МСК)');
    expect(text).toContain('Провайдер: gigachat / GigaChat-2');
    expect(text).toContain('• Водители — SMS — LLM, токены 412 (prompt 300 + completion 112)');
    expect(text).toContain('• Поставщики — Email — по шаблону, токены 0');
    expect(text).toContain('Итого токенов: 412');
  });

  it('помечает оценку знаком «≈» и называет поток при перегенерации', () => {
    const report: GenerationUsageReport = {
      ...SAMPLE,
      action: 'regenerate',
      streams: [
        {
          audience: 'SUPPLIER',
          channel: 'EMAIL',
          llmUsed: true,
          fallbackReason: null,
          provider: 'demo',
          model: 'demo-deterministic-v1',
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimated: true },
        },
      ],
    };
    const text = formatUsageReport(report);
    expect(text).toContain('перегенерация потока «Поставщики — Email»');
    expect(text).toContain('токены ≈15');
    expect(text).toContain('Итого токенов: ≈15');
  });
});

describe('Сервис: отчёты о расходе токенов', () => {
  it('после генерации отдаёт отчёт по каждому потоку с ненулевыми токенами', async () => {
    const reports: GenerationUsageReport[] = [];
    const h = createHarness({ usageReporter: { report: (r) => reports.push(r) } });
    const created = h.service.createOrUpdateEvent(stepOne());
    await h.service.generate({ version: created.event.version }, created.event.id);

    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    expect(report.action).toBe('generate');
    expect(report.eventId).toBe(created.event.id);
    expect(report.eventType).toBe('TECH_CRASH');
    expect(report.termCode).toBe('H4');
    expect(report.streams.map((s) => s.audience).sort()).toEqual(['DRIVER', 'SUPPLIER']);
    for (const stream of report.streams) {
      expect(stream.llmUsed).toBe(true);
      expect(stream.provider).toBe('demo');
      expect(stream.usage?.totalTokens ?? 0).toBeGreaterThan(0);
    }
  });

  it('перегенерация одного потока даёт отчёт только по нему', async () => {
    const reports: GenerationUsageReport[] = [];
    const h = createHarness({ usageReporter: { report: (r) => reports.push(r) } });
    const created = h.service.createOrUpdateEvent(stepOne());
    const details = await h.service.generate({ version: created.event.version }, created.event.id);
    reports.length = 0;

    const supplier = details.streams.find((s) => s.audience === 'SUPPLIER')!;
    await h.service.regenerateStream({ version: supplier.version }, created.event.id, supplier.id);

    expect(reports).toHaveLength(1);
    expect(reports[0]!.action).toBe('regenerate');
    expect(reports[0]!.streams).toHaveLength(1);
    expect(reports[0]!.streams[0]!.audience).toBe('SUPPLIER');
  });

  it('ошибка приёмника отчётов не ломает генерацию', async () => {
    const h = createHarness({
      usageReporter: {
        report: () => {
          throw new Error('reporter failed');
        },
      },
    });
    const created = h.service.createOrUpdateEvent(stepOne());
    const details = await h.service.generate({ version: created.event.version }, created.event.id);
    expect(details.event.status).toBe('on_review');
    expect(h.entries.some((e) => e.event === 'usage_report_failed')).toBe(true);
  });
});
