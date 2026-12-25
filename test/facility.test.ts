import './default-pack.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openTown } from '../src/db.ts';
import { readFacility, useFacility } from '../src/facility.ts';
import type { FacilityKind } from '../src/facility.ts';
import { createTownServer } from '../src/http.ts';
import { PlayerError } from '../src/player.ts';
import { ensureShop } from '../src/shop-content.ts';

const noon = Date.parse('2026-12-25T12:00:00+09:00');
const minute = 60_000;
const midnight = Date.parse('2026-12-26T00:00:00+09:00');

function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  ensureShop(db, noon, () => 0.5);
  db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,cash,body_energy,mind_energy)
    VALUES ('facility','unused','m',?,170,60,'street',100000,50,50)
  `).run(JSON.stringify(Array(17).fill(60)));
  let n = 0;
  const row = () => ({ ...db.prepare('SELECT * FROM players WHERE id=1').get() }) as Record<string, number | string | null>;
  const view = (kind: FacilityKind, now = noon) => readFacility(db, 1, kind, now, () => 0.3);
  const go = (kind: FacilityKind, no: number, now = noon, requestId = `go-${++n}`) =>
    useFacility(db, 1, kind, { requestId, no }, now, () => 0.3);
  const refused = (reason: string, action: () => unknown, retryAt?: number) => {
    const before = [row(), db.prepare('SELECT * FROM dining_menu').all()];
    assert.throws(action, (error: unknown) => {
      assert.ok(error instanceof PlayerError);
      assert.deepEqual([error.message, error.retryAt], [reason, retryAt]);
      return true;
    });
    assert.deepEqual([row(), db.prepare('SELECT * FROM dining_menu').all()], before);
  };
  return { db, row, view, go, refused };
}

test('the gym charges cash and body energy, trims weight and shares one interval', t => {
  const { row, view, go, refused } = setup(t);
  const [, , , weights, climb] = view('gym').options;
  assert.deepEqual([view('gym').options.length, weights.name, weights.price, weights.bodyCost, weights.intervalMinutes], [5, '重量訓練', 1800, 20, 30]);
  const result = go('gym', weights.no, noon, 'weights');
  assert.deepEqual([result.cashAfter, result.bodyEnergy, result.weightAfter, result.nextAt], [98_200, 30, 59.8, noon + 30 * minute]);
  assert.deepEqual(result.changes.map(change => change.after - change.before), [-1, 5, 4]);
  const after = row();
  assert.deepEqual(go('gym', weights.no, noon + 1, 'weights'), result);
  assert.deepEqual(row(), after);
  refused('request-conflict', () => go('gym', climb.no, noon, 'weights'));
  refused('gym-cooldown', () => go('gym', climb.no, noon + 29 * minute), noon + 30 * minute);
  go('gym', climb.no, noon + 30 * minute);
});

test('school takes one lesson per JST day and mind energy', t => {
  const { view, go, refused } = setup(t);
  const [writing] = view('school').options;
  assert.deepEqual([view('school').options.length, writing.name, writing.price, writing.mindCost], [6, '寫作課', 4000, 8]);
  const result = go('school', writing.no);
  assert.deepEqual([result.cashAfter, result.mindEnergy, result.weightAfter, result.nextAt], [96_000, 42, 60, midnight]);
  refused('school-cooldown', () => go('school', 2, midnight - 1000), midnight);
  go('school', 2, midnight);
});

test('dining draws 8 shared meals a day, feeds, sells out and waits 30 minutes', t => {
  const { db, view, go, refused, row } = setup(t);
  const { options } = view('dining');
  assert.equal(new Set(options.map(option => option.no)).size, 8);
  assert.deepEqual(readFacility(db, 1, 'dining', noon + 1, () => 0.9).options, options);
  const meal = options.find(option => option.stock === 1) ?? options[0];
  const result = go('dining', meal.no);
  assert.deepEqual([result.cashAfter, result.weightAfter], [100_000 - meal.price, Number((60 + meal.calories! / 1000).toFixed(1))]);
  assert.equal(view('dining').options.find(option => option.no === meal.no)?.stock, meal.stock! - 1);
  const other = options.find(option => option.no !== meal.no)!;
  refused('dining-cooldown', () => go('dining', other.no, noon + 30 * minute - 1000), noon + 30 * minute);
  db.prepare('UPDATE dining_menu SET quantity=0 WHERE no=?').run(meal.no);
  refused('sold-out', () => go('dining', meal.no, noon + 30 * minute));
  const missing = Array.from({ length: 12 }, (_, i) => i + 1001).find(no => !options.some(option => option.no === no))!;
  refused('not-offered', () => go('dining', missing, noon + 30 * minute));
  assert.equal(readFacility(db, 1, 'dining', midnight, () => 0.7).options.length, 8);
  assert.equal(row().last_meal_at, noon);
});

test('a menu left by another pack is drawn again', t => {
  const { db, view } = setup(t);
  view('dining');
  db.exec('UPDATE dining_menu SET no=no-1000');
  const { options } = view('dining');
  assert.equal(options.length, 8);
  assert.ok(options.every(option => option.name && option.no > 1000));
});

test('facilities use recovered energy and refuse what the player cannot pay for', t => {
  const { db, go, refused } = setup(t);
  db.exec(`UPDATE players SET body_energy=0,mind_energy=0,body_at=${noon},mind_at=${noon}`);
  refused('body-energy-low', () => go('gym', 1));
  refused('mind-energy-low', () => go('school', 1));
  assert.equal(go('gym', 1, noon + 4 * minute + 15_000).bodyEnergy, 0);
  assert.equal(db.prepare('SELECT body_at FROM players').get()?.body_at, noon + 4 * minute);
  db.exec('UPDATE players SET cash=0,next_training_at=NULL,body_energy=50');
  refused('cash-low', () => go('gym', 1));
  refused('invalid-request', () => go('gym', 1.5));
  db.exec(`UPDATE players SET accessed_at=${noon}`);
  refused('action-cooldown', () => go('gym', 1, noon + 15_000), noon + 16_000);
  db.exec("UPDATE players SET phase='work-result'");
  refused('invalid-phase', () => go('gym', 1));
});

test('HTTP opens each facility and runs a duplicate request once', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'town-facility-'));
  t.after(() => rmSync(folder, { recursive: true }));
  let now = noon;
  let cookie = '';
  const server = createTownServer({ dbPath: join(folder, 'town.sqlite'), now: () => now, random: () => 0.9 });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const host = server.address();
  assert.ok(host && typeof host !== 'string');
  const call = async (path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${host.port}/api/${path}`, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', cookie },
    });
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: response.status, json: await response.json() };
  };
  try {
    assert.equal((await call('gym')).status, 401);
    await call('register', { name: '設施測試', password: 'facility-fixture', sex: 'f' });
    assert.equal((await call('gym')).json.reason, 'invalid-phase');
    await call('enter', {});
    now += 16_000;
    for (const kind of ['dining', 'gym', 'school']) {
      const { facility } = (await call(kind)).json;
      const option = facility.options.find((x: { bodyCost?: number; mindCost?: number }) => (x.bodyCost ?? 0) <= facility.bodyEnergy && (x.mindCost ?? 0) <= facility.mindEnergy);
      assert.ok(option, kind);
      const replies = await Promise.all([1, 2].map(() => call(`${kind}/use`, { requestId: `${kind}-once`, no: option.no })));
      assert.deepEqual(replies.map(reply => reply.status), [200, 200]);
      assert.deepEqual(replies[0].json.result, replies[1].json.result);
      assert.equal(replies[1].json.player.cash, facility.cash - option.price);
      assert.equal(replies[1].json.facility.nextAt, replies[0].json.result.nextAt);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  }
});
