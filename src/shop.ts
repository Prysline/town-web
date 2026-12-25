import type { DatabaseSync } from 'node:sqlite';
import { abilities } from './abilities.ts';
import { mealInterval } from './clock.ts';
import { positiveInteger } from './db.ts';
import { cureNames, cures } from './health.ts';
import { PlayerError } from './player.ts';
import { settingsVersion, shopId, shopWorld } from './shop-content.ts';
import type { Effect, EffectReference } from './shop-content.ts';
import { writePurchase } from './trade.ts';
import type { Stage } from './trade.ts';

export const day = 86_400_000;
type Item = {
  itemId: string; itemRevisionId: string; name: string; description: string;
  categoryId: string; categoryName: string; durabilityKind: 'uses' | 'days'; baseDurability: number;
  useIntervalMinutes: number; bodyCost: number; mindCost: number; calories: number; isMeal: boolean;
  effects: { id: string; name: string; amount: number; illnesses?: string[] | null }[]; usable: boolean;
};
type Offer = Item & { offerId: string; unitPrice: number; stock: number };
type Holding = Item & { remainingUses: number | null; expiresAt: number | null; remainingMs: number | null; nextUseAt: number | null; acquiredAt: number; unitValue: number; definitionOrder: number };
type Selection = { offerId: string; quantity: number };
type Batch = { batchId: number; contentVersion: string };
type Settings = { max_kinds: number; multiplier: number; refill_at_limit: number };
type Capacity = { used: number; max: number };
const itemColumns = `
  i.id AS itemId, i.revision AS itemRevisionId, i.name, i.description,
  c.id AS categoryId, c.name AS categoryName, i.kind AS durabilityKind, i.base AS baseDurability,
  i.use_interval_minutes AS useIntervalMinutes, i.body_cost AS bodyCost, i.mind_cost AS mindCost, i.calories, i.is_meal AS isMeal, i.effects
`;

// A stored effect revision never changes, so each database reads it once.
const effectCache = new WeakMap<DatabaseSync, Map<string, Effect>>();

export function itemActions(db: DatabaseSync, references: string) {
  let known = effectCache.get(db);
  if (!known) effectCache.set(db, known = new Map());
  return (JSON.parse(references) as EffectReference[]).flatMap(({ id, revision, values }) => {
    const key = `${id}/${revision}`;
    let effect = known.get(key);
    if (!effect) {
      const stored = db.prepare('SELECT definition FROM item_effects WHERE id=? AND revision=?').get(id, revision);
      effect = JSON.parse(String(stored?.definition)) as Effect;
      known.set(key, effect);
    }
    return effect.actions.map(({ action, ability, cure, parameter }) => ({ action, ability, cure, amount: values[parameter] }));
  });
}

function withEffects<T extends Item>(db: DatabaseSync, item: T): T {
  const actions = itemActions(db, String(item.effects));
  const effects: Item['effects'] = abilities.map(({ id, name }) => ({
    id, name, amount: actions.reduce((sum, x) => sum + (x.ability === id ? x.amount : 0), 0),
  }));
  for (const [id, name, action] of [['weight', '體重', 'change-weight'], ['height', '身高', 'change-height']]) {
    effects.push({ id, name, amount: actions.reduce((sum, x) => sum + (x.action === action ? x.amount : 0), 0) });
  }
  for (const { cure, amount } of actions) {
    if (cure) effects.push({ id: 'cure', name: cures[cure].name, amount, illnesses: cureNames(cure) });
  }
  return { ...item, effects: effects.filter(effect => effect.amount !== 0), isMeal: Boolean(item.isMeal), usable: actions.length > 0 || item.calories > 0 };
}

function remaining(item?: Holding) {
  return item?.remainingUses ?? item?.remainingMs ?? 0;
}
function unit(item: Pick<Item, 'baseDurability' | 'durabilityKind'>) {
  return item.baseDurability * (item.durabilityKind === 'days' ? day : 1);
}
function key(item: Pick<Item, 'itemId' | 'itemRevisionId'>) {
  return `${item.itemId}/${item.itemRevisionId}`;
}

function capacityShortfall(capacity: Capacity, settings: Settings, additions: number, hasRefill: boolean) {
  const free = Math.max(0, capacity.max - capacity.used);
  const refillShortfall = hasRefill && !settings.refill_at_limit && free === 0 ? 1 : 0;
  return Math.max(0, additions - free, refillShortfall);
}

