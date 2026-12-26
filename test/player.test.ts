import './default-pack.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { seed } from '../src/content.ts';
import { openTown } from '../src/db.ts';
import { createTownServer } from '../src/http.ts';
import { purchase } from '../src/trade.ts';

const start = 1_765_000_000_000;
const credentials = { name: '雨榆', password: 'test-secret', sex: 'm' };
const enc = (value: number) => (value - 5 + 0.5) / 15;
const roll = (mental: number, physical: number, height: number, weight: number) =>
  [...Array(7).fill(enc(mental)), ...Array(10).fill(enc(physical)), height, weight] as number[];

function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'town-player-'));
  t.after(() => rmSync(folder, { recursive: true }));
  return join(folder, 'town.sqlite');
}

async function listen(dbPath: string, now: () => number, random: () => number) {
  const server = createTownServer({ dbPath, now, random });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  let cookie = '';
  return {
    get cookie() { return cookie; },
    set cookie(value: string) { cookie = value; },
    close: () => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())),
    async call(endpoint: string, data?: object, headers: Record<string, string> = {}) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/${endpoint}`, {
        method: data === undefined ? 'GET' : 'POST',
        headers: { cookie, 'Content-Type': 'application/json', ...headers },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) {
        assert.match(setCookie, /HttpOnly; SameSite=Strict/);
        cookie = setCookie.split(';')[0];
      }
      return { status: response.status, data: await response.json() };
    },
  };
}

function row(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT * FROM players').get();
  } finally {
    db.close();
  }
}

test('real HTTP creates a single eligible character and resumes paid work across restart', async t => {
  const path = fixture(t);
  let now = start;
  let pulls = 0;
  const randoms = [
    ...roll(13, 13, 0.99, 0),             // BMI 14
    ...roll(13, 5, 0, 0.5),              // body max below 10
    ...roll(5, 13, 0, 0.5),              // mind max below 10
    ...roll(9, 10, 0.99, 1.1 / 35),       // BMI 15, body and mind maxima both 10
    0,                                   // full energy at BMI 15 is a good condition: 11 experience
  ];
  let api = await listen(path, () => now, () => {
    assert.ok(pulls < randoms.length);
    return randoms[pulls++];
  });
  try {
    assert.deepEqual(await api.call('player'), { status: 401, data: { ok: false, reason: 'unauthenticated' } });
    assert.equal((await api.call('register', credentials, { Origin: 'http://example.invalid' })).status, 403);
    const reg = await api.call('register', credentials);
    assert.equal(reg.status, 201);
    assert.equal(pulls, 76);
    assert.equal(reg.data.player.phase, 'new');
    assert.equal(reg.data.player.name, credentials.name);
    assert.equal(reg.data.player.cash, 50_000);
    assert.equal(reg.data.player.bank, 0);
    assert.equal(reg.data.player.bmi, 15);
    assert.equal(reg.data.player.bodyMax, 10);
    assert.equal(reg.data.player.mindMax, 10);
    assert.equal(row(path)?.sex, 'm');
    assert.doesNotMatch(String(row(path)?.password_hash), new RegExp(credentials.password));
    await api.call('enter', {});
    assert.equal((await api.call('job', { no: 1 })).data.retryAt, start + 16_000);
    now += 16_000;
    assert.equal((await api.call('job', { no: 1 })).data.player.job.no, 1);
    const before = row(path);
    const first = await api.call('work', { requestId: 'first' });
    assert.equal(first.data.player.phase, 'work-result');
    assert.deepEqual(first.data.lastWork, {
      requestId: 'first', workedAt: now, nextWorkAt: now + 600_000,
      jobName: '日領打工', level: 0, levelUp: false, mastered: false,
      attendance: 1, wage: 1000, bonus: 0, earnings: 1000, experienceGained: 11,
      experience: 11, bodyCost: 10, mindCost: 10, bodyEnergy: 0, mindEnergy: 0, weightKg: 50.9,
    });
    const after = row(path);
    assert.equal(after?.accessed_at, before?.accessed_at);
    assert.equal(after?.assets_snapshot, before?.assets_snapshot);
    assert.equal(after?.worked_at, now);
    assert.equal(after?.cash, 51_000);
    assert.equal(after?.body_at, now);
    assert.deepEqual((await api.call('work', { requestId: 'first' })).data.lastWork, first.data.lastWork);
    assert.deepEqual(row(path), after);
    assert.equal((await api.call('work', { requestId: 'second' })).data.reason, 'invalid-phase');
    const session = api.cookie;
    await api.close();
    api = await listen(path, () => now, () => { throw new Error('resume may not roll'); });
    api.cookie = session;
    assert.equal((await api.call('player')).data.player.phase, 'work-result');
    assert.deepEqual(row(path), after);
    assert.deepEqual(await api.call('logout', {}), { status: 200, data: { ok: true } });
    assert.equal(api.cookie, 'town_session=');
    assert.equal((await api.call('player', undefined, { cookie: session })).status, 401);
    assert.deepEqual(row(path), after);
    assert.equal((await api.call('login', { ...credentials, password: 'wrong-pass' })).status, 401);
    assert.equal((await api.call('login', credentials)).data.player.phase, 'work-result');
    assert.deepEqual(row(path), after);
    now += 30_000;
    const returned = (await api.call('return', {})).data.player;
    assert.equal(returned.phase, 'street');
    assert.equal(returned.bodyEnergy, 1);
    assert.equal(returned.mindEnergy, 1);
    assert.equal(row(path)?.accessed_at, now);
    assert.equal(row(path)?.assets_snapshot, 51_000);
    assert.equal(returned.assets, 51_000);
    assert.equal(returned.mastered, null);
    assert.equal((await api.call('work', { requestId: 'first' })).data.lastWork.earnings, 1000);
    assert.equal((await api.call('register', credentials)).data.reason, 'name-taken');
  } finally {
    await api.close();
  }
});

test('599/600 second work boundary checks saved energy, then applies original recovery and wage', async t => {
  const path = fixture(t);
  let now = start;
  const api = await listen(path, () => now, () => 0.5);
  try {
    await api.call('register', credentials);
    await api.call('enter', {});
    now += 16_000;
    await api.call('job', { no: 1 });
    const first = (await api.call('work', { requestId: 'first' })).data.lastWork;
    await api.call('return', {});
    now = first.workedAt + 599_000;
    let before = row(path);
    assert.deepEqual(await api.call('work', { requestId: 'next' }), {
      status: 429, data: { ok: false, reason: 'work-cooldown', retryAt: first.workedAt + 600_000 },
    });
    assert.deepEqual(row(path), before);
    now += 1000;

    const fixtureDb = new DatabaseSync(path);
    try {
      const prepare = fixtureDb.prepare(`
        UPDATE players SET body_energy = ?, mind_energy = ?, body_at = ?, mind_at = ?, experience = 96, condition = 'normal'
      `);
      for (const [body, mind, reason] of [[9, 10, 'body-energy-low'], [10, 9, 'mind-energy-low']] as const) {
        prepare.run(body, mind, now - 30_000, now - 30_000);
        before = row(path);
        assert.equal((await api.call('work', { requestId: 'next' })).data.reason, reason);
        assert.deepEqual(row(path), before);
      }
      prepare.run(10, 10, now - 30_000, now - 30_000);
      fixtureDb.prepare('UPDATE players SET weight_kg = 60').run();
      const [a, b] = await Promise.all([
        api.call('work', { requestId: 'next' }), api.call('work', { requestId: 'next' }),
      ]);
      assert.deepEqual(a.data.lastWork, b.data.lastWork);
      assert.equal(a.data.lastWork.wage, 1050);
      assert.equal(a.data.lastWork.bodyEnergy, 1);
      assert.equal(a.data.lastWork.mindEnergy, 1);
      assert.equal(a.data.player.cash, 52_050);
      assert.equal(a.data.lastWork.attendance, 2);
      assert.equal(row(path)?.cash, 52_050);
    } finally {
      fixtureDb.close();
    }
  } finally {
    await api.close();
  }
});

test('v1 trade database is migrated once without changing its accounts, stock, holdings or receipts', t => {
  const path = fixture(t);
  const order = { world: 'W1', buyer: 'ada', version: 'v1', product: 'V-TEA', request: 'legacy', quantity: 1 };
  const db = openTown(path);
  seed(db, 2, 250);
  const receipt = purchase(db, order);
  db.exec(`
    DROP TABLE dining_menu; DROP TABLE player_treatments; DROP TABLE bank_entries; DROP TABLE bank_requests; DROP TABLE player_activities; ALTER TABLE players DROP COLUMN last_meal_at; ALTER TABLE players DROP COLUMN next_training_at; ALTER TABLE players DROP COLUMN school_day; DROP TABLE player_sales; DROP TABLE shop_rules; DROP TABLE player_item_uses; DROP TABLE shop_receipts; DROP TABLE player_items; DROP TABLE shop_stock; DROP TABLE shop_batches;
    DROP TABLE shop_offers; DROP TABLE item_definitions; DROP TABLE item_categories; DROP TABLE item_effects;
    DROP TABLE item_settings; DROP TABLE player_work; DROP TABLE player_sessions; DROP TABLE players;
    PRAGMA user_version = 1
  `);
  db.close();
  const v1 = openTown(path, true);
  assert.equal(v1.prepare('PRAGMA user_version').get()?.user_version, 1);
  v1.close();
  for (let i = 0; i < 2; i++) {
    const reopened = openTown(path);
    try {
      assert.equal(reopened.prepare('PRAGMA user_version').get()?.user_version, 11);
      assert.deepEqual(purchase(reopened, order), receipt);
      assert.equal(reopened.prepare("SELECT balance FROM accounts WHERE world = 'W1' AND buyer = 'ada'").get()?.balance, 150);
      assert.equal(reopened.prepare("SELECT stock FROM products WHERE world = 'W1'").get()?.stock, 1);
      assert.equal(reopened.prepare('SELECT quantity FROM holdings').get()?.quantity, 1);
      assert.equal(reopened.prepare('SELECT count(*) AS count FROM player_work').get()?.count, 0);
    } finally {
      reopened.close();
    }
  }
});
