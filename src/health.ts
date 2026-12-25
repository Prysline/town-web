import type { DatabaseSync } from 'node:sqlite';
import { mealInterval } from './clock.ts';
import { write } from './db.ts';
import { bmi } from './jobs.ts';
import { actionDelay, maxima, PlayerError, readPlayer } from './player.ts';
import type { Player } from './player.ts';

type Range = readonly [number, number] | null;
type Condition = { id: string; name: string; above: number; points: number; experience: Range };
type Illness = { id: string; name: string; below: number; fee: number; experience: Range };

// TOWN 1.40 town_maker.cgi 482-487. The points of 'poor' rise, as the source writes "-= -1".
const conditions: Condition[] = [
  { id: 'best', name: '最佳', above: 98, points: 2, experience: [16, 20] },
  { id: 'good', name: '良好', above: 75, points: 1, experience: [11, 15] },
  { id: 'normal', name: '普通', above: 50, points: 0, experience: [6, 10] },
  { id: 'poor', name: '不佳', above: 30, points: 1, experience: [2, 6] },
  { id: 'bad', name: '差', above: 10, points: -3, experience: [-4, 0] },
  { id: 'worst', name: '極差', above: -Infinity, points: 0, experience: null },
];
// The source quotes 64,000 for a brain tumour but never sets the charge, so treatment was free. Here the quoted fee is charged.
const illnesses: Illness[] = [
  { id: 'cancer', name: '癌症', below: -100, fee: 88_000, experience: null },
  { id: 'tumour', name: '腦腫瘤', below: -70, fee: 64_000, experience: null },
  { id: 'tuberculosis', name: '肺結核', below: -40, fee: 48_000, experience: null },
  { id: 'pneumonia', name: '肺炎', below: -20, fee: 35_000, experience: [-19, -15] },
  { id: 'cold', name: '感冒', below: -10, fee: 28_000, experience: [-13, -9] },
  { id: 'mild-cold', name: '感冒初期', below: 0, fee: 18_000, experience: [-7, -3] },
];
const vaccination = 10_000;
const curedPoints = 50;

// Medicine for one illness is spent without effect on another. A null list treats every illness.
export const cures = {
  any: { name: '各種疾病療效', illnesses: null },
  cold: { name: '感冒療效', illnesses: ['mild-cold', 'cold'] },
  pneumonia: { name: '肺炎療效', illnesses: ['pneumonia'] },
  tuberculosis: { name: '肺結核療效', illnesses: ['tuberculosis'] },
} as const satisfies Record<string, { name: string; illnesses: readonly string[] | null }>;
export type Cure = keyof typeof cures;
export const isCure = (value: unknown): value is Cure => typeof value === 'string' && Object.hasOwn(cures, value);
export const cureNames = (cure: Cure) => cures[cure].illnesses?.map(id => illnesses.find(illness => illness.id === id)!.name) ?? null;
export const curesIllness = (cure: Cure, illness: string | null) =>
  cures[cure].illnesses === null || cures[cure].illnesses.some(id => id === illness);

const hour = 3_600_000;
const hungers: [number, string, number][] = [
  [0, '飽足', 0.8], [2 * hour, '剛好', 1], [12 * hour, '有點餓', 0.9], [24 * hour, '飢餓', 0.7],
  [48 * hour, '很餓', 0.6], [96 * hour, '非常餓', 0.5], [Infinity, '快餓倒了', 0.3],
];
function hunger(player: Player, now: number) {
  const since = player.last_meal_at === null ? mealInterval : now - player.last_meal_at;
  const [, food, foodRate] = hungers.find(([limit]) => since < mealInterval + limit) ?? hungers.at(-1)!;
  return { food, foodRate };
}

function shape(player: Player) {
  const value = bmi(player.height_cm, player.weight_kg);
  const [build, buildRate] = value >= 26 ? ['肥胖', 0.8] as const : value >= 24 ? ['稍胖', 0.95] as const
    : value >= 20 ? ['標準', 1] as const : value >= 18 ? ['偏瘦', 0.95] as const : ['過瘦', 0.8] as const;
  return { build, buildRate };
}

