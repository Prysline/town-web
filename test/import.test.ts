import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openTown } from '../src/db.ts';
import { readFacility } from '../src/facility.ts';
import { playerAction, readJobs } from '../src/player.ts';
import { readShop } from '../src/shop.ts';
import { ensureShop, rotateShop } from '../src/shop-content.ts';

// Made-up records in the layout of the original files. Category, unit and effect names are the format's own words in Shift_JIS.
const folder = mkdtempSync(join(tmpdir(), 'town-import-'));
after(() => rmSync(folder, { recursive: true }));
const [meal, uses, days, none] = ['\x90\x48', '\x89\xf1', '\x93\xfa', '\x96\xb3'];
const zeros = (n: number) => Array(n).fill('0');
const item = (category: string, name: string, math: number, price: number, unit: string, stock: number, calories: number) =>
  [category, name, '0', math, ...zeros(5), none, ...zeros(7), price, ...zeros(3), 4, unit, 30, stock, calories, '', '', 5, 'note', '', '', ''];
const job = (no: number, name: string, bmiMin: number, math: number) =>
  [no, name, '0', math, ...zeros(5), bmiMin, '', ...zeros(7), 1000, 1, ...zeros(3), '', '', 10, 10, 1, '', 0, 5];
const files: Record<string, unknown[][]> = {
  'syouhin.dat': [item(meal, 'Test stew', 1, 100, uses, 10, 500), item('Paper', 'Test book', 3, 200, uses, 12, 0), item('Paper', 'Test atlas', 2, 300, days, 3, 0)],
  'job.dat': [job(1, 'Test work', 15, 0), job(2, 'Test study', 0, 50)],
  'gym.dat': [['Test gym', 0, 2, ...zeros(5), 500, none, 0, 30, 8]],
  'school.dat': [['Test class', 0, 4, ...zeros(5), 900, none, 7]],
  'love.dat': [['Test date', 'Fine.', 1, 0, 1, 0, 0, 100, 5, '0']],
};
const source = join(folder, 'town');
const target = join(folder, 'pack');
const write = (name: string, rows: unknown[][]) =>
  writeFileSync(join(source, 'dat_dir', name), Buffer.from('header\n' + rows.map(row => row.join('<>') + '\n').join(''), 'latin1'));
mkdirSync(join(source, 'dat_dir'), { recursive: true });
for (const [name, rows] of Object.entries(files)) write(name, rows);
const convert = (...args: string[]) =>
  spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/convert-town-1.40.ts'), ...args], { encoding: 'utf8' });

test('a broken source writes nothing', () => {
  write('love.dat', [['too', 'short']]);
  const run = convert(source, target);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /love\.dat row 1: expected 10 fields, found 2/);
  assert.equal(existsSync(target), false);
  write('love.dat', files['love.dat']);
  assert.match(convert().stderr, /^Usage: npm run import-original/);
});

test('imported data runs a town, and a default town follows it', () => {
  const run = convert(source, target);
  assert.equal(run.status, 0, run.stderr);
  const items = JSON.parse(readFileSync(join(target, 'items.json'), 'utf8'));
  assert.deepEqual(items.map((x: { name: string; category: string; unit: string }) => [x.name, x.category, x.unit]),
    [['Test stew', '食', '回'], ['Test book', 'Paper', '回'], ['Test atlas', 'Paper', '日']]);
  const db = openTown(':memory:');
  try {
    const noon = Date.parse('2026-12-25T12:00:00+09:00');
    const active = () => db.prepare("SELECT active FROM worlds WHERE id='yu-yu'").get()?.active;
    process.env.TOWN_PACK = join(import.meta.dirname, '../content/default');
    ensureShop(db, noon, () => 0.5);
    assert.equal(active(), 'default-r1');
    const { batchId } = readShopFor();
    process.env.TOWN_PACK = target;
    ensureShop(db, noon, () => 0.5);
    assert.equal(active(), 'town-1.40-r3');
    assert.equal(readShopFor().batchId, batchId);
    rotateShop(db, noon, () => 0.5);
    // The price is three times the listed one, and a fifth of the stock goes on sale.
    assert.deepEqual(readShopFor().offers.map(x => [x.name, x.unitPrice, x.stock]).sort(), [['Test atlas', 900, 1], ['Test book', 600, 2]]);
    assert.deepEqual(readFacility(db, 1, 'dining', noon, () => 0.5).options.map(x => [x.name, x.price, x.stock]), [['Test stew', 300, 2]]);
    assert.deepEqual(readFacility(db, 1, 'gym', noon, () => 0.5).options.map(x => x.abilities), [{ stamina: 2 }]);
    assert.deepEqual(readFacility(db, 1, 'school', noon, () => 0.5).options.map(x => x.abilities), [{ math: 4 }]);
    assert.deepEqual(readJobs(db, 1).list.map(x => [x.name, x.unmet]), [['Test work', ['bmi']], ['Test study', []]]);
    assert.throws(() => playerAction(db, 1, 'job', { no: 1 }, noon, () => 0), /bmi-mismatch/);
    db.exec('UPDATE players SET weight_kg=60');
    playerAction(db, 1, 'job', { no: 1 }, noon, () => 0);
    db.exec('UPDATE players SET weight_kg=40,body_energy=50,mind_energy=50');
    assert.throws(() => playerAction(db, 1, 'work', { requestId: 'thin' }, noon, () => 0), /bmi-mismatch/);

    function readShopFor() {
      db.prepare(`
        INSERT OR IGNORE INTO players (id,name,password_hash,sex,abilities,height_cm,weight_kg,phase)
        VALUES (1,'import','unused','m',?,170,40,'street')
      `).run(JSON.stringify(Array(17).fill(60)));
      return readShop(db, 1, noon).shop;
    }
  } finally {
    db.close();
  }
});
