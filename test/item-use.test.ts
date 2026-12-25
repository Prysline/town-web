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
import { useItem } from '../src/item-use.ts';
import { PlayerError, playerAction, playerView } from '../src/player.ts';
import { checkout, readShop } from '../src/shop.ts';
import { configureShop, editShopVersion, ensureShop, rotateShop } from '../src/shop-content.ts';
import { prepareTrialTown, sellTrialGoods } from './trial-goods.ts';

const time = 1_765_000_000_000;
const minute = 60_000;

function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  sellTrialGoods(db);
  db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,body_energy,mind_energy,body_at,mind_at,accessed_at)
    VALUES ('use-fixture','unused','m',?,170,60,'street',12,12,?,?,?)
  `).run(JSON.stringify(Array(17).fill(15)), time - minute, time - minute, time - minute);
  const row = () => ({ ...db.prepare('SELECT * FROM players WHERE id=1').get() }) as Record<string, number | string>;
  const items = () => db.prepare('SELECT * FROM player_items ORDER BY item,revision').all().map(x => ({ ...x }));
  let n = 0;
  const buy = (offerId: string, quantity = 1, now = time) => {
    const reply = checkout(db, 1, { requestId: `buy-${++n}`, batchId: readShop(db, 1, now).shop.batchId, lines: [{ offerId, quantity }] }, now);
    assert.equal(reply.status, 200);
  };
  const use = (itemId: string, now = time, requestId = `use-${++n}`, itemRevisionId = 'use-v1') =>
    useItem(db, 1, { requestId, itemId, itemRevisionId }, now);
  const refused = (reason: string, action: () => unknown, retryAt?: number) => {
    const before = [row(), items()];
    assert.throws(action, (error: unknown) => {
      assert.ok(error instanceof PlayerError);
      assert.deepEqual([error.message, error.retryAt], [reason, retryAt]);
      return true;
    });
    assert.deepEqual([row(), items()], before);
  };
  return { db, row, items, buy, use, refused };
}

test('using an item changes abilities, spends saved energy and one use, and replays the same request once', t => {
  const { db, row, items, buy, use, refused } = setup(t);
  buy('dumbbell');
  buy('japanese-workbook');
  const result = use('dumbbell', time, 'same');
  assert.deepEqual(result.changes, [
    { id: 'speed', name: '速度', before: 15, after: 14 },
    { id: 'power', name: '力量', before: 15, after: 17 },
    { id: 'arms', name: '腕力', before: 15, after: 18 },
  ]);
  assert.deepEqual([result.bodyEnergy, result.mindEnergy, result.remainingUses, result.nextUseAt], [2, 12, 7, time + 30 * minute]);
  assert.deepEqual([row().body_energy, row().body_at, row().accessed_at, row().weight_kg], [2, time - minute, time - minute, 60]);
  const after = [row(), items()];
  assert.deepEqual(use('dumbbell', time + minute, 'same'), result);
  assert.deepEqual([row(), items()], after);
  refused('request-conflict', () => use('japanese-workbook', time, 'same'));
  // Using one item does not start an interval for another.
  assert.equal(use('japanese-workbook').mindEnergy, 7);
  assert.equal(playerView(db, 1, time).abilities[0].value, 18);
});

test('refusals keep the source order and leave every record unchanged', t => {
  const { db, buy, use, refused } = setup(t);
  refused('item-not-held', () => use('dumbbell'));
  refused('invalid-request', () => useItem(db, 1, { requestId: 'x', itemId: 'dumbbell' }, time));
  buy('dumbbell');
  use('dumbbell');
  refused('item-cooldown', () => use('dumbbell', time + 30 * minute - 1000), time + 30 * minute);
  refused('body-energy-low', () => use('dumbbell', time + 30 * minute));
  buy('rhythm-game');
  db.exec('UPDATE players SET body_energy=5, mind_energy=4');
  refused('mind-energy-low', () => use('rhythm-game'));
  db.prepare('UPDATE players SET accessed_at=?').run(time - 15_000);
  refused('action-cooldown', () => use('rhythm-game'), time + 1000);
  db.exec("UPDATE players SET phase='work-result'");
  refused('invalid-phase', () => use('rhythm-game'));
});

test('last use removes the holding; day items keep their term and stop at expiry', t => {
  const { items, buy, use, refused } = setup(t);
  buy('japanese-workbook');
  use('japanese-workbook');
  use('japanese-workbook', time + 30 * minute);
  assert.equal(items().length, 1);
  const last = (() => { try { return use('japanese-workbook', time + 60 * minute); } catch (error) { return error as Error; } })();
  assert.equal((last as Error).message, 'mind-energy-low');
  buy('hand-cream');
  const cream = use('hand-cream');
  assert.equal(cream.remainingUses, null);
  assert.equal(items().find(x => x.item === 'hand-cream')?.expires_at, time + 2 * 86_400_000);
  refused('item-expired', () => use('hand-cream', time + 2 * 86_400_000));
});

test('used-up item disappears and a new purchase starts without an interval', t => {
  const { db, items, buy, use } = setup(t);
  db.exec('UPDATE players SET mind_energy=20');
  buy('japanese-workbook');
  for (let i = 0; i < 3; i++) use('japanese-workbook', time + i * 30 * minute);
  assert.deepEqual(items(), []);
  buy('japanese-workbook', 1, time + 60 * minute);
  assert.equal(readShop(db, 1, time + 60 * minute).inventory.items[0].nextUseAt, null);
});

test('older revisions without effects cannot be used, and revisions share one interval', t => {
  const { db, buy, use, refused } = setup(t);
  editShopVersion(db, 'activate', 't31-v1');
  rotateShop(db);
  buy('wrist-wrap');
  refused('item-no-effect', () => use('wrist-wrap', time, 'old', 'v1'));
  editShopVersion(db, 'clone', 'next', 't31-v3');
  configureShop(db, 'next', {
    items: [{ id: 'wrist-wrap', revision: 'use-v2', name: '護腕', description: '', category: 'daily', categoryRevision: 'v1',
      kind: 'uses', base: 3, useIntervalMinutes: 5, effects: [{ id: 'ability-arms', revision: 'use-v1', values: { amount: 2 } }] }],
    offers: [{ offer: 'a', item: 'wrist-wrap', revision: 'use-v1', price: 1, quantity: 1 },
      { offer: 'b', item: 'wrist-wrap', revision: 'use-v2', price: 1, quantity: 1 }],
  });
  editShopVersion(db, 'publish', 'next');
  editShopVersion(db, 'activate', 'next');
  rotateShop(db);
  buy('a');
  buy('b');
  use('wrist-wrap');
  refused('item-cooldown', () => use('wrist-wrap', time + minute, 'new', 'use-v2'), time + 5 * minute);
  assert.equal(use('wrist-wrap', time + 5 * minute, 'new', 'use-v2').changes[0].after, 18);
  assert.deepEqual(readShop(db, 1, time).inventory.items.map(x => [x.itemRevisionId, x.usable]),
    [['use-v1', true], ['use-v2', true], ['v1', false]]);
});

test('content rejects unknown abilities, out-of-range effects and negative costs', t => {
  const { db } = setup(t);
  editShopVersion(db, 'clone', 'bad', 't31-v3');
  const offers = [{ offer: 'x', item: 'x', revision: 'v1', price: 1, quantity: 1 }];
  const item = { id: 'x', revision: 'v1', name: 'x', description: '', category: 'daily', categoryRevision: 'v1', kind: 'uses' as const, base: 1 };
  const reference = (amount: number) => [{ id: 'ability-arms', revision: 'use-v1', values: { amount } }];
  assert.throws(() => configureShop(db, 'bad', { offers, items: [{ ...item, effects: reference(101) }] }), /Invalid shop content/);
  assert.throws(() => configureShop(db, 'bad', { offers, items: [{ ...item, bodyCost: -1, effects: reference(1) }] }), /Invalid shop content/);
  for (const action of [{ action: 'change-ability' as const, ability: 'luck', parameter: 'n' }, { action: 'restore-body-energy' as const, parameter: 'n' }]) {
    assert.throws(() => configureShop(db, 'bad', { offers, effects: [{ id: 'e', revision: 'v1', trigger: 'use',
      parameters: { n: { min: -1, max: 1 } }, actions: [action] }] }), /Invalid shop content/);
  }
});

test('refresh recovers a player stranded by an early return, keeping partial recovery time', t => {
  const { db, row } = setup(t);
  const act = (action: 'refresh' | 'return', now: number) => playerAction(db, 1, action, {}, now, () => 0).player;
  db.prepare("UPDATE players SET phase='work-result',body_energy=4,mind_energy=5,body_at=?,mind_at=?").run(time, time);
  assert.equal(act('return', time + 16_000).bodyEnergy, 4);
  assert.throws(() => act('refresh', time + 31_000), /action-cooldown/);
  // 16 s + 16 s is one full recovery step even though each interval alone is shorter than 30 s.
  assert.equal(act('refresh', time + 32_000).bodyEnergy, 5);
  assert.equal(row().body_at, time + 30_000);
  db.exec('UPDATE players SET cash=777');
  const rested = act('refresh', time + 86_400_000);
  assert.deepEqual([rested.bodyEnergy, rested.mindEnergy], [rested.bodyMax, rested.mindMax]);
  assert.equal(row().assets_snapshot, 777);
  assert.throws(() => act('return', time + 2 * 86_400_000), /invalid-phase/);
});

test('v3 database gains usable goods without changing its holdings, active version or shelf', t => {
  const folder = mkdtempSync(join(tmpdir(), 'town-use-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'town.sqlite');
  const old = openTown(path);
  ensureShop(old);
  editShopVersion(old, 'activate', 't31-v1');
  old.exec(`
    BEGIN; PRAGMA defer_foreign_keys = ON;
    DROP TABLE player_treatments; ALTER TABLE players DROP COLUMN condition; ALTER TABLE players DROP COLUMN illness; ALTER TABLE players DROP COLUMN illness_points; DROP TABLE bank_entries; DROP TABLE bank_requests; ALTER TABLE players DROP COLUMN term_deposit; ALTER TABLE players DROP COLUMN loan_daily; ALTER TABLE players DROP COLUMN loan_left; ALTER TABLE players DROP COLUMN settled_day; ALTER TABLE players ADD COLUMN job_id TEXT NOT NULL DEFAULT 'student' CHECK (job_id IN ('student', 'day-labor')); ALTER TABLE players ADD COLUMN mastered_job TEXT; UPDATE players SET job_id='day-labor' WHERE job_no=1; ALTER TABLE players DROP COLUMN job_no; ALTER TABLE players DROP COLUMN mastered_no; ALTER TABLE item_definitions DROP COLUMN calories; ALTER TABLE item_definitions DROP COLUMN is_meal; DROP TABLE dining_menu; DROP TABLE player_activities; ALTER TABLE players DROP COLUMN last_meal_at; ALTER TABLE players DROP COLUMN next_training_at; ALTER TABLE players DROP COLUMN school_day; DROP TABLE player_sales; ALTER TABLE player_items DROP COLUMN unit_value; DROP TABLE shop_rules; DELETE FROM shop_stock; DELETE FROM shop_batches; ALTER TABLE shop_batches DROP COLUMN day;
    DELETE FROM shop_offers WHERE content_version='default-r1'; DELETE FROM versions WHERE version='default-r1';
    DELETE FROM item_definitions WHERE revision='default-v1'; DELETE FROM item_categories WHERE id LIKE 'default-%';
    DELETE FROM shop_offers WHERE content_version='t31-v3';
    DELETE FROM versions WHERE version='t31-v3'; DELETE FROM item_definitions WHERE revision='use-v1';
    DELETE FROM item_effects; DELETE FROM item_categories WHERE revision='use-v1'; DROP TABLE player_item_uses;
    ALTER TABLE item_definitions DROP COLUMN use_interval_minutes; ALTER TABLE item_definitions DROP COLUMN body_cost;
    ALTER TABLE item_definitions DROP COLUMN mind_cost;
    INSERT INTO players (id,name,password_hash,sex,abilities,height_cm,weight_kg,phase)
      VALUES (1,'v3','unused','m','${JSON.stringify(Array(17).fill(9))}',170,60,'street');
    INSERT INTO player_items VALUES (1,'wrist-wrap','v1',2,NULL,NULL,1,'t31-v1','legacy');
    PRAGMA user_version = 3; COMMIT;
  `);
  old.exec("INSERT INTO shop_batches VALUES (1,'yu-yu','t31-v1'); INSERT INTO shop_stock SELECT 1,offer,item,revision,price,quantity FROM shop_offers WHERE content_version='t31-v1'");
  const holding = { ...old.prepare('SELECT * FROM player_items').get() };
  const stock = old.prepare('SELECT * FROM shop_stock').all();
  old.close();
  for (let i = 0; i < 2; i++) {
    const db = openTown(path);
    try {
      ensureShop(db);
      assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 11);
      assert.deepEqual({ ...db.prepare('SELECT * FROM player_items').get() }, { ...holding, unit_value: 0 });
      assert.deepEqual(db.prepare('SELECT * FROM shop_stock').all(), stock);
      assert.equal(db.prepare("SELECT active FROM worlds WHERE id='yu-yu'").get()?.active, 't31-v1');
      assert.equal(db.prepare("SELECT count(*) AS n FROM shop_offers WHERE content_version='t31-v3'").get()?.n, 11);
    } finally {
      db.close();
    }
  }
});

test('HTTP buys, uses once under duplicate requests, and keeps growth after restart', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'town-use-'));
  t.after(() => rmSync(folder, { recursive: true }));
  let now = time;
  let cookie = '';
  async function launch() {
    prepareTrialTown(join(folder, 'town.sqlite'));
    const server = createTownServer({ dbPath: join(folder, 'town.sqlite'), now: () => now, random: () => 0.5 });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const host = server.address();
    assert.ok(host && typeof host !== 'string');
    return {
      close: () => new Promise<void>(done => server.close(() => done())),
      async call(path: string, body?: object) {
        const response = await fetch(`http://127.0.0.1:${host.port}/api/${path}`, {
          method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', cookie },
        });
        const assigned = response.headers.get('set-cookie');
        if (assigned) cookie = assigned.split(';')[0];
        return { status: response.status, json: await response.json() };
      },
    };
  }
  let server = await launch();
  try {
    const order = { requestId: 'read', itemId: 'japanese-workbook', itemRevisionId: 'use-v1' };
    assert.equal((await server.call('inventory/use', order)).status, 401);
    await server.call('register', { name: '使用測試', password: 'use-fixture', sex: 'f' });
    await server.call('enter', {});
    const { shop } = (await server.call('shop')).json;
    const offer = shop.offers.find((x: { offerId: string }) => x.offerId === 'japanese-workbook');
    assert.deepEqual(offer.effects, [{ id: 'japanese', name: '國文', amount: 3 }]);
    const bought = await server.call('shop/checkout', { batchId: shop.batchId, requestId: 'buy', lines: [{ offerId: offer.offerId, quantity: 1 }] });
    assert.equal(bought.json.receipt.lines[0].effects, undefined);
    now += 16_000;
    const replies = await Promise.all([server.call('inventory/use', order), server.call('inventory/use', order)]);
    assert.deepEqual(replies.map(reply => reply.status), [200, 200]);
    assert.deepEqual(replies[0].json.use, replies[1].json.use);
    assert.equal(replies[1].json.inventory.items[0].remainingUses, 2);
    await server.close();
    server = await launch();
    const read = (await server.call('inventory')).json;
    assert.equal(read.player.abilities[0].value, replies[0].json.use.changes[0].after);
    assert.equal((await server.call('inventory/use', { ...order, requestId: 'again' })).json.reason, 'item-cooldown');
    assert.equal((await server.call('refresh', {})).json.player.phase, 'street');
  } finally {
    await server.close();
  }
});
