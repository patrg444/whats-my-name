// Black-box SEO acceptance tests: robots.txt, sitemap.xml, head metadata, noindex hygiene, and server/worker responses.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import worker, { Game } from '../src/worker.js';

const ORIGIN = 'https://namemyface.com';
const PUBLIC = new URL('../public/', import.meta.url);
const readPublic = name => readFileSync(new URL(name, PUBLIC), 'utf8');

const INDEXABLE_PAGES = [
  { file: 'index.html', canonical: `${ORIGIN}/` },
  { file: 'evaluate.html', canonical: `${ORIGIN}/evaluate` },
  { file: 'privacy.html', canonical: `${ORIGIN}/privacy` },
  { file: 'attribution.html', canonical: `${ORIGIN}/attribution` }
];

const NOINDEX_PAGES = ['results.html', 'review.html'];

function decodeHtml(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'");
}

function parseAttrs(tag) {
  const attrs = {};
  for (const match of tag.matchAll(/([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function metaTags(html) {
  return [...html.matchAll(/<meta\b[^>]*>/gi)].map(match => parseAttrs(match[0]));
}

function linkTags(html) {
  return [...html.matchAll(/<link\b[^>]*>/gi)].map(match => parseAttrs(match[0]));
}

function scriptTags(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(([, rawAttrs, body]) => ({
    attrs: parseAttrs(rawAttrs),
    body: body.trim()
  }));
}

function pageTitle(html) {
  const match = html.match(/<title>([\s\S]*?)<\/title>/i);
  assert.ok(match, 'missing <title>');
  return decodeHtml(match[1].trim());
}

function ask({ url }, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    request({ hostname, port, path, method, headers, agent: false }, response => {
      let text = '';
      response.setEncoding('utf8').on('data', part => { text += part; }).on('end', () => {
        resolve({ status: response.statusCode, headers: response.headers, text });
      });
    }).on('error', reject).end();
  });
}

function durableStorage(db) {
  return {
    sql: {
      exec(query, ...values) {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(query) || /^\s*PRAGMA(?!\s+table_info)/i.test(query)) {
          throw new Error(`A Durable Object does not run: ${query}`);
        }
        const given = values.map(value => {
          if (value instanceof ArrayBuffer) return new Uint8Array(value);
          if (value === null || ['string', 'number'].includes(typeof value)) return value;
          throw new TypeError(`A Durable Object cannot store: ${value}`);
        });
        const rows = db.prepare(query).all(...given).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
          [key, value instanceof Uint8Array ? value.slice().buffer : value])));
        return { toArray: () => rows };
      }
    },
    transactionSync(work) {
      db.exec('BEGIN');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

test('public/robots.txt allows crawling, blocks /api/, links sitemap, and leaves noindex routes crawlable', () => {
  const robots = readPublic('robots.txt');
  const lines = robots.split(/\r?\n/).map(line => line.replace(/#.*$/, '').trim()).filter(Boolean);

  assert.ok(lines.some(line => /^User-agent:\s*\*$/i.test(line)), 'missing User-agent: *');
  assert.ok(lines.some(line => /^Allow:\s*\/$/i.test(line)), 'missing Allow: /');
  assert.ok(lines.some(line => /^Disallow:\s*\/api\/$/i.test(line)), 'missing Disallow: /api/');
  assert.ok(lines.some(line => line === `Sitemap: ${ORIGIN}/sitemap.xml`), 'missing canonical Sitemap directive');

  const disallows = lines
    .map(line => line.match(/^Disallow:\s*(.*)$/i)?.[1]?.trim())
    .filter(value => value !== undefined && value !== '');

  for (const route of ['/guess', '/guess/c01', '/results', '/results/u_0123456789abcdef', '/review', '/review.html']) {
    for (const rule of disallows) {
      assert.equal(route.startsWith(rule), false, `robots.txt must not disallow ${route} (matched ${rule})`);
    }
  }
});

test('public/sitemap.xml is valid XML listing strictly the 4 clean canonical URLs', () => {
  const xml = readPublic('sitemap.xml').trim();
  assert.match(xml, /^<\?xml\s+version="1\.0"\s+encoding="UTF-8"\s*\?>/i);
  assert.match(xml, /<urlset\b[^>]*xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"[^>]*>[\s\S]*<\/urlset>$/);

  const urlBlocks = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)];
  assert.equal(urlBlocks.length, 4, `expected exactly 4 <url> blocks, got ${urlBlocks.length}`);
  assert.equal((xml.match(/<url>/g) ?? []).length, (xml.match(/<\/url>/g) ?? []).length, 'unbalanced <url> tags');
  assert.equal((xml.match(/<loc>/g) ?? []).length, (xml.match(/<\/loc>/g) ?? []).length, 'unbalanced <loc> tags');

  const locs = urlBlocks.map(([, block]) => {
    const locMatches = [...block.matchAll(/<loc>([^<]+)<\/loc>/g)];
    assert.equal(locMatches.length, 1, `each <url> block must have one <loc>: ${block}`);
    return locMatches[0][1].trim();
  });

  assert.deepEqual(locs, INDEXABLE_PAGES.map(page => page.canonical));
  for (const loc of locs) {
    assert.equal(/\.html(?:$|[?#])|\/(?:api|guess|results|review|post-a-photo)(?:\/|$)/i.test(loc), false, `unexpected sitemap URL: ${loc}`);
  }
});

test('indexable pages have complete matching canonical/OG/Twitter metadata, zero inline scripts, and accurate copy', () => {
  for (const { file, canonical } of INDEXABLE_PAGES) {
    const html = readPublic(file);
    const metas = metaTags(html);
    const links = linkTags(html);
    const title = pageTitle(html);

    assert.ok(title.length > 0, `${file}: empty <title>`);
    const metaValue = (attr, key) => {
      const hits = metas.filter(m => m[attr]?.toLowerCase() === key.toLowerCase());
      assert.equal(hits.length, 1, `${file}: expected 1 <meta ${attr}="${key}">, got ${hits.length}`);
      assert.ok((hits[0].content ?? '').trim().length > 0, `${file}: empty ${key}`);
      return hits[0].content.trim();
    };

    const description = metaValue('name', 'description');
    assert.equal(metaValue('property', 'og:type'), 'website', file);
    assert.equal(metaValue('property', 'og:site_name'), "What's My Name?", file);
    assert.equal(metaValue('property', 'og:title'), title, `${file}: og:title mismatch`);
    assert.equal(metaValue('property', 'og:description'), description, `${file}: og:description mismatch`);
    assert.equal(metaValue('property', 'og:url'), canonical, `${file}: og:url mismatch`);
    assert.equal(metaValue('name', 'twitter:card'), 'summary', `${file}: twitter:card`);
    assert.equal(metaValue('name', 'twitter:title'), title, `${file}: twitter:title mismatch`);
    assert.equal(metaValue('name', 'twitter:description'), description, `${file}: twitter:description mismatch`);

    const canonicals = links.filter(l => (l.rel ?? '').split(/\s+/).includes('canonical'));
    assert.equal(canonicals.length, 1, `${file}: expected 1 canonical link`);
    assert.equal(canonicals[0].href, canonical, `${file}: canonical href mismatch`);

    assert.equal(
      metas.some(m => m.name?.toLowerCase() === 'robots' && /\bnoindex\b/i.test(m.content ?? '')),
      false,
      `${file}: indexable page must not have noindex`
    );
    assert.equal(
      metas.some(m => m.property?.toLowerCase() === 'og:image' || m.name?.toLowerCase() === 'twitter:image'),
      false,
      `${file}: must not leak og:image/twitter:image`
    );

    for (const script of scriptTags(html)) {
      assert.ok(script.attrs.src, `${file}: inline <script> is forbidden by CSP`);
      assert.equal(script.body, '', `${file}: <script src="..."> must not contain inline body`);
    }

    const lower = html.toLowerCase();
    assert.equal(lower.includes('agreement score'), false, `${file}: stale "agreement score" copy`);
    assert.equal(lower.includes('publish free'), false, `${file}: stale "publish free" copy`);
    assert.equal(lower.includes('friend link'), false, `${file}: stale "friend link" copy`);
    assert.equal(lower.includes('friends and strangers'), false, `${file}: stale "friends and strangers" copy`);
  }
});

test('non-indexable pages enforce meta robots noindex, zero canonical link, and zero inline scripts', () => {
  assert.equal(existsSync(new URL('guess.html', PUBLIC)), false, 'public/guess.html must not exist');
  assert.equal(existsSync(new URL('guess.js', PUBLIC)), false, 'public/guess.js must not exist');
  for (const file of NOINDEX_PAGES) {
    const html = readPublic(file);
    const metas = metaTags(html);
    const links = linkTags(html);

    const robots = metas.filter(m => m.name?.toLowerCase() === 'robots');
    assert.equal(robots.length, 1, `${file}: expected 1 <meta name="robots">`);
    assert.ok((robots[0].content ?? '').toLowerCase().split(/[\s,]+/).includes('noindex'), `${file}: robots must include noindex`);

    const canonicals = links.filter(l => (l.rel ?? '').split(/\s+/).includes('canonical'));
    assert.equal(canonicals.length, 0, `${file}: non-indexable page must not define canonical`);

    for (const script of scriptTags(html)) {
      assert.ok(script.attrs.src, `${file}: inline <script> is forbidden by CSP`);
      assert.equal(script.body, '', `${file}: <script src="..."> must not contain inline body`);
    }
  }
});

test('startServer() serves /robots.txt and /sitemap.xml with 200 and accurate Content-Type headers', async () => {
  const server = await startServer();
  try {
    for (const [path, type, file] of [
      ['/robots.txt', 'text/plain; charset=utf-8', 'robots.txt'],
      ['/sitemap.xml', 'application/xml; charset=utf-8', 'sitemap.xml']
    ]) {
      const getRes = await ask(server, path);
      assert.equal(getRes.status, 200, path);
      assert.equal(getRes.headers['content-type'], type, path);
      assert.equal(getRes.text, readPublic(file), path);

      const headRes = await ask(server, path, { method: 'HEAD' });
      assert.equal(headRes.status, 200, `HEAD ${path}`);
      assert.equal(headRes.headers['content-type'], type, `HEAD ${path}`);
      assert.equal(headRes.text, '', `HEAD ${path}`);
    }
  } finally {
    await server.close();
  }
});

test('worker.fetch sets X-Robots-Tag: noindex on API and private/dynamic routes and omits it on public indexable routes', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const game = new Game(
      { storage: durableStorage(db) },
      { GUESSES_BY: 'player', REVIEW_KEY: 'made-up-review-key-for-seo-test' }
    );
    const makeEnv = ({ stripHtmlRedirects = false } = {}) => ({
      GAME: {
        idFromName: name => name,
        get: () => ({ fetch: request => game.fetch(request) })
      },
      ASSETS: {
        async fetch(request) {
          const pathname = new URL(request.url).pathname;
          if (/^\/guess(?:\.html|\/|$)/.test(pathname)) {
            return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
          }
          if (stripHtmlRedirects && pathname.endsWith('.html')) {
            return new Response(null, { status: 307, headers: { Location: pathname.slice(0, -5) } });
          }
          const contentType = pathname === '/robots.txt'
            ? 'text/plain; charset=utf-8'
            : (pathname === '/sitemap.xml' ? 'application/xml; charset=utf-8' : 'text/html; charset=utf-8');
          return new Response(`asset:${pathname}`, { status: 200, headers: { 'Content-Type': contentType } });
        }
      }
    });

    const env = makeEnv();
    const noindexCases = [
      { path: '/api/people', method: 'GET', statuses: [200] },
      {
        path: '/api/guess',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: 'c01', player: '0'.repeat(32), guess: 'Osmira' }),
        statuses: [200]
      },
      { path: '/api/guess', method: 'GET', statuses: [405] },
      { path: '/api/guess', method: 'PUT', statuses: [405] },
      {
        path: '/api/guess',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '20000' },
        body: JSON.stringify({ person: 'c01', player: '0'.repeat(32), guess: 'Osmira' }),
        statuses: [413]
      },
      { path: '/api/photo/u_0123456789abcdef.jpg', method: 'GET', statuses: [404] },
      { path: '/review', method: 'GET', statuses: [200] },
      { path: '/review.html', method: 'GET', statuses: [200] },
      { path: '/results', method: 'GET', statuses: [200] },
      { path: '/results.html', method: 'GET', statuses: [200] },
      { path: '/results/u_0123456789abcdef', method: 'GET', statuses: [200] },
      { path: '/guess', method: 'GET', statuses: [404] },
      { path: '/guess.html', method: 'GET', statuses: [404] },
      { path: '/guess/c01', method: 'GET', statuses: [404] }
    ];

    for (const { path, method, headers, body, statuses } of noindexCases) {
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }), env);
      assert.ok(statuses.includes(res.status), `${method} ${path} returned unexpected status ${res.status}`);
      assert.equal(res.headers.get('X-Robots-Tag'), 'noindex', `${method} ${path} must set X-Robots-Tag: noindex`);
    }

    const redirectEnv = makeEnv({ stripHtmlRedirects: true });
    for (const [path, expectedStatus] of [['/results/u_0123456789abcdef', 200], ['/guess/c01', 404]]) {
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`), redirectEnv);
      assert.equal(res.status, expectedStatus, `${path} with 307 .html strip`);
      assert.equal(res.headers.get('X-Robots-Tag'), 'noindex', `${path} with 307 .html strip must set X-Robots-Tag: noindex`);
    }

    for (const path of ['/', '/evaluate', '/privacy', '/attribution', '/robots.txt', '/sitemap.xml', '/post-a-photo']) {
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`), env);
      assert.equal(res.headers.get('X-Robots-Tag'), null, `${path} must omit X-Robots-Tag`);
    }
  } finally {
    db.close();
  }
});
