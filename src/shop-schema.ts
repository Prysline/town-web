import type { DatabaseSync } from 'node:sqlite';

export function migrateShop(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE item_settings (
      revision TEXT PRIMARY KEY,
      max_kinds INTEGER NOT NULL CHECK (max_kinds > 0),
      multiplier INTEGER NOT NULL CHECK (multiplier > 0),
      refill_at_limit INTEGER NOT NULL CHECK (refill_at_limit IN (0,1))
    ) STRICT;
    CREATE TABLE item_categories (
      id TEXT NOT NULL, revision TEXT NOT NULL,
      name TEXT NOT NULL, policy TEXT NOT NULL CHECK (policy = 'normal'),
      PRIMARY KEY (id, revision)
    ) STRICT;
    CREATE TABLE item_effects (
      id TEXT NOT NULL, revision TEXT NOT NULL, definition TEXT NOT NULL,
      PRIMARY KEY (id, revision)
    ) STRICT;
    CREATE TABLE item_definitions (
      id TEXT NOT NULL, revision TEXT NOT NULL,
      name TEXT NOT NULL, description TEXT NOT NULL,
      category TEXT NOT NULL, category_revision TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('uses','days')),
      base INTEGER NOT NULL CHECK (base > 0),
      effects TEXT NOT NULL,
      PRIMARY KEY (id, revision),
      FOREIGN KEY (category, category_revision) REFERENCES item_categories(id, revision)
    ) STRICT;
    CREATE TABLE shop_offers (
      world TEXT NOT NULL, content_version TEXT NOT NULL, offer TEXT NOT NULL,
      item TEXT NOT NULL, revision TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price > 0), quantity INTEGER NOT NULL CHECK (quantity >= 0),
      PRIMARY KEY (world, content_version, offer),
      UNIQUE (world, content_version, item, revision),
      FOREIGN KEY (world, content_version) REFERENCES versions(world, version),
      FOREIGN KEY (item, revision) REFERENCES item_definitions(id, revision)
    ) STRICT;
    CREATE TABLE shop_batches (
      id INTEGER PRIMARY KEY, world TEXT NOT NULL, content_version TEXT NOT NULL,
      FOREIGN KEY (world, content_version) REFERENCES versions(world, version)
    ) STRICT;
    CREATE TABLE shop_stock (
      batch INTEGER NOT NULL REFERENCES shop_batches(id), offer TEXT NOT NULL,
      item TEXT NOT NULL, revision TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price > 0), quantity INTEGER NOT NULL CHECK (quantity >= 0),
      PRIMARY KEY (batch, offer),
      FOREIGN KEY (item, revision) REFERENCES item_definitions(id, revision)
    ) STRICT;
    CREATE TABLE player_items (
      player INTEGER NOT NULL REFERENCES players(id),
      item TEXT NOT NULL, revision TEXT NOT NULL,
      uses INTEGER, expires_at INTEGER, last_used_at INTEGER,
      acquired_at INTEGER NOT NULL, acquired_content TEXT NOT NULL, source_request TEXT NOT NULL,
      CHECK ((uses IS NULL) <> (expires_at IS NULL)),
      PRIMARY KEY (player, item, revision),
      FOREIGN KEY (item, revision) REFERENCES item_definitions(id, revision)
    ) STRICT;
    CREATE TABLE shop_receipts (
      player INTEGER NOT NULL REFERENCES players(id), request TEXT NOT NULL,
      batch INTEGER NOT NULL REFERENCES shop_batches(id),
      settings TEXT NOT NULL REFERENCES item_settings(revision),
      signature TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (player, request)
    ) STRICT;
    INSERT INTO item_settings VALUES ('initial', 10, 3, 1);
    PRAGMA user_version = 3;
  `);
}

export function migrateItemUse(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE item_definitions ADD COLUMN use_interval_minutes INTEGER NOT NULL DEFAULT 0 CHECK (use_interval_minutes >= 0);
    ALTER TABLE item_definitions ADD COLUMN body_cost INTEGER NOT NULL DEFAULT 0 CHECK (body_cost >= 0);
    ALTER TABLE item_definitions ADD COLUMN mind_cost INTEGER NOT NULL DEFAULT 0 CHECK (mind_cost >= 0);
    CREATE TABLE player_item_uses (
      player INTEGER NOT NULL REFERENCES players(id), request TEXT NOT NULL,
      item TEXT NOT NULL, revision TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (player, request),
      FOREIGN KEY (item, revision) REFERENCES item_definitions(id, revision)
    ) STRICT;
    PRAGMA user_version = 4;
  `);
}

export function migrateDailyShelf(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE shop_batches ADD COLUMN day TEXT;
    CREATE TABLE shop_rules (
      world TEXT NOT NULL, content_version TEXT NOT NULL,
      daily_items INTEGER NOT NULL CHECK (daily_items > 0),
      PRIMARY KEY (world, content_version),
      FOREIGN KEY (world, content_version) REFERENCES versions(world, version)
    ) STRICT;
    PRAGMA user_version = 5;
  `);
}

export function migrateFood(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE item_definitions ADD COLUMN calories INTEGER NOT NULL DEFAULT 0 CHECK (calories >= 0);
    ALTER TABLE item_definitions ADD COLUMN is_meal INTEGER NOT NULL DEFAULT 0 CHECK (is_meal IN (0,1));
    PRAGMA user_version = 8;
  `);
}

export function migrateSale(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE player_items ADD COLUMN unit_value INTEGER NOT NULL DEFAULT 0 CHECK (unit_value >= 0);
    -- Goods bought before sales existed take the price per use or day of their latest receipt.
    UPDATE player_items SET unit_value = coalesce((
      SELECT json_extract(line.value,'$.unitPrice') / json_extract(line.value,'$.baseDurability')
      FROM shop_receipts r, json_each(r.result,'$.lines') line
      WHERE r.player=player_items.player AND json_extract(line.value,'$.itemId')=player_items.item
        AND json_extract(line.value,'$.itemRevisionId')=player_items.revision
        AND json_extract(line.value,'$.purchasedQuantity')>0
      ORDER BY r.rowid DESC LIMIT 1), 0);
    CREATE TABLE player_sales (
      player INTEGER NOT NULL REFERENCES players(id), request TEXT NOT NULL,
      item TEXT NOT NULL, revision TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (player, request),
      FOREIGN KEY (item, revision) REFERENCES item_definitions(id, revision)
    ) STRICT;
    PRAGMA user_version = 6;
  `);
}
