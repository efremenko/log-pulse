import { STREAM_TITLES, eventTypeLabel, termLabel, type Audience, type Channel, type EventTypeCode, type TermCode } from '@/domain/catalogs';
import { formatMoscowDateTime } from '@/domain/datetime';
import type { LlmUsage } from './ports';

/** Расход токенов по одному потоку (SMS водителям / email поставщикам). */
export interface StreamUsageReport {
  audience: Audience;
  channel: Channel;
  /** true — черновик собран LLM; false — использован детерминированный шаблон. */
  llmUsed: boolean;
  fallbackReason: string | null;
  provider: string;
  model: string | null;
  usage: LlmUsage | null;
}

/** Отчёт о генерации/перегенерации: что сделано, когда и сколько токенов потрачено. */
export interface GenerationUsageReport {
  eventId: string;
  eventType: EventTypeCode;
  termCode: TermCode;
  action: 'generate' | 'regenerate';
  at: Date;
  streams: StreamUsageReport[];
}

/**
 * Потребитель отчётов о расходе токенов. Реализация не должна бросать исключения
 * и блокировать основной поток генерации (см. `VkReporter`).
 */
export interface UsageReporter {
  report(report: GenerationUsageReport): void;
}

function formatTokens(usage: LlmUsage | null): string {
  if (!usage || usage.totalTokens <= 0) return 'токены 0';
  const approx = usage.estimated ? '≈' : '';
  return `токены ${approx}${usage.totalTokens} (prompt ${usage.promptTokens} + completion ${usage.completionTokens})`;
}

/** Человекочитаемый текст отчёта для ВК (и не только). Чистая функция — удобна для тестов. */
export function formatUsageReport(report: GenerationUsageReport): string {
  const provider = report.streams[0]?.provider ?? '—';
  const model = report.streams[0]?.model ?? null;
  const action =
    report.action === 'generate'
      ? 'генерация черновиков'
      : `перегенерация потока «${report.streams[0] ? STREAM_TITLES[report.streams[0].audience] : '—'}»`;

  const lines: string[] = [
    'LogPulse — отчёт о запросе',
    '',
    `Действие: ${action}`,
    `Событие: ${eventTypeLabel(report.eventType)} (${report.eventType}), срок: ${termLabel(report.termCode)}`,
    `Время: ${formatMoscowDateTime(report.at)} (МСК)`,
    `Провайдер: ${provider}${model ? ` / ${model}` : ''}`,
    '',
    'Потоки:',
  ];

  for (const stream of report.streams) {
    const kind = stream.llmUsed ? 'LLM' : 'по шаблону';
    lines.push(`• ${STREAM_TITLES[stream.audience]} — ${kind}, ${formatTokens(stream.usage)}`);
  }

  const total = report.streams.reduce((sum, s) => sum + (s.usage?.totalTokens ?? 0), 0);
  const estimated = report.streams.some((s) => s.usage?.estimated);
  lines.push('', `Итого токенов: ${estimated ? '≈' : ''}${total}`);

  return lines.join('\n');
}
