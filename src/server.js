// Runs the site on this computer, for this computer only.
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { madeUp } from './people.js';
import { readSettings } from './settings.js';
import { openVotes } from './votes.js';

const HERE = fileURLToPath(new URL('..', import.meta.url)), PUBLIC = join(HERE, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2'
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store'
};

/** Reads everything in the folder once. A request is only ever answered from this list, so no path can lead anywhere else. */
function readSite(folder) {
  const site = new Map();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const type = entry.isFile() ? TYPES[extname(entry.name).toLowerCase()] : undefined;
    if (!type) continue;
    const file = join(entry.parentPath, entry.name), path = `/${relative(folder, file).split(sep).join('/')}`;
    site.set(path.replace(/\/index\.html$/, '/'), { type, body: readFileSync(file) });
  }
  return site;
}

function readBody(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    let done = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('close', onClose);
    };
    const finish = value => {
      if (done) return;
      done = true;
      cleanup();
      resolve(value);
    };
    const onData = part => {
      size += part.length;
      if (size > limit) {
        parts.length = 0;
        req.pause();
        finish(null);
        return;
      }
      parts.push(part);
    };
    const onEnd = () => finish(Buffer.concat(parts));
    const onClose = () => {
      if (done) return;
      done = true;
      cleanup();
      reject(new Error('Request closed before end'));
    };
    const onError = error => {
      if (done) return;
      done = true;
      cleanup();
      reject(error);
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('close', onClose);
    req.on('error', onError);
  });
}

/** Port 0 is any free port. Guesses are kept in memory unless GUESSES_FILE names a file. */
export async function startServer({ port = 0, host, env = {}, deck = madeUp, ai = null, folder = PUBLIC } = {}) {
  const listenHost = host ?? env.HOST ?? '127.0.0.1';
  const settings = readSettings(env), votes = openVotes(env.GUESSES_FILE), site = readSite(folder);
  const app = createApp({ ...deck, people: settings.people === 'none' ? [] : deck.people, votes, settings, ai });

  async function answer(req, res) {
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) { res.writeHead(405, { ...HEADERS, Allow: 'GET, HEAD, POST' }).end(); return; }
    const { pathname, search } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      const limit = pathname.startsWith('/api/profile/') ? 600_000 : (pathname === '/api/stripe/webhook' ? 65_536 : 10_000);
      const body = req.method === 'POST' ? await readBody(req, limit) : undefined;
      if (body === null) {
        res.writeHead(413, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' }).end(JSON.stringify({ error: 'Too long.' }));
        return;
      }
      const response = await app(new Request(`http://localhost${pathname}${search}`, { method: req.method, headers: req.headers, body }));
      const headers = { ...HEADERS, ...Object.fromEntries(response.headers) };
      const payload = req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer());
      if (req.method === 'HEAD') await response.body?.cancel();
      res.writeHead(response.status, headers).end(payload);
      return;
    }
    if (req.method === 'POST') {
      res.writeHead(405, { ...HEADERS, Allow: 'GET, HEAD' }).end();
      return;
    }
    if (pathname === '/post-a-photo') {
      res.writeHead(302, { ...HEADERS, Location: '/evaluate.html', 'Cache-Control': 'no-store' }).end();
      return;
    }
    let assetPath = pathname;
    let isDynamicPage = false;
    if (/^\/guess\/[a-zA-Z0-9_-]{1,40}$/.test(pathname)) {
      assetPath = '/guess.html';
      isDynamicPage = true;
    } else if (/^\/results\/[a-zA-Z0-9_-]{1,40}$/.test(pathname)) {
      assetPath = '/results.html';
      isDynamicPage = true;
    }
    const page = site.get(assetPath);
    if (!page) res.writeHead(404, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
    else {
      const cache = !isDynamicPage && page.type.startsWith('image/') ? 'public, max-age=300' : 'no-store';
      res.writeHead(200, { ...HEADERS, 'Cache-Control': cache, 'Content-Type': page.type }).end(req.method === 'HEAD' ? undefined : page.body);
    }
  }

  const server = createServer((req, res) => answer(req, res).catch(error => {
    if (!(error instanceof TypeError && error.code === 'ERR_INVALID_URL')) console.error(error);
    if (!res.headersSent) res.writeHead(error.code === 'ERR_INVALID_URL' ? 400 : 500);
    res.end();
  }));
  await new Promise((ready, failed) => server.once('error', failed).listen(port, listenHost, ready));
  return {
    url: `http://${listenHost === '0.0.0.0' ? '127.0.0.1' : listenHost}:${server.address().port}`, votes, settings,
    close: async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); votes.close(); }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Local npm start defaults to 'owner' so test guesses don't count as votes; production sets GUESSES_BY=player.
  // Photos sent in on this computer are approved with a throwaway key. A server that others can reach takes none until it is given a REVIEW_KEY.
  const reviewKey = process.env.HOST ? '' : randomBytes(12).toString('hex');
  const env = { GUESSES_BY: 'owner', GUESSES_FILE: join(HERE, 'data/guesses.db'), REVIEW_KEY: reviewKey, ...process.env };
  const { url, close } = await startServer({ port: Number(process.env.PORT ?? 4200), env });
  let closing;
  const stop = () => {
    closing ??= close().then(() => { process.exitCode = 0; });
    return closing;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(madeUp.sample ? `What's My Name? ${url}\nThe people in it are made up, and their faces are drawings.` : `What's My Name? ${url}`);
  if (reviewKey && env.REVIEW_KEY === reviewKey) console.log(`Approve photos at ${url}/review.html with the key ${reviewKey} (new at every start).`);
}
