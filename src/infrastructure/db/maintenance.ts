import fs from 'node:fs';
import { loadConfig } from '../config';
import { createLogger } from '../logger';
import { buildServiceDeps, buildLlmPort, buildWmsPort } from '../container';
import { LogPulseService, type ServiceDeps } from '@/application/service';
import { systemClock } from '@/application/ports';
import { DEFAULT_CONTACT, OBJECT_NAME } from '@/domain/catalogs';
import { moscowDateInputValue, parseMoscowDateTimeInput } from '@/domain/datetime';
import { recipients, streams, facts, wmsSnapshots, events } from './schema';
import { openDatabase, type DbHandle } from './client';
import type { AppLogger } from '@/application/ports';

/** Удаляет файл БД (вместе с WAL/SHM) и создаёт пустую мигрированную базу. */
export function resetDatabaseFile(databasePath: string): DbHandle {
  if (databasePath !== ':memory:') {
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${databasePath}${suffix}`;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
  return openDatabase(databasePath);
}

export function clearAllTables(handle: DbHandle): void {
  handle.db.transaction((tx) => {
    tx.delete(recipients).run();
    tx.delete(streams).run();
    tx.delete(facts).run();
    tx.delete(wmsSnapshots).run();
    tx.delete(events).run();
  });
}

export interface SeedResult {
  ids: Record<string, string>;
}

interface SeedScenario {
  key: string;
  eventType: 'TECH_CRASH' | 'IT_OUTAGE' | 'OVERLOAD' | 'WEATHER_FORCE' | 'SECURITY_CHECK';
  termCode: 'H2' | 'H4' | 'END_OF_DAY' | 'H24' | 'H48' | 'OVER_48' | 'EXACT';
  eventAt: Date;
  description: string;
  action: 'draft' | 'on_review' | 'confirm' | 'cancel' | 'blocked' | 'error';
}

const SILENT_LOGGER: AppLogger = { info: () => {}, warn: () => {}, error: () => {} };

/**
 * Демонстрационные события: покрывают статусы «Подтверждено», «Отменено», «На проверке»,
 * «Заблокировано», «Черновик» и «Ошибка». Даты — относительно текущих московских суток.
 */
export async function seedDemoData(
  handle: DbHandle,
  options: { logger?: AppLogger; now?: Date } = {},
): Promise<SeedResult> {
  const logger = options.logger ?? SILENT_LOGGER;
  const config = loadConfig();
  const now = options.now ?? systemClock().now();
  const today = moscowDateInputValue(now);
  const yesterday = moscowDateInputValue(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const tomorrow = moscowDateInputValue(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  const msk = (date: string, time: string): Date => {
    const parsed = parseMoscowDateTimeInput(`${date}T${time}`);
    if (!parsed) throw new Error(`Некорректная дата сида: ${date} ${time}`);
    return parsed;
  };

  clearAllTables(handle);

  const scenarios: SeedScenario[] = [
    {
      key: 'confirmed',
      eventType: 'TECH_CRASH',
      termCode: 'H48',
      eventAt: msk(yesterday, '10:15'),
      description:
        'Аварийное отключение конвейерной линии в зоне приёмки: разгрузка и приёмка поставок временно приостановлены до устранения последствий.',
      action: 'confirm',
    },
    {
      key: 'cancelled',
      eventType: 'WEATHER_FORCE',
      termCode: 'END_OF_DAY',
      eventAt: msk(yesterday, '16:40'),
      description:
        'Сильный снегопад и гололёд на подъездных путях к складу. Ограничения сняты после обработки территории реагентами.',
      action: 'cancel',
    },
    {
      key: 'on_review',
      eventType: 'SECURITY_CHECK',
      termCode: 'H24',
      eventAt: msk(today, '09:20'),
      description:
        'Плановые режимные мероприятия службой безопасности: въезд транспорта на территорию ограничен, приёмка приостановлена.',
      action: 'on_review',
    },
    {
      key: 'blocked',
      eventType: 'OVERLOAD',
      termCode: 'H48',
      eventAt: msk(today, '08:05'),
      description:
        'Пиковая перегрузка склада: очередь на воротах достигает часа, нехватка персонала смены, окна приёмки сдвигаются.',
      action: 'blocked',
    },
    {
      key: 'error',
      eventType: 'TECH_CRASH',
      termCode: 'H4',
      eventAt: msk(today, '07:30'),
      description:
        'Протечка кровли над зоной отгрузки, подача электроэнергии к воротам ограничена. Требуется внеплановый ремонт.',
      action: 'error',
    },
    {
      key: 'draft',
      eventType: 'IT_OUTAGE',
      termCode: 'H2',
      eventAt: msk(tomorrow, '11:00'),
      description:
        'Плановые технические работы в WMS: приёмка и отгрузка могут быть временно задержаны, терминалы сбора данных недоступны.',
      action: 'draft',
    },
  ];

  const baseDeps = buildServiceDeps(config, handle, logger);
  const ids: Record<string, string> = {};

  for (const scenario of scenarios) {
    const deps: ServiceDeps = {
      ...baseDeps,
      db: handle.db,
      logger,
      wms:
        scenario.action === 'error'
          ? buildWmsPort({ ...config, demoWmsFailure: 'error', demoWmsDelayMs: 0 })
          : buildWmsPort({ ...config, demoWmsFailure: null, demoWmsDelayMs: 0 }),
      llm:
        scenario.action === 'blocked'
          ? buildLlmPort({ ...config, llmProvider: 'demo', demoLlmFailure: 'drop_number' })
          : buildLlmPort({ ...config, llmProvider: 'demo', demoLlmFailure: null }),
    };
    const service = new LogPulseService(deps);
    const created = service.createOrUpdateEvent({
      eventType: scenario.eventType,
      eventAt: scenario.eventAt.toISOString(),
      termCode: scenario.termCode,
      exactDeadlineAt: null,
      contactName: DEFAULT_CONTACT.name,
      contactPhone: DEFAULT_CONTACT.phone,
      description: scenario.description,
    });
    ids[scenario.key] = created.event.id;
    if (scenario.action === 'draft') continue;
    const generated = await service.generate({}, created.event.id);
    if (generated.event.status === 'error') continue;
    if (scenario.action === 'on_review') continue;
    if (scenario.action === 'blocked') continue;
    if (scenario.action === 'confirm') {
      service.confirm({ version: generated.event.version }, created.event.id);
    } else if (scenario.action === 'cancel') {
      service.cancel({ version: generated.event.version }, created.event.id);
    }
  }

  const summary = (key: string) => ids[key] ?? '—';
  logger.info('demo_seeded', {
    objectName: OBJECT_NAME,
    confirmed: summary('confirmed'),
    cancelled: summary('cancelled'),
    onReview: summary('on_review'),
    blocked: summary('blocked'),
    error: summary('error'),
    draft: summary('draft'),
  });
  return { ids };
}

export function describeDatabasePath(): string {
  return loadConfig().databasePath;
}

export function createDefaultLogger(): AppLogger {
  return createLogger();
}
