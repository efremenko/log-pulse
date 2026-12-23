import { loadConfig } from '../../config';
import { createLogger } from '../../logger';
import { openDatabase, resetGlobalDatabase } from '../client';
import { resetDatabaseFile, seedDemoData } from '../maintenance';

async function main(): Promise<void> {
  const config = loadConfig();
  resetGlobalDatabase();
  const handle = config.databasePath === ':memory:' ? openDatabase(':memory:') : resetDatabaseFile(config.databasePath);
  try {
    await seedDemoData(handle, { logger: createLogger(), now: new Date() });
    console.log(`Демо-данные созданы: ${config.databasePath}`);
  } finally {
    handle.close();
  }
}

main().catch((error: unknown) => {
  console.error('Не удалось создать демо-данные:', error instanceof Error ? error.message : 'неизвестная ошибка');
  process.exitCode = 1;
});
