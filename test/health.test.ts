import './default-pack.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openTown } from '../src/db.ts';
import { useHospital } from '../src/health.ts';
import { createTownServer } from '../src/http.ts';
import { useItem } from '../src/item-use.ts';
import { playerAction, PlayerError, playerView } from '../src/player.ts';
import { readShop } from '../src/shop.ts';
import { ensureShop } from '../src/shop-content.ts';

const noon = Date.parse('2026-12-25T12:00:00+09:00');
const minute = 60_000;
const hour = 60 * minute;

// Every ability is 60, so the body maximum is 65, the mind maximum is 70 and health adds 0.6 to the score.
function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  ensureShop(db, noon, () => 0.5);
  db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,cash,body_energy,mind_energy,job_no,last_meal_at)
    VALUES ('health','unused','m',?,170,60,'street',500000,65,70,1,?)
  `).run(JSON.stringify(Array(17).fill(60)), noon - hour);
  let n = 0;
  const row = () => ({ ...db.prepare('SELECT * FROM players').get() }) as Record<string, number | string | null>;
  const set = (fields: string) => { db.exec(`UPDATE players SET ${fields}`); };
  const health = (now = noon) => playerView(db, 1, now).health;
  const refresh = () => {
    set(`phase='street',accessed_at=NULL,worked_at=NULL,body_at=${noon},mind_at=${noon}`);
    return playerAction(db, 1, 'refresh', {}, noon, () => 0).player.health;
  };
  const work = (random = 0) => playerAction(db, 1, 'work', { requestId: `work-${++n}` }, noon, () => random).lastWork!;
  const treat = (fee: number, requestId = `treat-${++n}`) => useHospital(db, 1, { requestId, fee }, noon);
  const refused = (reason: string, action: () => unknown) => {
    const before = row();
    assert.throws(action, (error: unknown) => error instanceof PlayerError && error.message === reason);
    assert.deepEqual(row(), before);
  };
  return { db, row, set, health, refresh, work, treat, refused };
}

test('energy, hunger and build decide the condition, and the condition moves the illness points', t => {
  const { row, set, refresh } = setup(t);
  // With hunger at 1 and a standard build the score is the mean energy percentage plus 0.6.
  const cases: [number, number, string, number][] = [
    [65, 70, '最佳', 2], [64, 69, '最佳', 2], [63, 68, '良好', 1], [49, 52, '良好', 1], [48, 52, '普通', 0], [32, 35, '普通', 0],
    [32, 34, '不佳', 1], [19, 21, '不佳', 1], [19, 20, '差', -3], [6, 7, '差', -3], [6, 6, '極差', 0],
  ];
  for (const [body, mind, condition, points] of cases) {
    set(`body_energy=${body},mind_energy=${mind},illness_points=50`);
    assert.equal(refresh().condition, condition, `${body}/${mind}`);
    assert.equal(row().illness_points, 50 + points);
  }
  const hungers: [number, string, number][] = [
    [29 * minute, '飽足', 0.8], [30 * minute, '剛好', 1], [2.5 * hour, '有點餓', 0.9], [12.5 * hour, '飢餓', 0.7],
    [24.5 * hour, '很餓', 0.6], [48.5 * hour, '非常餓', 0.5], [96.5 * hour, '快餓倒了', 0.3],
  ];
  for (const [ago, food, foodRate] of hungers) {
    set(`last_meal_at=${noon - ago}`);
    const view = refresh();
    assert.deepEqual([view.food, view.foodRate], [food, foodRate]);
  }
  for (const [weight, build, buildRate] of [[50, '過瘦', 0.8], [54, '偏瘦', 0.95], [60, '標準', 1], [70, '稍胖', 0.95], [76, '肥胖', 0.8]] as const) {
    set(`weight_kg=${weight}`);
    const view = refresh();
    assert.deepEqual([view.build, view.buildRate], [build, buildRate]);
  }
});

test('the first visit starts the hunger clock at a finished meal interval', t => {
  const { row, set, refresh } = setup(t);
  set('last_meal_at=NULL');
  assert.equal(refresh().food, '剛好');
  assert.equal(row().last_meal_at, noon - 30 * minute);
});

test('illness follows the points, costs experience and stops work when it is severe', t => {
  const { set, refresh, work, refused } = setup(t);
  // Energy stays in the ordinary band, so a refresh leaves the points alone.
  const cases: [number, string | null, number, [number, number] | null][] = [
    [0, null, 10_000, [6, 10]], [-1, '感冒初期', 18_000, [-7, -3]], [-10, '感冒初期', 18_000, [-7, -3]],
    [-11, '感冒', 28_000, [-13, -9]], [-21, '肺炎', 35_000, [-19, -15]], [-40, '肺炎', 35_000, [-19, -15]],
    [-41, '肺結核', 48_000, null], [-71, '腦腫瘤', 64_000, null], [-101, '癌症', 88_000, null],
  ];
  for (const [points, illness, fee, experience] of cases) {
    set(`illness_points=${points},body_energy=36,mind_energy=42,experience=100`);
    const view = refresh();
    assert.deepEqual([view.illness, view.fee, view.work], [illness, fee, experience]);
    set('accessed_at=NULL');
    if (!experience) { refused('illness-severe', work); continue; }
    for (const [random, gained] of [[0, experience[0]], [0.99, experience[1]]]) {
      set("phase='street',worked_at=NULL,body_energy=36,mind_energy=42,experience=100");
      const result = work(random);
      assert.deepEqual([result.experienceGained, result.experience], [gained, 100 + gained]);
      assert.equal(result.levelUp, false);
    }
  }
  set("illness_points=50,body_energy=10,mind_energy=1,weight_kg=80,last_meal_at=0");
  refresh();
  set('accessed_at=NULL,body_energy=60,mind_energy=60');
  refused('condition-worst', work);
});

test('the hospital charges the saved illness once and resets the points', t => {
  const { db, row, set, health, refresh, treat, refused } = setup(t);
  set('illness_points=-15,body_energy=36,mind_energy=42');
  refresh();
  set('accessed_at=NULL');
  refused('amount-changed', () => treat(10_000));
  set('cash=27999');
  refused('cash-low', () => treat(28_000));
  set('cash=30000');
  const paid = treat(28_000, 'same');
  assert.deepEqual([paid.treated, paid.fee, paid.cashAfter], ['感冒', 28_000, 2_000]);
  assert.deepEqual(treat(28_000, 'same'), paid);
  assert.throws(() => treat(1, 'same'), /request-conflict/);
  assert.deepEqual([row().cash, row().illness_points, health().illness, health().condition], [2_000, 50, null, '普通']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM player_treatments').get()?.n, 1);
  set(`cash=10000,accessed_at=${noon}`);
  refused('action-cooldown', () => treat(10_000));
  set('accessed_at=NULL');
  assert.deepEqual([treat(10_000).treated, row().cash], [null, 0]);
});

test('brain tumour treatment charges the fee that the source quotes but forgets to take', t => {
  const { row, set, refresh, treat, refused } = setup(t);
  set('illness_points=-80,body_energy=36,mind_energy=42,cash=63999');
  assert.equal(refresh().illness, '腦腫瘤');
  set('accessed_at=NULL');
  refused('amount-changed', () => treat(0));
  refused('cash-low', () => treat(64_000));
  set('cash=64000');
  assert.equal(treat(64_000).treated, '腦腫瘤');
  assert.deepEqual([row().cash, row().illness], [0, null]);
});

test('medicine helps only its own illness and is spent either way', t => {
  const { db, row, set, refresh } = setup(t);
  const medicines = db.prepare(`
    SELECT id,name FROM item_definitions WHERE revision='default-v1' AND effects LIKE '%"cure-%' ORDER BY id
  `).all().map(item => ({ id: String(item.id), name: String(item.name) }));
  assert.equal(medicines.length, 4);
  let n = 0;
  const take = (name: string, points: number) => {
    set(`illness_points=${points},body_energy=36,mind_energy=42`);
    refresh();
    set('accessed_at=NULL');
    const { id } = medicines.find(item => item.name === name)!;
    db.exec('DELETE FROM player_items');
    db.prepare("INSERT INTO player_items SELECT 1,id,revision,1,NULL,NULL,1,'default-r1','fixture',0 FROM item_definitions WHERE id=?").run(id);
    const view = readShop(db, 1, noon).inventory.items[0].effects.find(effect => effect.id === 'cure');
    const use = useItem(db, 1, { requestId: `take-${++n}`, itemId: id, itemRevisionId: 'default-v1' }, noon);
    assert.equal(db.prepare('SELECT count(*) AS n FROM player_items').get()?.n, 0);
    assert.equal(use.cures[0].amount, view?.amount);
    return [use.cures[0].effective, Number(row().illness_points) - points, view?.illnesses];
  };
  assert.deepEqual(take('感冒糖漿', -5), [true, 12, ['感冒初期', '感冒']]);
  assert.deepEqual(take('感冒糖漿', -25), [false, 0, ['感冒初期', '感冒']]);
  assert.deepEqual(take('肺炎消炎錠', -25), [true, 22, ['肺炎']]);
  assert.deepEqual(take('肺結核療程藥', -50), [true, 35, ['肺結核']]);
  assert.deepEqual(take('肺結核療程藥', 10), [false, 0, ['肺結核']]);
  assert.deepEqual(take('綜合調養飲', -104), [true, 5, null]);
  assert.equal(row().illness, 'cancer');
  assert.equal(refresh().illness, '腦腫瘤');
});

test('a v10 town keeps its characters and starts them healthy', t => {
  const folder = mkdtempSync(join(tmpdir(), 'town-health-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'town.sqlite');
  const old = openTown(path);
  old.prepare(`INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,cash) VALUES ('v10','unused','m',?,170,60,'street',777)`)
    .run(JSON.stringify(Array(17).fill(60)));
  old.exec(`DROP TABLE player_treatments; ALTER TABLE players DROP COLUMN condition; ALTER TABLE players DROP COLUMN illness;
    ALTER TABLE players DROP COLUMN illness_points; PRAGMA user_version = 10`);
  const before = { ...old.prepare('SELECT * FROM players').get() };
  old.close();
  const db = openTown(path);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 11);
    assert.deepEqual({ ...db.prepare('SELECT * FROM players').get() }, { ...before, condition: 'normal', illness: null, illness_points: 50 });
  } finally {
    db.close();
  }
});

test('HTTP treats once when the same request arrives twice', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'town-health-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'town.sqlite');
  let now = noon;
  const server = createTownServer({ dbPath: path, now: () => now, random: () => 0.5 });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  let cookie = '';
  const call = async (endpoint: string, data: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data),
    });
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: response.status, data: await response.json() };
  };
  try {
    assert.equal((await call('hospital/use', {})).status, 401);
    await call('register', { name: '病人', password: 'secret-1', sex: 'f' });
    assert.equal((await call('hospital/use', { requestId: 'early', fee: 10_000 })).data.reason, 'invalid-phase');
    const { player } = (await call('enter', {})).data;
    assert.deepEqual([player.health.illness, player.health.food, player.health.fee], [null, '剛好', 10_000]);
    now += 16_000;
    const [a, b] = await Promise.all([1, 2].map(() => call('hospital/use', { requestId: 'shot', fee: 10_000 })));
    assert.deepEqual(a.data.result, b.data.result);
    assert.equal(b.data.player.cash, 40_000);
    assert.equal((await call('hospital/use', { requestId: 'bad', fee: '10000' })).status, 400);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});
