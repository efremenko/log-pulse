import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from '@playwright/test';
import { EVENT_TYPES, TERMS, type EventTypeCode, type TermCode } from '@/domain/catalogs';
import { DemoLlmProvider } from '@/infrastructure/llm';
import { DemoWmsAdapter } from '@/infrastructure/wms';

const WMS_DELAY_MS = 40;
const EVENTS_COUNT = 20;
const SSR_COUNT = 20;
const WMS_COUNT = 40;
const BROWSER_COUNT = 5;
const PERF_DB = './data/perf.sqlite';
const HOST = '127.0.0.1';

interface Sample {
  ms: number;
}

interface Metric {
  name: string;
  values: number[];
  unit: string;
  thresholdMs?: number;
  thresholdNote?: string;
  n?: number;
}

interface DetailsDto {
  event: { id: string; version: number; status: string };
  streams: Array<{ audience: string; status: string }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

function summarize(samples: Sample[]): { n: number; min: number; p50: number; p95: number; max: number; mean: number } {
  const values = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const sum = values.reduce((acc, value) => acc + value, 0);
  return {
    n: values.length,
    min: values[0] ?? Number.NaN,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values[values.length - 1] ?? Number.NaN,
    mean: values.length > 0 ? sum / values.length : Number.NaN,
  };
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await fn();
  return { ms: performance.now() - start, value };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Не удалось выделить порт')));
      }
    });
  });
}

async function waitForHealth(baseUrl: string, server: ReturnType<typeof spawn>, stderrTail: string[]): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Сервер завершился раньше времени (код ${server.exitCode}).\n${stderrTail.join('\n')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      // сервер ещё стартует
    }
    await sleep(100);
  }
  throw new Error(`Сервер не ответил на /api/health за 60 секунд.\n${stderrTail.join('\n')}`);
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ ms: number; status: number; body: T }> {
  const { ms, value } = await timed(async () => {
    const res = await fetch(url, init);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = text;
    }
    return { status: res.status, body };
  });
  return { ms, status: value.status, body: value.body as T };
}

