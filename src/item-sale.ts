import type { DatabaseSync } from 'node:sqlite';
import { write } from './db.ts';
import { itemRequest } from './item-use.ts';
import { PlayerError, readPlayer } from './player.ts';
import { day } from './shop.ts';

type SaleResult = {
  requestId: string; soldAt: number; itemId: string; itemRevisionId: string; name: string;
  remainingUses: number | null; remainingMs: number | null; amount: number; cashAfter: number;
};

// Sells the whole holding for its average purchase value times what is left, as the source does.
export function sellItem(db: DatabaseSync, id: number, data: Record<string, unknown>, now: number): SaleResult {
  const { requestId, itemId, itemRevisionId } = itemRequest(data);
  return write(db, () => {
    const previous = db.prepare('SELECT item,revision,result FROM player_sales WHERE player=? AND request=?').get(id, requestId);
    if (previous) {
      if (previous.item !== itemId || previous.revision !== itemRevisionId) throw new PlayerError(409, 'request-conflict');
      return JSON.parse(String(previous.result)) as SaleResult;
    }
    const player = readPlayer(db, id);
    if (player.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
    const held = db.prepare(`
      SELECT p.uses,p.expires_at,p.unit_value,i.name FROM player_items p
      JOIN item_definitions i ON (i.id,i.revision)=(p.item,p.revision) WHERE p.player=? AND p.item=? AND p.revision=?
    `).get(id, itemId, itemRevisionId) as { uses: number | null; expires_at: number | null; unit_value: number; name: string } | undefined;
    if (!held) throw new PlayerError(409, 'item-not-held');
    if (held.expires_at !== null && held.expires_at <= now) throw new PlayerError(409, 'item-expired');
    const remainingMs = held.expires_at === null ? null : held.expires_at - now;
    const amount = Math.floor(held.unit_value * (held.uses ?? remainingMs! / day));
    const result: SaleResult = {
      requestId, soldAt: now, itemId, itemRevisionId, name: held.name,
      remainingUses: held.uses, remainingMs, amount, cashAfter: player.cash + amount,
    };
    db.prepare('UPDATE players SET cash=? WHERE id=?').run(result.cashAfter, id);
    db.prepare('DELETE FROM player_items WHERE player=? AND item=? AND revision=?').run(id, itemId, itemRevisionId);
    db.prepare('INSERT INTO player_sales VALUES (?,?,?,?,?)').run(id, requestId, itemId, itemRevisionId, JSON.stringify(result));
    return result;
  });
}
