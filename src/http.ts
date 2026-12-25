import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readBank, useBank } from './bank.ts';
import { openTown, write } from './db.ts';
import { useHospital } from './health.ts';
import { settleDay } from './ledger.ts';
import { createPlayer, findPlayer, playerAction, PlayerError, playerView, readJobs } from './player.ts';
import { readFacility, useFacility } from './facility.ts';
import type { FacilityKind } from './facility.ts';
import { sellItem } from './item-sale.ts';
import { useItem } from './item-use.ts';
import { checkout, readShop } from './shop.ts';
import { ensureShop, refreshShelf } from './shop-content.ts';
import type { Stage } from './trade.ts';

const deriveKey = promisify(scrypt);
const keyBytes = 64;
const maxBody = 8192;
const sessionSeconds = 30 * 24 * 60 * 60;
const cookieName = 'town_session';
const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
const routes = new Map([
  ['/api/player', 'GET'], ['/api/register', 'POST'], ['/api/login', 'POST'], ['/api/logout', 'POST'],
  ['/api/enter', 'POST'], ['/api/job', 'POST'], ['/api/work', 'POST'], ['/api/return', 'POST'],
  ['/api/refresh', 'POST'],
  ['/api/jobs', 'GET'], ['/api/bank', 'GET'], ['/api/bank/use', 'POST'], ['/api/hospital/use', 'POST'], ['/api/dining', 'GET'], ['/api/gym', 'GET'], ['/api/school', 'GET'],
  ['/api/dining/use', 'POST'], ['/api/gym/use', 'POST'], ['/api/school/use', 'POST'],
  ['/api/shop', 'GET'], ['/api/inventory', 'GET'], ['/api/inventory/use', 'POST'], ['/api/inventory/sell', 'POST'], ['/api/shop/checkout', 'POST'],
]);
const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.png', 'image/png'], ['.webp', 'image/webp'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);

