// Usage: npm run import-original -- <original town folder> [output folder]
// Builds content/town-1.40 from your own copy of TOWN ver.1.40. It changes the format, never the values.
// The result is the original author's data: Git ignores it, and it is not for redistribution.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const source = process.argv[2];
if (!source) {
  console.error('Usage: npm run import-original -- <original town folder> [output folder]');
  process.exit(1);
}
const target = process.argv[3] ? resolve(process.argv[3]) : join(import.meta.dirname, '../content/town-1.40');
const files = new Map<string, string>();
const subjects = ['japanese', 'math', 'science', 'social', 'english', 'music', 'art'];
const physical = ['looks', 'stamina', 'health', 'speed', 'power', 'arms', 'legs'];

function rows(file: string, fields: number) {
  const text = new TextDecoder('shift_jis', { fatal: true }).decode(readFileSync(join(source, 'dat_dir', file)));
  return text.split(/\r?\n/).slice(1).filter(line => line.trim()).map((line, i) => {
    const cells = line.split('<>');
    if (cells.length === fields + 1 && cells.at(-1) === '') cells.pop();
    if (cells.length !== fields) throw new Error(`${file} row ${i + 1}: expected ${fields} fields, found ${cells.length}`);
    return cells;
  });
}
function number(value: string): number | null {
  if (value === '') return null;
  if (!/^-?\d+$/.test(value)) throw new Error(`Not an integer: ${value}`);
  return Number(value);
}
const abilities = (row: string[], ranges: [string[], number][]) => Object.fromEntries(
  ranges.flatMap(([names, start]) => names.map((name, i) => [name, number(row[start + i]) ?? 0])).filter(([, value]) => value !== 0));
const save = (name: string, list: object[]) => {
  files.set(name, '[\n' + list.map(item => '  ' + JSON.stringify(item)).join(',\n') + '\n]\n');
  console.log(`${name}: ${list.length}`);
};

save('items', rows('syouhin.dat', 33).map((r, i) => ({
  no: i + 1, category: r[0], name: r[1], abilities: abilities(r, [[subjects, 2], [physical, 10], [['love', 'fun', 'h'], 18]]),
  effect: r[9], price: number(r[17]), durability: number(r[21]), unit: r[22], intervalMinutes: number(r[23]),
  stock: number(r[24]), calories: number(r[25]), bodyCost: number(r[27]), mindCost: number(r[28]), comment: r[29],
})));
save('jobs', rows('job.dat', 31).map(r => ({
  no: number(r[0]), name: r[1], requires: abilities(r, [[subjects, 2], [physical, 11], [['love', 'fun', 'h'], 20]]),
  bmiMin: number(r[9]), bmiMax: number(r[10]), wage: number(r[18]), payEvery: number(r[19]), sex: r[23], heightMin: number(r[24]),
  bodyCost: number(r[25]), mindCost: number(r[26]), rank: number(r[27]), masteredJob: r[28], bonus: number(r[29]), raise: number(r[30]),
})));
save('gym', rows('gym.dat', 13).map(r => ({
  name: r[0], abilities: abilities(r, [[physical, 1], [['h'], 10]]), price: number(r[8]), effect: r[9],
  intervalMinutes: number(r[11]), bodyCost: number(r[12]),
})));
save('school', rows('school.dat', 11).map(r => ({
  name: r[0], abilities: abilities(r, [[subjects, 1]]), price: number(r[8]), effect: r[9], mindCost: number(r[10]),
})));
save('dates', rows('love.dat', 10).map(r => ({
  name: r[0], message: r[1], memories: { fun: number(r[2]), h: number(r[3]), laugh: number(r[4]), moved: number(r[5]), tasty: number(r[6]) },
  price: number(r[7]), intervalHours: number(r[8]), child: r[9] === '1',
})));

files.set('pack', JSON.stringify({
  id: 'town-1.40', name: 'TOWN ver.1.40 原版資料', credit: 'Copyright (c) 2003-2004 brassiere http://brassiere.jp/',
  version: 'town-1.40-r3', itemPrefix: 'town140', itemRevision: 'v1',
  shop: {
    dailyItems: 80, priceMultiplier: 3, stockDivisor: 5, excludedCategories: ['食'],
    laterCategories: ['ギフト', '乗り物'], mealCategories: ['食料品', 'ファーストフード'],
  },
  dining: { dailyMeals: 30, category: '食' },
}, null, 2) + '\n');
// Nothing is written until every file has been read. The pack file marks a complete import, so it comes last.
mkdirSync(target, { recursive: true });
for (const [name, text] of files) writeFileSync(join(target, `${name}.json`), text);
console.log(`Imported to ${target}`);
