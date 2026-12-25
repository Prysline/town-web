import './default-pack.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openTown } from '../src/db.ts';
import { sellItem } from '../src/item-sale.ts';
import { useItem } from '../src/item-use.ts';
import { PlayerError } from '../src/player.ts';
import { checkout, readShop } from '../src/shop.ts';
import { sellTrialGoods } from './trial-goods.ts';

const time = 1_765_000_000_000;
const day = 86_400_000;

function setup(t: TestContext, path = ':memory:') {
  const db = openTown(path);
  t.after(() => { if (db.isOpen) db.close(); });
  sellTrialGoods(db);
  db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,body_energy,mind_energy)
    VALUES ('sale','unused','m',?,170,60,'street',50,50)
  `).run(JSON.stringify(Array(17).fill(15)));
  let n = 0;
  const offers = () => readShop(db, 1, time).shop.offers;
  const offer = (kind: string) => offers().find(x => x.durabilityKind === kind && x.stock > 1)!;
  const buy = (offerId: string, quantity = 1, now = time) => assert.equal(checkout(db, 1,
    { requestId: `buy-${++n}`, batchId: readShop(db, 1, now).shop.batchId, lines: [{ offerId, quantity }] }, now).status, 200);
  const order = (item: { itemId: string; itemRevisionId: string }, requestId = `act-${++n}`) =>
    ({ requestId, itemId: item.itemId, itemRevisionId: item.itemRevisionId });
  const cash = () => Number(db.prepare('SELECT cash FROM players WHERE id=1').get()?.cash);
  const held = () => db.prepare('SELECT * FROM player_items').all();
  const refused = (reason: string, action: () => unknown) => {
    const before = [cash(), held()];
    assert.throws(action, (error: unknown) => error instanceof PlayerError && error.message === reason);
    assert.deepEqual([cash(), held()], before);
  };
  return { db, offer, buy, order, cash, held, refused };
}

test('a sale pays the unit value for what is left, removes the item and replays once', t => {
  const { db, offer, buy, order, cash, held, refused } = setup(t);
  const item = offer('uses');
  buy(item.offerId, 2);
  useItem(db, 1, order(item), time);
  const before = cash();
  const request = order(item, 'sale');
  const sale = sellItem(db, 1, request, time);
  const left = item.baseDurability * 2 - 1;
  assert.deepEqual([sale.remainingUses, sale.amount], [left, Math.floor(item.unitPrice / item.baseDurability) * left]);
  assert.deepEqual([cash(), sale.cashAfter, held().length], [before + sale.amount, before + sale.amount, 0]);
  assert.deepEqual(sellItem(db, 1, request, time + 1), sale);
  assert.equal(cash(), before + sale.amount);
  refused('request-conflict', () => sellItem(db, 1, { ...request, itemId: 'other' }, time));
  refused('item-not-held', () => sellItem(db, 1, order(item), time));
  refused('invalid-request', () => sellItem(db, 1, { ...request, requestId: '' }, time));
});

test('dated goods sell by the exact time left and not after they expire', t => {
  const { db, offer, buy, order, refused } = setup(t);
  const item = offer('days');
  buy(item.offerId);
  const end = time + item.baseDurability * day;
  refused('item-expired', () => sellItem(db, 1, order(item), end));
  const unit = Math.floor(item.unitPrice / item.baseDurability);
  assert.equal(sellItem(db, 1, order(item), time + day / 2).amount, Math.floor(unit * (item.baseDurability - 0.5)));
});

test('a refill at another price averages the unit value, and selling needs the street', t => {
  const { db, offer, buy, order, refused } = setup(t);
  const item = offer('uses');
  buy(item.offerId);
  db.prepare('UPDATE shop_stock SET price=price*2 WHERE offer=?').run(item.offerId);
  buy(item.offerId);
  const total = Math.floor((Math.floor(item.unitPrice / item.baseDurability) * item.baseDurability + item.unitPrice * 2) / (item.baseDurability * 2));
  assert.equal(db.prepare('SELECT unit_value FROM player_items').get()?.unit_value, total);
  db.exec("UPDATE players SET phase='new'");
  refused('invalid-phase', () => sellItem(db, 1, order(item), time));
});

test('a v5 town gains sales, and older goods take their value from the latest receipt', t => {
  const folder = mkdtempSync(join(tmpdir(), 'town-sale-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'town.sqlite');
  const { db, offer, buy, order, held } = setup(t, path);
  const item = offer('uses');
  buy(item.offerId);
  const before = held();
  db.exec(`DROP TABLE player_treatments; ALTER TABLE players DROP COLUMN condition; ALTER TABLE players DROP COLUMN illness; ALTER TABLE players DROP COLUMN illness_points; DROP TABLE bank_entries; DROP TABLE bank_requests; ALTER TABLE players DROP COLUMN term_deposit; ALTER TABLE players DROP COLUMN loan_daily; ALTER TABLE players DROP COLUMN loan_left; ALTER TABLE players DROP COLUMN settled_day; ALTER TABLE players ADD COLUMN job_id TEXT NOT NULL DEFAULT 'student' CHECK (job_id IN ('student', 'day-labor')); ALTER TABLE players ADD COLUMN mastered_job TEXT; UPDATE players SET job_id='day-labor' WHERE job_no=1; ALTER TABLE players DROP COLUMN job_no; ALTER TABLE players DROP COLUMN mastered_no; ALTER TABLE item_definitions DROP COLUMN calories; ALTER TABLE item_definitions DROP COLUMN is_meal; DROP TABLE dining_menu; DROP TABLE player_activities; ALTER TABLE players DROP COLUMN last_meal_at; ALTER TABLE players DROP COLUMN next_training_at; ALTER TABLE players DROP COLUMN school_day; DROP TABLE player_sales; ALTER TABLE player_items DROP COLUMN unit_value; PRAGMA user_version = 5`);
  db.close();
  const upgraded = openTown(path);
  try {
    assert.equal(upgraded.prepare('PRAGMA user_version').get()?.user_version, 11);
    assert.deepEqual(upgraded.prepare('SELECT * FROM player_items').all(), before);
    assert.equal(sellItem(upgraded, 1, order(item), time).amount, Math.floor(item.unitPrice / item.baseDurability) * item.baseDurability);
  } finally {
    upgraded.close();
  }
});
