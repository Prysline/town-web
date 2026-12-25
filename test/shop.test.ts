import './default-pack.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openTown } from '../src/db.ts';
import { createTownServer } from '../src/http.ts';
import { checkout, readShop } from '../src/shop.ts';
import { configureShop, editShopVersion, ensureShop, rotateShop } from '../src/shop-content.ts';
import { prepareTrialTown } from './trial-goods.ts';
import type { ShopContent } from '../src/shop-content.ts';

const time = 1_765_000_000_000;
const day = 86_400_000;
const line = (offerId: string, quantity = 1) => ({ offerId, quantity });

function file(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'town-shop-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return join(dir, 'town.sqlite');
}

function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  ensureShop(db);
  editShopVersion(db, 'activate', 't31-v1');
  rotateShop(db);
  db.exec(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase)
    VALUES ('shop-fixture','unused','m','[]',170,60,'street')
  `);
  const state = (now = time) => readShop(db, 1, now);
  const buy = (requestId: string, lines: ReturnType<typeof line>[], now = time, batchId = state(now).shop.batchId) =>
    checkout(db, 1, { requestId, batchId, lines }, now);
  return { db, state, buy };
}

test('same HTTP player earns pay, checks out in cash, replays, and sees holdings after server restart', async t => {
  const dbPath = file(t);
  let now = time;
  let cookie = '';
  async function launch() {
    prepareTrialTown(dbPath);
    const server = createTownServer({ dbPath, now: () => now, random: () => 0.5 });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const host = server.address();
    assert.ok(host && typeof host !== 'string');
    return {
      close: () => new Promise<void>(done => server.close(() => done())),
      async call(path: string, body?: object, ownCookie = cookie) {
        const response = await fetch(`http://127.0.0.1:${host.port}/api/${path}`, {
          method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
          headers: { 'Content-Type': 'application/json', cookie: ownCookie },
        });
        const assigned = response.headers.get('set-cookie');
        if (assigned) cookie = assigned.split(';')[0];
        return { status: response.status, json: await response.json() };
      },
    };
  }
  let server = await launch();
  try {
    assert.equal((await server.call('shop')).status, 401);
    assert.equal((await server.call('register', { name: '百貨測試', password: 'shop-fixture', sex: 'm' })).status, 201);
    await server.call('enter', {});
    now += 16_000;
    await server.call('job', { no: 1 });
    assert.equal((await server.call('work', { requestId: 'pay' })).json.player.cash, 51_000);
    await server.call('return', {});
    const originalSession = cookie;
    await server.close();
    // Restore the exact pre-T3.1 schema shape in this isolated live-player fixture.
    const old = openTown(dbPath);
    try {
      old.exec(`
        BEGIN;
        DROP TABLE player_treatments; ALTER TABLE players DROP COLUMN condition; ALTER TABLE players DROP COLUMN illness; ALTER TABLE players DROP COLUMN illness_points; DROP TABLE bank_entries; DROP TABLE bank_requests; ALTER TABLE players DROP COLUMN term_deposit; ALTER TABLE players DROP COLUMN loan_daily; ALTER TABLE players DROP COLUMN loan_left; ALTER TABLE players DROP COLUMN settled_day; ALTER TABLE players ADD COLUMN job_id TEXT NOT NULL DEFAULT 'student' CHECK (job_id IN ('student', 'day-labor')); ALTER TABLE players ADD COLUMN mastered_job TEXT; UPDATE players SET job_id='day-labor' WHERE job_no=1; ALTER TABLE players DROP COLUMN job_no; ALTER TABLE players DROP COLUMN mastered_no; DROP TABLE dining_menu; DROP TABLE player_activities; ALTER TABLE players DROP COLUMN last_meal_at; ALTER TABLE players DROP COLUMN next_training_at; ALTER TABLE players DROP COLUMN school_day; DROP TABLE player_sales; DROP TABLE shop_rules; DROP TABLE player_item_uses; DROP TABLE shop_receipts; DROP TABLE player_items; DROP TABLE shop_stock; DROP TABLE shop_batches;
        DROP TABLE shop_offers; DROP TABLE item_definitions; DROP TABLE item_categories; DROP TABLE item_effects;
        DROP TABLE item_settings; DELETE FROM versions WHERE world='yu-yu'; DELETE FROM worlds WHERE id='yu-yu';
        PRAGMA user_version = 2; COMMIT;
      `);
      assert.equal(old.prepare('SELECT count(*) AS n FROM player_work').get()?.n, 1);
      assert.equal(old.prepare('SELECT count(*) AS n FROM player_sessions').get()?.n, 1);
    } finally {
      old.close();
    }
    server = await launch();
    assert.equal((await server.call('player')).json.player.cash, 51_000);
    const { shop } = (await server.call('shop')).json;
    const order = { batchId: shop.batchId, requestId: 'sale', lines: [line('wrist-wrap'), line('shoe-brush', 2)] };
    const bought = (await server.call('shop/checkout', order)).json;
    assert.equal(bought.receipt.outcome, 'partial');
    assert.equal(bought.receipt.total, 350);
    assert.equal(bought.receipt.cashAfter, 50_650);
    assert.deepEqual(bought.receipt.lines.map((x: { missingQuantity: number }) => x.missingQuantity), [0, 1]);
    assert.equal(bought.inventory.capacity.used, 2);
    assert.equal((await server.call('player')).json.player.cash, 50_650);
    await server.close();
    server = await launch();
    assert.deepEqual((await server.call('inventory')).json.inventory, bought.inventory);
    assert.deepEqual((await server.call('shop/checkout', order)).json.receipt, bought.receipt);
    const conflict = await server.call('shop/checkout', { ...order, lines: [line('wrist-wrap', 2)] });
    assert.equal(conflict.json.reason, 'request-conflict');
    await server.call('register', { name: '另一角色', password: 'shop-fixture', sex: 'm' }, '');
    await server.call('enter', {});
    assert.equal((await server.call('inventory')).json.inventory.capacity.used, 0);
    assert.equal((await server.call('shop/checkout', order)).json.receipt.outcome, 'partial');
    assert.equal((await server.call('shop/checkout', { ...order, requestId: 'none', lines: [line('shoe-brush')] })).json.outcome, 'sold-out');
    const race = { ...order, requestId: 'race', lines: [line('wrist-wrap', 2)] };
    const contestants = await Promise.all([
      server.call('shop/checkout', race, originalSession), server.call('shop/checkout', race, cookie),
    ]);
    assert.ok(contestants.every(result => result.status === 200), JSON.stringify(contestants.map(result => result.status)));
    assert.deepEqual(contestants.map(result => result.json.receipt?.total ?? 0).sort((a,b) => a-b), [0, 200]);
    assert.deepEqual(contestants.map(result => result.json.receipt?.lines[0].purchasedQuantity ?? 0).sort((a,b) => a-b), [0, 2]);
  } finally {
    await server.close();
  }
});

