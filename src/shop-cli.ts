import { readFileSync } from 'node:fs';
import { openTown } from './db.ts';
import { configureShop, editShopVersion, ensureShop, rotateShop, shopWorld } from './shop-content.ts';

const [path, command, version, source] = process.argv.slice(2);
if (!path || !['status', 'activate', 'rotate', 'clone', 'configure', 'publish'].includes(command)) {
  throw new Error('Usage: node src/shop-cli.ts <database> status|activate|rotate|clone|configure|publish [version] [source]');
}

const db = openTown(path);
try {
  ensureShop(db);
  let result: unknown;
  if (command === 'status') {
    result = {
      active: db.prepare('SELECT active FROM worlds WHERE id=?').get(shopWorld)?.active,
      shelf: db.prepare('SELECT id AS batchId,content_version AS contentVersion FROM shop_batches WHERE world=? ORDER BY id DESC LIMIT 1').get(shopWorld),
    };
  } else if (command === 'rotate') {
    result = rotateShop(db);
  } else if (command === 'configure') {
    configureShop(db, version, JSON.parse(readFileSync(0, 'utf8')));
    result = { ok: true };
  } else {
    const changed = editShopVersion(db, command as 'clone' | 'publish' | 'activate', version, source);
    if (!changed.ok) process.exitCode = 1;
    result = changed;
  }
  console.log(JSON.stringify(result));
} finally {
  db.close();
}
