import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LlmRequest } from '@/application/ports';
import { LogPulseService } from '@/application/service';
import { defaultTemplateConfig } from '@/domain/templates';
import { DemoAnonymizer } from '@/infrastructure/anonymizer';
import { loadConfig } from '@/infrastructure/config';
import { buildLlmPort } from '@/infrastructure/container';
import { openDatabase } from '@/infrastructure/db/client';
import {
  GigaChatProvider,
  type GigaChatHttpRequest,
  type GigaChatHttpResponse,
  type GigaChatProviderOptions,
  type GigaChatTransport,
} from '@/infrastructure/gigachat';
import { LlmError } from '@/infrastructure/llm';
import { createLogger, type LogEntry } from '@/infrastructure/logger';
import { DemoWmsAdapter } from '@/infrastructure/wms';
import { stepOne } from '../application/helpers';

const TOKEN_TTL_MS = 30 * 60 * 1000;
const TEST_PEM = '-----BEGIN CERTIFICATE-----\nMIIBfake-certificate-for-tests\n-----END CERTIFICATE-----\n';

let tmpDir = '';
let caPath = '';

beforeAll(() => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), 'logpulse-gigachat-'));
  caPath = path.join(tmpDir, 'russian_trusted_root_ca.crt');
  writeFileSync(caPath, TEST_PEM, 'utf8');
});

afterAll(() => {
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

const baseRequest = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  eventId: 'evt-1',
  audience: 'DRIVER',
  channel: 'SMS',
  eventType: 'TECH_CRASH',
  termCode: 'H4',
  anonymizedDescription: 'Приёмка остановлена, [[PERSON_1]] на связи по [[PHONE_1]].',
  requiredFactKeys: ['object_name', 'event_date', 'event_time', 'driver_directive', 'deadline_at', 'contact_phone'],
  optionalFactKeys: ['contact_name', 'affected_supplies'],
  ...over,
});

const baseOptions = (over: Partial<GigaChatProviderOptions> = {}): GigaChatProviderOptions => ({
  cred: 'test-auth-key-base64',
  scope: 'GIGACHAT_API_PERS',
  model: 'GigaChat-2',
  oauthUrl: 'https://oauth.local/api/v2/oauth',
  apiUrl: 'https://api.local/v1',
  userAgent: 'logpulse-test',
  caCertPath: caPath,
  timeoutMs: 5000,
  ...over,
});

interface FakeGigaChat {
  calls: GigaChatHttpRequest[];
  transport: GigaChatTransport;
}

function fakeGigaChat(
  handler: (request: GigaChatHttpRequest, index: number) => GigaChatHttpResponse | Promise<GigaChatHttpResponse>,
): FakeGigaChat {
  const calls: GigaChatHttpRequest[] = [];
  return {
    calls,
    transport: async (request) => {
      calls.push(request);
      return handler(request, calls.length - 1);
    },
  };
}

