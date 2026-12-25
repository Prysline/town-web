import type { DatabaseSync } from 'node:sqlite';
import { abilities, abilityIndex } from './abilities.ts';
import { mealInterval } from './clock.ts';
import { write } from './db.ts';
import { cures, curesIllness } from './health.ts';
import { actionDelay, maxima, PlayerError, readPlayer } from './player.ts';
import { itemActions } from './shop.ts';

type UseResult = {
  requestId: string; usedAt: number; itemId: string; itemRevisionId: string; name: string;
  changes: { id: string; name: string; before: number; after: number }[];
  cures: { name: string; amount: number; effective: boolean }[];
  bodyCost: number; mindCost: number; bodyEnergy: number; mindEnergy: number;
  weightBefore: number; weightAfter: number; heightBefore: number; heightAfter: number;
  remainingUses: number | null; nextUseAt: number | null;
};

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

export function itemRequest({ requestId, itemId, itemRevisionId }: Record<string, unknown>) {
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) ||
      !identifier(itemId) || !identifier(itemRevisionId)) throw new PlayerError(400, 'invalid-request');
  return { requestId, itemId, itemRevisionId };
}

export function useItem(db: DatabaseSync, id: number, data: Record<string, unknown>, now: number): UseResult {
  const { requestId, itemId, itemRevisionId } = itemRequest(data);
  const tick = Math.floor(now / 1000) * 1000;
  return write(db, () => {
    const previous = db.prepare('SELECT item,revision,result FROM player_item_uses WHERE player=? AND request=?')
      .get(id, requestId);
    if (previous) {
      if (previous.item !== itemId || previous.revision !== itemRevisionId) throw new PlayerError(409, 'request-conflict');
      return JSON.parse(String(previous.result)) as UseResult;
    }
    const player = readPlayer(db, id);
    if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
    if (player.accessed_at !== null && tick < player.accessed_at + actionDelay) {
      throw new PlayerError(429, 'action-cooldown', player.accessed_at + actionDelay);
    }
    const held = db.prepare(`
      SELECT p.uses,p.expires_at,i.name,i.effects,i.use_interval_minutes,i.body_cost,i.mind_cost,i.calories,i.is_meal,
        (SELECT max(last_used_at) FROM player_items WHERE player=p.player AND item=p.item) AS last_used_at
      FROM player_items p JOIN item_definitions i ON (i.id,i.revision)=(p.item,p.revision)
      WHERE p.player=? AND p.item=? AND p.revision=?
    `).get(id, itemId, itemRevisionId) as {
      uses: number | null; expires_at: number | null; name: string; effects: string;
      use_interval_minutes: number; body_cost: number; mind_cost: number; calories: number; is_meal: number; last_used_at: number | null;
    } | undefined;
    if (!held) throw new PlayerError(409, 'item-not-held');
    if (held.expires_at !== null && held.expires_at <= now) throw new PlayerError(409, 'item-expired');
    const actions = itemActions(db, held.effects);
    if (!actions.length && !held.calories) throw new PlayerError(409, 'item-no-effect');
    if (held.is_meal && player.last_meal_at !== null && tick < player.last_meal_at + mealInterval) {
      throw new PlayerError(429, 'dining-cooldown', player.last_meal_at + mealInterval);
    }
    // Revisions of one item share the interval, so holding two versions cannot bypass it.
    const interval = held.use_interval_minutes * 60_000;
    if (held.last_used_at !== null && tick < held.last_used_at + interval) {
      throw new PlayerError(429, 'item-cooldown', held.last_used_at + interval);
    }
    // Like work, the source checks the saved energy without recovering it first.
    if (player.body_energy < held.body_cost) throw new PlayerError(409, 'body-energy-low');
    if (player.mind_energy < held.mind_cost) throw new PlayerError(409, 'mind-energy-low');

    const before: number[] = JSON.parse(player.abilities);
    const after = [...before];
    const restored = { 'restore-body-energy': 0, 'restore-mind-energy': 0 };
    let weight = player.weight_kg + held.calories / 1000;
    let height = player.height_cm;
    const treated: UseResult['cures'] = [];
    for (const { action, ability, cure, amount } of actions) {
      if (action === 'change-ability') after[abilityIndex(ability)] += amount;
      else if (action === 'change-weight') weight += amount;
      else if (action === 'change-height') height += amount;
      else if (action === 'treat-illness') treated.push({ name: cures[cure!].name, amount, effective: curesIllness(cure!, player.illness) });
      else restored[action] += amount;
    }
    const { bodyMax, mindMax } = maxima(after, false);
    const settle = (energy: number, cost: number, gain: number, max: number) =>
      gain ? Math.max(energy - cost, Math.min(max, energy - cost + gain)) : energy - cost;
    const remainingUses = held.uses === null ? null : held.uses - 1;
    const result: UseResult = {
      requestId, usedAt: tick, itemId, itemRevisionId, name: held.name,
      changes: abilities.flatMap(({ id, name }, i) =>
        before[i] === after[i] ? [] : [{ id, name, before: before[i], after: after[i] }]),
      cures: treated,
      bodyCost: held.body_cost, mindCost: held.mind_cost,
      bodyEnergy: settle(player.body_energy, held.body_cost, restored['restore-body-energy'], bodyMax),
      mindEnergy: settle(player.mind_energy, held.mind_cost, restored['restore-mind-energy'], mindMax),
      weightBefore: player.weight_kg, weightAfter: Math.max(0.1, Number(weight.toFixed(1))),
      heightBefore: player.height_cm, heightAfter: Math.max(1, height),
      remainingUses, nextUseAt: remainingUses === 0 || !Math.max(interval, held.is_meal * mealInterval) ? null
        : tick + Math.max(interval, held.is_meal * mealInterval),
    };
    db.prepare(`
      UPDATE players SET abilities=?,body_energy=?,mind_energy=?,weight_kg=?,height_cm=?,
        last_meal_at=CASE WHEN ? THEN ? ELSE last_meal_at END,illness_points=illness_points+? WHERE id=?
    `).run(JSON.stringify(after), result.bodyEnergy, result.mindEnergy, result.weightAfter, result.heightAfter, held.is_meal, tick,
      treated.reduce((sum, cure) => sum + (cure.effective ? cure.amount : 0), 0), id);
    if (remainingUses === 0) {
      db.prepare('DELETE FROM player_items WHERE player=? AND item=? AND revision=?').run(id, itemId, itemRevisionId);
    } else {
      db.prepare('UPDATE player_items SET uses=?,last_used_at=? WHERE player=? AND item=? AND revision=?')
        .run(remainingUses, tick, id, itemId, itemRevisionId);
    }
    db.prepare('INSERT INTO player_item_uses VALUES (?,?,?,?,?)')
      .run(id, requestId, itemId, itemRevisionId, JSON.stringify(result));
    return result;
  });
}
