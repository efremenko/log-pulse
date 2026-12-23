import { randomInt } from 'node:crypto';

/**
 * Тонкий клиент VK API (Bots Long Poll) для сообщества.
 * Токен сообщества и access-параметры не попадают в сообщения об ошибках и логи.
 */

export interface VkApiOptions {
  /** Токен доступа сообщества (VK_COMMUNITY_TOKEN). */
  token: string;
  /** Версия API (VK_API_VERSION), по умолчанию 5.199. */
  apiVersion: string;
  /** Таймаут одного HTTP-запроса, мс. */
  timeoutMs: number;
}

export class VkApiError extends Error {
  readonly method: string;
  readonly code?: number;
  constructor(method: string, message: string, code?: number) {
    super(`VK ${method}: ${message}`);
    this.name = 'VkApiError';
    this.method = method;
    if (code !== undefined) this.code = code;
  }
}

export interface LongPollServerInfo {
  key: string;
  server: string;
  ts: string;
}

export interface LongPollCheckResult {
  ts: string;
  updates: unknown[];
  /** 1 — обновить ts, 2/3 — переполучить Long Poll сервер. */
  failed?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export class VkApi {
  private readonly token: string;
  private readonly apiVersion: string;
  private readonly timeoutMs: number;

  constructor(options: VkApiOptions) {
    this.token = options.token;
    this.apiVersion = options.apiVersion;
    this.timeoutMs = options.timeoutMs;
  }

  /** Универсальный вызов метода VK API. */
  async call<T>(method: string, params: Record<string, string | number> = {}): Promise<T> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) body.set(key, String(value));
    body.set('access_token', this.token);
    body.set('v', this.apiVersion);

    let response: Response;
    try {
      response = await fetch(`https://api.vk.com/method/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      const reason = name === 'TimeoutError' || name === 'AbortError' ? 'превышено время ожидания' : 'сеть недоступна';
      throw new VkApiError(method, reason);
    }
    if (!response.ok) throw new VkApiError(method, `HTTP ${response.status}`);
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new VkApiError(method, 'некорректный JSON ответа');
    }
    if (isRecord(data) && isRecord(data.error)) {
      const code = typeof data.error.error_code === 'number' ? data.error.error_code : undefined;
      const message = typeof data.error.error_msg === 'string' ? data.error.error_msg : 'ошибка VK';
      throw new VkApiError(method, message, code);
    }
    if (!isRecord(data) || !('response' in data)) throw new VkApiError(method, 'в ответе нет поля response');
    return data.response as T;
  }

  /** Отправка личного сообщения (в диалог сообщества или беседу). */
  async sendMessage(input: { peerId: number; message: string; randomId?: number }): Promise<number> {
    const result = await this.call<number>('messages.send', {
      peer_id: input.peerId,
      message: input.message,
      random_id: input.randomId ?? randomInt(0, 2 ** 31),
      disable_mentions: 1,
    });
    return result;
  }

  /** Получение параметров Bots Long Poll сервера сообщества. */
  async getLongPollServer(groupId: number): Promise<LongPollServerInfo> {
    return this.call<LongPollServerInfo>('groups.getLongPollServer', { group_id: groupId });
  }

  /** Один запрос к Long Poll серверу. */
  async pollLongPoll(
    info: LongPollServerInfo,
    options: { waitSec: number; ts?: string },
  ): Promise<LongPollCheckResult> {
    const url = new URL(info.server);
    url.searchParams.set('act', 'a_check');
    url.searchParams.set('key', info.key);
    url.searchParams.set('ts', options.ts ?? info.ts);
    url.searchParams.set('wait', String(options.waitSec));
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout((options.waitSec + 10) * 1000) });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      const reason = name === 'TimeoutError' || name === 'AbortError' ? 'превышено время ожидания' : 'сеть недоступна';
      throw new VkApiError('longPoll', reason);
    }
    if (!response.ok) throw new VkApiError('longPoll', `HTTP ${response.status}`);
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new VkApiError('longPoll', 'некорректный JSON ответа');
    }
    if (!isRecord(data)) throw new VkApiError('longPoll', 'некорректный ответ');
    if (typeof data.failed === 'number') {
      return { ts: typeof data.ts === 'string' ? data.ts : info.ts, updates: [], failed: data.failed };
    }
    if (typeof data.ts !== 'string' || !Array.isArray(data.updates)) {
      throw new VkApiError('longPoll', 'в ответе нет ts/updates');
    }
    return { ts: data.ts, updates: data.updates };
  }
}