const json = (status: number, body: unknown): GigaChatHttpResponse => ({ status, body: JSON.stringify(body) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const isOauth = (request: GigaChatHttpRequest): boolean => request.url.endsWith('/oauth');
const isChat = (request: GigaChatHttpRequest): boolean => request.url.endsWith('/chat/completions');

describe('Конфигурация GigaChat (loadConfig/buildLlmPort)', () => {
  it('LLM_PROVIDER=gigachat и значения по умолчанию', () => {
    const cfg = loadConfig({ LLM_PROVIDER: 'gigachat' });
    expect(cfg.llmProvider).toBe('gigachat');
    expect(cfg.gigachatCred).toBe('');
    expect(cfg.gigachatScope).toBe('GIGACHAT_API_PERS');
    expect(cfg.gigachatModel).toBe('GigaChat-2');
    expect(cfg.gigachatOauthUrl).toBe('https://ngw.devices.sberbank.ru:9443/api/v2/oauth');
    expect(cfg.gigachatApiUrl).toBe('https://api.giga.chat/v1');
    expect(cfg.gigachatUserAgent).toBe('logpulse-mvp');
    expect(cfg.gigachatCaCertPath).toBe(path.resolve(process.cwd(), 'certs/russian_trusted_root_ca.crt'));
    expect(cfg.llmTimeoutMs).toBe(25000);
  });

  it('переопределяется переменными GIGACHAT_*; лишние слэши в адресе API убираются', () => {
    const cfg = loadConfig({
      LLM_PROVIDER: 'gigachat',
      GIGACHAT_CRED: '  cred-value  ',
      GIGACHAT_SCOPE: 'GIGACHAT_API_B2B',
      GIGACHAT_MODEL: 'GigaChat-2-Pro',
      GIGACHAT_OAUTH_URL: 'https://oauth.example/oauth',
      GIGACHAT_API_URL: 'https://api.example/v1///',
      GIGACHAT_USER_AGENT: 'custom-agent',
      GIGACHAT_CA_CERT_PATH: '/tmp/custom-ca.crt',
    });
    expect(cfg).toMatchObject({
      gigachatCred: 'cred-value',
      gigachatScope: 'GIGACHAT_API_B2B',
      gigachatModel: 'GigaChat-2-Pro',
      gigachatOauthUrl: 'https://oauth.example/oauth',
      gigachatApiUrl: 'https://api.example/v1',
      gigachatUserAgent: 'custom-agent',
      gigachatCaCertPath: '/tmp/custom-ca.crt',
    });
  });

  it('неизвестный LLM_PROVIDER → понятная ошибка со списком допустимых значений', () => {
    expect(() => loadConfig({ LLM_PROVIDER: 'unknown' })).toThrow(/demo, openai-compatible, gigachat, disabled/);
  });

  it('buildLlmPort: LLM_PROVIDER=gigachat → GigaChatProvider', () => {
    const port = buildLlmPort(loadConfig({ LLM_PROVIDER: 'gigachat' }));
    expect(port).toBeInstanceOf(GigaChatProvider);
    expect(port.providerName).toBe('gigachat');
  });
});

describe('GigaChatProvider: OAuth, запрос к модели и защита ПДн', () => {
  it('ключ меняется на access_token (OAuth), затем chat/completions с Bearer, User-Agent и сертификатом Минцифры', async () => {
    const nowMs = 1_700_000_000_000;
    const canaries = ['Иванов Иван Иванович', '+7 (900) 123-45-67', 'ivan.petrov@example.test', 'П-12345'];
    const rawDescription =
      'Водитель Иванов Иван Иванович, тел. +7 (900) 123-45-67, почта ivan.petrov@example.test, поставка П-12345, просьба перенести слот.';
    const anonymized = new DemoAnonymizer().anonymize(rawDescription).text;
    for (const canary of canaries) expect(anonymized).not.toContain(canary);

    const gc = fakeGigaChat((request) => {
      if (isOauth(request)) return json(200, { access_token: 'access-token-1', expires_at: nowMs + TOKEN_TTL_MS });
      return json(200, { choices: [{ message: { role: 'assistant', content: 'Текст {{fact:object_name}}.' } }] });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));
    const response = await provider.generateStream(
      baseRequest({ anonymizedDescription: anonymized, requiredFactKeys: ['object_name'] }),
    );

    expect(response).toMatchObject({ text: 'Текст {{fact:object_name}}.', provider: 'gigachat', model: 'GigaChat-2' });
    expect(response.usage).toMatchObject({ estimated: true });
    expect(gc.calls).toHaveLength(2);

    const [oauth, chat] = gc.calls as [GigaChatHttpRequest, GigaChatHttpRequest];
    // OAuth: POST, Basic <ключ>, RqUID формата uuid4, scope в form-urlencoded теле.
    expect(oauth.url).toBe('https://oauth.local/api/v2/oauth');
    expect(oauth.method).toBe('POST');
    expect(oauth.headers.Authorization).toBe('Basic test-auth-key-base64');
    expect(oauth.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(oauth.headers.Accept).toBe('application/json');
    expect(oauth.headers['User-Agent']).toBe('logpulse-test');
    expect(oauth.headers.RqUID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(oauth.body).toBe('scope=GIGACHAT_API_PERS');
    // Сертификат Минцифры добавлен к стандартным корням Node.
    expect(oauth.ca).toHaveLength(tls.rootCertificates.length + 1);
    expect(oauth.ca).toContain(TEST_PEM);
    expect(oauth.timeoutMs).toBeGreaterThan(0);
    expect(oauth.timeoutMs).toBeLessThanOrEqual(5000);

    // Запрос к модели: Bearer-токен, User-Agent (без него api.giga.chat отвечает 403), JSON.
    expect(chat.url).toBe('https://api.local/v1/chat/completions');
    expect(chat.headers.Authorization).toBe('Bearer access-token-1');
    expect(chat.headers['User-Agent']).toBe('logpulse-test');
    expect(chat.headers['Content-Type']).toBe('application/json');
    expect(chat.headers.Accept).toBe('application/json');
    expect(chat.ca).toContain(TEST_PEM);

    // Сырые ПДн (canary) не уходят ни в OAuth, ни в запрос к модели.
    for (const call of gc.calls) {
      for (const canary of canaries) {
        expect(call.body, `canary «${canary}» не должен попасть в запрос к GigaChat`).not.toContain(canary);
      }
    }
    const parsed = JSON.parse(chat.body) as {
      model: string;
      temperature: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(parsed.model).toBe('GigaChat-2');
    expect(parsed.temperature).toBe(0.2);
    expect(parsed.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(parsed.messages[0]!.content).toMatch(/ТОЛЬКО переданные плейсхолдеры/);
    const payload = JSON.parse(parsed.messages[1]!.content) as {
      anonymizedDescription: string;
      requiredPlaceholders: string[];
    };
    expect(payload.anonymizedDescription).toBe(anonymized);
    expect(payload.anonymizedDescription).toContain('[[PERSON_1]]');
    expect(payload.requiredPlaceholders).toEqual(['{{fact:object_name}}']);
  });

  it('пустой User-Agent заменяется на logpulse-mvp (без него api.giga.chat отвечает 403)', async () => {
    const nowMs = 1_700_000_000_000;
    const gc = fakeGigaChat((request) => {
      if (isOauth(request)) return json(200, { access_token: 'tok', expires_at: nowMs + TOKEN_TTL_MS });
      return json(200, { choices: [{ message: { content: 'ok' } }] });
    });
    const provider = new GigaChatProvider(
      baseOptions({ transport: gc.transport, now: () => nowMs, userAgent: '' }),
    );
    await provider.generateStream(baseRequest());
    for (const call of gc.calls) expect(call.headers['User-Agent']).toBe('logpulse-mvp');
  });

  it('таймаут транспорта на OAuth/чате → LLM_TIMEOUT с нужным stage', async () => {
    const timeoutError = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

    const oauthGc = fakeGigaChat(async () => {
      throw timeoutError;
    });
    const oauthProvider = new GigaChatProvider(baseOptions({ transport: oauthGc.transport }));
    await expect(oauthProvider.generateStream(baseRequest())).rejects.toMatchObject({
      code: 'LLM_TIMEOUT',
      stage: 'oauth',
      message: 'GigaChat OAuth: превышено время ожидания',
    });

    const nowMs = 1_700_000_000_000;
    const chatGc = fakeGigaChat(async (request) => {
      if (isOauth(request)) return json(200, { access_token: 'tok', expires_at: nowMs + TOKEN_TTL_MS });
      throw timeoutError;
    });
    const chatProvider = new GigaChatProvider(baseOptions({ transport: chatGc.transport, now: () => nowMs }));
    await expect(chatProvider.generateStream(baseRequest())).rejects.toMatchObject({
      code: 'LLM_TIMEOUT',
      stage: 'chat',
      message: 'GigaChat: превышено время ожидания',
    });
  });

  it('общий таймаут вызова включает OAuth: запросу к модели передаётся оставшееся время', async () => {
    const nowMs = 1_700_000_000_000;
    const gc = fakeGigaChat(async (request) => {
      if (isOauth(request)) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return json(200, { access_token: 'tok', expires_at: nowMs + TOKEN_TTL_MS });
      }
      return json(200, { choices: [{ message: { content: 'ok' } }] });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs, timeoutMs: 500 }));
    await provider.generateStream(baseRequest());
    const [oauth, chat] = gc.calls as [GigaChatHttpRequest, GigaChatHttpRequest];
    expect(oauth.timeoutMs).toBeLessThanOrEqual(500);
    expect(chat.timeoutMs).toBeGreaterThan(0);
    expect(chat.timeoutMs).toBeLessThanOrEqual(oauth.timeoutMs - 15);
  });

  it('если OAuth не уложился в дедлайн вызова, generateStream завершается LLM_TIMEOUT, не дожидаясь транспорта', async () => {
    const gate = deferred<void>();
    const gc = fakeGigaChat(async () => {
      await gate.promise;
      return json(200, { access_token: 'late-token', expires_at: Date.now() + TOKEN_TTL_MS });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, timeoutMs: 5000 }));
    const started = Date.now();
    await expect(provider.generateStream(baseRequest(), { timeoutMs: 30 })).rejects.toMatchObject({
      code: 'LLM_TIMEOUT',
      stage: 'oauth',
    });
    expect(Date.now() - started).toBeLessThan(500);
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
});

describe('GigaChatProvider: кэш токена, single-flight и повтор при 401', () => {
  it('кэширует токен: повторные вызовы не запрашивают OAuth заново; перед истечением токен обновляется', async () => {
    let nowMs = 1_700_000_000_000;
    let tokenSeq = 0;
    const gc = fakeGigaChat((request) => {
      if (isOauth(request)) {
        tokenSeq += 1;
        return json(200, { access_token: `tok-${tokenSeq}`, expires_at: nowMs + TOKEN_TTL_MS });
      }
      return json(200, { choices: [{ message: { content: 'ok {{fact:object_name}}' } }] });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));

    await provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    await provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    const oauthCalls = gc.calls.filter(isOauth);
    expect(oauthCalls).toHaveLength(1);
    expect(gc.calls.filter(isChat).map((c) => c.headers.Authorization)).toEqual(['Bearer tok-1', 'Bearer tok-1']);

    // За 60 секунд до истечения токена уже запрашивается новый; RqUID каждый раз новый.
    nowMs += TOKEN_TTL_MS - 60_000;
    await provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    const oauthAfter = gc.calls.filter(isOauth);
    expect(oauthAfter).toHaveLength(2);
    expect(oauthAfter[1]!.headers.RqUID).not.toBe(oauthAfter[0]!.headers.RqUID);
    expect(gc.calls.at(-1)?.headers.Authorization).toBe('Bearer tok-2');
  });

  it('параллельные вызовы делят один запрос токена (single-flight)', async () => {
    const gate = deferred<void>();
    const nowMs = 1_700_000_000_000;
    const gc = fakeGigaChat(async (request) => {
      if (isOauth(request)) {
        await gate.promise;
        return json(200, { access_token: 'shared-token', expires_at: nowMs + TOKEN_TTL_MS });
      }
      return json(200, { choices: [{ message: { content: 'ok {{fact:object_name}}' } }] });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));
    const first = provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    const second = provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    gate.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(a.text).toBe(b.text);
    expect(gc.calls.filter(isOauth)).toHaveLength(1);
    const chatCalls = gc.calls.filter(isChat);
    expect(chatCalls).toHaveLength(2);
    for (const call of chatCalls) expect(call.headers.Authorization).toBe('Bearer shared-token');
  });

  it('401 от chat/completions → сброс токена, повторный OAuth и один повтор запроса', async () => {
    const nowMs = 1_700_000_000_000;
    let tokenSeq = 0;
    let chatSeq = 0;
    const gc = fakeGigaChat((request) => {
      if (isOauth(request)) {
        tokenSeq += 1;
        return json(200, { access_token: `tok-${tokenSeq}`, expires_at: nowMs + TOKEN_TTL_MS });
      }
      chatSeq += 1;
      if (chatSeq === 1) return { status: 401, body: JSON.stringify({ status: 401, message: 'Unauthorized secret-body' }) };
      return json(200, { choices: [{ message: { content: 'ok {{fact:object_name}}' } }] });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));
    const response = await provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    expect(response.text).toBe('ok {{fact:object_name}}');
    expect(gc.calls.map((c) => c.headers.Authorization)).toEqual([
      'Basic test-auth-key-base64',
      'Bearer tok-1',
      'Basic test-auth-key-base64',
      'Bearer tok-2',
    ]);
  });

  it('повторный 401 → LLM_HTTP_ERROR(401, stage=chat) без тела ответа, cred и токена', async () => {
    const nowMs = 1_700_000_000_000;
    const gc = fakeGigaChat((request) => {
      if (isOauth(request)) return json(200, { access_token: 'tok-secret', expires_at: nowMs + TOKEN_TTL_MS });
      return { status: 401, body: 'secret provider body' };
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));
    const error = (await provider.generateStream(baseRequest()).catch((e: unknown) => e)) as Error & {
      code?: string;
      status?: number;
      stage?: string;
    };
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({
      code: 'LLM_HTTP_ERROR',
      status: 401,
      stage: 'chat',
      message: 'GigaChat: HTTP 401',
    });
    expect(error.message).not.toContain('secret provider body');
    expect(error.message).not.toContain('test-auth-key-base64');
    expect(error.message).not.toContain('tok-secret');
    expect(gc.calls.filter(isChat)).toHaveLength(2);
  });
});

describe('GigaChatProvider: ошибки HTTP, некорректные ответы и конфигурация', () => {
  it.each([402, 403, 429, 500])(
    'chat/completions HTTP %i → LLM_HTTP_ERROR без раскрытия тела ответа',
    async (status) => {
      const nowMs = 1_700_000_000_000;
      const gc = fakeGigaChat((request) => {
        if (isOauth(request)) return json(200, { access_token: 'tok', expires_at: nowMs + TOKEN_TTL_MS });
        return { status, body: 'secret provider body with details' };
      });
      const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));
      const error = (await provider.generateStream(baseRequest()).catch((e: unknown) => e)) as LlmError;
      expect(error).toMatchObject({
        code: 'LLM_HTTP_ERROR',
        status,
        stage: 'chat',
        message: `GigaChat: HTTP ${status}`,
      });
      expect(error.message).not.toContain('secret provider body');
      expect(error.message).not.toContain('test-auth-key-base64');
    },
  );

  it('OAuth HTTP 401 → LLM_HTTP_ERROR(stage=oauth), запрос к модели не выполняется', async () => {
    const gc = fakeGigaChat(() => ({ status: 401, body: 'secret oauth body' }));
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport }));
    const error = (await provider.generateStream(baseRequest()).catch((e: unknown) => e)) as LlmError;
    expect(error).toMatchObject({
      code: 'LLM_HTTP_ERROR',
      status: 401,
      stage: 'oauth',
      message: 'GigaChat OAuth: HTTP 401',
    });
    expect(error.message).not.toContain('secret oauth body');
    expect(gc.calls).toHaveLength(1);
  });

  it('после неудачного OAuth (HTTP 500) следующий вызов повторяет запрос токена', async () => {
    const nowMs = 1_700_000_000_000;
    let oauthAttempt = 0;
    const gc = fakeGigaChat((request) => {
      if (isOauth(request)) {
        oauthAttempt += 1;
        if (oauthAttempt === 1) return { status: 500, body: 'oops' };
        return json(200, { access_token: 'tok-ok', expires_at: nowMs + TOKEN_TTL_MS });
      }
      return json(200, { choices: [{ message: { content: 'ok {{fact:object_name}}' } }] });
    });
    const provider = new GigaChatProvider(baseOptions({ transport: gc.transport, now: () => nowMs }));
    await expect(provider.generateStream(baseRequest())).rejects.toMatchObject({
      code: 'LLM_HTTP_ERROR',
      status: 500,
      stage: 'oauth',
    });
    const response = await provider.generateStream(baseRequest({ requiredFactKeys: ['object_name'] }));
    expect(response.text).toBe('ok {{fact:object_name}}');
    expect(oauthAttempt).toBe(2);
  });

  it('некорректный JSON и отсутствие полей → LLM_BAD_RESPONSE', async () => {
    // OAuth: не JSON.
    let gc = fakeGigaChat(() => ({ status: 200, body: 'not json' }));
    let provider = new GigaChatProvider(baseOptions({ transport: gc.transport }));
    await expect(provider.generateStream(baseRequest())).rejects.toMatchObject({
      code: 'LLM_BAD_RESPONSE',
      stage: 'oauth',
    });

    // OAuth: нет access_token/expires_at.
    for (const bad of [{}, { access_token: 'tok' }, { access_token: 'tok', expires_at: 'soon' }, { expires_at: 123 }]) {
      gc = fakeGigaChat(() => json(200, bad));
      provider = new GigaChatProvider(baseOptions({ transport: gc.transport }));
      await expect(provider.generateStream(baseRequest())).rejects.toMatchObject({
        code: 'LLM_BAD_RESPONSE',
        stage: 'oauth',
      });
    }

    // Chat: не JSON / нет choices[0].message.content.
    const nowMs = 1_700_000_000_000;
    for (const body of [
      'not json',
      JSON.stringify({ choices: [] }),
      JSON.stringify({ choices: [{ message: { content: 123 } }] }),
    ]) {
      const chatGc = fakeGigaChat((request) => {
        if (isOauth(request)) return json(200, { access_token: 'tok', expires_at: nowMs + TOKEN_TTL_MS });
        return { status: 200, body };
      });
      const chatProvider = new GigaChatProvider(baseOptions({ transport: chatGc.transport, now: () => nowMs }));
      await expect(chatProvider.generateStream(baseRequest())).rejects.toMatchObject({
        code: 'LLM_BAD_RESPONSE',
        stage: 'chat',
      });
    }
  });

  it('без GIGACHAT_CRED, модели, адресов или сертификата → LLM_CONFIG без сетевых вызовов', async () => {
    const cases: Array<[Partial<GigaChatProviderOptions>, RegExp]> = [
      [{ cred: '' }, /GIGACHAT_CRED/],
      [{ model: '' }, /GIGACHAT_MODEL/],
      [{ oauthUrl: '' }, /GIGACHAT_OAUTH_URL/],
      [{ apiUrl: '' }, /GIGACHAT_API_URL/],
      [{ caCertPath: path.join(tmpDir, 'missing.crt') }, /сертификат/i],
    ];
    for (const [over, pattern] of cases) {
      const gc = fakeGigaChat(() => json(200, {}));
      const provider = new GigaChatProvider(baseOptions({ ...over, transport: gc.transport }));
      const error = (await provider.generateStream(baseRequest()).catch((e: unknown) => e)) as Error & { code?: string };
      expect(error, JSON.stringify(over)).toMatchObject({ code: 'LLM_CONFIG' });
      expect(error.message).toMatch(pattern);
      expect(gc.calls).toHaveLength(0);
    }
  });

  it('сертификат без PEM → LLM_CONFIG; не-https адрес транспорта по умолчанию → LLM_CONFIG без сети', async () => {
    const badCa = path.join(tmpDir, 'bad-ca.crt');
    writeFileSync(badCa, 'not a certificate', 'utf8');
    const gc = fakeGigaChat(() => json(200, {}));
    const withBadCa = new GigaChatProvider(baseOptions({ caCertPath: badCa, transport: gc.transport }));
    await expect(withBadCa.generateStream(baseRequest())).rejects.toMatchObject({ code: 'LLM_CONFIG' });
    expect(gc.calls).toHaveLength(0);

    const httpProvider = new GigaChatProvider(
      baseOptions({ transport: undefined, oauthUrl: 'http://oauth.local/api/v2/oauth' }),
    );
    await expect(httpProvider.generateStream(baseRequest())).rejects.toMatchObject({ code: 'LLM_CONFIG' });
  });
});

