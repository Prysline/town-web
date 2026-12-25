import './default-pack.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openTown } from '../src/db.ts';
import { useItem } from '../src/item-use.ts';
import { checkout, readShop } from '../src/shop.ts';
import { useFacility, readFacility } from '../src/facility.ts';
import { editShopVersion, ensureShop, refreshShelf } from '../src/shop-content.ts';

const pack = (name: string) => JSON.parse(readFileSync(new URL(`../content/default/${name}.json`, import.meta.url), 'utf8'));
const noon = Date.parse('2026-12-25T12:00:00+09:00');
const midnight = Date.parse('2026-12-26T00:00:00+09:00');

function sequence(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

function setup(t: TestContext) {
  const db = openTown(':memory:');
  t.after(() => db.close());
  const random = sequence(7);
  ensureShop(db, noon, random);
  db.prepare(`
    INSERT INTO players (name,password_hash,sex,abilities,height_cm,weight_kg,phase,cash,body_energy,mind_energy)
    VALUES ('pack','unused','m',?,170,60,'street',9000000,100,100)
  `).run(JSON.stringify(Array(17).fill(100)));
  const visit = (now: number) => {
    refreshShelf(db, now, random);
    return readShop(db, 1, now).shop;
  };
  return { db, visit };
}

test('the default pack is complete and its jobs lead to each other', () => {
  assert.deepEqual(['items', 'jobs', 'gym', 'school'].map(name => pack(name).length), [52, 15, 5, 6]);
  const [first, ...jobs] = pack('jobs');
  // Every new character must be able to take the first job.
  assert.deepEqual([first.no, first.requires, first.bodyCost, first.mindCost, first.bmiMin], [1, {}, 10, 10, null]);
  for (const job of jobs) assert.equal(job.rank, job.masteredJob ? jobs.find((other: { name: string }) => other.name === job.masteredJob).rank + 1 : 1);
});

test('one shared shelf of 20 goods is drawn per JST day', t => {
  const { db, visit } = setup(t);
  const first = visit(noon);
  assert.equal(first.contentVersion, 'default-r1');
  assert.equal(new Set(first.offers.map(offer => offer.itemId)).size, 20);
  const kinds = first.offers.map(offer => offer.categoryName);
  assert.deepEqual(kinds, [...kinds].sort());
  assert.ok(first.offers.every(offer => offer.usable));
  for (const offer of first.offers) {
    const source = pack('items').find((item: { name: string }) => item.name === offer.name);
    assert.deepEqual([offer.name, offer.unitPrice, offer.stock, offer.baseDurability, offer.bodyCost],
      [source.name, source.price, source.stock, source.durability, source.bodyCost]);
  }
  assert.equal(visit(midnight - 1).batchId, first.batchId);
  const next = visit(midnight);
  assert.notEqual(next.batchId, first.batchId);
  assert.notDeepEqual(next.offers.map(offer => offer.itemId).sort(), first.offers.map(offer => offer.itemId).sort());
  assert.equal(visit(midnight + 1000).batchId, next.batchId);
  const stale = checkout(db, 1, { requestId: 'old', batchId: first.batchId, lines: [{ offerId: first.offers[0].offerId, quantity: 1 }] }, midnight);
  assert.equal(stale.body.reason, 'stale-shelf');
});

test('every good on sale can be bought and used', t => {
  const { db, visit } = setup(t);
  const seen = new Set<string>();
  // Put every item on one shelf, so that each is bought and used once.
  db.exec('UPDATE shop_rules SET daily_items=1000; DELETE FROM shop_stock; DELETE FROM shop_batches');
  const now = noon;
  const shop = visit(now);
  for (const offer of shop.offers) {
    seen.add(offer.itemId);
    db.exec('DELETE FROM player_items; UPDATE players SET cash=9000000,body_energy=100,mind_energy=100,last_meal_at=NULL,weight_kg=60,height_cm=170');
    const order = { requestId: `buy-${offer.itemId}`, batchId: shop.batchId, lines: [{ offerId: offer.offerId, quantity: 1 }] };
    assert.equal(checkout(db, 1, order, now).status, 200);
    const use = useItem(db, 1, { requestId: `use-${offer.itemId}`, itemId: offer.itemId, itemRevisionId: offer.itemRevisionId }, now);
    assert.deepEqual(use.changes.map(change => change.after - change.before), offer.effects.filter(effect => !['weight', 'height', 'cure'].includes(effect.id)).map(effect => effect.amount));
    const shift = offer.calories / 1000 + (offer.effects.find(effect => effect.id === 'weight')?.amount ?? 0);
    assert.equal(use.weightAfter, Number((60 + shift).toFixed(1)));
    assert.equal(use.heightAfter, 170 + (offer.effects.find(effect => effect.id === 'height')?.amount ?? 0));
  }
  assert.equal(seen.size, 40);
});

test('other versions keep their fixed shelf, and a copy keeps the daily rule', t => {
  const { db, visit } = setup(t);
  assert.equal(editShopVersion(db, 'clone', 'copy', 'default-r1').ok, true);
  assert.equal(db.prepare("SELECT daily_items FROM shop_rules WHERE content_version='copy'").get()?.daily_items, 20);
  const { batchId } = visit(noon);
  editShopVersion(db, 'activate', 't31-v3');
  assert.equal(visit(midnight).batchId, batchId);
});

test('take-away meals share the dining wait, while drinks do not', t => {
  const { db } = setup(t);
  const hold = (id: string) => db.prepare(`
    INSERT INTO player_items SELECT 1,id,revision,5,NULL,NULL,1,'default-r1','fixture',0 FROM item_definitions WHERE id=?
  `).run(id);
  const [bento, sandwich, tea] = ['default-029', 'default-030', 'default-032'];
  for (const id of [bento, sandwich, tea]) hold(id);
  let n = 0;
  const eat = (itemId: string, now: number) => useItem(db, 1, { requestId: `eat-${++n}`, itemId, itemRevisionId: 'default-v1' }, now);
  eat(bento, noon);
  eat(tea, noon + 1000);
  assert.throws(() => eat(sandwich, noon + 29 * 60_000), /dining-cooldown/);
  const waiting = readShop(db, 1, noon + 1000).inventory.items.find(item => item.itemId === sandwich);
  assert.deepEqual([waiting?.isMeal, waiting?.nextUseAt], [true, noon + 30 * 60_000]);
  const menu = readFacility(db, 1, 'dining', noon + 1000, () => 0.5);
  assert.equal(menu.nextAt, noon + 30 * 60_000);
  useFacility(db, 1, 'dining', { requestId: 'dine', no: menu.options[0].no }, noon + 30 * 60_000, () => 0.5);
  assert.throws(() => eat(sandwich, noon + 31 * 60_000), /dining-cooldown/);
  eat(sandwich, noon + 60 * 60_000);
});

test('a town that ran the original data stops without it, and moves only when told', t => {
  const { db, visit } = setup(t);
  const { batchId } = visit(noon);
  db.exec(`
    PRAGMA defer_foreign_keys = ON; BEGIN;
    UPDATE versions SET version='town-1.40-r2' WHERE version='default-r1'; UPDATE shop_offers SET content_version='town-1.40-r2' WHERE content_version='default-r1';
    UPDATE shop_rules SET content_version='town-1.40-r2'; UPDATE shop_batches SET content_version='town-1.40-r2'; UPDATE worlds SET active='town-1.40-r2' WHERE id='yu-yu';
    COMMIT;
  `);
  const chosen = process.env.TOWN_PACK;
  // Without the setting the imported data would be used, so this check needs a checkout that has none.
  if (!existsSync(new URL('../content/town-1.40/pack.json', import.meta.url))) {
    delete process.env.TOWN_PACK;
    assert.throws(() => ensureShop(db, noon, () => 0.5), /import-original/);
    process.env.TOWN_PACK = chosen;
  }
  ensureShop(db, noon, () => 0.5);
  assert.equal(db.prepare("SELECT active FROM worlds WHERE id='yu-yu'").get()?.active, 'default-r1');
  assert.equal(visit(noon).batchId, batchId);
  assert.equal(visit(midnight).contentVersion, 'default-r1');
});
