import { createTownServer } from './http.ts';

const port = Number(process.env.TOWN_PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid TOWN_PORT');
const server = createTownServer({ dbPath: process.env.TOWN_DB_PATH ?? 'town.sqlite' });
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`http://127.0.0.1:${address.port}`);
});
