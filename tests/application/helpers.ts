import { LogPulseService, type ServiceDeps } from '@/application/service';
import type {
  AnonymizedText,
  AnonymizerPort,
  AppLogger,
  Clock,
  LlmPort,
  LlmRequest,
  LlmResponse,
  WmsPort,
} from '@/application/ports';
import type { UsageReporter } from '@/application/usage';
import type { WmsDataset } from '@/domain/wms';
import { type TemplateConfig, defaultTemplateConfig } from '@/domain/templates';
import type { DemoLlmFailure } from '@/infrastructure/config';
import { openDatabase, type DbHandle } from '@/infrastructure/db/client';
import { DemoAnonymizer } from '@/infrastructure/anonymizer';
import { buildDemoLlmText, corruptDemoLlMText, estimateUsage, LlmError } from '@/infrastructure/llm';
import { createLogger, type LogEntry } from '@/infrastructure/logger';
import { DemoWmsAdapter, WmsError, WMS_ERROR_TEXT } from '@/infrastructure/wms';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type FakeWmsMode = 'ok' | 'error' | 'timeout' | 'bad' | 'empty' | 'no_drivers' | 'no_suppliers';
export type FakeLlmMode = 'ok' | 'error' | 'timeout' | 'disabled' | DemoLlmFailure;

export class FakeWms implements WmsPort {
  readonly sourceName = 'Демо-WMS';
  mode: FakeWmsMode = 'ok';
  delayMs = 0;
  calls = 0;
  private readonly demo = new DemoWmsAdapter({ delayMs: 0, failure: null, timeoutMs: 1000 });

  async fetchDataset(input: { eventAt: Date; now: Date }): Promise<WmsDataset> {
    this.calls += 1;
    if (this.delayMs > 0) await sleep(this.delayMs);
    if (this.mode === 'error') throw new WmsError('WMS_UNAVAILABLE', WMS_ERROR_TEXT.WMS_UNAVAILABLE);
    if (this.mode === 'timeout') {
      await sleep(300);
      throw new WmsError('WMS_TIMEOUT', WMS_ERROR_TEXT.WMS_TIMEOUT);
    }
    if (this.mode === 'bad') {
      return { drivers: [{ id: 1 }], suppliers: [] } as unknown as WmsDataset;
    }
    const dataset = await this.demo.fetchDataset(input);
    if (this.mode === 'empty') return { drivers: [], suppliers: [] };
    if (this.mode === 'no_drivers') return { drivers: [], suppliers: dataset.suppliers };
    if (this.mode === 'no_suppliers') return { drivers: dataset.drivers, suppliers: [] };
    return dataset;
  }
}

export class FakeAnonymizer implements AnonymizerPort {
  failure: 'regex' | 'ner' | 'scan' | null = null;
  calls: string[] = [];
  private readonly real = new DemoAnonymizer();

  anonymize(text: string): AnonymizedText {
    this.calls.push(text);
    if (this.failure) {
      // Реальный DemoAnonymizer с нужным сбоем — чтобы получить настоящий AnonymizationError.
      return new DemoAnonymizer({ failure: this.failure }).anonymize(text);
    }
    return this.real.anonymize(text);
  }
}

export class FakeLlm implements LlmPort {
  providerName: string;
  mode: FakeLlmMode;
  delayMs: number;
  calls: LlmRequest[] = [];

  constructor(mode: FakeLlmMode = 'ok', delayMs = 0) {
    this.mode = mode;
    this.delayMs = delayMs;
    this.providerName = mode === 'disabled' ? 'disabled' : 'demo';
  }

  async generateStream(req: LlmRequest): Promise<LlmResponse> {
    this.calls.push(req);
    if (this.mode === 'disabled') {
      this.providerName = 'disabled';
      throw new LlmError('LLM_CONFIG', 'LLM отключена настройками сервера');
    }
    if (this.mode === 'error') {
      throw new LlmError('LLM_UNAVAILABLE', 'LLM: сервис недоступен');
    }
    if (this.mode === 'timeout') {
      await sleep(Math.max(this.delayMs, 250));
      throw new LlmError('LLM_TIMEOUT', 'LLM: превышено время ожидания');
    }
    if (this.delayMs > 0) await sleep(this.delayMs);
    let text = buildDemoLlmText(req);
    if (this.mode !== 'ok') text = corruptDemoLlMText(text, req, this.mode);
    return {
      text,
      provider: 'demo',
      model: 'test-model',
      usage: estimateUsage({ promptText: req.anonymizedDescription, completionText: text }),
    };
  }
}

