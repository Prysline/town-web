import type { DatabaseSync } from 'node:sqlite';
import { abilities, abilityIndex } from './abilities.ts';
import { townDay } from './clock.ts';
import { isOriginal, isPack, loadShopPack, packChosen, packVersion } from './content-pack.ts';
import { editContent } from './content.ts';
import { nonBlank, positiveInteger, write } from './db.ts';
import { isCure } from './health.ts';
import type { Cure } from './health.ts';

export const shopWorld = 'yu-yu';
export const shopId = 'yu-bridge';
export const settingsVersion = 'initial';
type Category = { id: string; revision: string; name: string; policy: 'normal' };
type Action = {
  action: 'restore-body-energy' | 'restore-mind-energy' | 'change-ability' | 'change-weight' | 'change-height' | 'treat-illness';
  ability?: string; cure?: Cure; parameter: string;
};
type Parameter = { min: number; max: number };
export type Effect = { id: string; revision: string; trigger: 'use'; parameters: Record<string, Parameter>; actions: Action[] };
export type EffectReference = { id: string; revision: string; values: Record<string, number> };
type Definition = {
  calories?: number; isMeal?: boolean;
  id: string; revision: string; name: string; description: string; category: string;
  categoryRevision: string; kind: 'uses' | 'days'; base: number; effects: EffectReference[];
  useIntervalMinutes?: number; bodyCost?: number; mindCost?: number;
};
type Offer = { offer: string; item: string; revision: string; price: number; quantity: number };
export type ShopContent = { categories?: Category[]; effects?: Effect[]; items?: Definition[]; offers: Offer[] };

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const nonnegative = (value: unknown) => value === 0 || positiveInteger(value);
const invalid = () => { throw new Error('Invalid shop content'); };

