import type {
  Audience,
  Channel,
  EventTypeCode,
  TermCode,
} from '@/domain/catalogs';
import type { WmsDataset } from '@/domain/wms';

export interface Clock {
  now(): Date;
}

export interface WmsPort {
  readonly sourceName: string;
  fetchDataset(input: { eventAt: Date; now: Date }): Promise<WmsDataset>;
}

export interface LlmRequest {
  eventId: string;
  audience: Audience;
  channel: Channel;
  eventType: EventTypeCode;
  termCode: TermCode;
  /** Только обезличенный текст: псевдонимы вместо ПДн, без сырых значений. */
  anonymizedDescription: string;
  requiredFactKeys: string[];
  optionalFactKeys: string[];
}

/** Расход токенов одного вызова LLM. Для провайдеров без поля usage — приблизительная оценка. */
export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** true, если значения оценены по длине текста (у провайдера нет реального usage). */
  estimated?: boolean;
}

export interface LlmResponse {
  text: string;
  provider: string;
  model?: string;
  usage?: LlmUsage;
}

export interface LlmPort {
  readonly providerName: string;
  generateStream(request: LlmRequest, options?: { timeoutMs?: number }): Promise<LlmResponse>;
}

export interface AnonymizedText {
  text: string;
  pseudonyms: Array<{ placeholder: string; category: string }>;
}

export interface AnonymizerPort {
  anonymize(text: string): AnonymizedText;
}

export interface AppLogger {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

export function systemClock(): Clock {
  return { now: () => new Date() };
}