function formatMs(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function pickEventCode(index: number): EventTypeCode {
  return EVENT_TYPES[index % EVENT_TYPES.length]!.code;
}

function pickTermCode(index: number): TermCode {
  const step = Math.floor(index / EVENT_TYPES.length);
  return TERMS[(index * 2 + step) % TERMS.length]!.code;
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const nextBin = path.join(cwd, 'node_modules', '.bin', 'next');

  if (!existsSync(path.join(cwd, '.next', 'BUILD_ID'))) {
    console.log('Production-сборка не найдена — запускаю next build…');
    const build = spawnSync(nextBin, ['build'], { cwd, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } });
    if (build.status !== 0) throw new Error('next build завершился с ошибкой');
  }

  const dbPath = path.resolve(cwd, PERF_DB);
  mkdirSync(path.dirname(dbPath), { recursive: true });
  for (const suffix of ['', '-shm', '-wal']) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }

  const port = await freePort();
  const baseUrl = `http://${HOST}:${port}`;
  const serverEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    DATABASE_PATH: PERF_DB,
    LLM_PROVIDER: 'demo',
    DEMO_WMS_DELAY_MS: String(WMS_DELAY_MS),
    DEMO_WMS_FAILURE: '',
    DEMO_LLM_FAILURE: '',
    DEMO_ANONYMIZER_FAILURE: '',
    DEMO_TEMPLATE_FAILURE: '',
    WMS_TIMEOUT_MS: '2000',
    LLM_TIMEOUT_MS: '25000',
  };
  const stderrTail: string[] = [];
  const server = spawn(nextBin, ['start', '-p', String(port), '-H', HOST], {
    cwd,
    env: serverEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  server.stderr?.setEncoding('utf8');
  server.stderr?.on('data', (chunk: string) => {
    stderrTail.push(chunk);
    if (stderrTail.length > 20) stderrTail.shift();
  });

  try {
    await waitForHealth(baseUrl, server, stderrTail);
    console.log(`Сервер запущен: ${baseUrl} (production build, БД ${PERF_DB}, демо-WMS задержка ${WMS_DELAY_MS} мс)`);

    // ── Первый экран: первый SSR-запрос после старта сервера ─────────────────
    const cold = await timed(async () => {
      const res = await fetch(`${baseUrl}/events`);
      const html = await res.text();
      return { status: res.status, bytes: html.length };
    });
    if (cold.value.status !== 200) throw new Error(`GET /events: статус ${cold.value.status}`);

    // ── SSR-ответы страниц и API ─────────────────────────────────────────────
    const ssrEvents: Sample[] = [];
    for (let i = 0; i < SSR_COUNT; i += 1) {
      const res = await timed(async () => {
        const r = await fetch(`${baseUrl}/events`);
        const text = await r.text();
        return { status: r.status, bytes: text.length };
      });
      if (res.value.status !== 200) throw new Error(`GET /events: статус ${res.value.status}`);
      ssrEvents.push({ ms: res.ms });
    }

    const ssrNew: Sample[] = [];
    for (let i = 0; i < 10; i += 1) {
      const res = await timed(async () => {
        const r = await fetch(`${baseUrl}/events/new`);
        const text = await r.text();
        return { status: r.status, bytes: text.length };
      });
      if (res.value.status !== 200) throw new Error(`GET /events/new: статус ${res.value.status}`);
      ssrNew.push({ ms: res.ms });
    }

    const apiList: Sample[] = [];
    for (let i = 0; i < 20; i += 1) {
      const res = await fetchJson<{ events: unknown[] }>(`${baseUrl}/api/events`);
      if (res.status !== 200) throw new Error(`GET /api/events: статус ${res.status}`);
      apiList.push({ ms: res.ms });
    }

    // ── Демо-WMS (напрямую через адаптер, с задержкой DEMO_WMS_DELAY_MS) ─────
    const wms = new DemoWmsAdapter({ delayMs: WMS_DELAY_MS, failure: null, timeoutMs: 2000 });
    const wmsSamples: Sample[] = [];
    const wmsNow = new Date();
    for (let i = 0; i < WMS_COUNT; i += 1) {
      const eventAt = new Date(wmsNow.getTime() - (i % 7) * 15 * 60_000);
      const res = await timed(() => wms.fetchDataset({ eventAt, now: wmsNow }));
      if (res.value.drivers.length === 0 || res.value.suppliers.length === 0) {
        throw new Error('Демо-WMS вернула пустой набор строк');
      }
      wmsSamples.push({ ms: res.ms });
    }

    // ── LLM: один вызов на поток (демо-провайдер) ────────────────────────────
    const llm = new DemoLlmProvider({ failure: null, timeoutMs: 25_000 });
    const llmSamples: Sample[] = [];
    for (const type of EVENT_TYPES) {
      for (const term of TERMS) {
        const audiences =
          term.code === 'H2'
            ? (['DRIVER'] as const)
            : (['DRIVER', 'SUPPLIER'] as const);
        for (const audience of audiences) {
          const res = await timed(() =>
            llm.generateStream({
              eventId: 'perf',
              audience,
              channel: audience === 'DRIVER' ? 'SMS' : 'EMAIL',
              eventType: type.code,
              termCode: term.code,
              anonymizedDescription: '[[PERSON_1]] сообщил о задержке на объекте.',
              requiredFactKeys: ['event_date', 'event_time'],
              optionalFactKeys: [],
            }),
          );
          llmSamples.push({ ms: res.ms });
        }
      }
    }

    // ── HTTP: создание события → WMS → оба черновика ─────────────────────────
    const createSamples: Sample[] = [];
    const generateSamples: Sample[] = [];
    const pathSamples: Sample[] = [];
    const generatedIds: string[] = [];
    for (let i = 0; i < EVENTS_COUNT; i += 1) {
      const now = new Date();
      const eventType = pickEventCode(i);
      const termCode = pickTermCode(i);
      const body = {
        eventType,
        termCode,
        eventAt: now.toISOString(),
        ...(termCode === 'EXACT'
          ? { exactDeadlineAt: new Date(now.getTime() + 3 * 60 * 60_000).toISOString() }
          : {}),
        contactName: 'Группа поддержки поставщиков',
        contactPhone: '+7 123 123-45-67',
        description: `Замер производительности, событие ${i + 1}: плановые работы на приёмке.`,
      };
      const created = await fetchJson<DetailsDto>(`${baseUrl}/api/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (created.status !== 200 || created.body.event.status !== 'draft') {
        throw new Error(`POST /api/events: статус ${created.status}, тело ${JSON.stringify(created.body)}`);
      }
      const { id, version } = created.body.event;
      generatedIds.push(id);
      createSamples.push({ ms: created.ms });

      const generated = await fetchJson<DetailsDto>(`${baseUrl}/api/events/${id}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      const expectedStreams = termCode === 'H2' ? 1 : 2;
      const okStatus =
        generated.status === 200 &&
        generated.body.event.status === 'on_review' &&
        generated.body.streams.length === expectedStreams;
      if (!okStatus) {
        throw new Error(`POST /api/events/${id}/generate: статус ${generated.status}, тело ${JSON.stringify(generated.body)}`);
      }
      generateSamples.push({ ms: generated.ms });
      pathSamples.push({ ms: created.ms + generated.ms });
    }

    // ── Браузер: первый экран (холодный контекст, production build) ──────────
    const browserFirstScreen: Sample[] = [];
    const browserReviewScreen: Sample[] = [];
    let browserError: string | null = null;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
    try {
      browser = await chromium.launch();
      const browserNewContext = async () =>
        browser!.newContext({
          viewport: { width: 1920, height: 1080 },
          locale: 'ru-RU',
          timezoneId: 'Europe/Moscow',
        });
      const measureNavigation = async (url: string): Promise<number> => {
        const context = await browserNewContext();
        try {
          const page = await context.newPage();
          await page.goto(url, { waitUntil: 'load' });
          const nav = await page.evaluate(() => {
            const entry = window.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
            if (!entry) return null;
            return {
              ttfb: entry.responseStart - entry.startTime,
              load: entry.loadEventEnd > 0 ? entry.loadEventEnd - entry.startTime : null,
            };
          });
          if (!nav || nav.load === null) throw new Error(`Нет Navigation Timing для ${url}`);
          return nav.load;
        } finally {
          await context.close();
        }
      };
      // Прогрев браузерного стека без учёта в выборке.
      await measureNavigation(`${baseUrl}/events`);
      for (let i = 0; i < BROWSER_COUNT; i += 1) {
        browserFirstScreen.push({ ms: await measureNavigation(`${baseUrl}/events`) });
      }
      const reviewUrl = `${baseUrl}/events/${generatedIds[0]}/review`;
      await measureNavigation(reviewUrl);
      for (let i = 0; i < BROWSER_COUNT; i += 1) {
        browserReviewScreen.push({ ms: await measureNavigation(reviewUrl) });
      }
    } catch (error) {
      browserError = error instanceof Error ? error.message : String(error);
    } finally {
      if (browser) await browser.close();
    }

    const metrics: Metric[] = [
      { name: 'Холодный первый запрос GET /events (после старта сервера)', values: [cold.ms], unit: 'мс', thresholdMs: 2000 },
      { name: 'SSR GET /events (HTML целиком)', values: ssrEvents.map((s) => s.ms), unit: 'мс', thresholdMs: 2000 },
      { name: 'SSR GET /events/new (HTML целиком)', values: ssrNew.map((s) => s.ms), unit: 'мс' },
      { name: 'API GET /api/events', values: apiList.map((s) => s.ms), unit: 'мс' },
      {
        name: `Демо-WMS fetchDataset (DEMO_WMS_DELAY_MS=${WMS_DELAY_MS})`,
        values: wmsSamples.map((s) => s.ms),
        unit: 'мс',
        thresholdMs: 2000,
      },
      { name: 'LLM: один вызов generateStream (DemoLlmProvider)', values: llmSamples.map((s) => s.ms), unit: 'мс', thresholdMs: 60_000 },
      { name: 'HTTP POST /api/events (шаг 1)', values: createSamples.map((s) => s.ms), unit: 'мс' },
      {
        name: 'HTTP POST /api/events/:id/generate (WMS + оба потока + проверка)',
        values: generateSamples.map((s) => s.ms),
        unit: 'мс',
        thresholdMs: 60_000,
      },
      {
        name: 'Путь «создать → оба черновика» (POST /events + POST /generate)',
        values: pathSamples.map((s) => s.ms),
        unit: 'мс',
        thresholdMs: 180_000,
      },
      ...(browserFirstScreen.length > 0
        ? [{ name: 'Браузер: первый экран /events (load, холодный контекст)', values: browserFirstScreen.map((s) => s.ms), unit: 'мс', thresholdMs: 2000 }]
        : []),
      ...(browserReviewScreen.length > 0
        ? [{ name: 'Браузер: экран /events/:id/review (load, холодный контекст)', values: browserReviewScreen.map((s) => s.ms), unit: 'мс' }]
        : []),
    ];

    const cpu = os.cpus()[0]?.model ?? 'неизвестно';
    const totalMemGb = (os.totalmem() / 1024 ** 3).toFixed(1);
    console.log('');
    console.log('=== Условия замера ===');
    console.log(`Дата: ${new Date().toISOString()}`);
    console.log(`Платформа: ${os.platform()} ${os.release()} (${os.arch()}), CPU: ${cpu}, ОЗУ: ${totalMemGb} ГБ`);
    console.log(`Node: ${process.version}, Next.js: production build (next start), БД: SQLite ${PERF_DB}`);
    console.log(`LLM_PROVIDER=demo, DEMO_WMS_DELAY_MS=${WMS_DELAY_MS}, WMS_TIMEOUT_MS=2000, LLM_TIMEOUT_MS=25000`);
    console.log(
      `Выборки: события=${EVENTS_COUNT}, SSR /events=${SSR_COUNT}, демо-WMS=${WMS_COUNT}, LLM-вызовов=${llmSamples.length}, браузер=${BROWSER_COUNT}`,
    );
    if (browserError) console.log(`Браузерные замеры пропущены: ${browserError}`);
    console.log('');
    console.log('| Метрика | n | min | p50 | p95 | max | Порог | Итог |');
    console.log('|---|---:|---:|---:|---:|---:|---:|---|');
    let failed = false;
    for (const metric of metrics) {
      const s = summarize(metric.values.map((ms) => ({ ms })));
      const thresholdText = metric.thresholdMs ? `≤ ${metric.thresholdMs} мс` : '—';
      let verdict = '—';
      if (metric.thresholdMs) {
        const passed = s.p95 <= metric.thresholdMs;
        if (!passed) failed = true;
        verdict = passed ? 'выполнен' : 'ПРЕВЫШЕН';
      }
      console.log(
        `| ${metric.name} | ${s.n} | ${formatMs(s.min)} | ${formatMs(s.p50)} | ${formatMs(s.p95)} | ${formatMs(s.max)} | ${thresholdText} | ${verdict} |`,
      );
    }
    console.log('');
    console.log('Все значения — в миллисекундах; p50/p95 — метод ближайшего ранга.');
    if (failed) {
      process.exitCode = 1;
      console.error('Один или несколько порогов производительности превышены.');
    }
  } finally {
    server.kill('SIGTERM');
    await sleep(200);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
