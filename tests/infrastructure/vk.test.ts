import { afterEach, describe, expect, it, vi } from 'vitest';
import { VkApi, VkApiError } from '@/infrastructure/vk';
import { VkReporter, startVkBot, getVkReporter, buildReply, HELP_TEXT, NO_REPORTS_TEXT } from '@/infrastructure/vk-bot';
import { loadConfig } from '@/infrastructure/config';
import { createLogger, type LogEntry } from '@/infrastructure/logger';
import { formatUsageReport, type GenerationUsageReport } from '@/application/usage';

const baseReport: GenerationUsageReport = {
  eventId: 'e-1',
  eventType: 'TECH_CRASH',
  termCode: 'H4',
  action: 'generate',
  at: new Date('2026-03-10T07:05:00.000Z'),
  streams: [
    {
      audience: 'DRIVER',
      channel: 'SMS',
      llmUsed: true,
      fallbackReason: null,
      provider: 'demo',
      model: 'demo-deterministic-v1',
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    },
  ],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { fetch?: unknown }).fetch;
});

describe('VkApi', () => {
  it('добавляет access_token и версию, разбирает response', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), body: String(init?.body ?? '') });
        return jsonResponse({ response: 42 });
      }),
    );
    const api = new VkApi({ token: 'secret-token', apiVersion: '5.199', timeoutMs: 5000 });
    const result = await api.sendMessage({ peerId: 1, message: 'hi' });
    expect(result).toBe(42);
    const body = new URLSearchParams(calls[0]!.body);
    expect(body.get('access_token')).toBe('secret-token');
    expect(body.get('v')).toBe('5.199');
    expect(body.get('peer_id')).toBe('1');
    expect(calls[0]!.url).toBe('https://api.vk.com/method/messages.send');
  });

  it('не печатает токен в тексте ошибки VK', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { error_code: 5, error_msg: 'User authorization failed' } })),
    );
    const api = new VkApi({ token: 'super-secret-token', apiVersion: '5.199', timeoutMs: 5000 });
    await expect(api.sendMessage({ peerId: 1, message: 'hi' })).rejects.toBeInstanceOf(VkApiError);
    try {
      await api.sendMessage({ peerId: 1, message: 'hi' });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain('super-secret-token');
      expect(message).toContain('User authorization failed');
    }
  });

  it('переполнение Long Poll: failed=2 требует переподключения', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ failed: 2, ts: '123' })),
    );
    const api = new VkApi({ token: 't', apiVersion: '5.199', timeoutMs: 5000 });
    const result = await api.pollLongPoll({ key: 'k', server: 'https://lp.local', ts: '1' }, { waitSec: 25 });
    expect(result.failed).toBe(2);
  });
});

describe('VkReporter', () => {
  it('отправляет человекочитаемый отчёт и не логирует токен', async () => {
    const sent: string[] = [];
    const logger = createLogger({ info: () => undefined, warn: () => undefined, error: () => undefined }, []);
    const reporter = new VkReporter({
      api: { sendMessage: async ({ message }: { message: string }) => { sent.push(message); return 1; } } as never,
      peerId: 555,
      logger,
    });
    reporter.report(baseReport);
    await reporter.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBe(formatUsageReport(baseReport));
    expect(reporter.lastReport).toBe(formatUsageReport(baseReport));
    expect(reporter.sentCount).toBe(1);
    expect(reporter.lastReportAt?.toISOString()).toBe(baseReport.at.toISOString());
  });

  it('сбой отправки не бросает исключение и не зацикливается', async () => {
    const entries: LogEntry[] = [];
    const logger = createLogger({ info: () => undefined, warn: () => undefined, error: () => undefined }, entries);
    const reporter = new VkReporter({
      api: { sendMessage: async () => { throw new VkApiError('messages.send', 'сеть недоступна'); } } as never,
      peerId: 555,
      logger,
    });
    expect(() => reporter.report(baseReport)).not.toThrow();
    await reporter.flush();
    expect(entries.some((e) => e.event === 'vk_report_failed')).toBe(true);
  });
});

describe('buildReply: команды бота', () => {
  const ctx = { lastReport: 'LogPulse — отчёт о запросе\nИтого токенов: 412', status: 'LogPulse — состояние бота' };

  it('/report возвращает последний отчёт, а без отчётов — понятное сообщение', () => {
    expect(buildReply('/report', ctx)).toBe(ctx.lastReport);
    expect(buildReply('/отчёт', ctx)).toBe(ctx.lastReport);
    expect(buildReply('/report', { ...ctx, lastReport: null })).toBe(NO_REPORTS_TEXT);
  });

  it('/status возвращает состояние, /help и неизвестные команды — справку', () => {
    expect(buildReply('/status', ctx)).toBe(ctx.status);
    expect(buildReply('/help', ctx)).toBe(HELP_TEXT);
    expect(buildReply('привет', ctx)).toBe(HELP_TEXT);
    expect(buildReply('', ctx)).toBe(HELP_TEXT);
  });

  it('команды распознаются независимо от регистра и лишних пробелов', () => {
    expect(buildReply('  /REPORT  ', ctx)).toBe(ctx.lastReport);
    expect(buildReply('Статус', ctx)).toBe(ctx.status);
  });
});

describe('Конфигурация ВК', () => {
  it('vkEnabled=false без переменных; ошибка при некорректном VK_GROUP_ID', () => {
    const off = loadConfig({});
    expect(off.vkEnabled).toBe(false);
    expect(off.vkGroupId).toBeNull();
    expect(off.vkApiVersion).toBe('5.199');
    expect(() => loadConfig({ VK_GROUP_ID: 'abc' })).toThrow(/VK_GROUP_ID/);
  });

  it('vkEnabled=true при заданных токене, группе и получателе', () => {
    const config = loadConfig({
      VK_COMMUNITY_TOKEN: 'token',
      VK_GROUP_ID: '123456789',
      VK_NOTIFY_PEER_ID: '42',
    });
    expect(config.vkEnabled).toBe(true);
    expect(config.vkGroupId).toBe(123456789);
    expect(config.vkNotifyPeerId).toBe(42);
  });

  it('startVkBot не запускает бота при неполной конфигурации', () => {
    delete (globalThis as { __logpulseVkBotStarted?: boolean }).__logpulseVkBotStarted;
    const logger = createLogger({ info: () => undefined, warn: () => undefined, error: () => undefined }, []);
    const reporter = startVkBot(loadConfig({ VK_COMMUNITY_TOKEN: 'token' }), logger);
    expect(reporter).toBeNull();
    expect(getVkReporter(loadConfig({}), logger)).toBeNull();
  });
});
