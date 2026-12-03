import { DatabaseSync } from 'node:sqlite';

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
export function openTown(path: string, readOnly = false): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true, timeout: 5000 });
  try {
    const version = () => db.prepare('PRAGMA user_version').get()?.user_version;
    const app = () => db.prepare('PRAGMA application_id').get()?.application_id;
    if (version() === 1 && app() === applicationId) return db;
    if (readOnly) throw new Error('Unrecognized town database schema');
    write(db, () => {
      if (version() === 1 && app() === applicationId) return;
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
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
