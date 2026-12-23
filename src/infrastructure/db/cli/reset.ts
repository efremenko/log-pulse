import { loadConfig } from '../../config';
import { createLogger } from '../../logger';
import { openDatabase, resetGlobalDatabase } from '../client';
import { resetDatabaseFile, seedDemoData } from '../maintenance';

async function main(): Promise<void> {
  const config = loadConfig();
  const withSeed = process.argv.includes('--seed');
  resetGlobalDatabase();
  const handle =
    config.databasePath === ':memory:' || config.databasePath.startsWith(':')
      ? openDatabase(':memory:')
      : resetDatabaseFile(config.databasePath);
  try {
    if (withSeed) {
      await seedDemoData(handle, { logger: createLogger(), now: new Date() });
      console.log(`База сброшена и заполнена демо-данными: ${config.databasePath}`);
    } else {
      console.log(`База сброшена к чистой: ${config.databasePath}`);
    }
  } finally {
    handle.close();
  }
}

main().catch((error: unknown) => {
  console.error('Не удалось сбросить базу:', error instanceof Error ? error.message : 'неизвестная ошибка');
  process.exitCode = 1;
});
