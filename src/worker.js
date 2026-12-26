// Cloudflare Worker + SQLite-backed Durable Object entrypoint.
// Serves static assets from public/ via env.ASSETS and scores/persists guesses in one strongly-consistent SQLite Durable Object.
import { exactKey, looseKey } from '../public/names.js';
import { createApp } from './app.js';
import { madeUp } from './people.js';
import { score } from './score.js';
import { readSettings } from './settings.js';

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin'
};

function openDurableVotes(storage) {
  storage.sql.exec(`CREATE TABLE IF NOT EXISTS guesses (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL,
    person TEXT NOT NULL,
    player TEXT NOT NULL,
    guessed_by TEXT NOT NULL,
    typed TEXT NOT NULL,
    exact TEXT NOT NULL,
    loose TEXT NOT NULL,
    vote INTEGER NOT NULL,
    is_right INTEGER NOT NULL,
    score REAL
  )`);
  storage.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_vote_each ON guesses (person, player) WHERE vote = 1');

  return {
    take({ person, player, by, typed, groupAccents, minVotes }) {
      const exact = exactKey(typed), loose = looseKey(typed);
      return storage.transactionSync(() => {
        const col = groupAccents ? 'loose' : 'exact';
        const key = groupAccents ? loose : exact;
        const [row] = storage.sql.exec(
          `SELECT COUNT(*) AS voters, COALESCE(SUM(${col} = ?), 0) AS same
           FROM guesses WHERE vote = 1 AND person = ? AND player <> ?`,
          key, person.id, player
        ).toArray();
        const voters = Number(row?.voters ?? 0), same = Number(row?.same ?? 0);
        const result = score({ person, guess: typed, voters, same, minVotes });
        const alreadyVoted = storage.sql.exec(
          'SELECT 1 AS yes FROM guesses WHERE vote = 1 AND person = ? AND player = ? LIMIT 1',
          person.id, player
        ).toArray().length > 0;
        const vote = by === 'player' && !alreadyVoted;
        storage.sql.exec(
          `INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          new Date().toISOString(), person.id, player, by, typed, exact, loose, Number(vote), Number(result.right), result.score
        );
        return result;
      });
    },
    all: () => storage.sql.exec('SELECT * FROM guesses ORDER BY number').toArray().map(r => ({ ...r }))
  };
}

export class Game {
  constructor(ctx, env) {
    const settings = readSettings(env);
    const votes = openDurableVotes(ctx.storage);
    this.app = createApp({
      ...madeUp,
      people: settings.people === 'none' ? [] : madeUp.people,
      votes,
      settings
    });
  }

  fetch(request) {
    return this.app(request);
  }
}

export default {
  async fetch(request, env) {
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { ...SECURITY_HEADERS, Allow: 'GET, HEAD, POST' } });
    }
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
      const length = Number(request.headers.get('content-length') ?? 0);
      if (length > 10_000) {
        return new Response(JSON.stringify({ error: 'Too long.' }), {
          status: 413,
          headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
        });
      }
      const stub = env.GAME.get(env.GAME.idFromName('game'));
      const res = await stub.fetch(request);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    }
    if (request.method === 'POST') {
      return new Response(null, { status: 405, headers: { ...SECURITY_HEADERS, Allow: 'GET, HEAD' } });
    }
    return env.ASSETS.fetch(request);
  }
};
