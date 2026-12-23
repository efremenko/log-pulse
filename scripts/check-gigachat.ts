/**
 * Безопасная проверка подключения GigaChat: `pnpm gigachat:check`.
 *
 * Делает один тестовый запрос без персональных данных (только плейсхолдеры),
 * печатает состояние конфигурации (без значений секретов), результат и понятную причину ошибки.
 * Ключ авторизации, access_token и тело ответов провайдера не выводятся.
 */
import { existsSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmRequest } from '@/application/ports';
import { loadConfig } from '@/infrastructure/config';
import { GigaChatProvider } from '@/infrastructure/gigachat';
import { LlmError } from '@/infrastructure/llm';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(projectRoot, '.env');

if (existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch {
    console.warn('Не удалось прочитать .env — проверьте синтаксис файла (строки вида ИМЯ=значение).');
  }
} else {
  console.log(`Файл .env не найден (${envPath}) — используются переменные окружения и значения по умолчанию.`);
}

const TEST_REQUEST: LlmRequest = {
  eventId: 'gigachat-check',
  audience: 'DRIVER',
  channel: 'SMS',
  eventType: 'IT_OUTAGE',
  termCode: 'H2',
  anonymizedDescription:
    'Проверка подключения LogPulse. Объект [[OBJECT_1]], время [[TIME_1]], контакт [[PHONE_1]].',
  requiredFactKeys: ['object_name', 'event_time', 'contact_phone'],
  optionalFactKeys: ['event_date'],
};

const REQUIRED_KEYS = TEST_REQUEST.requiredFactKeys;
const ALLOWED_KEYS = new Set([...TEST_REQUEST.requiredFactKeys, ...TEST_REQUEST.optionalFactKeys]);

function checkDraft(text: string): string[] {
  const problems: string[] = [];
  for (const key of REQUIRED_KEYS) {
    const placeholder = `{{fact:${key}}}`;
    const count = text.split(placeholder).length - 1;
    if (count === 0) problems.push(`нет обязательного плейсхолдера ${placeholder}`);
    if (count > 1) problems.push(`плейсхолдер ${placeholder} встречается ${count} раз`);
  }
  for (const match of text.matchAll(/\{\{fact:[^}]+\}\}/g)) {
    const key = match[0].slice('{{fact:'.length, -'}}'.length);
    if (!ALLOWED_KEYS.has(key)) problems.push(`неизвестный плейсхолдер ${match[0]}`);
  }
  const stripped = text.replace(/\{\{fact:[^}]+\}\}/g, '');
  const digits = stripped.match(/\p{Nd}/gu);
  if (digits) problems.push(`в тексте есть цифры вне плейсхолдеров (${digits.length})`);
  if (text.trim().length === 0) problems.push('пустой ответ');
  return problems;
}

function explainError(error: unknown): string[] {
  if (!(error instanceof LlmError)) {
    return [`Непредвиденная ошибка: ${error instanceof Error ? error.name : 'unknown'}`];
  }
  const lines = [error.message];
  switch (error.code) {
    case 'LLM_CONFIG':
      lines.push('Проверьте .env: GIGACHAT_CRED, GIGACHAT_MODEL и GIGACHAT_CA_CERT_PATH (сертификат Минцифры).');
      break;
    case 'LLM_TIMEOUT':
      lines.push('GigaChat не ответил за LLM_TIMEOUT_MS (включая получение токена). Можно увеличить LLM_TIMEOUT_MS или повторить позже.');
      break;
    case 'LLM_UNAVAILABLE':
      if (error.message.includes('TLS')) {
        lines.push('Проверьте, что GIGACHAT_CA_CERT_PATH указывает на действующий сертификат Минцифры (certs/russian_trusted_root_ca.crt), и системное время. Отключать проверку сертификата нельзя.');
      } else {
        lines.push('Проверьте подключение к интернету и доступность api.giga.chat / ngw.devices.sberbank.ru.');
      }
      break;
    case 'LLM_HTTP_ERROR': {
      const status = error.status ?? 0;
      const where = error.stage === 'oauth' ? 'при получении токена' : 'при запросе к модели';
      if (status === 400) lines.push(`Ошибка ${where}: проверьте формат GIGACHAT_CRED (Basic <ключ>), RqUID и GIGACHAT_SCOPE.`);
      else if (status === 401) lines.push(`Ошибка авторизации ${where}: ключ неверен или не соответствует GIGACHAT_SCOPE. Перевыпустите ключ в GigaChat Studio.`);
      else if (status === 402) lines.push('Закончились токены выбранной модели (GIGACHAT_MODEL) — проверьте лимит в кабинете или укажите другую модель.');
      else if (status === 403) lines.push('Нет доступа: проверьте GIGACHAT_USER_AGENT (он должен быть непустым) и права ключа.');
      else if (status === 404) lines.push('Не найдено: проверьте GIGACHAT_MODEL и GIGACHAT_API_URL (список моделей — GET /v1/models).');
      else if (status === 429) lines.push('Слишком много запросов: физлицам доступен 1 поток. Повторите через несколько секунд.');
      else if (status >= 500) lines.push('Внутренняя ошибка GigaChat. Повторите позже.');
      else lines.push('Проверьте параметры запроса и настройки GigaChat.');
      break;
    }
    case 'LLM_BAD_RESPONSE':
      lines.push('GigaChat вернул неожиданный ответ (не JSON или без текста сообщения). Повторите позже.');
      break;
  }
  return lines;
}

