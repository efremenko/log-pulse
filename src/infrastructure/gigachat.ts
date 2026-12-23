import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import tls from 'node:tls';
import type { LlmPort, LlmRequest, LlmResponse } from '@/application/ports';
import { LlmError, buildOpenAiSystemPrompt, buildOpenAiUserPayload, estimateUsage, parseOpenAiUsage } from './llm';

/**
 * GigaChat API (Сбер): ключ авторизации → access_token на 30 минут (OAuth) → chat/completions.
 * Документация и выжимки — в папке api/ (GigaChat_01..03).
 *
 * Секреты (GIGACHAT_CRED, access_token) никогда не попадают в сообщения об ошибках и логи:
 * тело HTTP-ответа не читается в текст ошибки, используются только статус и этап.
 */

export interface GigaChatHttpRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  /** Таймаут именно этого HTTP-запроса (мс); общий дедлайн вызова считается в провайдере. */
  timeoutMs: number;
  /** Полный набор доверенных корневых сертификатов: стандартные корни Node + НУЦ Минцифры. */
  ca: string[];
}

export interface GigaChatHttpResponse {
  status: number;
  body: string;
}

export type GigaChatTransport = (request: GigaChatHttpRequest) => Promise<GigaChatHttpResponse>;

export interface GigaChatProviderOptions {
  cred: string;
  scope: string;
  model: string;
  oauthUrl: string;
  apiUrl: string;
  userAgent: string;
  caCertPath: string;
  timeoutMs: number;
  /** Тестовые хуки; в приложении используются значения по умолчанию. */
  transport?: GigaChatTransport;
  now?: () => number;
  requestId?: () => string;
}

const TOKEN_REFRESH_MARGIN_MS = 60_000;
const DEFAULT_USER_AGENT = 'logpulse-mvp';

class GigaChatTimeoutError extends Error {
  constructor() {
    super('GigaChat: превышено время ожидания');
    this.name = 'GigaChatTimeoutError';
  }
}

/**
 * HTTPS-транспорт без внешних зависимостей.
 * Проверка сертификата всегда включена (rejectUnauthorized: true); к стандартным корням Node
 * добавляется корневой сертификат НУЦ Минцифры. Отключать проверку нельзя.
 */
export function httpsTransport(request: GigaChatHttpRequest): Promise<GigaChatHttpResponse> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      reject(new LlmError('LLM_CONFIG', 'GigaChat: некорректный URL'));
      return;
    }
    if (url.protocol !== 'https:') {
      reject(new LlmError('LLM_CONFIG', 'GigaChat: адрес API должен использовать https'));
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const finish = (): void => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const req = https.request(
      url,
      {
        method: request.method,
        headers: {
          ...request.headers,
          'Content-Length': String(Buffer.byteLength(request.body, 'utf8')),
        },
        ca: request.ca,
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          finish();
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', (error) => {
          finish();
          reject(error);
        });
      },
    );
    timer = setTimeout(() => {
      req.destroy(new GigaChatTimeoutError());
    }, Math.max(1, request.timeoutMs));
    req.on('error', (error) => {
      finish();
      reject(error);
    });
    req.end(request.body);
  });
}

function loadCaCertificates(caCertPath: string): string[] {
  if (!caCertPath) {
    throw new LlmError('LLM_CONFIG', 'GigaChat: не задан путь к сертификату Минцифры (GIGACHAT_CA_CERT_PATH)');
  }
  let pem: string;
  try {
    pem = readFileSync(caCertPath, 'utf8');
  } catch {
    throw new LlmError('LLM_CONFIG', 'GigaChat: не найден сертификат Минцифры (GIGACHAT_CA_CERT_PATH)');
  }
  if (!pem.includes('BEGIN CERTIFICATE')) {
    throw new LlmError('LLM_CONFIG', 'GigaChat: файл сертификата Минцифры не содержит PEM-сертификат');
  }
  // tls.rootCertificates — стандартные корни Node; передача ca заменяет их, поэтому объединяем.
  return [...tls.rootCertificates, pem];
}

const TLS_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Переводит ошибку транспорта в LlmError, не раскрывая тело ответа и секреты. */
function mapTransportError(error: unknown, label: string, stage: 'oauth' | 'chat'): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof GigaChatTimeoutError) {
    return new LlmError('LLM_TIMEOUT', `${label}: превышено время ожидания`, { stage });
  }
  const info = (error ?? {}) as { name?: unknown; code?: unknown };
  const name = typeof info.name === 'string' ? info.name : '';
  const code = typeof info.code === 'string' ? info.code : '';
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
    return new LlmError('LLM_TIMEOUT', `${label}: превышено время ожидания`, { stage });
  }
  if (TLS_ERROR_CODES.has(code) || code.startsWith('ERR_TLS') || code.includes('CERT')) {
    return new LlmError('LLM_UNAVAILABLE', `${label}: ошибка проверки TLS-сертификата`, { stage });
  }
  return new LlmError('LLM_UNAVAILABLE', `${label}: сервис недоступен`, { stage });
}

export class GigaChatProvider implements LlmPort {
  readonly providerName = 'gigachat';
  private token: { value: string; refreshAt: number } | null = null;
  private tokenPromise: Promise<string> | null = null;
  private caCertificates: string[] | null = null;
  private readonly transport: GigaChatTransport;
  private readonly now: () => number;
  private readonly requestId: () => string;

  constructor(private readonly options: GigaChatProviderOptions) {
    this.transport = options.transport ?? httpsTransport;
    this.now = options.now ?? Date.now;
    this.requestId = options.requestId ?? randomUUID;
  }

