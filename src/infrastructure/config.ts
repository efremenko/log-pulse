import path from 'node:path';

export type LlmProviderName = 'demo' | 'openai-compatible' | 'gigachat' | 'disabled';
export type DemoWmsFailure = 'error' | 'timeout' | 'empty' | 'no_drivers' | 'no_suppliers';
export type DemoLlmFailure =
  | 'error'
  | 'timeout'
  | 'drop_number'
  | 'swap_digit'
  | 'extra_number'
  | 'drop_date'
  | 'drop_phone'
  | 'duplicate_token'
  | 'unknown_token';
export type DemoAnonymizerFailure = 'regex' | 'ner' | 'scan';
export type DemoTemplateFailure = 'missing_signature' | 'empty_subject';

export interface AppConfig {
  databasePath: string;
  llmProvider: LlmProviderName;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  llmTimeoutMs: number;
  gigachatCred: string;
  gigachatScope: string;
  gigachatModel: string;
  gigachatOauthUrl: string;
  gigachatApiUrl: string;
  gigachatUserAgent: string;
  gigachatCaCertPath: string;
  wmsTimeoutMs: number;
  demoWmsDelayMs: number;
  demoWmsFailure: DemoWmsFailure | null;
  demoLlmFailure: DemoLlmFailure | null;
  demoAnonymizerFailure: DemoAnonymizerFailure | null;
  demoTemplateFailure: DemoTemplateFailure | null;
  vkCommunityToken: string;
  vkGroupId: number | null;
  vkNotifyPeerId: number | null;
  vkApiVersion: string;
  vkPollWaitSec: number;
  vkTimeoutMs: number;
  /** true, если заданы токен сообщества, ID группы и получатель отчётов. */
  vkEnabled: boolean;
}

type Env = Record<string, string | undefined>;

const LLM_PROVIDERS: LlmProviderName[] = ['demo', 'openai-compatible', 'gigachat', 'disabled'];
const WMS_FAILURES: DemoWmsFailure[] = ['error', 'timeout', 'empty', 'no_drivers', 'no_suppliers'];
const LLM_FAILURES: DemoLlmFailure[] = [
  'error',
  'timeout',
  'drop_number',
  'swap_digit',
  'extra_number',
  'drop_date',
  'drop_phone',
  'duplicate_token',
  'unknown_token',
];
const ANONYMIZER_FAILURES: DemoAnonymizerFailure[] = ['regex', 'ner', 'scan'];
const TEMPLATE_FAILURES: DemoTemplateFailure[] = ['missing_signature', 'empty_subject'];

function parseEnum<T extends string>(name: string, raw: string | undefined, allowed: readonly T[], fallback: T | null = null): T | null {
  const value = (raw ?? '').trim();
  if (!value) return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`Некорректное значение ${name}. Допустимо: ${allowed.join(', ')}`);
}

function parseMs(name: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Некорректное значение ${name}: ожидается число от ${min} до ${max}`);
  }
  return Math.round(value);
}

function parseOptionalInt(name: string, raw: string | undefined, min: number, max: number): number | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Некорректное значение ${name}: ожидается целое число от ${min} до ${max}`);
  }
  return parsed;
}

function resolveDatabasePath(env: Env): string {
  const fromUrl = env.DATABASE_URL?.trim();
  const fromPath = env.DATABASE_PATH?.trim();
  let raw = fromPath || '';
  if (!raw && fromUrl) {
    if (fromUrl.startsWith('file:')) raw = fromUrl.slice('file:'.length);
    else raw = fromUrl;
  }
  if (!raw) raw = './data/logpulse.sqlite';
  if (raw === ':memory:') return raw;
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

export function loadConfig(env: Env = process.env): AppConfig {
  const vkCommunityToken = env.VK_COMMUNITY_TOKEN?.trim() ?? '';
  const vkGroupId = parseOptionalInt('VK_GROUP_ID', env.VK_GROUP_ID, 1, Number.MAX_SAFE_INTEGER);
  const vkNotifyPeerId = parseOptionalInt('VK_NOTIFY_PEER_ID', env.VK_NOTIFY_PEER_ID, 1, Number.MAX_SAFE_INTEGER);
  return {
    databasePath: resolveDatabasePath(env),
    llmProvider: parseEnum('LLM_PROVIDER', env.LLM_PROVIDER, LLM_PROVIDERS, 'demo') ?? 'demo',
    llmBaseUrl: (env.LLM_BASE_URL?.trim() || 'http://localhost:11434/v1').replace(/\/+$/, ''),
    llmApiKey: env.LLM_API_KEY?.trim() ?? '',
    llmModel: env.LLM_MODEL?.trim() || 'qwen2.5:7b',
    llmTimeoutMs: parseMs('LLM_TIMEOUT_MS', env.LLM_TIMEOUT_MS, 25_000, 50, 120_000),
    gigachatCred: env.GIGACHAT_CRED?.trim() ?? '',
    gigachatScope: env.GIGACHAT_SCOPE?.trim() || 'GIGACHAT_API_PERS',
    gigachatModel: env.GIGACHAT_MODEL?.trim() || 'GigaChat-2',
    gigachatOauthUrl: env.GIGACHAT_OAUTH_URL?.trim() || 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
    gigachatApiUrl: (env.GIGACHAT_API_URL?.trim() || 'https://api.giga.chat/v1').replace(/\/+$/, ''),
    gigachatUserAgent: env.GIGACHAT_USER_AGENT?.trim() || 'logpulse-mvp',
    gigachatCaCertPath: path.resolve(
      process.cwd(),
      env.GIGACHAT_CA_CERT_PATH?.trim() || './certs/russian_trusted_root_ca.crt',
    ),
    wmsTimeoutMs: parseMs('WMS_TIMEOUT_MS', env.WMS_TIMEOUT_MS, 2000, 10, 60_000),
    demoWmsDelayMs: parseMs('DEMO_WMS_DELAY_MS', env.DEMO_WMS_DELAY_MS, 40, 0, 30_000),
    demoWmsFailure: parseEnum('DEMO_WMS_FAILURE', env.DEMO_WMS_FAILURE, WMS_FAILURES),
    demoLlmFailure: parseEnum('DEMO_LLM_FAILURE', env.DEMO_LLM_FAILURE, LLM_FAILURES),
    demoAnonymizerFailure: parseEnum('DEMO_ANONYMIZER_FAILURE', env.DEMO_ANONYMIZER_FAILURE, ANONYMIZER_FAILURES),
    demoTemplateFailure: parseEnum('DEMO_TEMPLATE_FAILURE', env.DEMO_TEMPLATE_FAILURE, TEMPLATE_FAILURES),
    vkCommunityToken,
    vkGroupId,
    vkNotifyPeerId,
    vkApiVersion: env.VK_API_VERSION?.trim() || '5.199',
    vkPollWaitSec: parseMs('VK_POLL_WAIT_SEC', env.VK_POLL_WAIT_SEC, 25, 1, 90),
    vkTimeoutMs: parseMs('VK_TIMEOUT_MS', env.VK_TIMEOUT_MS, 10_000, 500, 120_000),
    vkEnabled: Boolean(vkCommunityToken && vkGroupId && vkNotifyPeerId),
  };
}
