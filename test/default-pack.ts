import { fileURLToPath } from 'node:url';

// Tests always run on the default pack, even where the original data has been imported.
process.env.TOWN_PACK = fileURLToPath(new URL('../content/default', import.meta.url));
