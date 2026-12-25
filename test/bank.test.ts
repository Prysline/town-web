import './default-pack.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readBank, useBank } from '../src/bank.ts';
import { openTown } from '../src/db.ts';
import { settleDay } from '../src/ledger.ts';
import { playerAction, PlayerError } from '../src/player.ts';

const noon = Date.parse('2026-12-25T12:00:00+09:00');
const midnight = Date.parse('2026-12-26T00:00:00+09:00');
const day = 86_400_000;

function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  const add = db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,cash,settled_day)
    VALUES (?,'unused','m',?,170,60,'street',?,'2026-12-25')
  `);
  add.run('甲', JSON.stringify(Array(17).fill(60)), 5_000_000);
  add.run('乙', JSON.stringify(Array(17).fill(60)), 0);
  let n = 0;
  const use = (op: string, amount: number, more = {}, requestId = `bank-${++n}`) => useBank(db, 1, { requestId, op, amount, ...more }, noon);
  const view = (id = 1) => readBank(db, id, noon);
  const money = (id = 1) => { const { cash, savings, term } = view(id); return [cash, savings, term]; };
  const ledger = (id = 1) => view(id).entries.map(entry => [entry.account, entry.kind, entry.party, entry.delta, entry.balance]);
  const refused = (reason: string, action: () => unknown) => {
    const before = [view(), view(2)];
    assert.throws(action, (error: unknown) => error instanceof PlayerError && error.message === reason);
    assert.deepEqual([view(), view(2)], before);
  };
  return { db, use, view, money, ledger, refused };
}

test('deposits, withdrawals and term deposits move money and fill the ledger', t => {
  const { use, money, ledger, refused } = setup(t);
  use('in', 200_000);
  use('out', 50_000);
  use('open', 3_000_000);
  assert.deepEqual(money(), [1_850_000, 150_000, 3_000_000]);
  refused('cash-low', () => use('in', 1_850_001));
  refused('savings-low', () => use('out', 150_001));
  refused('cash-low', () => use('open', 2_000_000));
  refused('invalid-amount', () => use('open', 1_500_000));
  for (const amount of [0, -1, 1.5]) refused('invalid-amount', () => use('in', amount));
  refused('amount-changed', () => use('break', 1_000_000));
  use('break', 3_000_000);
  assert.deepEqual(money(), [4_850_000, 150_000, 0]);
  assert.deepEqual(ledger(), [
    ['term', 'break', null, -3_000_000, 0], ['term', 'open', null, 3_000_000, 3_000_000],
    ['ordinary', 'out', null, -50_000, 150_000], ['ordinary', 'in', null, 200_000, 200_000],
  ]);
});

test('a transfer moves savings once and appears in both ledgers', t => {
  const { use, money, ledger, refused } = setup(t);
  use('in', 10_000);
  refused('recipient-unknown', () => use('send', 100, { recipient: '丙' }));
  refused('recipient-self', () => use('send', 100, { recipient: '甲' }));
  refused('savings-low', () => use('send', 10_001, { recipient: '乙' }));
  const first = use('send', 4000, { recipient: '乙' }, 'same');
  assert.deepEqual(use('send', 4000, { recipient: '乙' }, 'same'), first);
  refused('request-conflict', () => use('send', 5000, { recipient: '乙' }, 'same'));
  assert.deepEqual([money()[1], money(2)[1]], [6000, 4000]);
  assert.deepEqual(ledger()[0], ['ordinary', 'send', '乙', -4000, 6000]);
  assert.deepEqual(ledger(2), [['ordinary', 'receive', '甲', 4000, 4000]]);
});

test('the loan limit follows income and deposits, and one loan runs at a time', t => {
  const { db, use, view, money, refused } = setup(t);
  assert.equal(view().quote.principal, 0);
  use('in', 100_000);
  use('open', 1_000_000);
  // Day labour 1000 x 500/50 x 300/50 = 60,000, savings x 2, term x 2.5.
  db.exec('UPDATE players SET job_no=1,experience=500,attendance=300 WHERE id=1');
  assert.equal(view().quote.principal, 2_760_000);
  assert.deepEqual(view().quote.plans[0], { periods: 12, daily: 241_500 });
  assert.deepEqual(view().quote.plans[9], { periods: 120, daily: 26_220 });
  refused('amount-changed', () => use('borrow', 9_990_000, { periods: 12 }));
  refused('invalid-amount', () => use('borrow', 2_760_000, { periods: 13 }));
  use('borrow', 2_760_000, { periods: 12 });
  assert.deepEqual(view().loan, { daily: 241_500, left: 12 });
  assert.equal(money()[1], 2_860_000);
  refused('loan-active', () => use('borrow', view().quote.principal, { periods: 12 }));
  refused('savings-low', () => use('payoff', 2_898_000));
  use('in', 38_000);
  use('payoff', 2_898_000);
  assert.deepEqual([view().loan, money()[1]], [null, 0]);
});

test('the day settles once at JST midnight, interest before the loan', t => {
  const { db, use, view, money, ledger } = setup(t);
  use('in', 10_000);
  use('open', 1_000_000);
  db.exec('UPDATE players SET loan_daily=20000,loan_left=1 WHERE id=1');
  settleDay(db, 1, midnight - 1);
  assert.equal(ledger().length, 2);
  playerAction(db, 1, 'refresh', {}, midnight, () => 0);
  playerAction(db, 1, 'refresh', {}, midnight + 16_000, () => 0);
  assert.deepEqual(ledger().slice(0, 3), [
    ['ordinary', 'repay', null, -20_000, -9950], ['term', 'interest', null, 10_000, 1_010_000], ['ordinary', 'interest', null, 50, 10_050],
  ]);
  assert.equal(ledger().length, 5);
  assert.deepEqual([view().loan, money()], [null, [3_990_000, -9950, 1_010_000]]);
  assert.equal(db.prepare('SELECT assets_snapshot AS total FROM players WHERE id=1').get()?.total, 3_990_000 - 9950 + 1_010_000);
  // A long absence still settles a single day, and an overdraft earns nothing.
  settleDay(db, 1, midnight + 9 * day);
  assert.deepEqual(money(), [3_990_000, -9950, 1_020_100]);
});