function readState(db: DatabaseSync, player: number, now: number) {
  const owner = db.prepare('SELECT cash,phase,last_meal_at FROM players WHERE id=?').get(player);
  if (!owner) throw new PlayerError(401, 'unauthenticated');
  const cash = Number(owner.cash);
  const settings = db.prepare('SELECT * FROM item_settings WHERE revision=?').get(settingsVersion) as Settings;
  const batch = db.prepare(`
    SELECT id AS batchId, content_version AS contentVersion FROM shop_batches WHERE world=? ORDER BY id DESC LIMIT 1
  `).get(shopWorld) as Batch;
  const items = (db.prepare(`
    SELECT ${itemColumns}, p.uses AS remainingUses,p.expires_at AS expiresAt,p.acquired_at AS acquiredAt,p.unit_value AS unitValue,i.rowid AS definitionOrder,
      (SELECT max(last_used_at) FROM player_items WHERE player=p.player AND item=p.item)
        + i.use_interval_minutes * 60000 AS nextUseAt,
      CASE WHEN p.expires_at IS NOT NULL THEN p.expires_at - ? END AS remainingMs
    FROM player_items p JOIN item_definitions i ON (i.id,i.revision)=(p.item,p.revision)
    JOIN item_categories c ON (c.id,c.revision)=(i.category,i.category_revision)
    WHERE p.player=? AND (p.uses>0 OR p.expires_at>?) ORDER BY p.acquired_at,i.id,i.revision
  `).all(now, player, now) as Holding[]).map(item => withEffects(db, item));
  if (owner.last_meal_at !== null) {
    for (const item of items) if (item.isMeal) item.nextUseAt = Math.max(item.nextUseAt ?? 0, Number(owner.last_meal_at) + mealInterval);
  }
  const held = new Map(items.map(item => [key(item), item]));
  const capacity = { used: items.length, max: settings.max_kinds };
  const offers = (db.prepare(`
    SELECT ${itemColumns}, s.offer AS offerId,s.price AS unitPrice,s.quantity AS stock
    FROM shop_stock s JOIN item_definitions i ON (i.id,i.revision)=(s.item,s.revision)
    JOIN item_categories c ON (c.id,c.revision)=(i.category,i.category_revision)
    WHERE s.batch=? ORDER BY s.rowid
  `).all(batch.batchId) as Offer[]).map(offer => withEffects(db, offer));
  const shop = {
    shopId, name: '榆橋百貨', ...batch, cash, capacity, now,
    offers: offers.map(offer => {
      const existing = held.get(key(offer));
      const canFit = capacityShortfall(capacity, settings, existing ? 0 : 1, !!existing) === 0;
      const maxQuantity = !canFit ? 0 : Math.max(0, Math.min(
        offer.stock, Math.floor(cash / offer.unitPrice),
        Math.floor((unit(offer) * settings.multiplier - remaining(existing)) / unit(offer)),
      ));
      return { ...offer, maxQuantity };
    }),
  };
  return { shop, inventory: { cash, capacity, now, items }, held, settings, phase: owner.phase };
}

export function readShop(db: DatabaseSync, player: number, now: number) {
  db.exec('BEGIN');
  try {
    const { shop, inventory } = readState(db, player, now);
    return { shop, inventory };
  } finally {
    db.exec('END');
  }
}

function cart(data: Record<string, unknown>) {
  const { requestId, batchId, lines } = data;
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) ||
      !positiveInteger(batchId) || !Array.isArray(lines) || !lines.length || lines.length > 100) {
    throw new PlayerError(400, 'invalid-request');
  }
  const selections: Selection[] = lines.map(line => {
    if (!line || typeof line.offerId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(line.offerId) ||
        !positiveInteger(line.quantity)) throw new PlayerError(400, 'invalid-request');
    return { offerId: line.offerId, quantity: line.quantity };
  });
  if (new Set(selections.map(line => line.offerId)).size !== selections.length) {
    throw new PlayerError(400, 'invalid-request');
  }
  const signature = JSON.stringify([batchId, [...selections].sort((a, b) => a.offerId < b.offerId ? -1 : 1)]);
  return { requestId, batchId, selections, signature };
}

