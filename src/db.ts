import { DatabaseSync } from 'node:sqlite';
import { migrateBank, migrateFacilities, migrateHealth, migrateJobs } from './facility-schema.ts';
import { migrateDailyShelf, migrateFood, migrateItemUse, migrateSale, migrateShop } from './shop-schema.ts';

export function write<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

const applicationId = 0x544f574e;
const schemaVersion = 11;

export function openTown(path: string, readOnly = false): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true, timeout: 5000 });
  try {
    const version = () => db.prepare('PRAGMA user_version').get()?.user_version;
    const app = () => db.prepare('PRAGMA application_id').get()?.application_id;
    const recognized = () => app() === applicationId && [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, schemaVersion].includes(Number(version()));
    if (recognized() && (readOnly || version() === schemaVersion)) return db;
    if (readOnly) throw new Error('Unrecognized town database schema');
    write(db, () => {
      if (recognized()) {
        if (version() === 1) addPlayerTables(db);
        if (version() === 2) migrateShop(db);
        if (version() === 3) migrateItemUse(db);
        if (version() === 4) migrateDailyShelf(db);
        if (version() === 5) migrateSale(db);
        if (version() === 6) migrateFacilities(db);
        if (version() === 7) migrateFood(db);
        if (version() === 8) migrateJobs(db);
        if (version() === 9) migrateBank(db);
        if (version() === 10) migrateHealth(db);
        return;
      }
      if (version() !== 0 || app() !== 0 ||
          db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()) {
        throw new Error('Unrecognized town database schema');
      }
      db.exec(`
        CREATE TABLE worlds (
          id TEXT PRIMARY KEY,
          fixed INTEGER NOT NULL CHECK (fixed IN (0, 1)),
          active TEXT NOT NULL,
          FOREIGN KEY (id, active) REFERENCES versions(world, version) DEFERRABLE INITIALLY DEFERRED
        ) STRICT;
        CREATE TABLE versions (
          world TEXT NOT NULL REFERENCES worlds(id),
          version TEXT NOT NULL,
          published INTEGER NOT NULL CHECK (published IN (0, 1)),
          PRIMARY KEY (world, version)
        ) STRICT;
        CREATE TABLE accounts (
          world TEXT NOT NULL REFERENCES worlds(id),
          buyer TEXT NOT NULL,
          balance INTEGER NOT NULL CHECK (balance BETWEEN 0 AND 9007199254740991),
          PRIMARY KEY (world, buyer)
        ) STRICT;
        CREATE TABLE products (
          world TEXT NOT NULL REFERENCES worlds(id),
          product TEXT NOT NULL,
          stock INTEGER NOT NULL CHECK (stock BETWEEN 0 AND 9007199254740991),
          PRIMARY KEY (world, product)
        ) STRICT;
        CREATE TABLE catalog (
          world TEXT NOT NULL,
          version TEXT NOT NULL,
          product TEXT NOT NULL,
          name TEXT NOT NULL CHECK (length(trim(name)) > 0),
          price INTEGER NOT NULL CHECK (price BETWEEN 1 AND 9007199254740991),
          PRIMARY KEY (world, version, product),
          FOREIGN KEY (world, version) REFERENCES versions(world, version)
        ) STRICT;
        CREATE TABLE jobs (
          world TEXT NOT NULL,
          version TEXT NOT NULL,
          job TEXT NOT NULL,
          name TEXT NOT NULL CHECK (length(trim(name)) > 0),
          description TEXT NOT NULL,
          PRIMARY KEY (world, version, job),
          FOREIGN KEY (world, version) REFERENCES versions(world, version)
        ) STRICT;
        CREATE TABLE holdings (
          world TEXT NOT NULL,
          buyer TEXT NOT NULL,
          product TEXT NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
          PRIMARY KEY (world, buyer, product),
          FOREIGN KEY (world, buyer) REFERENCES accounts(world, buyer),
          FOREIGN KEY (world, product) REFERENCES products(world, product)
        ) STRICT;
        CREATE TABLE purchases (
          world TEXT NOT NULL,
          buyer TEXT NOT NULL,
          request TEXT NOT NULL,
          product TEXT NOT NULL,
          quantity INTEGER NOT NULL,
          unit_price INTEGER NOT NULL,
          total INTEGER NOT NULL,
          version TEXT NOT NULL,
          PRIMARY KEY (world, buyer, request),
          FOREIGN KEY (world, buyer) REFERENCES accounts(world, buyer),
          FOREIGN KEY (world, version, product) REFERENCES catalog(world, version, product)
        ) STRICT;
        PRAGMA application_id = ${applicationId};
        PRAGMA user_version = 1;
      `);
      addPlayerTables(db);
      migrateShop(db);
      migrateItemUse(db);
      migrateDailyShelf(db);
      migrateSale(db);
      migrateFacilities(db);
      migrateFood(db);
      migrateJobs(db);
      migrateBank(db);
      migrateHealth(db);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function addPlayerTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE players (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      sex TEXT NOT NULL CHECK (sex IN ('m', 'f')),
      abilities TEXT NOT NULL,
      height_cm INTEGER NOT NULL,
      weight_kg REAL NOT NULL,
      phase TEXT NOT NULL DEFAULT 'new' CHECK (phase IN ('new', 'street', 'work-result')),
      job_id TEXT NOT NULL DEFAULT 'student' CHECK (job_id IN ('student', 'day-labor')),
      cash INTEGER NOT NULL DEFAULT 50000,
      bank INTEGER NOT NULL DEFAULT 0,
      body_energy INTEGER NOT NULL DEFAULT 100,
      mind_energy INTEGER NOT NULL DEFAULT 100,
      body_at INTEGER,
      mind_at INTEGER,
      accessed_at INTEGER,
      worked_at INTEGER,
      assets_snapshot INTEGER,
      experience INTEGER NOT NULL DEFAULT 0,
      attendance INTEGER NOT NULL DEFAULT 0,
      mastered_job TEXT
    ) STRICT;
    CREATE TABLE player_sessions (
      token_hash TEXT PRIMARY KEY,
      player_id INTEGER NOT NULL REFERENCES players(id),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE player_work (
      player_id INTEGER NOT NULL REFERENCES players(id),
      request_id TEXT NOT NULL,
      result TEXT NOT NULL,
      PRIMARY KEY (player_id, request_id)
    ) STRICT;
    PRAGMA user_version = 2;
  `);
}

export function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