export interface HarnessOptions {
  now?: string;
  wmsMode?: FakeWmsMode;
  wmsDelayMs?: number;
  llmMode?: FakeLlmMode;
  llmDelayMs?: number;
  anonymizerFailure?: 'regex' | 'ner' | 'scan' | null;
  templateConfig?: TemplateConfig;
  wmsTimeoutMs?: number;
  llmTimeoutMs?: number;
  usageReporter?: UsageReporter;
}

export interface Harness {
  service: LogPulseService;
  db: DbHandle['db'];
  handle: DbHandle;
  wms: FakeWms;
  llm: FakeLlm;
  anonymizer: FakeAnonymizer;
  entries: LogEntry[];
  logger: AppLogger;
}

const openHandles: DbHandle[] = [];

export function closeAllHarnesses(): void {
  for (const handle of openHandles.splice(0)) {
    try {
      handle.close();
    } catch {
      // уже закрыта
    }
  }
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const handle = openDatabase(':memory:');
  openHandles.push(handle);
  const fixedNow = new Date(options.now ?? '2026-03-10T07:05:00.000Z');
  const clock: Clock = { now: () => new Date(fixedNow.getTime()) };
  const wms = new FakeWms();
  wms.mode = options.wmsMode ?? 'ok';
  wms.delayMs = options.wmsDelayMs ?? 0;
  const llm = new FakeLlm(options.llmMode ?? 'ok', options.llmDelayMs ?? 0);
  const anonymizer = new FakeAnonymizer();
  anonymizer.failure = options.anonymizerFailure ?? null;
  const entries: LogEntry[] = [];
  const logger = createLogger({ info: () => undefined, warn: () => undefined, error: () => undefined }, entries);
  let idCounter = 0;
  const deps: ServiceDeps = {
    db: handle.db,
    clock,
    wms,
    llm,
    anonymizer,
    templateConfig: options.templateConfig ?? defaultTemplateConfig,
    logger,
    wmsTimeoutMs: options.wmsTimeoutMs ?? 200,
    llmTimeoutMs: options.llmTimeoutMs ?? 200,
    generateId: () => `id-${++idCounter}`,
    usageReporter: options.usageReporter,
  };
  const service = new LogPulseService(deps);
  return { service, db: handle.db, handle, wms, llm, anonymizer, entries, logger };
}

/** Валидный шаг 1 по умолчанию: 10.03.2026 10:00 МСК, TECH_CRASH, «До 4 часов». */
export function stepOne(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventType: 'TECH_CRASH',
    eventAt: '2026-03-10T07:00:00.000Z',
    termCode: 'H4',
    contactName: 'Группа поддержки поставщиков',
    contactPhone: '+7 123 123-45-67',
    description: 'Аварийное отключение конвейера: приёмка временно остановлена.',
    ...over,
  };
}

export function expectAppError(fn: () => unknown, status: number, code: string): Error & { status?: number; code?: string; fields?: Record<string, string>; reasons?: string[] } {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  if (!caught) throw new Error(`Ожидалась ошибка ${status}/${code}, но вызов завершился успешно`);
  const err = caught as Error & { status?: number; code?: string; fields?: Record<string, string>; reasons?: string[] };
  if (err.status !== status || err.code !== code) {
    throw new Error(`Ожидалась ошибка ${status}/${code}, получено ${String(err.status)}/${String(err.code)}: ${err.message}`);
  }
  return err;
}

export async function expectAppErrorAsync(
  fn: () => Promise<unknown>,
  status: number,
  code: string,
): Promise<Error & { status?: number; code?: string; fields?: Record<string, string>; reasons?: string[] }> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  if (!caught) throw new Error(`Ожидалась ошибка ${status}/${code}, но вызов завершился успешно`);
  const err = caught as Error & { status?: number; code?: string; fields?: Record<string, string>; reasons?: string[] };
  if (err.status !== status || err.code !== code) {
    throw new Error(`Ожидалась ошибка ${status}/${code}, получено ${String(err.status)}/${String(err.code)}: ${err.message}`);
  }
  return err;
}

export function logsContain(logs: LogEntry[], needle: string): boolean {
  return JSON.stringify(logs).includes(needle);
}