test('capacity and cash shortages pause all writes; stock reduction can remove both shortfalls', t => {
  const { db, state, buy } = setup(t);
  const extra = Array.from({ length: 9 }, (_, i) => ({
    id: `fixture-${i}`, revision: 'v1', name: `合成品${i}`, description: '', category: 'daily',
    categoryRevision: 'v1', kind: 'uses' as const, base: 1, effects: [],
  }));
  const original = state().shop.offers.map(item => ({
    offer: item.offerId, item: item.itemId, revision: item.itemRevisionId, price: item.unitPrice, quantity: item.stock,
  }));
  assert.equal(editShopVersion(db, 'clone', 'capacity', 't31-v1').ok, true);
  configureShop(db, 'capacity', {
    items: extra,
    offers: [...original, ...extra.map(item => ({ offer: item.id, item: item.id, revision: 'v1', price: 1, quantity: 1 }))],
  });
  editShopVersion(db, 'publish', 'capacity');
  editShopVersion(db, 'activate', 'capacity');
  rotateShop(db);
  assert.equal(buy('fill', extra.map(item => line(item.id))).status, 200);
  db.exec('UPDATE players SET cash=250');
  let before = state();
  let result = buy('pending', [line('shoe-brush'), line('hand-cream')]);
  assert.deepEqual(result.body.shortfalls, { cash: 300, capacity: 1, durability: [] });
  assert.deepEqual(state(), before);

  db.exec('UPDATE players SET cash=1000');
  before = state();
  result = buy('pending', [line('shoe-brush'), line('hand-cream')]);
  assert.deepEqual(result.body.shortfalls, { cash: 0, capacity: 1, durability: [] });
  assert.deepEqual(state(), before);

  db.exec('UPDATE players SET cash=249');
  assert.deepEqual(buy('pending', [line('shoe-brush')]).body.shortfalls, { cash: 1, capacity: 0, durability: [] });
  db.exec("UPDATE players SET cash=350; UPDATE shop_stock SET quantity=0 WHERE offer='hand-cream'");
  const filled = buy('pending', [line('shoe-brush'), line('hand-cream')]);
  assert.equal(filled.body.receipt.outcome, 'partial');
  assert.equal(state().inventory.capacity.used, 10);

  db.exec("UPDATE shop_stock SET quantity=2 WHERE offer='shoe-brush' AND batch=(SELECT max(id) FROM shop_batches)");
  db.prepare("UPDATE player_items SET last_used_at=? WHERE item='shoe-brush'").run(time - 123);
  assert.equal(buy('refill', [line('shoe-brush')]).body.reason, 'checkout-paused'); // only cash is short
  db.exec('UPDATE players SET cash=1000');
  assert.equal(buy('refill', [line('shoe-brush')]).status, 200);
  assert.equal(db.prepare("SELECT last_used_at FROM player_items WHERE item='shoe-brush'").get()?.last_used_at, time - 123);
  assert.equal(state().inventory.capacity.used, 10);
  assert.equal(buy('new', [line('wrist-wrap')]).body.shortfalls?.capacity, 1);
  editShopVersion(db, 'clone', 'capacity-v2', 'capacity');
  configureShop(db, 'capacity-v2', {
    items: [{ id: 'shoe-brush', revision: 'v2', name: '鞋刷', description: '', category: 'daily',
      categoryRevision: 'v1', kind: 'uses', base: 6, effects: [] }],
    offers: original.map(item => item.item === 'shoe-brush' ? { ...item, revision: 'v2' } : item),
  });
  editShopVersion(db, 'publish', 'capacity-v2');
  editShopVersion(db, 'activate', 'capacity-v2');
  rotateShop(db);
  assert.equal(buy('new-revision', [line('shoe-brush')]).body.shortfalls?.capacity, 1);
});