export function createTownServer({ dbPath, now = Date.now, random = Math.random, shelfRandom = Math.random, observeCheckout }: {
  dbPath: string; now?: () => number; random?: () => number; shelfRandom?: () => number; observeCheckout?: (stage: Stage) => void;
}) {
  const db = openTown(dbPath);
  try {
    ensureShop(db, now(), shelfRandom);
  } catch (error) {
    db.close();
    throw error;
  }
  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      if (response.destroyed || response.headersSent) return response.destroy();
      if (error instanceof PlayerError) {
        json(response, error.status, { ok: false, reason: error.message, retryAt: error.retryAt });
      } else {
        console.error('Town request failed:', error instanceof Error ? error.message : String(error));
        json(response, 503, { ok: false, reason: 'storage-unavailable' });
      }
    });
  });
  server.once('close', () => db.close());
  return server;

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const host = request.headers.host ?? '';
    const target = request.url ?? '';
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host) ||
        (request.headers.origin !== undefined && request.headers.origin !== `http://${host}`)) {
      throw new PlayerError(403, 'forbidden-origin');
    }
    if (!target.startsWith('/') || target.startsWith('//')) throw new PlayerError(400, 'invalid-request');
    const { pathname } = new URL(target, `http://${host}`);
    if (!pathname.startsWith('/api/') && pathname !== '/api') return staticFile(request, response, pathname);
    const method = routes.get(pathname);
    if (!method) throw new PlayerError(404, 'not-found');
    if (request.method !== method) {
      response.setHeader('Allow', method);
      throw new PlayerError(405, 'method-not-allowed');
    }

    const previous = sessionToken(request);
    if (pathname === '/api/logout') {
      if (previous) db.prepare('DELETE FROM player_sessions WHERE token_hash = ?').run(digest(previous));
      response.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return json(response, 200, { ok: true });
    }
    if (pathname === '/api/register' || pathname === '/api/login') {
      const data = await body(request);
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      const { password, sex } = data;
      if (!/^[^\s,<>\p{Cc}]{1,24}$/u.test(name) || typeof password !== 'string' ||
          password.length < 6 || password.length > 128 ||
          (pathname === '/api/register' && sex !== 'm' && sex !== 'f')) {
        throw new PlayerError(400, 'invalid-request');
      }

      if (pathname === '/api/register' && (sex === 'm' || sex === 'f')) {
        const salt = randomBytes(16).toString('hex');
        const key = await deriveKey(password, salt, keyBytes) as Buffer;
        const time = now();
        const session = write(db, () => {
          const id = createPlayer(db, name, `${salt}:${key.toString('hex')}`, sex, random);
          return startSession(id, time, previous);
        });
        sendSession(response, 201, session);
      } else {
        const found = findPlayer(db, name);
        const [salt, hash] = found?.password_hash.split(':') ?? ['00'.repeat(16), '00'.repeat(keyBytes)];
        const key = await deriveKey(password, salt, keyBytes) as Buffer;
        if (!timingSafeEqual(key, Buffer.from(hash, 'hex')) || !found) throw new PlayerError(401, 'invalid-credentials');
        const time = now();
        sendSession(response, 200, write(db, () => {
          // Signing in opens the main page in the source, which settles the day.
          if (found.phase === 'street') settleDay(db, found.id, time);
          return startSession(found.id, time, previous);
        }));
      }
      return;
    }

    function authenticatedPlayer(time: number) {
      if (!previous) throw new PlayerError(401, 'unauthenticated');
      const active = db.prepare('SELECT player_id FROM player_sessions WHERE token_hash = ? AND expires_at > ?')
        .get(digest(previous), time);
      if (!active) throw new PlayerError(401, 'unauthenticated');
      return Number(active.player_id);
    }

    if (pathname === '/api/player') {
      const time = now();
      return json(response, 200, { ok: true, player: playerView(db, authenticatedPlayer(time), time) });
    }
    if (pathname === '/api/shop' || pathname === '/api/inventory') {
      const time = now();
      const id = authenticatedPlayer(time);
      if (pathname === '/api/shop') refreshShelf(db, time, shelfRandom);
      const { shop, inventory } = readShop(db, id, time);
      return json(response, 200, pathname === '/api/shop' ? { ok: true, shop }
        : { ok: true, inventory, player: playerView(db, id, time) });
    }
    if (method === 'GET') {
      const time = now();
      if (pathname === '/api/jobs') {
        const id = authenticatedPlayer(time);
        return json(response, 200, { ok: true, jobs: readJobs(db, id), player: playerView(db, id, time) });
      }
      if (pathname === '/api/bank') return json(response, 200, { ok: true, bank: readBank(db, authenticatedPlayer(time), time) });
      const kind = pathname.slice(5) as FacilityKind;
      return json(response, 200, { ok: true, facility: readFacility(db, authenticatedPlayer(time), kind, time, shelfRandom) });
    }
    // Reject missing sessions before reading the POST, then check expiry again when it is complete.
    authenticatedPlayer(now());
    const data = await body(request);
    const time = now();
    if (pathname === '/api/shop/checkout') {
      const result = checkout(db, authenticatedPlayer(time), data, time, observeCheckout);
      return json(response, result.status, result.body);
    }
    if (pathname === '/api/bank/use') {
      const id = authenticatedPlayer(time);
      const result = useBank(db, id, data, time);
      return json(response, 200, { ok: true, result, bank: readBank(db, id, time), player: playerView(db, id, time) });
    }
    if (pathname === '/api/hospital/use') {
      const id = authenticatedPlayer(time);
      const result = useHospital(db, id, data, time);
      return json(response, 200, { ok: true, result, player: playerView(db, id, time) });
    }
    if (pathname === '/api/inventory/use') {
      const id = authenticatedPlayer(time);
      const use = useItem(db, id, data, time);
      return json(response, 200, { ok: true, use, inventory: readShop(db, id, time).inventory, player: playerView(db, id, time) });
    }
    if (/^\/api\/(dining|gym|school)\/use$/.test(pathname)) {
      const id = authenticatedPlayer(time);
      const kind = pathname.split('/')[2] as FacilityKind;
      const result = useFacility(db, id, kind, data, time, shelfRandom);
      return json(response, 200, { ok: true, result, facility: readFacility(db, id, kind, time, shelfRandom), player: playerView(db, id, time) });
    }
    if (pathname === '/api/inventory/sell') {
      const id = authenticatedPlayer(time);
      const sale = sellItem(db, id, data, time);
      return json(response, 200, { ok: true, sale, inventory: readShop(db, id, time).inventory, player: playerView(db, id, time) });
    }
    const action = pathname.slice(5) as 'enter' | 'job' | 'work' | 'return' | 'refresh';
    json(response, 200, { ok: true, ...playerAction(db, authenticatedPlayer(time), action, data, time, random) });
  }

  function startSession(id: number, time: number, previous?: string) {
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM player_sessions WHERE expires_at <= ? OR token_hash = ?')
      .run(time, previous ? digest(previous) : null);
    db.prepare('INSERT INTO player_sessions VALUES (?, ?, ?)').run(digest(token), id, time + sessionSeconds * 1000);
    return { token, player: playerView(db, id, time) };
  }
}

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function sessionToken(request: IncomingMessage) {
  for (const part of request.headers.cookie?.split(';') ?? []) {
    const [name, token] = part.trim().split('=');
    if (name === cookieName && /^[0-9a-f]{64}$/.test(token ?? '')) return token;
  }
}

function sendSession(response: ServerResponse, status: number, session: { token: string; player: unknown }) {
  response.setHeader('Set-Cookie', `${cookieName}=${session.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionSeconds}`);
  json(response, status, { ok: true, player: session.player });
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType && contentType !== 'application/json') throw new PlayerError(415, 'unsupported-content-type');
  if (Number(request.headers['content-length']) > maxBody) throw new PlayerError(413, 'payload-too-large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBody) {
      request.resume();
      throw new PlayerError(413, 'payload-too-large');
    }
    chunks.push(chunk);
  }
  if (!size) return {};
  if (!contentType) throw new PlayerError(415, 'unsupported-content-type');
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PlayerError(400, 'invalid-json');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PlayerError(400, 'invalid-request');
  return value as Record<string, unknown>;
}

async function staticFile(request: IncomingMessage, response: ServerResponse, pathname: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    throw new PlayerError(405, 'method-not-allowed');
  }
  let name: string;
  try {
    name = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    throw new PlayerError(400, 'invalid-request');
  }
  const type = mimeTypes.get(extname(name).toLowerCase());
  if (!type || name.split('/').some(part => !part || part.startsWith('.')) || /[\\:\u0000]/.test(name)) {
    throw new PlayerError(404, 'not-found');
  }
  let bytes: Buffer;
  try {
    const root = await realpath(webRoot);
    const path = await realpath(resolve(root, name));
    const inside = relative(root, path);
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new PlayerError(404, 'not-found');
    }
    bytes = await readFile(path);
  } catch {
    throw new PlayerError(404, 'not-found');
  }
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length, 'X-Content-Type-Options': 'nosniff' });
  response.end(request.method === 'HEAD' ? undefined : bytes);
}
