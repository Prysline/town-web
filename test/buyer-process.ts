import { openTown, purchase } from '../src/trade.ts';
import type { Purchase } from '../src/trade.ts';

const db = openTown(process.argv[2]);
const input: Purchase = JSON.parse(process.argv[3]);

function buy() {
  try {
    return purchase(db, input);
  } finally {
    db.close();
  }
}

if (process.send) {
  process.once('message', () => {
    process.send!(buy(), () => process.disconnect());
  });
  process.send('ready');
} else {
  console.log(JSON.stringify(buy()));
}
