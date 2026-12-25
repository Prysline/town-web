import type { DatabaseSync } from 'node:sqlite';
import { townDay } from './clock.ts';

export type Account = 'ordinary' | 'term';
export type EntryKind = 'in' | 'out' | 'open' | 'break' | 'send' | 'receive' | 'borrow' | 'payoff' | 'interest' | 'repay';

export function record(db: DatabaseSync, player: number, at: number, account: Account, kind: EntryKind, delta: number, balance: number, party: string | null = null) {
  db.prepare('INSERT INTO bank_entries (player,at,account,kind,party,delta,balance) VALUES (?,?,?,?,?,?,?)')
    .run(player, at, account, kind, party, delta, balance);
}

// The first visit of a JST day settles once, however many days have passed: interest first, then the loan.
// The instalment is taken even when it overdraws the ordinary account.
export function settleDay(db: DatabaseSync, id: number, now: number) {
  const today = townDay(now);
  const row = db.prepare('SELECT bank,term_deposit,loan_daily,loan_left,settled_day FROM players WHERE id=?').get(id) as {
    bank: number; term_deposit: number; loan_daily: number; loan_left: number; settled_day: string | null;
  };
  if (row.settled_day === today) return;
  let { bank, term_deposit: term, loan_left: left } = row;
  if (row.settled_day !== null) {
    const interest = Math.trunc(bank * 5 / 1000);
    if (interest > 0) record(db, id, now, 'ordinary', 'interest', interest, bank += interest);
    const termInterest = Math.trunc(term / 100);
    if (termInterest > 0) record(db, id, now, 'term', 'interest', termInterest, term += termInterest);
    if (left > 0) {
      left -= 1;
      record(db, id, now, 'ordinary', 'repay', -row.loan_daily, bank -= row.loan_daily);
    }
  }
  db.prepare('UPDATE players SET bank=?,term_deposit=?,loan_left=?,loan_daily=?,settled_day=? WHERE id=?')
    .run(bank, term, left, left ? row.loan_daily : 0, today, id);
}
