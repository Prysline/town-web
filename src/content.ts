import type { DatabaseSync } from 'node:sqlite';
import { nonBlank, positiveInteger, write } from './db.ts';

export function editContent(db: DatabaseSync, world: string, command: string, data: Record<string, unknown>) {
  const { version, source, product, job, name, price, description } = data;
  if (!nonBlank(version)) return { ok: false, reason: 'invalid-request' };
  return write(db, () => {
    const town = db.prepare('SELECT fixed, active FROM worlds WHERE id = ?').get(world);
    if (!town) return { ok: false, reason: 'forbidden' };
    const getVersion = (id: string) => db.prepare('SELECT published FROM versions WHERE world = ? AND version = ?').get(world, id);
    const existing = getVersion(version);
    if (command === 'clone') {
      if (!nonBlank(source)) return { ok: false, reason: 'invalid-request' };
      if (existing) return { ok: false, reason: 'version-exists' };
      if (getVersion(source)?.published !== 1) return { ok: false, reason: 'unknown-published-version' };
      db.prepare('INSERT INTO versions VALUES (?, ?, 0)').run(world, version);
      db.prepare('INSERT INTO catalog SELECT world, ?, product, name, price FROM catalog WHERE world = ? AND version = ?')
        .run(version, world, source);
      db.prepare('INSERT INTO jobs SELECT world, ?, job, name, description FROM jobs WHERE world = ? AND version = ?')
        .run(version, world, source);
      db.prepare('INSERT INTO shop_offers SELECT world, ?, offer, item, revision, price, quantity FROM shop_offers WHERE world=? AND content_version=?')
        .run(version, world, source);
      db.prepare('INSERT INTO shop_rules SELECT world, ?, daily_items FROM shop_rules WHERE world=? AND content_version=?')
        .run(version, world, source);
      return { ok: true };
    }

    if (!existing) return { ok: false, reason: 'unknown-version' };
    if (command === 'catalog') {
      return {
        ok: true, active: town.active, published: existing.published === 1,
        products: db.prepare('SELECT product, name, price FROM catalog WHERE world = ? AND version = ? ORDER BY product').all(world, version),
        jobs: db.prepare('SELECT job, name, description FROM jobs WHERE world = ? AND version = ? ORDER BY job').all(world, version),
      };
    }
    if (command === 'activate') {
      if (town.fixed) return { ok: false, reason: 'fixed-world' };
      if (!existing.published) return { ok: false, reason: 'unpublished-version' };
      db.prepare('UPDATE worlds SET active = ? WHERE id = ?').run(version, world);
      return { ok: true };
    }
    if (existing.published) return { ok: false, reason: 'published-version' };
    if (command === 'product') {
      if (!nonBlank(product) || !nonBlank(name) || !positiveInteger(price)) return { ok: false, reason: 'invalid-request' };
      db.prepare(`
        INSERT INTO catalog VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (world, version, product) DO UPDATE SET name = excluded.name, price = excluded.price
      `).run(world, version, product, name, price);
    } else if (command === 'job') {
      if (!nonBlank(job) || !nonBlank(name) || typeof description !== 'string') return { ok: false, reason: 'invalid-request' };
      db.prepare(`
        INSERT INTO jobs VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (world, version, job) DO UPDATE SET name = excluded.name, description = excluded.description
      `).run(world, version, job, name, description);
    } else if (command === 'publish') {
      if (world === 'yu-yu' && !db.prepare('SELECT 1 FROM shop_offers WHERE world=? AND content_version=? LIMIT 1').get(world, version)) {
        return { ok: false, reason: 'missing-shop-offers' };
      }
      db.prepare(`
        INSERT INTO products (world, product, stock)
        SELECT world, product, 0 FROM catalog WHERE world = ? AND version = ?
        ON CONFLICT (world, product) DO NOTHING
      `).run(world, version);
      db.prepare('UPDATE versions SET published = 1 WHERE world = ? AND version = ?').run(world, version);
    } else {
      return { ok: false, reason: 'invalid-request' };
    }
    return { ok: true };
  });
}

export function seed(db: DatabaseSync, stock: number, balance: number) {
  return write(db, () => {
    if (db.prepare("SELECT 1 FROM worlds WHERE id <> 'yu-yu' LIMIT 1").get()) return { ok: false, reason: 'already-seeded' };
    for (const [world, fixed] of [['W1', 0], ['W2', 1]] as const) {
      db.prepare("INSERT INTO worlds VALUES (?, ?, 'v1')").run(world, fixed);
      db.prepare("INSERT INTO versions VALUES (?, 'v1', 1), (?, 'v2', 1)").run(world, world);
      db.prepare("INSERT INTO accounts VALUES (?, 'ada', ?), (?, 'bea', ?)").run(world, balance, world, balance);
      db.prepare("INSERT INTO products VALUES (?, 'V-TEA', ?)").run(world, stock);
      db.prepare("INSERT INTO catalog VALUES (?, 'v1', 'V-TEA', '山丘茶', 100), (?, 'v2', 'V-TEA', '山丘茶', 130)").run(world, world);
    }
    return { ok: true };
  });
}

export function snapshot(db: DatabaseSync) {
  db.exec('BEGIN');
  try {
    return {
      ok: true,
      schema: db.prepare('PRAGMA user_version').get()?.user_version,
      worlds: db.prepare('SELECT * FROM worlds ORDER BY id').all(),
      versions: db.prepare('SELECT * FROM versions ORDER BY world, version').all(),
      accounts: db.prepare('SELECT * FROM accounts ORDER BY world, buyer').all(),
      products: db.prepare('SELECT * FROM products ORDER BY world, product').all(),
      catalog: db.prepare('SELECT * FROM catalog ORDER BY world, version, product').all(),
      jobs: db.prepare('SELECT * FROM jobs ORDER BY world, version, job').all(),
      holdings: db.prepare('SELECT * FROM holdings ORDER BY world, buyer, product').all(),
      purchases: db.prepare('SELECT * FROM purchases ORDER BY world, buyer, request').all(),
    };
  } finally {
    db.exec('END');
  }
}