async function main(): Promise<number> {
  const config = loadConfig();

  console.log('Проверка подключения GigaChat');
  console.log(`  LLM_PROVIDER: ${config.llmProvider}`);
  console.log(`  GIGACHAT_CRED: ${config.gigachatCred ? 'задан' : 'не задан'}`);
  console.log(`  GIGACHAT_MODEL: ${config.gigachatModel}`);
  console.log(`  GIGACHAT_SCOPE: ${config.gigachatScope}`);
  console.log(`  GIGACHAT_OAUTH_URL: ${config.gigachatOauthUrl}`);
  console.log(`  GIGACHAT_API_URL: ${config.gigachatApiUrl}`);
  console.log(`  GIGACHAT_USER_AGENT: ${config.gigachatUserAgent}`);
  console.log(`  GIGACHAT_CA_CERT_PATH: ${config.gigachatCaCertPath} (${existsSync(config.gigachatCaCertPath) ? 'файл найден' : 'файл не найден'})`);
  console.log(`  LLM_TIMEOUT_MS: ${config.llmTimeoutMs}`);

  if (config.llmProvider !== 'gigachat') {
    console.error(`\nLLM_PROVIDER=${config.llmProvider}. Чтобы проверить GigaChat, укажите в .env строку LLM_PROVIDER=gigachat и повторите.`);
    return 1;
  }

  const provider = new GigaChatProvider({
    cred: config.gigachatCred,
    scope: config.gigachatScope,
    model: config.gigachatModel,
    oauthUrl: config.gigachatOauthUrl,
    apiUrl: config.gigachatApiUrl,
    userAgent: config.gigachatUserAgent,
    caCertPath: config.gigachatCaCertPath,
    timeoutMs: config.llmTimeoutMs,
  });

  const started = Date.now();
  try {
    const response = await provider.generateStream(TEST_REQUEST, { timeoutMs: config.llmTimeoutMs });
    const durationMs = Date.now() - started;
    const problems = checkDraft(response.text);
    console.log('\nОтвет получен:');
    console.log(`  provider: ${response.provider}`);
    console.log(`  model: ${response.model ?? '—'}`);
    console.log(`  durationMs: ${durationMs}`);
    console.log(`  длина текста: ${response.text.length}`);
    console.log(`  проверка ответа (плейсхолдеры/цифры): ${problems.length === 0 ? 'OK' : 'ЕСТЬ ЗАМЕЧАНИЯ'}`);
    for (const problem of problems) console.log(`    - ${problem}`);
    const preview = response.text.length > 600 ? `${response.text.slice(0, 600)}…` : response.text;
    console.log(`\nТекст ответа:\n${preview}`);
    return problems.length === 0 ? 0 : 2;
  } catch (error) {
    console.error(`\nОшибка подключения GigaChat (${Date.now() - started} мс):`);
    for (const line of explainError(error)) console.error(`  ${line}`);
    return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
    // Закрываем свободные keep-alive сокеты, чтобы CLI завершился сразу.
    https.globalAgent.destroy();
  },
  (error: unknown) => {
    console.error(`Ошибка запуска проверки: ${error instanceof Error ? error.message : 'неизвестная ошибка'}`);
    process.exitCode = 1;
    https.globalAgent.destroy();
  },
);
