import type { DatabaseSync } from 'node:sqlite';
import { abilities } from './abilities.ts';
import { loadCourses, loadMeals, loadTraining } from './content-pack.ts';
import { mealInterval, townDay } from './clock.ts';
import { write } from './db.ts';
import { actionDelay, maxima, PlayerError, readPlayer, recovery } from './player.ts';

export type FacilityKind = 'dining' | 'gym' | 'school';
export type Option = {
  no: number; name: string; price: number; abilities: Record<string, number>;
  stock?: number; calories?: number; intervalMinutes?: number; bodyCost?: number; mindCost?: number;
};
type Result = {
  requestId: string; doneAt: number; kind: FacilityKind; no: number; name: string; price: number; cashAfter: number;
  changes: { id: string; name: string; before: number; after: number }[];
  bodyCost: number; mindCost: number; bodyEnergy: number; mindEnergy: number;
  weightBefore: number; weightAfter: number; nextAt: number;
};

const world = 'yu-yu';
const day = 86_400_000;
const dayStart = (now: number) => Date.parse(townDay(now) + 'T00:00:00+09:00');

// The first visitor of a JST day draws the menu that every player shares.
function menu(db: DatabaseSync, now: number, random: () => number) {
  const today = townDay(now);
  const { dailyMeals, meals } = loadMeals();
  const known = new Set(meals.map(meal => meal.no));
  // A menu drawn from another pack is drawn again.
  const read = () => db.prepare('SELECT no,quantity FROM dining_menu WHERE world=? AND day=? ORDER BY position').all(world, today)
    .filter(row => known.has(Number(row.no)));
  if (!read().length) {
    for (let i = meals.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [meals[i], meals[j]] = [meals[j], meals[i]];
    }
    write(db, () => {
      if (read().length) return;
      db.prepare('DELETE FROM dining_menu WHERE world=? AND day=?').run(world, today);
      const add = db.prepare('INSERT INTO dining_menu VALUES (?,?,?,?,?)');
      meals.slice(0, dailyMeals).forEach((meal, position) => add.run(world, today, position, meal.no, meal.stock));
    });
  }
  return read() as { no: number; quantity: number }[];
}

function options(db: DatabaseSync, kind: FacilityKind, now: number, random: () => number): Option[] {
  if (kind === 'gym') return loadTraining();
  if (kind === 'school') return loadCourses();
  const meals = new Map(loadMeals().meals.map(meal => [meal.no, meal]));
  return menu(db, now, random).map(({ no, quantity }) => ({ ...meals.get(no)!, stock: quantity }));
}

type Timers = { last_meal_at: number | null; next_training_at: number | null; school_day: string | null };
function nextTime(kind: FacilityKind, timers: Timers, now: number): number | null {
  const at = kind === 'dining' ? timers.last_meal_at === null ? null : timers.last_meal_at + mealInterval
    : kind === 'gym' ? timers.next_training_at
      : timers.school_day === townDay(now) ? dayStart(now) + day : null;
  return at !== null && at > now ? at : null;
}

const timers = (db: DatabaseSync, id: number) =>
  db.prepare('SELECT last_meal_at,next_training_at,school_day FROM players WHERE id=?').get(id) as Timers;

export function readFacility(db: DatabaseSync, id: number, kind: FacilityKind, now: number, random: () => number) {
  const player = readPlayer(db, id);
  if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
  const { bodyEnergy, mindEnergy } = recovery(player, now);
  return {
    kind, now, cash: player.cash, bodyEnergy, mindEnergy, ...maxima(JSON.parse(player.abilities), false),
    weightKg: player.weight_kg, nextAt: nextTime(kind, timers(db, id), now), options: options(db, kind, now, random),
  };
}

export function useFacility(
  db: DatabaseSync, id: number, kind: FacilityKind, data: Record<string, unknown>, now: number, random: () => number,
): Result {
  const { requestId, no } = data;
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || !Number.isSafeInteger(no)) {
    throw new PlayerError(400, 'invalid-request');
  }
  const tick = Math.floor(now / 1000) * 1000;
  const available = options(db, kind, now, random);
  return write(db, () => {
    const previous = db.prepare('SELECT kind,choice,result FROM player_activities WHERE player=? AND request=?').get(id, requestId);
    if (previous) {
      if (previous.kind !== kind || previous.choice !== no) throw new PlayerError(409, 'request-conflict');
      return JSON.parse(String(previous.result)) as Result;
    }
    const player = readPlayer(db, id);
    if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
    if (player.accessed_at !== null && tick < player.accessed_at + actionDelay) {
      throw new PlayerError(429, 'action-cooldown', player.accessed_at + actionDelay);
    }
    const option = available.find(option => option.no === no);
    if (!option) throw new PlayerError(409, 'not-offered');
    const wait = nextTime(kind, timers(db, id), tick);
    if (wait) throw new PlayerError(429, `${kind}-cooldown`, wait);
    // Entering a facility recovers energy in the source, so the check uses the recovered values.
    const energy = recovery(player, tick);
    const { bodyCost = 0, mindCost = 0, calories = 0 } = option;
    if (energy.bodyEnergy < bodyCost) throw new PlayerError(409, 'body-energy-low');
    if (energy.mindEnergy < mindCost) throw new PlayerError(409, 'mind-energy-low');
    if (player.cash < option.price) throw new PlayerError(409, 'cash-low');
    if (kind === 'dining' && !db.prepare(`
      UPDATE dining_menu SET quantity=quantity-1 WHERE world=? AND day=? AND no=? AND quantity>0
    `).run(world, townDay(now), option.no).changes) throw new PlayerError(409, 'sold-out');

    const before: number[] = JSON.parse(player.abilities);
    const after = before.map((value, i) => value + (option.abilities[abilities[i].id] ?? 0));
    const weightAfter = Number((player.weight_kg + calories / 1000 - bodyCost / 100).toFixed(1));
    const nextAt = kind === 'dining' ? tick + mealInterval
      : kind === 'gym' ? tick + (option.intervalMinutes ?? 0) * 60_000 : dayStart(now) + day;
    const result: Result = {
      requestId, doneAt: tick, kind, no: option.no, name: option.name, price: option.price, cashAfter: player.cash - option.price,
      changes: abilities.flatMap(({ id, name }, i) =>
        before[i] === after[i] ? [] : [{ id, name, before: before[i], after: after[i] }]),
      bodyCost, mindCost, bodyEnergy: energy.bodyEnergy - bodyCost, mindEnergy: energy.mindEnergy - mindCost,
      weightBefore: player.weight_kg, weightAfter, nextAt,
    };
    db.prepare(`
      UPDATE players SET cash=?,abilities=?,weight_kg=?,body_energy=?,mind_energy=?,body_at=?,mind_at=? WHERE id=?
    `).run(result.cashAfter, JSON.stringify(after), weightAfter, result.bodyEnergy, result.mindEnergy, energy.bodyAt, energy.mindAt, id);
    if (kind === 'dining') db.prepare('UPDATE players SET last_meal_at=? WHERE id=?').run(tick, id);
    else if (kind === 'gym') db.prepare('UPDATE players SET next_training_at=? WHERE id=?').run(nextAt, id);
    else db.prepare('UPDATE players SET school_day=? WHERE id=?').run(townDay(now), id);
    db.prepare('INSERT INTO player_activities VALUES (?,?,?,?,?)').run(id, requestId, kind, option.no, JSON.stringify(result));
    return result;
  });
}