test('MAX and checkout agree about refilling at a full capacity', t => {
  const { db, state, buy } = setup(t);
  db.exec("UPDATE item_settings SET max_kinds=1, refill_at_limit=0 WHERE revision='initial'");
  assert.equal(buy('initial', [line('wrist-wrap')]).status, 200);
  const full = state();
  assert.equal(full.shop.capacity.used, 1);
  assert.equal(full.shop.offers.find(offer => offer.offerId === 'wrist-wrap')?.maxQuantity, 0);

  const rejected = buy('refill', [line('wrist-wrap')]);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.reason, 'checkout-paused');
  assert.deepEqual(rejected.body.shortfalls, { cash: 0, capacity: 1, durability: [] });
  assert.deepEqual(state(), full);
  assert.equal(db.prepare('SELECT count(*) AS n FROM shop_receipts').get()?.n, 1);

  db.exec("UPDATE item_settings SET refill_at_limit=1 WHERE revision='initial'");
  assert.equal(state().shop.offers.find(offer => offer.offerId === 'wrist-wrap')?.maxQuantity, 2);
  assert.equal(buy('refill', [line('wrist-wrap')]).status, 200);
  assert.equal(state().inventory.items[0].remainingUses, 6);
});

test('activation and rollback preserve current stock; only rotation changes version, with old receipts replayable', t => {
  const { db, state, buy } = setup(t);
  const firstBatch = state().shop.batchId;
  const first = buy('old-sale', [line('wrist-wrap')]).body.receipt;
  const shelf = state();
  assert.equal(editShopVersion(db, 'clone', 'future', 't31-v2').ok, true);
  assert.equal(editShopVersion(db, 'activate', 'future').ok, false);
  assert.equal(editShopVersion(db, 'activate', 't31-v2').ok, true);
  assert.deepEqual(state(), shelf);
  rotateShop(db);
  assert.equal(buy('stale', [line('wrist-wrap')], time, firstBatch).body.reason, 'stale-shelf');
  assert.deepEqual(buy('old-sale', [line('wrist-wrap')], time, firstBatch).body.receipt, first);
  assert.equal(buy('new-sale', [line('wrist-wrap')]).body.receipt.lines[0].itemRevisionId, 'v2');
  assert.equal(buy('same-version', [line('shoe-brush')]).body.receipt.lines[0].itemRevisionId, 'v1');
  const newShelf = state();
  assert.equal(editShopVersion(db, 'activate', 't31-v1').ok, true);
  assert.deepEqual(state(), newShelf);
  rotateShop(db);
  assert.equal(buy('back', [line('wrist-wrap', 2)]).body.receipt.total, 200);
  assert.deepEqual(state().inventory.items.filter(x => x.itemId === 'wrist-wrap')
    .map(x => [x.itemRevisionId, x.remainingUses]), [['v1', 9], ['v2', 4]]);
  assert.deepEqual(buy('over', [line('wrist-wrap')]).body.shortfalls?.durability, ['wrist-wrap']);
});

