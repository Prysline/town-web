import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openTown, purchase } from '../src/trade.ts';

const order = { world: 'hill', buyer: 'ada', request: 'order-1', product: 'clay-lamp', quantity: 1, version: 'v1' };
const actor = fileURLToPath(new URL('./buyer-process.ts', import.meta.url));

function setup(t: TestContext, stock = 3) {
  const dir = mkdtempSync(join(tmpdir(), 'town-trade-'));
  const path = join(dir, 'town.sqlite');
  const db = openTown(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  db.exec(`
    BEGIN; INSERT INTO worlds VALUES ('hill', 0, 'v1'), ('port', 0, 'v1'); INSERT INTO versions VALUES ('hill', 'v1', 1), ('port', 'v1', 1);
    INSERT INTO accounts VALUES ('hill', 'ada', 100), ('hill', 'bea', 100), ('port', 'ada', 200);
    INSERT INTO products VALUES ('hill', 'clay-lamp', ${stock}), ('port', 'clay-lamp', 4); INSERT INTO catalog VALUES ('hill', 'v1', 'clay-lamp', 'Lamp', 20), ('port', 'v1', 'clay-lamp', 'Lamp', 30); COMMIT;
  `);
  return { db, path };
}

function state(db: DatabaseSync) {
  return {
    balances: db.prepare('SELECT balance FROM accounts ORDER BY world, buyer').all().map(row => row.balance),
    stock: db.prepare('SELECT stock FROM products ORDER BY world').all().map(row => row.stock),
    holdings: db.prepare('SELECT world, buyer, quantity FROM holdings ORDER BY world, buyer')
      .all().map(row => [row.world, row.buyer, row.quantity]),
    receipts: db.prepare('SELECT count(*) AS count FROM purchases').get()?.count,
  };
}

test('purchase charges the exact total and adds to existing holdings', t => {
  const { db } = setup(t);
  assert.deepEqual(purchase(db, { ...order, quantity: 2 }), {
    ok: true, receipt: { product: 'clay-lamp', quantity: 2, unitPrice: 20, total: 40, version: 'v1' },
  });
  assert.equal(purchase(db, { ...order, request: 'another-order' }).ok, true);
  assert.deepEqual(state(db), {
    balances: [40, 100, 200], stock: [0, 4], holdings: [['hill', 'ada', 3]], receipts: 2,
  });
});

test('invalid quantity, unavailable stock, and insufficient funds preserve all balances and stock', t => {
  const { db } = setup(t, 8);
  const before = state(db);
  for (const [quantity, reason] of [[0, 'invalid-request'], [9, 'out-of-stock'], [6, 'insufficient-funds']] as const) {
    assert.deepEqual(purchase(db, { ...order, quantity }), { ok: false, reason });
    assert.deepEqual(state(db), before);
  }
});

test('receipt write failure rolls back the debit, stock decrease and holding; the same request can retry', t => {
  const { db } = setup(t);
  const before = state(db);
  db.exec(`
    CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON purchases BEGIN
      SELECT RAISE(ABORT, 'forced receipt failure');
    END;
  `);
  assert.throws(() => purchase(db, order), /forced receipt failure/);
  assert.deepEqual(state(db), before);
  db.exec('DROP TRIGGER fail_receipt');
  assert.equal(purchase(db, order).ok, true);
  assert.equal(state(db).receipts, 1);
});

test('a fresh process replays the persisted receipt and rejects changed payload', t => {
  const { db, path } = setup(t);
  function run(input = order) {
    const child = spawnSync(process.execPath, [actor, path, JSON.stringify(input)], {
      encoding: 'utf8', timeout: 5000,
    });
    assert.equal(child.status, 0, child.stderr || String(child.error));
    return JSON.parse(child.stdout);
  }
  const first = run();
  assert.deepEqual(first, { ok: true, receipt: { product: 'clay-lamp', quantity: 1, unitPrice: 20, total: 20, version: 'v1' } });
  db.exec("UPDATE catalog SET price = 25 WHERE world = 'hill'");
  assert.deepEqual(run(), first);
  assert.deepEqual(run({ ...order, quantity: 2 }), { ok: false, reason: 'request-conflict' });
  assert.deepEqual(state(db), {
    balances: [80, 100, 200], stock: [2, 4], holdings: [['hill', 'ada', 1]], receipts: 1,
  });
});

test('two separate processes released together cannot both buy the last unit', { timeout: 10000 }, async t => {
  const { db, path } = setup(t, 1);
  const buyers = ['ada', 'bea'];
  const contenders = buyers.map(buyer => fork(actor, [path, JSON.stringify({ ...order, buyer })], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  }));
  const exited = contenders.map(child => once(child, 'exit'));
  const options = { signal: t.signal };
  const ready = contenders.map(child => once(child, 'message', options));
  let replies;
  try {
    for (const [message] of await Promise.all(ready)) assert.equal(message, 'ready');
    const results = contenders.map(child => once(child, 'message', options));
    contenders.forEach(child => child.send('buy'));
    replies = (await Promise.all(results)).map(([reply]) => reply);
    assert.deepEqual(await Promise.all(exited), [[0, null], [0, null]]);
  } finally {
    for (const child of contenders) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await Promise.allSettled(exited);
  }
  const success = { ok: true, receipt: { product: 'clay-lamp', quantity: 1, unitPrice: 20, total: 20, version: 'v1' } };
  const winner = replies.findIndex(reply => reply.ok);
  assert.ok(winner >= 0);
  assert.deepEqual(replies[winner], success);
  assert.deepEqual(replies[1 - winner], { ok: false, reason: 'out-of-stock' });
  assert.deepEqual(state(db), {
    balances: winner === 0 ? [80, 100, 200] : [100, 80, 200],
    stock: [0, 4], holdings: [['hill', buyers[winner], 1]], receipts: 1,
  });
});

test('the same buyer, product and request identifiers can operate independently in two worlds', t => {
  const { db } = setup(t);
  assert.deepEqual(purchase(db, { ...order, world: 'missing' }), { ok: false, reason: 'unknown-buyer' });
  assert.deepEqual(purchase(db, order), {
    ok: true, receipt: { product: 'clay-lamp', quantity: 1, unitPrice: 20, total: 20, version: 'v1' },
  });
  assert.deepEqual(purchase(db, { ...order, world: 'port' }), {
    ok: true, receipt: { product: 'clay-lamp', quantity: 1, unitPrice: 30, total: 30, version: 'v1' },
  });
  assert.deepEqual(state(db), {
    balances: [80, 100, 170], stock: [2, 3], holdings: [['hill', 'ada', 1], ['port', 'ada', 1]], receipts: 2,
  });
});
