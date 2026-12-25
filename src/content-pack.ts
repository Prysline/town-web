import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { abilities } from './abilities.ts';
import type { Cure } from './health.ts';
import type { Job } from './jobs.ts';
import type { Effect, ShopContent } from './shop-content.ts';

type PackItem = {
  no: number; key?: string; category: string; name: string; abilities: Record<string, number>; effect: string;
  price: number; durability: number; unit: string; intervalMinutes: number | null; stock: number;
  calories: number | null; bodyCost: number | null; mindCost: number | null; comment: string;
};
type Pack = {
  id: string; name: string; credit?: string; version: string; itemPrefix: string; itemRevision: string;
  shop: {
    dailyItems: number; priceMultiplier: number; stockDivisor: number;
    excludedCategories: string[]; laterCategories: string[]; mealCategories: string[];
  };
  dining: { dailyMeals: number; category: string };
};

// TOWN_PACK names a pack folder. Without it the imported original data is used when present, else the default pack.
const content = join(import.meta.dirname, '../content');
const imported = join(content, 'town-1.40');
export const packChosen = () => Boolean(process.env.TOWN_PACK);
function folder() {
  if (process.env.TOWN_PACK) return resolve(process.env.TOWN_PACK);
  return existsSync(join(imported, 'pack.json')) ? imported : join(content, 'default');
}
const cache = new Map<string, any>();
function read(name: string) {
  const path = join(folder(), `${name}.json`);
  if (!cache.has(path)) cache.set(path, JSON.parse(readFileSync(path, 'utf8')));
  return structuredClone(cache.get(path));
}
// A release adds the goods whose systems now exist. Towns on an earlier release move to the newest one.
export function packVersion(): string {
  const { version }: Pack = read('pack');
  if (!version) throw new Error('原版資料是舊格式。請重新執行 npm run import-original -- <原版 town 資料夾>');
  return version;
}
export const isOriginal = (version: string) => /^town-1\.40(-r\d+)?$/.test(version);
export const isPack = (version: string) => isOriginal(version) || /^default-r\d+$/.test(version);

// The original data names effects in Japanese. The default pack uses the plain names.
const bodyEffects: Record<string, [string, number]> = {
  'ウエイトアップ': ['body-weight', 1], 'ダイエット': ['body-weight', -1], '身長': ['body-height', 1], '縮み': ['body-height', -1],
  weight: ['body-weight', 1], height: ['body-height', 1],
};
const medicines: Record<string, Cure> = { '万能': 'any', '風邪': 'cold', '肺炎': 'pneumonia', '結核': 'tuberculosis',
  any: 'any', cold: 'cold', pneumonia: 'pneumonia', tuberculosis: 'tuberculosis' };
function bodyEffect(item: PackItem) {
  const [kind, strength] = item.effect.split(',');
  if (Object.hasOwn(medicines, kind)) return [{ id: `cure-${medicines[kind]}`, revision: 'v1', values: { amount: Number(strength) } }];
  if (!Object.hasOwn(bodyEffects, kind)) return [];
  const [id, sign] = bodyEffects[kind];
  return [{ id, revision: 'v1', values: { amount: sign * Number(strength) } }];
}
// Goods of later categories stay in the pack until the game has the systems that run them.
const supported = (item: PackItem, shop: Pack['shop']) => !shop.laterCategories.includes(item.category) &&
  (['無', ''].includes(item.effect) ? Object.keys(item.abilities).length > 0 || Boolean(item.calories) : bodyEffect(item).length > 0);

export function loadShopPack(): { dailyItems: number; content: ShopContent } {
  const { shop, itemPrefix, itemRevision: revision }: Pack = read('pack');
  const all: PackItem[] = read('items');
  // The original sorts its shelf by category name.
  const categories = [...new Set(all.map(item => item.category))].sort();
  const categoryId = (name: string) => `${itemPrefix}-${String(categories.indexOf(name) + 1).padStart(2, '0')}`;
  const items = all.filter(item => supported(item, shop) && !shop.excludedCategories.includes(item.category));
  const id = (item: PackItem) => item.key ?? `${itemPrefix}-${String(item.no).padStart(3, '0')}`;
  return {
    dailyItems: shop.dailyItems,
    content: {
      categories: categories.map(name => ({ id: categoryId(name), revision: 'v1', name, policy: 'normal' })),
      effects: [...([['body-weight', 'change-weight'], ['body-height', 'change-height']] as const).map(([id, action]): Effect => ({
        id, revision: 'v1', trigger: 'use', parameters: { amount: { min: -100, max: 100 } }, actions: [{ action, parameter: 'amount' }],
      })), ...Object.values(medicines).map((cure): Effect => ({
        id: `cure-${cure}`, revision: 'v1', trigger: 'use', parameters: { amount: { min: 0, max: 100 } },
        actions: [{ action: 'treat-illness', cure, parameter: 'amount' }],
      }))],
      items: items.map(item => ({
        id: id(item), revision, name: item.name, description: item.comment, category: categoryId(item.category),
        categoryRevision: 'v1', kind: item.unit === '日' ? 'days' : 'uses', base: item.durability,
        useIntervalMinutes: item.intervalMinutes ?? 0, bodyCost: item.bodyCost ?? 0, mindCost: item.mindCost ?? 0,
        calories: item.calories ?? 0, isMeal: shop.mealCategories.includes(item.category),
        effects: [...abilities.filter(ability => item.abilities[ability.id])
          .map(ability => ({ id: `ability-${ability.id}`, revision: 'use-v1', values: { amount: item.abilities[ability.id] } })), ...bodyEffect(item)],
      })),
      offers: items.map(item => ({
        offer: id(item), item: id(item), revision, price: shelfPrice(item, shop), quantity: shelfStock(item, shop),
      })),
    },
  };
}

const shelfPrice = (item: PackItem, shop: Pack['shop']) => item.price * shop.priceMultiplier;
const shelfStock = (item: PackItem, shop: Pack['shop']) => Math.max(1, Math.trunc(item.stock / shop.stockDivisor));

export function loadMeals() {
  const { shop, dining }: Pack = read('pack');
  const meals = (read('items') as PackItem[]).filter(item => item.category === dining.category).map(item => ({
    no: item.no, name: item.name, abilities: item.abilities, calories: item.calories ?? 0,
    price: shelfPrice(item, shop), stock: shelfStock(item, shop),
  }));
  return { dailyMeals: dining.dailyMeals, meals };
}

type Lesson = { name: string; abilities: Record<string, number>; price: number };
export const loadTraining = () => (read('gym') as (Lesson & { intervalMinutes: number; bodyCost: number })[])
  .map(({ name, abilities, price, intervalMinutes, bodyCost }, i) => ({ no: i + 1, name, abilities, price, intervalMinutes, bodyCost }));
export const loadCourses = () => (read('school') as (Lesson & { mindCost: number })[])
  .map(({ name, abilities, price, mindCost }, i) => ({ no: i + 1, name, abilities, price, mindCost }));

export const loadJobs = () => read('jobs') as Job[];