export function checkout(
  db: DatabaseSync, player: number, data: Record<string, unknown>, now: number, observe?: (stage: Stage) => void,
) {
  const { requestId, batchId, selections, signature } = cart(data);
  return writePurchase(db, complete => {
    const state = readState(db, player, now);
    const { shop, inventory, held, settings } = state;
    const previous = db.prepare('SELECT signature,result FROM shop_receipts WHERE player=? AND request=?')
      .get(player, requestId);
    if (previous) {
      if (previous.signature !== signature) throw new PlayerError(409, 'request-conflict');
      return { status: 200, body: { ok: true, receipt: JSON.parse(String(previous.result)), shop, inventory } };
    }
    if (state.phase !== 'street') throw new PlayerError(409, 'invalid-phase');
    if (batchId !== shop.batchId) return { status: 409, body: { ok: false, reason: 'stale-shelf', shop } };
    const offers = new Map(shop.offers.map(offer => [offer.offerId, offer]));
    const lines = selections.map(({ offerId, quantity }) => {
      const offer = offers.get(offerId);
      if (!offer) throw new PlayerError(400, 'unknown-offer');
      const { stock, maxQuantity, effects, usable, useIntervalMinutes, bodyCost, mindCost, calories, isMeal, ...item } = offer;
      const purchasedQuantity = Math.min(quantity, stock);
      return {
        ...item, requestedQuantity: quantity, purchasedQuantity,
        missingQuantity: quantity - purchasedQuantity, total: purchasedQuantity * item.unitPrice,
      };
    });
    const fulfilled = lines.filter(line => line.purchasedQuantity > 0);
    if (!fulfilled.length) return { status: 200, body: { ok: true, receipt: null, outcome: 'sold-out', lines, shop, inventory } };
    const total = fulfilled.reduce((sum, line) => sum + line.total, 0);
    if (!Number.isSafeInteger(total)) throw new PlayerError(400, 'invalid-request');
    const additions = fulfilled.filter(item => !held.has(key(item))).length;
    const shortfalls = {
      cash: Math.max(0, total - shop.cash),
      capacity: capacityShortfall(shop.capacity, settings, additions, additions < fulfilled.length),
      durability: fulfilled.filter(item =>
        remaining(held.get(key(item))) + unit(item) * item.purchasedQuantity > unit(item) * settings.multiplier,
      ).map(item => item.offerId),
    };
    if (shortfalls.cash || shortfalls.capacity || shortfalls.durability.length) {
      return { status: 409, body: { ok: false, reason: 'checkout-paused', shortfalls, lines, shop } };
    }

    db.prepare('UPDATE players SET cash=cash-? WHERE id=?').run(total, player);
    observe?.('after-debit');
    const stock = db.prepare('UPDATE shop_stock SET quantity=quantity-? WHERE batch=? AND offer=?');
    for (const item of fulfilled) stock.run(item.purchasedQuantity, batchId, item.offerId);
    observe?.('after-stock');
    const acquire = db.prepare(`
      INSERT INTO player_items
        (player,item,revision,uses,expires_at,acquired_at,acquired_content,source_request,unit_value)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (player,item,revision) DO UPDATE SET
        uses=excluded.uses, expires_at=excluded.expires_at, last_used_at=NULL,
        acquired_at=excluded.acquired_at, acquired_content=excluded.acquired_content,
        source_request=excluded.source_request, unit_value=excluded.unit_value
    `);
    const refill = db.prepare('UPDATE player_items SET uses=?,expires_at=?,unit_value=? WHERE player=? AND item=? AND revision=?');
    for (const item of fulfilled) {
      const existing = held.get(key(item));
      const duration = remaining(existing) + unit(item) * item.purchasedQuantity;
      // The source keeps one average value per use or day, rounded down on every purchase.
      const step = item.durabilityKind === 'days' ? day : 1;
      const unitValue = Math.floor(((existing?.unitValue ?? 0) * remaining(existing) / step + item.total) / (duration / step));
      const uses = item.durabilityKind === 'uses' ? duration : null;
      const expiresAt = item.durabilityKind === 'days' ? now + duration : null;
      if (existing) refill.run(uses, expiresAt, unitValue, player, item.itemId, item.itemRevisionId);
      else acquire.run(player, item.itemId, item.itemRevisionId, uses, expiresAt, now, shop.contentVersion, requestId, unitValue);
    }
    observe?.('after-holding');
    const receipt = {
      requestId, batchId, contentVersion: shop.contentVersion, purchasedAt: now,
      total, cashAfter: shop.cash - total, outcome: lines.some(item => item.missingQuantity) ? 'partial' : 'complete', lines,
    };
    db.prepare('INSERT INTO shop_receipts VALUES (?,?,?,?,?,?)')
      .run(player, requestId, batchId, settingsVersion, signature, JSON.stringify(receipt));
    const next = readState(db, player, now);
    complete();
    return { status: 200, body: { ok: true, receipt, shop: next.shop, inventory: next.inventory } };
  }, observe);
}