function immutable(
  db: DatabaseSync, table: 'item_categories' | 'item_effects' | 'item_definitions',
  item: { id: string; revision: string }, fields: Record<string, string | number>,
) {
  const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND revision = ?`).get(item.id, item.revision);
  const columns = Object.keys(fields);
  if (existing) {
    if (columns.some(key => existing[key] !== fields[key])) invalid();
    return;
  }
  db.prepare(`INSERT INTO ${table} (id,revision,${columns.join(',')}) VALUES (?,?,${columns.map(() => '?').join(',')})`)
    .run(item.id, item.revision, ...Object.values(fields));
}

function saveContent(db: DatabaseSync, version: string, config: ShopContent) {
  if (!record(config) || !Array.isArray(config.offers) || !config.offers.length ||
      [config.categories, config.effects, config.items].some(x => x !== undefined && !Array.isArray(x))) invalid();
  for (const category of config.categories ?? []) {
    if (!record(category) || !id(category.id) || !id(category.revision) ||
        !nonBlank(category.name) || category.policy !== 'normal') invalid();
    immutable(db, 'item_categories', category, { name: category.name, policy: category.policy });
  }
  for (const effect of config.effects ?? []) {
    if (!record(effect) || !id(effect.id) || !id(effect.revision) || effect.trigger !== 'use' ||
        !record(effect.parameters) || !Array.isArray(effect.actions) || !effect.actions.length) invalid();
    if (Object.entries(effect.parameters).some(([key, p]) =>
      !id(key) || !record(p) || !Number.isSafeInteger(p.min) || !Number.isSafeInteger(p.max) || p.min > p.max)) invalid();
    for (const action of effect.actions) {
      if (!record(action) || !Object.hasOwn(effect.parameters, action.parameter)) invalid();
      if (action.action === 'change-ability' ? abilityIndex(action.ability) < 0
        : !['change-weight', 'change-height'].includes(action.action) &&
          ((action.action === 'treat-illness' ? !isCure(action.cure)
            : !['restore-body-energy', 'restore-mind-energy'].includes(action.action)) ||
            !nonnegative(effect.parameters[action.parameter].min))) invalid();
    }
    immutable(db, 'item_effects', effect, { definition: JSON.stringify(effect) });
  }
  for (const item of config.items ?? []) {
    if (!record(item) || ![item.id, item.revision, item.category, item.categoryRevision].every(id) ||
        !nonBlank(item.name) || typeof item.description !== 'string' || !['uses', 'days'].includes(item.kind) ||
        !positiveInteger(item.base) || item.base > 100_000 ||
        [item.useIntervalMinutes, item.bodyCost, item.mindCost, item.calories].some(x => x !== undefined && (!nonnegative(x) || x > 100_000)) ||
        !Array.isArray(item.effects) ||
        !db.prepare('SELECT 1 FROM item_categories WHERE id=? AND revision=?').get(item.category, item.categoryRevision)) invalid();
    for (const reference of item.effects) {
      if (!record(reference) || !id(reference.id) || !id(reference.revision) || !record(reference.values)) invalid();
      const stored = db.prepare('SELECT definition FROM item_effects WHERE id=? AND revision=?').get(reference.id, reference.revision);
      if (!stored) return invalid();
      const effect: Effect = JSON.parse(String(stored.definition));
      if (Object.keys(reference.values).length !== Object.keys(effect.parameters).length ||
          Object.entries(effect.parameters).some(([key, parameter]) => {
            const value = reference.values[key];
            return !Number.isSafeInteger(value) || value < parameter.min || value > parameter.max;
          })) invalid();
    }
    immutable(db, 'item_definitions', item, {
      name: item.name, description: item.description, category: item.category,
      category_revision: item.categoryRevision, kind: item.kind, base: item.base,
      effects: JSON.stringify(item.effects), use_interval_minutes: item.useIntervalMinutes ?? 0,
      body_cost: item.bodyCost ?? 0, mind_cost: item.mindCost ?? 0,
      calories: item.calories ?? 0, is_meal: Number(item.isMeal ?? false),
    });
  }
  db.prepare('DELETE FROM shop_offers WHERE world=? AND content_version=?').run(shopWorld, version);
  for (const offer of config.offers) {
    if (!record(offer) || ![offer.offer, offer.item, offer.revision].every(id) ||
        !positiveInteger(offer.price) || !nonnegative(offer.quantity)) invalid();
    db.prepare('INSERT INTO shop_offers VALUES (?,?,?,?,?,?,?)')
      .run(shopWorld, version, offer.offer, offer.item, offer.revision, offer.price, offer.quantity);
  }
}

export function configureShop(db: DatabaseSync, version: string, config: ShopContent) {
  return write(db, () => {
    const state = db.prepare('SELECT published FROM versions WHERE world=? AND version=?').get(shopWorld, version);
    if (!state || state.published !== 0) throw new Error('Shop content requires an existing draft');
    saveContent(db, version, config);
  });
}

export function editShopVersion(db: DatabaseSync, command: 'clone' | 'publish' | 'activate', version: string, source?: string) {
  return editContent(db, shopWorld, command, { version, source });
}

export function rotateShop(db: DatabaseSync, now = Date.now(), random = Math.random) {
  return write(db, () => createBatch(db, now, random));
}

// The first visit to the store on a new day (JST) draws the shelf that every player then shares.
export function refreshShelf(db: DatabaseSync, now: number, random: () => number) {
  const due = () => db.prepare(`
    SELECT 1 FROM worlds w JOIN shop_rules r ON (r.world,r.content_version)=(w.id,w.active)
    WHERE w.id=? AND (SELECT day FROM shop_batches WHERE world=w.id ORDER BY id DESC LIMIT 1) IS NOT ?
  `).get(shopWorld, townDay(now));
  if (due()) write(db, () => { if (due()) createBatch(db, now, random); });
}

function createBatch(db: DatabaseSync, now: number, random: () => number) {
  const version = String(db.prepare('SELECT active FROM worlds WHERE id=?').get(shopWorld)?.active);
  if (!db.prepare('SELECT 1 FROM shop_offers WHERE world=? AND content_version=? LIMIT 1').get(shopWorld, version)) {
    throw new Error('Active content has no offers');
  }
  const batchId = Number(db.prepare('INSERT INTO shop_batches (world,content_version,day) VALUES (?,?,?)')
    .run(shopWorld, version, townDay(now)).lastInsertRowid);
  const offers = db.prepare('SELECT offer FROM shop_offers WHERE world=? AND content_version=? ORDER BY rowid')
    .all(shopWorld, version).map(row => String(row.offer));
  const limit = db.prepare('SELECT daily_items FROM shop_rules WHERE world=? AND content_version=?').get(shopWorld, version)?.daily_items;
  if (limit !== undefined) {
    for (let i = offers.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [offers[i], offers[j]] = [offers[j], offers[i]];
    }
    offers.length = Math.min(offers.length, Number(limit));
    const category = db.prepare(`
      SELECT i.category FROM shop_offers s JOIN item_definitions i ON (i.id,i.revision)=(s.item,s.revision)
      WHERE s.world=? AND s.content_version=? AND s.offer=?
    `);
    const order = new Map(offers.map(offer => [offer, String(category.get(shopWorld, version, offer)?.category)]));
    offers.sort((a, b) => order.get(a)! < order.get(b)! ? -1 : order.get(a)! > order.get(b)! ? 1 : 0);
  }
  const stock = db.prepare(`
    INSERT INTO shop_stock SELECT ?,offer,item,revision,price,quantity FROM shop_offers
    WHERE world=? AND content_version=? AND offer=?
  `);
  for (const offer of offers) stock.run(batchId, shopWorld, version, offer);
  return { batchId, contentVersion: version };
}

export function ensureShop(db: DatabaseSync, now = Date.now(), random = Math.random) {
  const hasShop = () => db.prepare('SELECT 1 FROM shop_batches WHERE world=? LIMIT 1').get(shopWorld);
  const hasUsable = () => db.prepare("SELECT 1 FROM versions WHERE world=? AND version='t31-v3'").get(shopWorld);
  const version = packVersion();
  const hasPack = () => db.prepare('SELECT 1 FROM versions WHERE world=? AND version=?').get(shopWorld, version);
  // A town that runs a pack follows the pack in use. Any other active version is the operator's own choice.
  const outdated = () => {
    const active = String(db.prepare('SELECT active FROM worlds WHERE id=?').get(shopWorld)?.active);
    return isPack(active) && active !== version ? active : undefined;
  };
  const active = hasShop() ? outdated() : undefined;
  if (active && isOriginal(active) && !isOriginal(version) && !packChosen()) {
    throw new Error('這個城鎮使用原版資料，但找不到 content/town-1.40。請先執行 npm run import-original -- <原版 town 資料夾>。要改用預設資料，請把 TOWN_PACK 設為 content/default。');
  }
  if (hasShop() && hasUsable() && hasPack() && !active) return;
  write(db, () => {
    if (hasShop()) {
      // An existing town keeps its active version and shelf until its operator activates and rotates.
      if (!hasUsable()) addUsableGoods(db);
      if (!hasPack()) addPack(db, version);
      if (outdated()) db.prepare('UPDATE worlds SET active=? WHERE id=?').run(version, shopWorld);
      return;
    }
    db.prepare("INSERT INTO worlds VALUES (?, 0, ?)").run(shopWorld, version);
    db.prepare("INSERT INTO versions VALUES (?, 't31-v1', 1), (?, 't31-v2', 1)").run(shopWorld, shopWorld);
    const category: Category = { id: 'daily', revision: 'v1', name: '生活用品', policy: 'normal' };
    const data = [
      ['wrist-wrap', '護腕', 'uses', 3, 100, 4],
      ['shoe-brush', '鞋刷', 'uses', 5, 250, 1],
      ['hand-cream', '護手霜', 'days', 2, 300, 4],
      ['repair-kit', '修繕工具', 'uses', 5, 250, 3],
      ['sachet', '衣物香包', 'days', 3, 200, 0],
    ] as const;
    const items = data.map(([id, name, kind, base]): Definition => ({
      id, revision: 'v1', name, description: `榆橋百貨日常選品。`, category: category.id,
      categoryRevision: 'v1', kind, base, effects: [],
    }));
    const offers = data.map(([offer, , , , price, quantity]) => ({ offer, item: offer, revision: 'v1', price, quantity }));
    saveContent(db, 't31-v1', { categories: [category], items, offers });
    saveContent(db, 't31-v2', {
      items: [{ ...items[0], revision: 'v2', description: '新版護腕，耐久增加。', base: 4 }],
      offers: offers.map(offer => offer.offer === 'wrist-wrap' ? { ...offer, revision: 'v2', price: 120 } : offer),
    });
    addUsableGoods(db);
    addPack(db, version);
    createBatch(db, now, random);
  });
}

function addPack(db: DatabaseSync, version: string) {
  const { dailyItems, content } = loadShopPack();
  db.prepare('INSERT INTO versions VALUES (?, ?, 1)').run(shopWorld, version);
  saveContent(db, version, content);
  db.prepare('INSERT INTO shop_rules VALUES (?, ?, ?)').run(shopWorld, version, dailyItems);
}

function addUsableGoods(db: DatabaseSync) {
  db.prepare("INSERT INTO versions VALUES (?, 't31-v3', 1)").run(shopWorld);
  const effects = abilities.map(({ id }): Effect => ({
    id: `ability-${id}`, revision: 'use-v1', trigger: 'use', parameters: { amount: { min: -100, max: 100 } },
    actions: [{ action: 'change-ability', ability: id, parameter: 'amount' }],
  }));
  const categories = [['books', '書籍'], ['appliances', '電器'], ['sports', '運動'], ['games', '遊戲'], ['video', '影音']]
    .map(([id, name]): Category => ({ id, revision: 'use-v1', name, policy: 'normal' }));
  // Costs stay at or below 10, the energy maximum guaranteed to every new character.
  // id, revision, name, category, kind, base, price, quantity, minutes, body, mind, abilities, description
  const data = [
    ['wrist-wrap', 'use-v1', '護腕', 'daily', 'uses', 3, 100, 4, 15, 3, 0, { arms: 1 }, '活動手腕時戴上。'],
    ['shoe-brush', 'use-v1', '鞋刷', 'daily', 'uses', 5, 250, 1, 10, 2, 0, { looks: 2, stamina: -1 }, '清理鞋面的灰塵。'],
    ['hand-cream', 'use-v1', '護手霜', 'daily', 'days', 2, 300, 4, 30, 0, 0, { looks: 1, health: 1 }, '手部乾燥時使用。'],
    ['repair-kit', 'use-v1', '修繕工具', 'daily', 'uses', 5, 250, 3, 15, 3, 1, { power: 2, arms: 1, speed: -1 }, '適合日常小修繕。'],
    ['japanese-workbook', 'use-v1', '國文練習簿', 'books', 'uses', 3, 400, 5, 30, 0, 5, { japanese: 3 }, '一天寫幾頁就好。'],
    ['world-history', 'use-v1', '給初學者的世界歷史圖解大全', 'books', 'uses', 2, 900, 3, 30, 0, 10, { social: 4, japanese: 1 }, '圖比字多，很好入門。'],
    ['desktop-computer', 'use-v1', '桌上型電腦', 'appliances', 'uses', 15, 30_000, 2, 30, 0, 10, { math: 3, science: 2 }, '查資料、算數都方便。'],
    ['jump-rope', 'use-v1', '跳繩', 'sports', 'uses', 10, 1200, 4, 30, 8, 0, { stamina: 2, legs: 2 }, '找塊空地就能跳。'],
    ['dumbbell', 'use-v1', '啞鈴', 'sports', 'uses', 8, 2400, 3, 30, 10, 0, { power: 2, arms: 3, speed: -1 }, '別砸到腳。'],
    ['rhythm-game', 'use-v1', '節奏遊戲', 'games', 'uses', 5, 1800, 3, 15, 5, 5, { music: 2, fun: 2 }, '跟著節拍按就對了。'],
    ['movie-disc', 'use-v1', '電影光碟', 'video', 'uses', 6, 1500, 3, 30, 2, 2, { fun: 2, love: 1 }, '適合雨天。'],
  ] as const;
  saveContent(db, 't31-v3', {
    categories, effects,
    items: data.map(([id, revision, name, category, kind, base, , , useIntervalMinutes, bodyCost, mindCost, changes, description]) => ({
      id, revision, name, description, category, categoryRevision: category === 'daily' ? 'v1' : 'use-v1', kind, base, useIntervalMinutes, bodyCost, mindCost,
      effects: Object.entries(changes).map(([ability, amount]) => ({ id: `ability-${ability}`, revision: 'use-v1', values: { amount } })),
    })),
    offers: data.map(([id, revision, , , , , price, quantity]) => ({ offer: id, item: id, revision, price, quantity })),
  });
}
