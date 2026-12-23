import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema';

export type AppDb = BetterSQLite3Database<typeof schema>;
export type RawDb = Database.Database;

export interface DbHandle {
  db: AppDb;
  raw: RawDb;
  close(): void;
}

const MIGRATIONS_FOLDER = path.join(process.cwd(), 'drizzle');

export function openDatabase(databasePath: string, options: { migrate?: boolean } = {}): DbHandle {
  const shouldMigrate = options.migrate ?? true;
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const raw = new Database(databasePath);
  raw.pragma('foreign_keys = ON');
  raw.pragma('busy_timeout = 5000');
  if (databasePath !== ':memory:') {
    raw.pragma('journal_mode = WAL');
  }
  const db = drizzle(raw, { schema });
  if (shouldMigrate) {
    migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  }
  return {
    db,
    raw,
    close: () => raw.close(),
  };
}

declare global {
  var __logpulseDb: DbHandle | undefined;
}

export function getDatabaseHandle(databasePath: string): DbHandle {
  if (process.env.NODE_ENV === 'production') {
    if (!globalThis.__logpulseDb) {
      globalThis.__logpulseDb = openDatabase(databasePath);
    }
    return globalThis.__logpulseDb;
  }
  if (!globalThis.__logpulseDb) {
    globalThis.__logpulseDb = openDatabase(databasePath);
  }
  return globalThis.__logpulseDb;
}

/** Для тестов: закрыть и забыть singleton. */
export function resetGlobalDatabase(): void {
  if (globalThis.__logpulseDb) {
    try {
      globalThis.__logpulseDb.close();
    } catch {
      // уже закрыта
    }
    globalThis.__logpulseDb = undefined;
  }
}
