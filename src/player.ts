import type { DatabaseSync } from 'node:sqlite';
import { abilities } from './abilities.ts';
import { write } from './db.ts';
import { settleDay } from './ledger.ts';
import { healthView, settleHealth, workExperience } from './health.ts';
import { bmi, findJob, jobs, unmet, wageAt } from './jobs.ts';

export const actionDelay = 16_000;
const workDelay = 600_000;
const recoveryTime = 30_000;
// Every new character can take day labour, the first job.
const starter = { bodyCost: 10, mindCost: 10, bmi: 15 };
type Phase = 'new' | 'street' | 'work-result';
type Sex = 'm' | 'f';
export type Player = {
  id: number; name: string; password_hash: string; abilities: string; height_cm: number;
  weight_kg: number; phase: Phase; sex: Sex; job_no: number | null; mastered_no: number | null; cash: number; bank: number;
  term_deposit: number; loan_daily: number; loan_left: number;
  body_energy: number; mind_energy: number; body_at: number | null; mind_at: number | null;
  accessed_at: number | null; worked_at: number | null; experience: number; attendance: number; last_meal_at: number | null;
  condition: string; illness: string | null; illness_points: number;
};
type WorkResult = {
  requestId: string; workedAt: number; nextWorkAt: number;
  jobName: string; level: number; levelUp: boolean; mastered: boolean;
  attendance: number; wage: number; bonus: number; earnings: number;
  experienceGained: number; experience: number; bodyCost: number; mindCost: number;
  bodyEnergy: number; mindEnergy: number; weightKg: number;
};

export class PlayerError extends Error {
  readonly status: number;
  readonly retryAt?: number;
  constructor(status: number, reason: string, retryAt?: number) {
    super(reason);
    this.status = status;
    this.retryAt = retryAt;
  }
}

export function maxima(abilities: number[], working: boolean) {
  const [looks, strength, health, speed, power, arms, legs] = abilities.slice(7, 14);
  const divisor = working ? 4 : 6;
  const body = working
    ? strength / 2 + health / 3 + power / 5 + arms / 8 + legs / 8
    : looks / 12 + strength / 4 + health / 4 + speed / 8 + power / 8 + arms / 8 + legs / 8;
  return {
    bodyMax: Math.trunc(body),
    mindMax: Math.trunc(abilities.slice(0, 7).reduce((sum, value) => sum + value / divisor, 0)),
  };
}

export function rollCharacter(sex: Sex, random: () => number) {
  for (let candidate = 0; candidate < 1000; candidate++) {
    const abilities = Array.from({ length: 17 }, () => 5 + Math.floor(random() * 15));
    const height = sex === 'm' ? 165 + Math.floor(random() * 20) : 150 + Math.floor(random() * 25);
    const weight = sex === 'm' ? 50 + Math.floor(random() * 35) : 48 + Math.floor(random() * 20);
    const { bodyMax, mindMax } = maxima(abilities, false);
    if (bmi(height, weight) >= starter.bmi && bodyMax >= starter.bodyCost && mindMax >= starter.mindCost) {
      return { abilities, height, weight };
    }
  }
  throw new PlayerError(503, 'roll-unavailable');
}

export function readPlayer(db: DatabaseSync, id: number) {
  return db.prepare('SELECT * FROM players WHERE id = ?').get(id) as Player;
}

export function findPlayer(db: DatabaseSync, name: string): Player | undefined {
  return db.prepare('SELECT * FROM players WHERE name = ?').get(name) as Player | undefined;
}

