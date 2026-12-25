import type { DatabaseSync } from 'node:sqlite';
import { positiveInteger, write } from './db.ts';
import { findJob } from './jobs.ts';
import { record } from './ledger.ts';
import { actionDelay, findPlayer, PlayerError, readPlayer } from './player.ts';
import type { Player } from './player.ts';

const operations = ['in', 'out', 'open', 'break', 'send', 'borrow', 'payoff'] as const;
export type BankOperation = typeof operations[number];
type Result = {
  requestId: string; op: BankOperation; amount: number; recipient: string | null; doneAt: number;
  cash: number; savings: number; term: number;
};
export const termUnit = 1_000_000;

// Income, experience and deposits set the limit. Fees run from 5% for 12 days to 14% for 120.
function loanQuote(player: Player) {
  const wage = findJob(player.job_no)?.wage ?? 0;
  const limit = Math.trunc(wage * (player.experience / 50) * (player.attendance / 50) + player.bank * 2 + player.term_deposit * 2.5);
  const principal = Math.max(0, limit - limit % 10_000);
  const plans = Array.from({ length: 10 }, (_, i) => {
    const periods = (i + 1) * 12;
    return { periods, daily: Math.trunc(principal * (105 + i) / 100 / periods) };
  });
  return { principal, plans };
}

export function readBank(db: DatabaseSync, id: number, now: number) {
  const player = readPlayer(db, id);
  if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
  return {
    now, cash: player.cash, savings: player.bank, term: player.term_deposit,
    loan: player.loan_left ? { daily: player.loan_daily, left: player.loan_left } : null,
    quote: loanQuote(player),
    entries: db.prepare('SELECT at,account,kind,party,delta,balance FROM bank_entries WHERE player=? ORDER BY id DESC LIMIT 100').all(id),
  };
}

export function useBank(db: DatabaseSync, id: number, data: Record<string, unknown>, now: number): Result {
  const { requestId, amount } = data;
  const op = operations.find(name => name === data.op);
  const recipient = op === 'send' && typeof data.recipient === 'string' ? data.recipient.trim() : null;
  const periods = op === 'borrow' ? data.periods : null;
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || !op || !positiveInteger(amount) ||
      (op === 'send' && !recipient) || (op === 'open' && amount % termUnit !== 0)) {
    throw new PlayerError(400, 'invalid-amount');
  }
  const signature = JSON.stringify([op, amount, recipient, periods]);
  const tick = Math.floor(now / 1000) * 1000;
  return write(db, () => {
    const previous = db.prepare('SELECT signature,result FROM bank_requests WHERE player=? AND request=?').get(id, requestId);
    if (previous) {
      if (previous.signature !== signature) throw new PlayerError(409, 'request-conflict');
      return JSON.parse(String(previous.result)) as Result;
    }
    const player = readPlayer(db, id);
    if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
    if (player.accessed_at !== null && tick < player.accessed_at + actionDelay) {
      throw new PlayerError(429, 'action-cooldown', player.accessed_at + actionDelay);
    }
    let { cash, bank, term_deposit: term, loan_daily: daily, loan_left: left } = player;
    const payCash = () => { if (amount > cash) throw new PlayerError(409, 'cash-low'); cash -= amount; };
    const payBank = () => { if (amount > bank) throw new PlayerError(409, 'savings-low'); bank -= amount; };
    // The confirmed amount must still be the whole sum, so a stale page cannot settle a different one.
    const whole = (expected: number) => { if (amount !== expected) throw new PlayerError(409, 'amount-changed'); };
    let delta = amount;
    if (op === 'in') { payCash(); bank += amount; }
    else if (op === 'out') { payBank(); cash += amount; delta = -amount; }
    else if (op === 'open') { payCash(); term += amount; }
    else if (op === 'break') { whole(term); term = 0; cash += amount; delta = -amount; }
    else if (op === 'payoff') { whole(daily * left); payBank(); daily = left = 0; delta = -amount; }
    else if (op === 'borrow') {
      if (left) throw new PlayerError(409, 'loan-active');
      const quote = loanQuote(player);
      const plan = quote.plans.find(plan => plan.periods === periods);
      if (!plan) throw new PlayerError(400, 'invalid-amount');
      whole(quote.principal);
      ({ daily, periods: left } = plan);
      bank += amount;
    } else {
      const other = findPlayer(db, recipient!);
      if (!other) throw new PlayerError(409, 'recipient-unknown');
      if (other.id === id) throw new PlayerError(409, 'recipient-self');
      payBank();
      delta = -amount;
      db.prepare('UPDATE players SET bank=bank+? WHERE id=?').run(amount, other.id);
      record(db, other.id, tick, 'ordinary', 'receive', amount, other.bank + amount, player.name);
    }
    if (![cash, bank, term].every(Number.isSafeInteger)) throw new PlayerError(409, 'invalid-amount');
    db.prepare('UPDATE players SET cash=?,bank=?,term_deposit=?,loan_daily=?,loan_left=? WHERE id=?').run(cash, bank, term, daily, left, id);
    const onTerm = op === 'open' || op === 'break';
    record(db, id, tick, onTerm ? 'term' : 'ordinary', op, delta, onTerm ? term : bank, recipient);
    const result: Result = { requestId, op, amount, recipient, doneAt: tick, cash, savings: bank, term };
    db.prepare('INSERT INTO bank_requests VALUES (?,?,?,?)').run(id, requestId, signature, JSON.stringify(result));
    return result;
  });
}
