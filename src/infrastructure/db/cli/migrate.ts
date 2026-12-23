import { loadConfig } from '../../config';
import { openDatabase } from '../client';

const config = loadConfig();
const handle = openDatabase(config.databasePath);
handle.close();
console.log(`Миграции применены: ${config.databasePath}`);