export function createPlayer(db: DatabaseSync, name: string, hash: string, sex: Sex, random: () => number): number {
  if (findPlayer(db, name)) throw new PlayerError(409, 'name-taken');
  const roll = rollCharacter(sex, random);
  return Number(db.prepare(`
    INSERT INTO players (name, password_hash, sex, abilities, height_cm, weight_kg)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(name, hash, sex, JSON.stringify(roll.abilities), roll.height, roll.weight).lastInsertRowid);
}

function jobView(player: Player) {
  const job = findJob(player.job_no);
  return job ? {
    no: job.no, name: job.name, rank: job.rank, level: Math.trunc(player.experience / 100), wage: wageAt(job, player.experience),
    payEvery: job.payEvery, untilPay: job.payEvery - player.attendance % job.payEvery, bodyCost: job.bodyCost, mindCost: job.mindCost,
  } : null;
}

export function readJobs(db: DatabaseSync, id: number) {
  const player = readPlayer(db, id);
  if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
  return {
    current: player.job_no, mastered: findJob(player.mastered_no)?.name ?? null,
    person: { sex: player.sex, heightCm: player.height_cm, bmi: bmi(player.height_cm, player.weight_kg) },
    list: [...jobs().values()].map(job => ({ ...job, unmet: unmet(job, player) })),
  };
}

export function playerView(db: DatabaseSync, id: number, now: number) {
  const player = readPlayer(db, id);
  const values: number[] = JSON.parse(player.abilities);
  const last = db.prepare('SELECT result FROM player_work WHERE player_id = ? ORDER BY rowid DESC LIMIT 1').get(id);
  return {
    name: player.name, streetId: player.phase === 'new' ? null : 'yu-yu', job: jobView(player),
    cash: player.cash, bank: player.bank, term: player.term_deposit,
    assets: player.cash + player.bank + player.term_deposit - player.loan_daily * player.loan_left,
    mastered: findJob(player.mastered_no)?.name ?? null,
    bodyEnergy: player.body_energy, mindEnergy: player.mind_energy,
    ...maxima(values, player.phase === 'work-result'),
    abilities: abilities.map((ability, i) => ({ ...ability, value: values[i] })),
    experience: player.experience, attendance: player.attendance, weightKg: player.weight_kg, heightCm: player.height_cm,
    bmi: bmi(player.height_cm, player.weight_kg), health: healthView(player, now), now, phase: player.phase,
    accessedAt: player.accessed_at,
    nextActionAt: player.accessed_at === null ? null : player.accessed_at + actionDelay,
    nextWorkAt: player.worked_at === null ? null : player.worked_at + workDelay,
    lastWork: last ? JSON.parse(String(last.result)) as WorkResult : null,
  };
}

function recover(player: Player, now: number, working: boolean) {
  const { bodyMax, mindMax } = maxima(JSON.parse(player.abilities), working);
  const restore = (energy: number, savedAt: number | null, max: number) =>
    Math.max(0, Math.min(max, energy + Math.trunc((now - (savedAt ?? now)) / recoveryTime)));
  return {
    bodyEnergy: restore(player.body_energy, player.body_at, bodyMax),
    mindEnergy: restore(player.mind_energy, player.mind_at, mindMax),
  };
}

// Carry the partial recovery step. Saving `now` would let frequent refreshes stop recovery for good.
export function recovery(player: Player, now: number) {
  const carry = (savedAt: number | null) => now - (now - (savedAt ?? now)) % recoveryTime;
  return { ...recover(player, now, false), bodyAt: carry(player.body_at), mindAt: carry(player.mind_at) };
}

export function playerAction(
  db: DatabaseSync, id: number, action: 'enter' | 'job' | 'work' | 'return' | 'refresh',
  data: Record<string, unknown>, now: number, random: () => number,
) {
  const tick = Math.floor(now / 1000) * 1000;
  return write(db, () => {
    const player = readPlayer(db, id);
    const { requestId } = data;
    if (action === 'work') {
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) {
        throw new PlayerError(400, 'invalid-request');
      }
      const prior = db.prepare('SELECT result FROM player_work WHERE player_id = ? AND request_id = ?').get(id, requestId);
      if (prior) return { player: playerView(db, id, now), lastWork: JSON.parse(String(prior.result)) as WorkResult };
    }
    const chosen = action === 'job' && typeof data.no === 'number' ? findJob(data.no) : undefined;
    if (action === 'job' && !chosen) throw new PlayerError(400, 'invalid-request');

    const phase = action === 'enter' ? 'new' : action === 'return' ? 'work-result' : 'street';
    if (player.phase !== phase) throw new PlayerError(409, 'invalid-phase');
    if (player.accessed_at !== null && tick < player.accessed_at + actionDelay) {
      throw new PlayerError(429, 'action-cooldown', player.accessed_at + actionDelay);
    }
    if (action === 'enter' || action === 'return' || action === 'refresh') {
      settleDay(db, id, tick);
      const { bodyEnergy, mindEnergy, bodyAt, mindAt } = recovery(player, tick);
      db.prepare(`
        UPDATE players SET phase = 'street', accessed_at = ?, body_at = ?, mind_at = ?,
          body_energy = ?, mind_energy = ?, assets_snapshot = cash + bank + term_deposit - loan_daily * loan_left WHERE id = ?
      `).run(tick, bodyAt, mindAt, bodyEnergy, mindEnergy, id);
      settleHealth(db, id, tick);
    } else if (chosen) {
      // Re-selecting the current job is a no-op, so a retried request cannot reset progress.
      if (player.job_no !== chosen.no) {
        const failed = unmet(chosen, player);
        if (failed.length) throw new PlayerError(409, failed[0] === 'bmi' ? 'bmi-mismatch' : 'job-unqualified');
        db.prepare('UPDATE players SET job_no = ?, experience = 0, attendance = 0 WHERE id = ?').run(chosen.no, id);
      }
    } else {
      const lastWork = work(db, player, String(requestId), tick, random);
      return { player: playerView(db, id, now), lastWork };
    }
    return { player: playerView(db, id, now) };
  });
}

function work(db: DatabaseSync, player: Player, requestId: string, now: number, random: () => number): WorkResult {
  const job = findJob(player.job_no);
  if (!job) throw new PlayerError(409, 'job-required');
  if (player.worked_at !== null && now < player.worked_at + workDelay) {
    throw new PlayerError(429, 'work-cooldown', player.worked_at + workDelay);
  }
  const failed = unmet(job, player);
  // Work checks abilities and build only. Height, sex and the mastered job matter when taking the job.
  if (failed.some(id => Object.hasOwn(job.requires, id))) throw new PlayerError(409, 'ability-low');
  // Source checks the saved body/mind values before recovering either one.
  if (player.body_energy < job.bodyCost) throw new PlayerError(409, 'body-energy-low');
  if (player.mind_energy < job.mindCost) throw new PlayerError(409, 'mind-energy-low');
  if (failed.includes('bmi')) throw new PlayerError(409, 'bmi-mismatch');
  const experienceGained = workExperience(player, random);
  const recovered = recover(player, now, true);
  const experience = player.experience + experienceGained;
  const level = Math.trunc(experience / 100);
  const levelUp = level > Math.trunc(player.experience / 100);
  const mastered = levelUp && level >= 15 && player.mastered_no !== job.no;
  const wage = wageAt(job, experience);
  const bonus = levelUp ? Math.trunc(wage * job.bonus) : 0;
  const attendance = player.attendance + 1;
  const result: WorkResult = {
    requestId, workedAt: now, nextWorkAt: now + workDelay, jobName: job.name, level, levelUp, mastered,
    attendance, wage, bonus, earnings: bonus + (attendance % job.payEvery === 0 ? Math.trunc(wage * job.payEvery) : 0),
    experienceGained, experience, bodyCost: job.bodyCost, mindCost: job.mindCost,
    bodyEnergy: recovered.bodyEnergy - job.bodyCost, mindEnergy: recovered.mindEnergy - job.mindCost,
    weightKg: Number((Number(player.weight_kg.toFixed(1)) - job.bodyCost / 100).toFixed(1)),
  };
  db.prepare(`
    UPDATE players SET phase = 'work-result', worked_at = ?, cash = cash + ?, attendance = ?,
      experience = ?, body_energy = ?, mind_energy = ?, body_at = ?, mind_at = ?, weight_kg = ?, mastered_no = ? WHERE id = ?
  `).run(now, result.earnings, attendance, experience, result.bodyEnergy, result.mindEnergy,
    now, now, result.weightKg, mastered ? job.no : player.mastered_no, player.id);
  db.prepare('INSERT INTO player_work VALUES (?, ?, ?)').run(player.id, requestId, JSON.stringify(result));
  return result;
}
