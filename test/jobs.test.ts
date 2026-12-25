import './default-pack.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openTown } from '../src/db.ts';
import { jobs, unmet as unmetBy } from '../src/jobs.ts';
import { playerAction, readJobs } from '../src/player.ts';

const noon = Date.parse('2026-12-25T12:00:00+09:00');
const minute = 60_000;

function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,cash,body_energy,mind_energy)
    VALUES ('worker','unused','m',?,170,60,'street',0,900,900)
  `).run(JSON.stringify(Array(17).fill(900)));
  const set = (sql: string) => db.exec('UPDATE players SET ' + sql);
  const row = () => ({ ...db.prepare('SELECT * FROM players').get() }) as Record<string, number | string | null>;
  let n = 0;
  const take = (no: number, now = noon) => playerAction(db, 1, 'job', { no }, now, () => 0).player;
  // The random value 0 gives 6 points of experience.
  const work = (now: number) => {
    set("phase='street',body_energy=900,mind_energy=900,weight_kg=60");
    return playerAction(db, 1, 'work', { requestId: `work-${++n}` }, now, () => 0).lastWork!;
  };
  return { db, set, row, take, work };
}

// Bookshop clerk: 4500 a shift, paid every 5 shifts, 8 body and 16 mind energy, raise 8, bonus 10.
const clerk = 1004;
const named = (name: string) => [...jobs().values()].find(job => job.name === name)!;

test('the directory lists all 15 jobs and names each unmet condition', t => {
  const { db, set } = setup(t);
  const unmet = (name: string) => readJobs(db, 1).list.find(job => job.name === name)!.unmet;
  assert.equal(readJobs(db, 1).list.length, 15);
  assert.deepEqual(unmet('書店店員'), []);
  assert.deepEqual(unmet('書店店長'), ['mastered']);
  set(`abilities='${JSON.stringify([44, ...Array(16).fill(900)])}'`);
  assert.deepEqual(unmet('書店店員'), ['japanese']);
  // The default jobs set no limits on build, height or sex. Imported and future jobs may.
  const limited = { ...named('書店店員'), bmiMin: 15, bmiMax: 24, heightMin: 175, sex: 'f' as const };
  const person = { abilities: JSON.stringify(Array(17).fill(900)), height_cm: 170, weight_kg: 40, sex: 'm', mastered_no: null };
  assert.deepEqual(unmetBy(limited, person), ['bmi', 'height', 'sex']);
  assert.deepEqual(unmetBy(limited, { ...person, height_cm: 175, weight_kg: 60, sex: 'f' }), []);
});

test('taking a job checks its conditions, and only a real change resets progress', t => {
  const { set, row, take } = setup(t);
  assert.throws(() => take(named('書店店長').no), /job-unqualified/);
  assert.throws(() => take(999), /invalid-request/);
  assert.equal(row().job_no, null);
  assert.equal(take(clerk).job?.name, '書店店員');
  set('experience=250,attendance=7');
  take(clerk);
  assert.deepEqual([row().experience, row().attendance], [250, 7]);
  take(1);
  assert.deepEqual([row().job_no, row().experience, row().attendance], [1, 0, 0]);
});

test('wages wait for the pay cycle, and a level raises the wage and pays a bonus', t => {
  const { set, row, take, work } = setup(t);
  take(clerk);
  const pay = [0, 1, 2, 3, 4].map(i => work(noon + i * 10 * minute).earnings);
  assert.deepEqual(pay, [0, 0, 0, 0, 22_500]);
  assert.equal(row().cash, 22_500);
  assert.equal(row().weight_kg, 59.9);
  set('experience=95,attendance=5');
  const raised = work(noon + 60 * minute);
  assert.deepEqual([raised.level, raised.levelUp, raised.mastered, raised.wage, raised.bonus, raised.earnings], [1, true, false, 4860, 48_600, 48_600]);
  assert.equal(row().cash, 71_100);
});

test('level 15 masters the job and opens the next one', t => {
  const { set, row, take, work } = setup(t);
  take(clerk);
  set('experience=1495');
  const result = work(noon);
  assert.deepEqual([result.level, result.mastered, row().mastered_no], [15, true, clerk]);
  set("phase='street'");
  const manager = named('書店店長');
  assert.equal(take(manager.no, noon + minute).job?.no, manager.no);
  assert.equal(row().mastered_no, clerk);
});

test('work refuses a worker who no longer meets the abilities or energy', t => {
  const { db, set, row, take } = setup(t);
  take(clerk);
  const refused = (reason: RegExp) => {
    const before = row();
    assert.throws(() => playerAction(db, 1, 'work', { requestId: 'no' }, noon, () => 0), reason);
    assert.deepEqual(row(), before);
  };
  set('body_energy=7');
  refused(/body-energy-low/);
  set('body_energy=8,mind_energy=15');
  refused(/mind-energy-low/);
  set(`mind_energy=16,abilities='${JSON.stringify(Array(17).fill(10))}'`);
  refused(/ability-low/);
});
