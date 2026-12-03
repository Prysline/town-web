import { readFileSync, writeSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { editContent, seed, snapshot } from './content.ts';
import { nonBlank, openTown, positiveInteger } from './db.ts';
import { purchase } from './trade.ts';
import type { Stage } from './trade.ts';

const profiles = new Map([
  ['w1-ada', { world: 'W1', buyer: 'ada', editor: false }],
  ['w1-bea', { world: 'W1', buyer: 'bea', editor: false }],
  ['w1-editor', { world: 'W1', buyer: 'ada', editor: true }],
  ['w2-ada', { world: 'W2', buyer: 'ada', editor: false }],
  ['w2-editor', { world: 'W2', buyer: 'ada', editor: true }],
]);
const contentCommands = new Set(['clone', 'product', 'job', 'catalog', 'publish', 'activate']);
const faults = new Set(['after-debit', 'after-stock', 'after-holding', 'before-commit', 'after-commit']);

const [path, command, profileId, payload] = process.argv.slice(2);
const fault = process.env.TOWN_TEST_FAULT;
const result = run();
console.log(JSON.stringify(result));
if (!result.ok) process.exitCode = 1;

function run() {
  if (!nonBlank(path) || !['seed', 'inspect', 'buy'].includes(command) && !contentCommands.has(command) ||
      fault !== undefined && (command !== 'buy' || !faults.has(fault))) {
    return { ok: false, reason: 'invalid-request' };
  }
  let data: Record<string, unknown>;
  try {
    const raw: unknown = command === 'inspect' ? {} : JSON.parse(payload ??
      (command === 'seed' && profileId === undefined ? '{}' : readFileSync(0, 'utf8')));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'invalid-request' };
    data = raw as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'invalid-request' };
  }
  const profile = profiles.get(profileId);
  if (command !== 'seed' && command !== 'inspect' &&
      (!profile || data.world !== undefined && data.world !== profile.world ||
      contentCommands.has(command) && !profile.editor)) return { ok: false, reason: 'forbidden' };
  let db: DatabaseSync | undefined;
  try {
    db = openTown(path, command === 'inspect');
    if (command === 'seed') {
      const { stock = 2, balance = 250 } = data;
      if (!(stock === 0 || positiveInteger(stock)) || !(balance === 0 || positiveInteger(balance))) {
        return { ok: false, reason: 'invalid-request' };
      }
      return seed(db, stock, balance);
    }
    if (command === 'inspect') return snapshot(db);
    if (!profile) return { ok: false, reason: 'forbidden' };
    if (command !== 'buy') return editContent(db, profile.world, command, data);
    const { product, request, quantity, version } = data;
    if (!nonBlank(product) || !nonBlank(request) || !positiveInteger(quantity) || !nonBlank(version)) {
      return { ok: false, reason: 'invalid-request' };
    }
    return purchase(db, { world: profile.world, buyer: profile.buyer, product, request, quantity, version }, observe);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return { ok: false, reason: 'storage-unavailable' };
  } finally {
    db?.close();
  }
}

function observe(stage: Stage): void {
  if (fault !== stage) return;
  if (stage === 'before-commit' || stage === 'after-commit') {
    writeSync(2, `TOWN_PAUSED ${stage}\n`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
    throw new Error('Test pause expired without termination');
  }
  throw new Error(`Test fault at ${stage}`);
}
