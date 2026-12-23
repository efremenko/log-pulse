import type { AppLogger } from '@/application/ports';
import { formatMoscowDateTime } from '@/domain/datetime';
import { formatUsageReport, type GenerationUsageReport, type UsageReporter } from '@/application/usage';
import type { AppConfig } from './config';
import { VkApi, VkApiError, type LongPollServerInfo } from './vk';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorCode(error: unknown): string {
  if (error instanceof VkApiError) return error.code ? `VK_${error.code}` : 'VK_ERROR';
  return 'UNKNOWN';
}

/**
 * Отправляет отчёты о расходе токенов в ВК-сообщество.
 * Очередь последовательная: сообщения уходят по одному, сбой не блокирует генерацию.
 * Последние отчёты хранятся в памяти, чтобы команда `/report` могла их показать.
 */
export class VkReporter implements UsageReporter {
  private readonly queue: string[] = [];
  private readonly recent: string[] = [];
  private flushing = false;
  private sent = 0;
  private lastAt: Date | null = null;

  constructor(private readonly deps: { api: VkApi; peerId: number; logger: AppLogger }) {}

  /** Текст последнего отчёта (или null, если генераций ещё не было). */
  get lastReport(): string | null {
    return this.recent.length > 0 ? this.recent[this.recent.length - 1]! : null;
  }

  /** Сколько отчётов успешно отправлено. */
  get sentCount(): number {
    return this.sent;
  }

  /** Время последней генерации, по которой формировался отчёт. */
  get lastReportAt(): Date | null {
    return this.lastAt;
  }

  report(report: GenerationUsageReport): void {
    const text = formatUsageReport(report);
    this.recent.push(text);
    if (this.recent.length > 10) this.recent.shift();
    this.lastAt = report.at;
    this.queue.push(text);
    void this.flush();
  }

