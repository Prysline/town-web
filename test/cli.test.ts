import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const order = { request: 'r1', product: 'V-TEA', quantity: 1, version: 'v1' };
const receipt = { ok: true, receipt: { product: 'V-TEA', quantity: 1, unitPrice: 100, total: 100, version: 'v1' } };

function setup(t: TestContext, seed = true) {
  const dir = mkdtempSync(join(tmpdir(), 'town-cli-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'town.sqlite');
  function run(command: string, profile = '-', data: object = {}, fault = '') {
    const child = spawnSync(process.execPath, [cli, path, command, profile, JSON.stringify(data)], {
      env: { ...process.env, TOWN_TEST_FAULT: fault || undefined },
      encoding: 'utf8', timeout: 10_000,
    });
    assert.ok(child.status === 0 || child.status === 1, child.stderr || String(child.error));
    const result = JSON.parse(child.stdout);
    assert.equal(child.status, result.ok ? 0 : 1);
    return result;
  }
  if (seed) assert.deepEqual(run('seed'), { ok: true });
  return { path, run };
}

test('version switch preserves old receipts and stock, with independent world identity', t => {
  const { run } = setup(t);
  assert.deepEqual(run('buy', 'w1-ada', order), receipt);
  assert.deepEqual(run('activate', 'w1-editor', { version: 'v2' }), { ok: true });
  assert.deepEqual(run('buy', 'w1-ada', order), receipt);
  for (const changed of [{ version: 'v2' }, { product: 'V-OTHER' }, { quantity: 2 }]) {
    assert.deepEqual(run('buy', 'w1-ada', { ...order, ...changed }), { ok: false, reason: 'request-conflict' });
  }
  assert.deepEqual(run('buy', 'w1-ada', { ...order, request: 'r2' }), { ok: false, reason: 'stale-content-version' });
  assert.deepEqual(run('buy', 'w1-ada', { ...order, request: 'r2', version: 'v2' }), {
    ok: true, receipt: { product: 'V-TEA', quantity: 1, unitPrice: 130, total: 130, version: 'v2' },
  });
  const before = run('inspect');
  assert.deepEqual(run('buy', 'w1-ada', { ...order, world: 'W2' }), { ok: false, reason: 'forbidden' });
  assert.deepEqual(run('activate', 'w2-editor', { version: 'v2' }), { ok: false, reason: 'fixed-world' });
  assert.deepEqual(run('inspect'), before);
  assert.deepEqual(run('buy', 'w2-ada', order), receipt);
  const after = run('inspect');
  assert.equal(after.schema, 11);
  assert.deepEqual(after.accounts.map((row: { balance: number }) => row.balance), [20, 250, 150, 250]);
  assert.deepEqual(after.products.map((row: { stock: number }) => row.stock), [0, 1]);
});

test('draft product and job edits persist, publish freezes content and activates separately', t => {
  const { run } = setup(t);
  const w1 = 'w1-editor';
  const version = { version: 'draft' };
  assert.deepEqual(run('clone', w1, { ...version, source: 'v1' }), { ok: true });
  assert.deepEqual(run('activate', w1, version), { ok: false, reason: 'unpublished-version' });
  const before = run('inspect');
  assert.deepEqual(run('product', w1, { ...version, product: 'V-TEA', name: ' ', price: 75 }), {
    ok: false, reason: 'invalid-request',
  });
  assert.deepEqual(run('job', 'w1-ada', { ...version, job: 'maker', name: 'Maker', description: '' }), {
    ok: false, reason: 'forbidden',
  });
  assert.deepEqual(run('inspect'), before);
  assert.deepEqual(run('product', w1, { ...version, product: 'V-TEA', name: 'New tea', price: 75 }), { ok: true });
  assert.deepEqual(run('product', w1, { ...version, product: 'V-CUP', name: 'Cup', price: 25 }), { ok: true });
  assert.deepEqual(run('product', w1, { ...version, product: 'V-CUP', name: 'Tea cup', price: 35 }), { ok: true });
  assert.deepEqual(run('job', w1, { ...version, job: 'maker', name: 'Maker', description: '' }), { ok: true });
  assert.deepEqual(run('job', w1, { ...version, job: 'maker', name: 'Maker', description: 'Makes cups' }), { ok: true });
  const draft = run('catalog', w1, version);
  assert.equal(draft.active, 'v1');
  assert.equal(draft.published, false);
  assert.deepEqual(draft.products, [
    { product: 'V-CUP', name: 'Tea cup', price: 35 }, { product: 'V-TEA', name: 'New tea', price: 75 },
  ]);
  assert.deepEqual(draft.jobs, [{ job: 'maker', name: 'Maker', description: 'Makes cups' }]);
  assert.deepEqual(run('buy', 'w1-ada', order), receipt);
  assert.deepEqual(run('publish', w1, version), { ok: true });
  assert.equal(run('catalog', w1, version).active, 'v1');
  assert.deepEqual(run('product', w1, { ...version, product: 'V-TEA', name: 'Change', price: 10 }), {
    ok: false, reason: 'published-version',
  });
  assert.deepEqual(run('activate', w1, version), { ok: true });
  assert.deepEqual(run('buy', 'w1-ada', { ...order, ...version, product: 'V-CUP', request: 'r2' }), {
    ok: false, reason: 'out-of-stock',
  });
  assert.deepEqual(run('buy', 'w1-ada', { ...order, ...version, request: 'r3' }), {
    ok: true, receipt: { product: 'V-TEA', quantity: 1, unitPrice: 75, total: 75, ...version },
  });
  assert.deepEqual(run('inspect').products.map((row: { stock: number }) => row.stock), [0, 0, 2]);
});

test('each write fault rolls back on reconnect, allowing one successful retry', t => {
  const { run } = setup(t);
  const before = run('inspect');
  for (const fault of ['after-debit', 'after-stock', 'after-holding']) {
    assert.deepEqual(run('buy', 'w1-ada', order, fault), { ok: false, reason: 'storage-unavailable' });
    assert.deepEqual(run('inspect'), before);
  }
  assert.deepEqual(run('buy', 'w1-ada', order), receipt);
  assert.deepEqual(run('buy', 'w1-ada', order), receipt);
  assert.equal(run('inspect').purchases.length, 1);
});

for (const stage of ['before-commit', 'after-commit']) {
  test(`force termination at ${stage}, then reopen and retry`, { timeout: 15_000 }, async t => {
    const { path, run } = setup(t);
    const before = run('inspect');
    const child = spawn(process.execPath, [cli, path, 'buy', 'w1-ada', JSON.stringify(order)], {
      env: { ...process.env, TOWN_TEST_FAULT: stage }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'close');
    const lines = createInterface({ input: child.stderr });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    try {
      const marker = await Promise.race([
        (async () => {
          for await (const line of lines) if (line === `TOWN_PAUSED ${stage}`) return line;
        })(),
        exited.then(() => undefined),
        once(t.signal, 'abort').then(() => undefined),
      ]);
      assert.equal(marker, `TOWN_PAUSED ${stage}`);
      assert.equal(child.kill('SIGKILL'), true);
      const [code, signal] = await exited;
      assert.ok(code !== 0 || signal);
      assert.equal(stdout, '');
    } finally {
      lines.close();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
    const recovered = run('inspect');
    if (stage === 'before-commit') {
      assert.deepEqual(recovered, before);
    } else {
      assert.equal(recovered.purchases.length, 1);
      assert.equal(recovered.accounts[0].balance, 150);
      assert.equal(recovered.products[0].stock, 1);
      assert.equal(recovered.holdings[0].quantity, 1);
    }
    assert.deepEqual(run('buy', 'w1-ada', order), receipt);
    const after = run('inspect');
    assert.equal(after.purchases.length, 1);
    assert.equal(after.accounts[0].balance, 150);
    assert.equal(after.products[0].stock, 1);
    assert.equal(after.holdings[0].quantity, 1);
  });
}

test('initialization rejects unknown database files and does not reseed an existing town', t => {
  const { path, run } = setup(t, false);
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE legacy (note TEXT); INSERT INTO legacy VALUES (\'keep\')');
  db.close();
  assert.deepEqual(run('inspect'), { ok: false, reason: 'storage-unavailable' });
  const reopened = new DatabaseSync(path);
  try {
    assert.equal(reopened.prepare('SELECT note FROM legacy').get()?.note, 'keep');
  } finally {
    reopened.close();
  }

  const seeded = setup(t).run;
  assert.deepEqual(seeded('buy', 'w1-ada', order), receipt);
  const afterPurchase = seeded('inspect');
  assert.deepEqual(seeded('seed'), { ok: false, reason: 'already-seeded' });
  assert.deepEqual(seeded('inspect'), afterPurchase);
});