test('day durability carries exact milliseconds; expiry excludes capacity and next acquisition restarts duration', t => {
  const { db, state, buy } = setup(t);
  assert.equal(buy('initial', [line('hand-cream', 2)]).status, 200);
  assert.equal(buy('too-much', [line('hand-cream', 2)], time + day / 2).body.shortfalls?.durability[0], 'hand-cream');
  assert.equal(state(time + day / 2).inventory.items[0].remainingMs, day * 3.5);
  assert.equal(buy('at-limit', [line('hand-cream')]).status, 200);
  assert.equal(state().inventory.items[0].expiresAt, time + 6 * day);
  assert.equal(state(time + 6 * day).inventory.capacity.used, 0);
  db.exec("UPDATE player_items SET last_used_at=42");
  assert.equal(buy('expired', [line('hand-cream')], time + 6 * day).status, 200);
  assert.equal(state(time + 6 * day).inventory.items[0].expiresAt, time + 8 * day);
  assert.deepEqual({ ...db.prepare('SELECT last_used_at,acquired_at,source_request FROM player_items').get() },
    { last_used_at: null, acquired_at: time + 6 * day, source_request: 'expired' });
});

test('failed checkout rolls back every line and receipt, then same key succeeds', t => {
  const { db, state } = setup(t);
  const before = state();
  const order = { batchId: before.shop.batchId, requestId: 'fault', lines: [line('wrist-wrap'), line('repair-kit')] };
  for (const fault of ['after-debit', 'after-stock', 'after-holding', 'before-commit']) {
    assert.throws(() => checkout(db, 1, order, time, stage => {
      if (stage === fault) throw Error('forced failure');
    }), /forced failure/);
    assert.deepEqual(state(), before);
    assert.equal(db.prepare('SELECT count(*) AS n FROM shop_receipts').get()?.n, 0);
  }
  assert.equal(checkout(db, 1, order, time).body.receipt.total, 350);
});

test('content data validates effect actions and values, preserving earlier definition revisions', t => {
  const { db, state, buy } = setup(t);
  editShopVersion(db, 'clone', 'effect-v1', 't31-v1');
  const definition: ShopContent = {
    categories: [{ id: 'new-category', revision: 'v1', name: '自創類別', policy: 'normal' }],
    effects: [{ id: 'energy', revision: 'v1', trigger: 'use', parameters: { amount: { min: 1, max: 2 } },
      actions: [{ action: 'restore-body-energy', parameter: 'amount' }] }],
    items: [{ id: 'new-item', revision: 'v1', name: '自創物品', description: '', category: 'new-category',
      categoryRevision: 'v1', kind: 'uses', base: 1, effects: [{ id: 'energy', revision: 'v1', values: { amount: 1 } }] }],
    offers: [{ offer: 'new-item', item: 'new-item', revision: 'v1', price: 1, quantity: 1 }],
  };
  configureShop(db, 'effect-v1', definition);
  assert.equal(state().shop.offers.some(item => item.itemId === 'new-item'), false);
  editShopVersion(db, 'publish', 'effect-v1');
  editShopVersion(db, 'activate', 'effect-v1');
  rotateShop(db);
  assert.equal(buy('effect', [line('new-item')]).status, 200);
  editShopVersion(db, 'clone', 'effect-v2', 'effect-v1');
  const altered = structuredClone(definition);
  altered.effects![0].parameters.amount.max = 3;
  assert.throws(() => configureShop(db, 'effect-v2', altered), /Invalid shop content/);
  altered.effects![0].revision = 'v2';
  altered.items![0].revision = 'v2';
  altered.items![0].effects[0].revision = 'v2';
  altered.items![0].effects[0].values.amount = 4;
  altered.offers[0].revision = 'v2';
  assert.throws(() => configureShop(db, 'effect-v2', altered), /Invalid shop content/);
  altered.items![0].effects[0].values.amount = 3;
  configureShop(db, 'effect-v2', altered);
  editShopVersion(db, 'publish', 'effect-v2');
  editShopVersion(db, 'activate', 'effect-v2');
  rotateShop(db);
  assert.equal(buy('new-effect', [line('new-item')]).status, 200);
  assert.deepEqual(state().inventory.items.map(item => item.itemRevisionId), ['v1', 'v2']);
  const old = db.prepare("SELECT effects FROM item_definitions WHERE id='new-item' AND revision='v1'").get();
  assert.deepEqual(JSON.parse(String(old?.effects)), definition.items![0].effects);
});