  /** Отправляет накопленные отчёты. Возвращается после опустошения очереди (для тестов). */
  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const message = this.queue[0]!;
        try {
          await this.deps.api.sendMessage({ peerId: this.deps.peerId, message });
          this.queue.shift();
          this.sent += 1;
          this.deps.logger.info('vk_report_sent', { peerId: this.deps.peerId, chars: message.length });
        } catch (error) {
          // Не зацикливаемся на недоступном VK: сообщение отбрасываем, ошибку логируем.
          this.queue.shift();
          this.deps.logger.warn('vk_report_failed', { peerId: this.deps.peerId, code: errorCode(error) });
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}

export const HELP_TEXT = [
  'LogPulse — бот отчётов о генерации.',
  '',
  'Команды:',
  '/report — последний отчёт о генерации (что сделано, время, токены)',
  '/status — состояние бота',
  '/help — эта справка',
  '',
  'Отчёт приходит автоматически после каждой генерации и перегенерации черновиков.',
].join('\n');

export const NO_REPORTS_TEXT = 'Отчётов пока нет. Первый отчёт появится после генерации в LogPulse.';

/** Контекст для ответа на сообщение: последний отчёт и текст состояния бота. */
export interface VkReplyContext {
  lastReport: string | null;
  status: string;
}

/** Чистая функция: какой текст бот отвечает на входящее сообщение. */
export function buildReply(text: string, ctx: VkReplyContext): string {
  const command = text.trim().toLowerCase().replace(/^\//, '');
  switch (command) {
    case 'report':
    case 'отчёт':
    case 'отчет':
      return ctx.lastReport ?? NO_REPORTS_TEXT;
    case 'status':
    case 'статус':
      return ctx.status;
    case 'help':
    case 'start':
    case 'помощь':
    case 'команды':
    default:
      return HELP_TEXT;
  }
}

async function handleUpdate(
  update: unknown,
  api: VkApi,
  logger: AppLogger,
  context: () => VkReplyContext,
): Promise<void> {
  const type = (update as { type?: unknown } | null)?.type;
  if (type !== 'message_new') return;
  const message = (update as { object?: { message?: { peer_id?: unknown; text?: unknown } } } | null)?.object
    ?.message;
  const peerId = message?.peer_id;
  if (typeof peerId !== 'number') return;
  const text = typeof message?.text === 'string' ? message.text : '';
  try {
    await api.sendMessage({ peerId, message: buildReply(text, context()) });
    logger.info('vk_message_handled', { peerId });
  } catch (error) {
    logger.warn('vk_message_failed', { code: errorCode(error) });
  }
}

async function runLongPollLoop(
  api: VkApi,
  groupId: number,
  waitSec: number,
  logger: AppLogger,
  context: () => VkReplyContext,
): Promise<void> {
  let info: LongPollServerInfo;
  try {
    info = await api.getLongPollServer(groupId);
  } catch (error) {
    logger.warn('vk_longpoll_server_failed', { code: errorCode(error) });
    return;
  }
  let ts = info.ts;
  for (;;) {
    try {
      const result = await api.pollLongPoll(info, { waitSec, ts });
      if (result.failed === 2 || result.failed === 3) {
        info = await api.getLongPollServer(groupId);
        ts = info.ts;
        continue;
      }
      if (result.failed === 1) {
        ts = result.ts;
        continue;
      }
      ts = result.ts;
      for (const update of result.updates) {
        void handleUpdate(update, api, logger, context);
      }
    } catch (error) {
      logger.warn('vk_longpoll_error', { code: errorCode(error) });
      await delay(3000);
      try {
        info = await api.getLongPollServer(groupId);
        ts = info.ts;
      } catch (retryError) {
        logger.warn('vk_longpoll_server_failed', { code: errorCode(retryError) });
      }
    }
  }
}

declare global {
  var __logpulseVkReporter: VkReporter | null | undefined;
  var __logpulseVkBotStarted: boolean | undefined;
}

/** Возвращает общий экземпляр отправителя отчётов (или null, если ВК не настроен). */
export function getVkReporter(config: AppConfig, logger: AppLogger): VkReporter | null {
  if (!config.vkEnabled || config.vkNotifyPeerId === null) return null;
  if (globalThis.__logpulseVkReporter === undefined) {
    const api = new VkApi({
      token: config.vkCommunityToken,
      apiVersion: config.vkApiVersion,
      timeoutMs: config.vkTimeoutMs,
    });
    globalThis.__logpulseVkReporter = new VkReporter({ api, peerId: config.vkNotifyPeerId, logger });
  }
  return globalThis.__logpulseVkReporter;
}

function buildStatusText(config: AppConfig, reporter: VkReporter): string {
  const last = reporter.lastReportAt;
  return [
    'LogPulse — состояние бота',
    `LLM-провайдер: ${config.llmProvider}`,
    `Сообщество (VK_GROUP_ID): ${config.vkGroupId}`,
    `Получатель отчётов (VK_NOTIFY_PEER_ID): ${config.vkNotifyPeerId}`,
    `Отчётов отправлено: ${reporter.sentCount}`,
    `Последняя генерация: ${last ? `${formatMoscowDateTime(last)} (МСК)` : 'ещё не было'}`,
  ].join('\n');
}

/**
 * Запускает бота сообщества: подключается к Bots Long Poll и отвечает на входящие сообщения
 * (`/report`, `/status`, `/help`). Отчёты о генерациях отправляются через {@link getVkReporter}
 * и не зависят от Long Poll.
 */
export function startVkBot(config: AppConfig, logger: AppLogger): VkReporter | null {
  if (!config.vkEnabled || config.vkGroupId === null) {
    if (config.vkCommunityToken || config.vkGroupId || config.vkNotifyPeerId) {
      logger.warn('vk_disabled_incomplete_config', {
        hasToken: Boolean(config.vkCommunityToken),
        hasGroupId: config.vkGroupId !== null,
        hasPeerId: config.vkNotifyPeerId !== null,
      });
    }
    return null;
  }
  const reporter = getVkReporter(config, logger);
  if (globalThis.__logpulseVkBotStarted) return reporter;
  globalThis.__logpulseVkBotStarted = true;
  const api = new VkApi({
    token: config.vkCommunityToken,
    apiVersion: config.vkApiVersion,
    timeoutMs: config.vkTimeoutMs,
  });
  const context = (): VkReplyContext => ({
    lastReport: reporter?.lastReport ?? null,
    status: reporter ? buildStatusText(config, reporter) : 'Бот отчётов не активен.',
  });
  logger.info('vk_bot_started', { groupId: config.vkGroupId });
  void runLongPollLoop(api, config.vkGroupId, config.vkPollWaitSec, logger, context);
  return reporter;
}
