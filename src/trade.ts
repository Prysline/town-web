import type { DatabaseSync } from 'node:sqlite';
import { nonBlank, positiveInteger, write } from './db.ts';
export { openTown } from './db.ts';

export type Purchase = {
  world: string;
  buyer: string;
  request: string;
  product: string;
  quantity: number;
  version: string;
};

type Receipt = { product: string; quantity: number; unitPrice: number; total: number; version: string };
type Rejection = 'invalid-request' | 'request-conflict' | 'unknown-buyer' |
  'unknown-product' | 'out-of-stock' | 'insufficient-funds' | 'stale-content-version';
export type PurchaseResult = { ok: true; receipt: Receipt } | { ok: false; reason: Rejection };

export type Stage = 'after-debit' | 'after-stock' | 'after-holding' | 'before-commit' | 'after-commit';

export function writePurchase<T>(
  db: DatabaseSync, apply: (complete: () => void) => T, observe?: (stage: Stage) => void,
): T {
  let written = false;
  const result = write(db, () => apply(() => {
    observe?.('before-commit');
    written = true;
  }));
  if (written) observe?.('after-commit');
  return result;
}

export function purchase(db: DatabaseSync, input: Purchase, observe?: (stage: Stage) => void): PurchaseResult {
  const { world, buyer, request, product, quantity, version } = input;
  if (![world, buyer, request, product, version].every(nonBlank) || !positiveInteger(quantity)) {
    return { ok: false, reason: 'invalid-request' };
  }

  return writePurchase(db, applyPurchase, observe);

  function applyPurchase(complete: () => void): PurchaseResult {
    const prior = db.prepare(`
      SELECT product, quantity, unit_price, total, version FROM purchases
      WHERE world = ? AND buyer = ? AND request = ?
    `).get(world, buyer, request);
    if (prior) {
      if (prior.product !== product || prior.quantity !== quantity || prior.version !== version) {
        return { ok: false, reason: 'request-conflict' };
      }
      return { ok: true, receipt: { product, quantity, unitPrice: Number(prior.unit_price), total: Number(prior.total), version } };
    }

    const active = db.prepare('SELECT active FROM worlds WHERE id = ?').get(world);
    if (active && active.active !== version) return { ok: false, reason: 'stale-content-version' };
    const account = db.prepare('SELECT balance FROM accounts WHERE world = ? AND buyer = ?').get(world, buyer);
    if (!account) return { ok: false, reason: 'unknown-buyer' };
    const item = db.prepare(`
      SELECT catalog.price, products.stock FROM catalog
      JOIN products USING (world, product)
      WHERE world = ? AND version = ? AND product = ?
    `).get(world, version, product);
    if (!item) return { ok: false, reason: 'unknown-product' };
    if (quantity > Number(item.stock)) return { ok: false, reason: 'out-of-stock' };
    const unitPrice = Number(item.price);
    const total = quantity * unitPrice;
    if (!Number.isSafeInteger(total)) return { ok: false, reason: 'invalid-request' };
    if (total > Number(account.balance)) return { ok: false, reason: 'insufficient-funds' };

    db.prepare('UPDATE accounts SET balance = balance - ? WHERE world = ? AND buyer = ?').run(total, world, buyer);
    observe?.('after-debit');
    db.prepare('UPDATE products SET stock = stock - ? WHERE world = ? AND product = ?').run(quantity, world, product);
    observe?.('after-stock');
    db.prepare(`
      INSERT INTO holdings (world, buyer, product, quantity) VALUES (?, ?, ?, ?)
      ON CONFLICT (world, buyer, product) DO UPDATE SET quantity = quantity + excluded.quantity
    `).run(world, buyer, product, quantity);
    observe?.('after-holding');
    db.prepare(`
      INSERT INTO purchases (world, buyer, request, product, quantity, unit_price, total, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(world, buyer, request, product, quantity, unitPrice, total, version);
    complete();
    return { ok: true, receipt: { product, quantity, unitPrice, total, version } };
  }
}