describe('GigaChatProvider в LogPulseService: сквозной путь и шаблонный фолбэк', () => {
  function createService(transport: GigaChatTransport): {
    service: LogPulseService;
    handle: ReturnType<typeof openDatabase>;
    entries: LogEntry[];
  } {
    const handle = openDatabase(':memory:');
    const entries: LogEntry[] = [];
    const logger = createLogger({ info: () => undefined, warn: () => undefined, error: () => undefined }, entries);
    let idCounter = 0;
    const service = new LogPulseService({
      db: handle.db,
      clock: { now: () => new Date('2026-03-10T07:05:00.000Z') },
      wms: new DemoWmsAdapter({ delayMs: 0, failure: null, timeoutMs: 1000 }),
      llm: new GigaChatProvider(baseOptions({ transport })),
      anonymizer: new DemoAnonymizer(),
      templateConfig: defaultTemplateConfig,
      logger,
      wmsTimeoutMs: 200,
      llmTimeoutMs: 500,
      generateId: () => `id-${++idCounter}`,
    });
    return { service, handle, entries };
  }

  it('успешный ответ GigaChat → потоки llmUsed=true, provider=gigachat в логе, без секретов и ПДн', async () => {
    let oauthCalls = 0;
    const transport: GigaChatTransport = async (request) => {
      if (isOauth(request)) {
        oauthCalls += 1;
        return json(200, { access_token: 'secret-access-token', expires_at: Date.now() + TOKEN_TTL_MS });
      }
      const body = JSON.parse(request.body) as { messages: Array<{ role: string; content: string }> };
      const payload = JSON.parse(body.messages[1]!.content) as { requiredPlaceholders: string[] };
      return json(200, {
        choices: [{ message: { content: `Уважаемые коллеги! ${payload.requiredPlaceholders.join(' ')}` } }],
      });
    };
    const { service, handle, entries } = createService(transport);
    try {
      const created = service.createOrUpdateEvent(
        stepOne({
          description:
            'Аварийное отключение конвейера, водитель Иванов Иван Иванович, тел. +7 (900) 123-45-67.',
        }),
      );
      const result = await service.generate({ version: created.event.version }, created.event.id);
      expect(result.event.status).toBe('on_review');
      expect(result.streams).toHaveLength(2);
      for (const stream of result.streams) {
        expect(stream.status).toBe('draft');
        expect(stream.llmUsed).toBe(true);
        expect(stream.fallbackReason).toBeNull();
        expect(stream.validation.valid).toBe(true);
      }
      // Токен получен один раз и переиспользован для двух потоков.
      expect(oauthCalls).toBe(1);
      const succeeded = entries.filter((entry) => entry.event === 'llm_call_succeeded');
      expect(succeeded).toHaveLength(2);
      for (const entry of succeeded) expect(entry.meta.provider).toBe('gigachat');

      const serializedLogs = JSON.stringify(entries);
      expect(serializedLogs).not.toContain('secret-access-token');
      expect(serializedLogs).not.toContain('test-auth-key-base64');
      expect(serializedLogs).not.toContain('Иванов Иван Иванович');
      expect(serializedLogs).not.toContain('+7 (900) 123-45-67');
    } finally {
      handle.close();
    }
  });

  it('сбой GigaChat (HTTP 500) → оба потока по шаблону, llm_unavailable, в логе llm_call_failed без тела ответа', async () => {
    let oauthCalls = 0;
    let chatCalls = 0;
    const transport: GigaChatTransport = async (request) => {
      if (isOauth(request)) {
        oauthCalls += 1;
        return json(200, { access_token: 'secret-access-token', expires_at: Date.now() + TOKEN_TTL_MS });
      }
      chatCalls += 1;
      return { status: 500, body: 'secret provider body with details' };
    };
    const { service, handle, entries } = createService(transport);
    try {
      const created = service.createOrUpdateEvent(stepOne());
      const result = await service.generate({ version: created.event.version }, created.event.id);
      expect(result.event.status).toBe('on_review');
      expect(chatCalls).toBe(2);
      expect(oauthCalls).toBe(1);
      for (const stream of result.streams) {
        expect(stream.status).toBe('draft');
        expect(stream.llmUsed).toBe(false);
        expect(stream.fallbackReason).toBe('llm_unavailable');
        expect(stream.validation.valid).toBe(true);
      }
      const failed = entries.filter((entry) => entry.event === 'llm_call_failed');
      expect(failed).toHaveLength(2);
      for (const entry of failed) {
        expect(entry.meta.provider).toBe('gigachat');
        expect(entry.meta.code).toBe('LLM_HTTP_ERROR');
      }
      const serializedLogs = JSON.stringify(entries);
      expect(serializedLogs).not.toContain('secret provider body');
      expect(serializedLogs).not.toContain('secret-access-token');
      expect(serializedLogs).not.toContain('test-auth-key-base64');
    } finally {
      handle.close();
    }
  });
});
