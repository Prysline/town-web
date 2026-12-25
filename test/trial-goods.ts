import type { DatabaseSync } from 'node:sqlite';
import { openTown } from '../src/db.ts';
import { editShopVersion, ensureShop, rotateShop } from '../src/shop-content.ts';

// The shop and item tests use the small self-made goods, whose numbers they state.
export function sellTrialGoods(db: DatabaseSync) {
  ensureShop(db);
  if (db.prepare("SELECT active FROM worlds WHERE id='yu-yu'").get()?.active === 't31-v3') return;
  editShopVersion(db, 'activate', 't31-v3');
  rotateShop(db);
}

export function prepareTrialTown(path: string) {
  const db = openTown(path);
  try {
    sellTrialGoods(db);
  } finally {
    db.close();
  }
}