function factors(player: Player, now: number) {
  const values: number[] = JSON.parse(player.abilities);
  const { bodyMax, mindMax } = maxima(values, false);
  const percent = (energy: number, max: number) => Math.trunc(energy / (max || 1) * 100);
  const energy = (percent(player.body_energy, bodyMax) + percent(player.mind_energy, mindMax)) / 2;
  return { energy, fitness: values[9], ...hunger(player, now), ...shape(player) };
}

const conditionOf = (player: Player) => conditions.find(condition => condition.id === player.condition)!;
const illnessOf = (player: Player) => illnesses.find(illness => illness.id === player.illness);
const workRange = (player: Player) => (illnessOf(player) ?? conditionOf(player)).experience;

// Each return to the street sets the condition from the energy just recovered, then moves the illness points.
export function settleHealth(db: DatabaseSync, id: number, now: number) {
  db.prepare('UPDATE players SET last_meal_at=? WHERE id=? AND last_meal_at IS NULL').run(now - mealInterval, id);
  const player = readPlayer(db, id);
  const { energy, fitness, foodRate, buildRate } = factors(player, now);
  const score = (energy + fitness / 100) * foodRate * buildRate;
  const condition = conditions.find(({ above }) => score > above)!;
  const points = player.illness_points + condition.points;
  const illness = illnesses.find(({ below }) => points < below);
  db.prepare('UPDATE players SET condition=?,illness_points=?,illness=? WHERE id=?')
    .run(condition.id, points, illness?.id ?? null, id);
}

export function healthView(player: Player, now: number) {
  const { energy, food, foodRate, build, buildRate } = factors(player, now);
  const illness = illnessOf(player);
  return {
    condition: conditionOf(player).name, illness: illness?.name ?? null, work: workRange(player),
    fee: illness?.fee ?? vaccination, energy, food, foodRate, build, buildRate,
  };
}

export function workExperience(player: Player, random: () => number) {
  const range = workRange(player);
  if (!range) throw new PlayerError(409, player.illness ? 'illness-severe' : 'condition-worst');
  return range[0] + Math.floor(random() * 5);
}

type Treatment = { requestId: string; doneAt: number; treated: string | null; fee: number; cashAfter: number };
export function useHospital(db: DatabaseSync, id: number, data: Record<string, unknown>, now: number): Treatment {
  const { requestId, fee } = data;
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || !Number.isSafeInteger(fee)) {
    throw new PlayerError(400, 'invalid-request');
  }
  const tick = Math.floor(now / 1000) * 1000;
  return write(db, () => {
    const previous = db.prepare('SELECT result FROM player_treatments WHERE player=? AND request=?').get(id, requestId);
    if (previous) {
      const result = JSON.parse(String(previous.result)) as Treatment;
      if (result.fee !== fee) throw new PlayerError(409, 'request-conflict');
      return result;
    }
    const player = readPlayer(db, id);
    if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
    if (player.accessed_at !== null && tick < player.accessed_at + actionDelay) {
      throw new PlayerError(429, 'action-cooldown', player.accessed_at + actionDelay);
    }
    const illness = illnessOf(player);
    // The charge comes from the saved illness. The posted fee only shows what the player agreed to.
    const charge = illness?.fee ?? vaccination;
    if (charge !== fee) throw new PlayerError(409, 'amount-changed');
    if (player.cash < charge) throw new PlayerError(409, 'cash-low');
    const result: Treatment = {
      requestId, doneAt: tick, treated: illness?.name ?? null, fee: charge, cashAfter: player.cash - charge,
    };
    db.prepare('UPDATE players SET cash=?,illness=NULL,illness_points=? WHERE id=?').run(result.cashAfter, curedPoints, id);
    db.prepare('INSERT INTO player_treatments VALUES (?,?,?)').run(id, requestId, JSON.stringify(result));
    return result;
  });
}