  async generateStream(req: LlmRequest, callOptions?: { timeoutMs?: number }): Promise<LlmResponse> {
    const cfg = this.options;
    if (!cfg.cred) throw new LlmError('LLM_CONFIG', 'GigaChat: не задан ключ авторизации (GIGACHAT_CRED)');
    if (!cfg.oauthUrl) throw new LlmError('LLM_CONFIG', 'GigaChat: не задан адрес OAuth (GIGACHAT_OAUTH_URL)');
    if (!cfg.apiUrl) throw new LlmError('LLM_CONFIG', 'GigaChat: не задан адрес API (GIGACHAT_API_URL)');
    if (!cfg.model) throw new LlmError('LLM_CONFIG', 'GigaChat: не задана модель (GIGACHAT_MODEL)');
    const ca = this.caCertificates ?? (this.caCertificates = loadCaCertificates(cfg.caCertPath));
    const userAgent = cfg.userAgent.trim() || DEFAULT_USER_AGENT;
    const timeoutMs = Math.max(1, callOptions?.timeoutMs ?? cfg.timeoutMs);
    const deadline = Date.now() + timeoutMs;

    let token = await this.getAccessToken(deadline, ca, userAgent);
    let response = await this.postChat(req, token, deadline, ca, userAgent);
    if (response.status === 401) {
      // Токен доступа мог истечь раньше срока: сбрасываем, получаем новый и повторяем запрос один раз.
      if (this.token?.value === token) this.token = null;
      token = await this.getAccessToken(deadline, ca, userAgent);
      response = await this.postChat(req, token, deadline, ca, userAgent);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new LlmError('LLM_HTTP_ERROR', `GigaChat: HTTP ${response.status}`, {
        status: response.status,
        stage: 'chat',
      });
    }
    let data: unknown;
    try {
      data = JSON.parse(response.body);
    } catch {
      throw new LlmError('LLM_BAD_RESPONSE', 'GigaChat: некорректный JSON ответа', { stage: 'chat' });
    }
    const content = (data as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message
      ?.content;
    if (typeof content !== 'string') {
      throw new LlmError('LLM_BAD_RESPONSE', 'GigaChat: в ответе нет текста сообщения', { stage: 'chat' });
    }
    return {
      text: content,
      provider: this.providerName,
      model: cfg.model,
      usage: parseOpenAiUsage(data) ?? estimateUsage({ promptText: buildOpenAiUserPayload(req), completionText: content }),
    };
  }

  private async getAccessToken(deadline: number, ca: string[], userAgent: string): Promise<string> {
    if (this.token && this.now() < this.token.refreshAt) return this.token.value;
    if (!this.tokenPromise) {
      const timeoutMs = Math.max(1, deadline - Date.now());
      this.tokenPromise = this.fetchAccessToken(timeoutMs, ca, userAgent).finally(() => {
        this.tokenPromise = null;
      });
    }
    return this.waitWithDeadline(this.tokenPromise, deadline);
  }

  /** Ждёт общий запрос токена, но не дольше дедлайна конкретного вызова. */
  private waitWithDeadline(promise: Promise<string>, deadline: number): Promise<string> {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return Promise.reject(new LlmError('LLM_TIMEOUT', 'GigaChat OAuth: превышено время ожидания', { stage: 'oauth' }));
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new LlmError('LLM_TIMEOUT', 'GigaChat OAuth: превышено время ожидания', { stage: 'oauth' }));
      }, remainingMs);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private async fetchAccessToken(timeoutMs: number, ca: string[], userAgent: string): Promise<string> {
    const cfg = this.options;
    let response: GigaChatHttpResponse;
    try {
      response = await this.transport({
        url: cfg.oauthUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          RqUID: this.requestId(),
          Authorization: `Basic ${cfg.cred}`,
          'User-Agent': userAgent,
        },
        body: new URLSearchParams({ scope: cfg.scope }).toString(),
        timeoutMs,
        ca,
      });
    } catch (error) {
      throw mapTransportError(error, 'GigaChat OAuth', 'oauth');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new LlmError('LLM_HTTP_ERROR', `GigaChat OAuth: HTTP ${response.status}`, {
        status: response.status,
        stage: 'oauth',
      });
    }
    let data: unknown;
    try {
      data = JSON.parse(response.body);
    } catch {
      throw new LlmError('LLM_BAD_RESPONSE', 'GigaChat OAuth: некорректный JSON ответа', { stage: 'oauth' });
    }
    const payload = (data ?? {}) as { access_token?: unknown; expires_at?: unknown };
    if (
      typeof payload.access_token !== 'string' ||
      payload.access_token.length === 0 ||
      typeof payload.expires_at !== 'number' ||
      !Number.isFinite(payload.expires_at)
    ) {
      throw new LlmError('LLM_BAD_RESPONSE', 'GigaChat OAuth: в ответе нет access_token или expires_at', {
        stage: 'oauth',
      });
    }
    // expires_at приходит в миллисекундах; токен обновляем за минуту до истечения.
    this.token = { value: payload.access_token, refreshAt: payload.expires_at - TOKEN_REFRESH_MARGIN_MS };
    return payload.access_token;
  }

  private async postChat(
    req: LlmRequest,
    token: string,
    deadline: number,
    ca: string[],
    userAgent: string,
  ): Promise<GigaChatHttpResponse> {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) {
      throw new LlmError('LLM_TIMEOUT', 'GigaChat: превышено время ожидания', { stage: 'chat' });
    }
    try {
      return await this.transport({
        url: `${this.options.apiUrl.replace(/\/+$/, '')}/chat/completions`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': userAgent,
        },
        body: JSON.stringify({
          model: this.options.model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: buildOpenAiSystemPrompt() },
            { role: 'user', content: buildOpenAiUserPayload(req) },
          ],
        }),
        timeoutMs,
        ca,
      });
    } catch (error) {
      throw mapTransportError(error, 'GigaChat', 'chat');
    }
  }
}
