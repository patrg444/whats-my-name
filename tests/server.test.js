// What the server gives away, what it accepts, and what it refuses.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { predictAiAgreement, topAiGuesses } from '../src/ai.js';
import { selectDailyDeck, utcPrevDay, utcToday } from '../src/daily.js';
import { madeUp } from '../src/people.js';
import { whole } from '../src/score.js';
import { startServer } from '../src/server.js';
import worker from '../src/worker.js';

const NAMES = madeUp.people.flatMap(({ name, alsoRight }) => [name, ...alsoRight]);
const [first] = madeUp.people;
const player = number => number.toString(16).padStart(32, '0');

const served = (title, run, options) => test(title, async () => {
  const server = await startServer(options);
  try { await run(server); } finally { await server.close(); }
});

/** Sends the path exactly as it is written here. */
const ask = ({ url }, path, { method = 'GET', headers = {}, body } = {}) => new Promise((yes, no) => {
  const { hostname, port } = new URL(url);
  request({ hostname, port, path, method, headers, agent: false }, response => {
    let text = '';
    response.setEncoding('utf8').on('data', part => { text += part; }).on('end', () => yes({ status: response.statusCode, headers: response.headers, text }));
  }).on('error', no).end(body);
});
const guess = (server, body, headers = { 'Content-Type': 'application/json' }) => ask(server, '/api/guess', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

served('before a guess, nothing the server gives out holds a name, AI priors, or a tally', async server => {
  for (let i = 0; i < server.settings.minVotes; i++) await guess(server, { person: first.id, player: player(i), guess: 'Osmira' });
  const peopleRes = await ask(server, '/api/people');
  const peopleLower = peopleRes.text.toLowerCase();
  for (const name of [...madeUp.people.map(p => p.name), 'Osmira']) {
    assert.equal(new RegExp(`\\b${name.toLowerCase()}\\b`).test(peopleLower), false, `/api/people gives away ${name}`);
  }
  for (const leak of ['wikimedia', 'aipriors', 'ai_priors', '"cohort"', '"scores"', 'alsoright', 'credit']) {
    assert.equal(peopleLower.includes(leak), false, `/api/people must not expose ${leak}`);
  }
  const { sample, people } = JSON.parse(peopleRes.text);
  assert.equal(sample, false);
  assert.equal(people.length, madeUp.people.length);
  for (const person of people) assert.deepEqual(Object.keys(person), ['id', 'face', 'alt', 'width', 'height']);

  const personRes = await ask(server, `/api/person/${first.id}`);
  assert.equal(personRes.status, 200);
  const personLower = personRes.text.toLowerCase();
  for (const name of [first.name, ...(first.alsoRight ?? []), 'Osmira']) {
    assert.equal(new RegExp(`\\b${name.toLowerCase()}\\b`).test(personLower), false, `/api/person/:id gives away ${name}`);
  }
  for (const leak of ['wikimedia', 'aipriors', 'ai_priors', '"cohort"', '"scores"', 'alsoright', 'credit', 'topguesses']) {
    assert.equal(personLower.includes(leak), false, `/api/person/:id must not expose ${leak}`);
  }
  assert.deepEqual(Object.keys(JSON.parse(personRes.text).person), ['id', 'face', 'alt', 'width', 'height', 'community']);
});

served('a guess gets the name, explicit score provenance and denominator, Top-5 guesses, and photo credit', async server => {
  const lower = first.name.toLowerCase();
  const extra = first.credit ? { credit: first.credit } : {};
  const { minVotes } = server.settings;

  const realTrial = JSON.parse((await guess(server, { person: first.id, player: player(1), guess: ` ${lower}` })).text);
  const expectedRealAi = whole(predictAiAgreement({ person: first, guess: first.name }));
  const expectedTopAi = topAiGuesses({ person: first, groupAccents: server.settings.groupAccents, limit: 5 });
  assert.equal(expectedTopAi.length, 5, 'curated portrait should expose Top-5 AI probabilities');
  assert.deepEqual(realTrial, {
    guess: first.name,
    name: first.name,
    right: true,
    score: expectedRealAi,
    source: 'ai_estimate',
    voters: 0,
    minVotes,
    same: null,
    topGuesses: expectedTopAi,
    topGuessesSource: 'ai_estimate',
    calibrated: false,
    ...extra
  });
  assert.ok(Number.isInteger(realTrial.score) && realTrial.score >= 0 && realTrial.score < 100, `Trial 1 real name must not be fake 100 or null: ${realTrial.score}`);

  const novelTrial = JSON.parse((await guess(server, { person: first.id, player: player(2), guess: 'osmira' })).text);
  const expectedNovelAi = whole(predictAiAgreement({ person: first, guess: 'Osmira' }));
  assert.deepEqual(novelTrial, {
    guess: 'Osmira',
    name: first.name,
    right: false,
    score: expectedNovelAi,
    source: 'ai_estimate',
    voters: 1,
    minVotes,
    same: null,
    topGuesses: expectedTopAi,
    topGuessesSource: 'ai_estimate',
    calibrated: false,
    ...extra
  });
  assert.ok(Number.isInteger(novelTrial.score) && novelTrial.score >= 0 && novelTrial.score <= 1);

  for (let i = 3; i < minVotes + 1; i++) await guess(server, { person: first.id, player: player(i), guess: 'Osmira' });
  const zeroShare = JSON.parse((await guess(server, { person: first.id, player: player(999), guess: `${first.name}x` })).text);
  assert.equal(zeroShare.score, 0);
  assert.equal(zeroShare.source, 'votes');
  assert.equal(zeroShare.same, 0);
  assert.equal(zeroShare.voters, minVotes);
  assert.equal(zeroShare.topGuessesSource, 'votes');
  assert.deepEqual(zeroShare.topGuesses, [
    { name: 'Osmira', percent: whole(100 * (minVotes - 1) / minVotes), count: minVotes - 1 },
    { name: first.name, percent: whole(100 / minVotes), count: 1 }
  ]);

  const osmiraShare = JSON.parse((await guess(server, { person: first.id, player: player(998), guess: 'Osmira' })).text);
  assert.equal(osmiraShare.score, Math.round(100 * (minVotes - 1) / (minVotes + 1)));
  assert.equal(osmiraShare.source, 'votes');
  assert.equal(osmiraShare.same, minVotes - 1);
  assert.equal(osmiraShare.voters, minVotes + 1);

  const communityReal = JSON.parse((await guess(server, { person: first.id, player: player(997), guess: first.name })).text);
  assert.equal(communityReal.right, true);
  assert.equal(communityReal.source, 'votes');
  assert.equal(communityReal.same, 1);
  assert.equal(communityReal.voters, minVotes + 2);
  assert.equal(communityReal.score, whole(100 / (minVotes + 2)));
});

served('POST /api/guess returns top 5 community guesses ranked by count DESC, name ASC when >= 6 distinct names exist', async server => {
  const person = madeUp.people[1];
  const seeded = [
    ...Array(4).fill('Mark'),
    ...Array(3).fill('Zara'),
    ...Array(3).fill('Claire'),
    ...Array(2).fill('Lucas'),
    ...Array(2).fill('Liam'),
    'Noah'
  ];
  for (let i = 0; i < seeded.length; i++) {
    const res = await guess(server, { person: person.id, player: player(100 + i), guess: seeded[i] });
    assert.equal(res.status, 200);
  }
  const reply = JSON.parse((await guess(server, { person: person.id, player: player(999), guess: 'Noah' })).text);
  assert.equal(reply.source, 'votes');
  assert.equal(reply.topGuessesSource, 'votes');
  assert.equal(reply.voters, 15);
  assert.deepEqual(reply.topGuesses, [
    { name: 'Mark', percent: whole(100 * 4 / 15), count: 4 },
    { name: 'Claire', percent: whole(100 * 3 / 15), count: 3 },
    { name: 'Zara', percent: whole(100 * 3 / 15), count: 3 },
    { name: 'Liam', percent: whole(100 * 2 / 15), count: 2 },
    { name: 'Lucas', percent: whole(100 * 2 / 15), count: 2 }
  ]);
}, { env: { MIN_VOTES: '5' } });

served('guesses that arrive at the same moment are each scored on the votes before them, and saved once', async server => {
  const { minVotes } = server.settings, count = minVotes * 3;
  const trialScore = predictAiAgreement({ person: first, guess: 'Osmira' });
  await Promise.all(Array.from({ length: count }, (_, i) => guess(server, { person: first.id, player: player(i), guess: 'Osmira' })));
  await Promise.all(Array.from({ length: 10 }, () => guess(server, { person: first.id, player: player(5000), guess: 'Osmira' })));
  const rows = server.votes.all();
  assert.deepEqual(rows.map(row => row.number), Array.from({ length: count + 10 }, (_, i) => i + 1));
  assert.deepEqual(rows.slice(0, count).map(row => row.score), Array.from({ length: count }, (_, i) => i < minVotes ? trialScore : 100));
  assert.equal(rows.filter(row => row.vote).length, count + 1, 'ten guesses at once by one player are one vote');
});

served('something that is not a guess is refused, and nothing is saved', async server => {
  const good = { person: first.id, player: player(1), guess: 'Osmira' };
  for (const [status, body] of [
    [400, { ...good, guess: '' }], [400, { ...good, guess: '  ' }], [400, { ...good, guess: '\u200b' }], [400, { ...good, guess: '?!' }], [400, { ...good, guess: 7 }], [400, { ...good, guess: 'a'.repeat(41) }],
    [400, { ...good, player: undefined }], [400, { ...good, player: 'me' }], [400, { ...good, player: player(1).toUpperCase().replace('0', 'G') }],
    [404, { ...good, person: 'person-99' }], [404, { ...good, person: undefined }], [404, { ...good, person: ['person-1'] }],
    [400, 'not json'], [400, 'null'], [400, '[]'], [413, { ...good, more: 'x'.repeat(2_000) }], [413, { ...good, more: 'x'.repeat(50_000) }]
  ]) assert.equal((await guess(server, body)).status, status, JSON.stringify(body).slice(0, 90));
  assert.deepEqual(server.votes.all(), []);
});

served("another website cannot guess through a visitor's browser", async server => {
  const body = JSON.stringify({ person: first.id, player: player(1), guess: 'Osmira' });
  for (const type of ['text/plain', 'text/plain;application/json', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', undefined]) {
    assert.equal((await guess(server, body, type ? { 'Content-Type': type } : {})).status, 415, String(type));
  }
  const allowed = await ask(server, '/api/guess', { method: 'OPTIONS', headers: { Origin: 'http://elsewhere.test', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assert.equal(allowed.status, 405);
  assert.equal(allowed.headers['access-control-allow-origin'], undefined);
  assert.deepEqual(server.votes.all(), []);
});

served('only the files in public/ can be fetched, and no address leads anywhere else', async server => {
  for (const path of ['/src/people.js', '/package.json', '/data/guesses.db', '/tests/chrome.js', '/.gitignore', '/faces/', '/faces', '/index.html/', '/../src/people.js', '/faces/../../src/people.js', '/%2e%2e/src/people.js',
    '/..%2fsrc%2fpeople.js', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/..\\src\\people.js', '//src/people.js', '//elsewhere.test/', '/\\elsewhere.test/', '/%00', '/%', 'http://elsewhere.test/src/people.js', '/api', '/api/', '/api/votes', '/api/../src/people.js']) {
    const { status, headers } = await ask(server, path);
    if (path === '//elsewhere.test/' || path === '/\\elsewhere.test/') assert.equal(status, 200, 'the start page'); else assert.ok([400, 404].includes(status), `${path}: ${status}`);
    assert.equal(headers.location, undefined, path);
  }
});

served('other ways of asking are refused', async server => {
  for (const [path, method, allow] of [
    ['/api/people', 'POST', 'GET, HEAD'], ['/api/guess', 'GET', 'POST'], ['/api/guess', 'PUT', 'GET, HEAD, POST'], ['/api/guess', 'DELETE', 'GET, HEAD, POST'],
    ['/', 'POST', 'GET, HEAD'], ['/', 'DELETE', 'GET, HEAD, POST'], ['/api/people', 'TRACE', 'GET, HEAD, POST']
  ]) {
    const res = await ask(server, path, { method });
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.equal(res.headers.allow, allow, `${method} ${path}`);
  }
  const getPeople = await ask(server, '/api/people');
  const headPeople = await ask(server, '/api/people', { method: 'HEAD' });
  assert.equal(headPeople.status, 200);
  assert.equal(headPeople.text, '');
  for (const header of ['content-type', 'cache-control', 'x-content-type-options']) {
    assert.equal(headPeople.headers[header], getPeople.headers[header], header);
  }
  const headGuess = await ask(server, '/api/guess', { method: 'HEAD' });
  assert.equal(headGuess.status, 405);
  assert.equal(headGuess.headers.allow, 'POST');
  assert.equal(headGuess.text, '');
  assert.equal((await ask(server, '/', { method: 'HEAD' })).status, 200);
});

served('an oversized body gets 413 with security headers and a JSON error', async server => {
  const res = await guess(server, { person: first.id, player: player(1), guess: 'Osmira', more: 'x'.repeat(12_000) });
  assert.equal(res.status, 413);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.headers['content-security-policy']);
  assert.deepEqual(JSON.parse(res.text), { error: 'Too long.' });
});

test('static raster portraits are served with matching MIME types regardless of extension case', async () => {
  const folder = mkdtempSync(join(fileURLToPath(new URL('../public/', import.meta.url)), 'mime-test-'));
  const dir = basename(folder);
  try {
    const fixtures = [
      ['a.jpg', 'image/jpeg'],
      ['b.jpeg', 'image/jpeg'],
      ['c.png', 'image/png'],
      ['d.webp', 'image/webp'],
      ['e.avif', 'image/avif'],
      ['F.JPG', 'image/jpeg']
    ];
    for (const [file] of fixtures) writeFileSync(join(folder, file), 'img');
    const server = await startServer();
    try {
      for (const [file, type] of fixtures) {
        const res = await ask(server, `/${dir}/${file}`);
        assert.equal(res.status, 200, file);
        assert.equal(res.headers['content-type'], type, file);
        assert.equal(res.text, 'img', file);
      }
    } finally {
      await server.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the CLI server shuts down cleanly on SIGTERM and SIGINT', async () => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const child = spawn(process.execPath, ['src/server.js'], {
      env: { ...process.env, PORT: '0', GUESSES_FILE: ':memory:' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      let out = '';
      await new Promise((ready, failed) => {
        const onEarlyExit = (code, sig) => failed(new Error(`Exited early (${code}, ${sig})`));
        child.once('error', failed);
        child.once('exit', onEarlyExit);
        child.stdout.setEncoding('utf8').on('data', chunk => {
          out += chunk;
          if (out.includes("What's My Name? http://")) {
            child.off('exit', onEarlyExit);
            ready();
          }
        });
      });
      const exited = new Promise(resolve => child.once('exit', (code, sig) => resolve({ code, sig })));
      child.kill(signal);
      assert.deepEqual(await exited, { code: 0, sig: null }, signal);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
});

const hidden = { ...madeUp.people[1], cleared: undefined }, maybe = { ...madeUp.people[2], cleared: 'yes' };
served('somebody who is not cleared is not in the game, and cannot be guessed at', async server => {
  assert.deepEqual(JSON.parse((await ask(server, '/api/people')).text).people.map(({ id }) => id), [first.id]);
  for (const { id } of [hidden, maybe]) assert.equal((await guess(server, { person: id, player: player(1), guess: 'Osmira' })).status, 404);
}, { deck: { sample: true, people: [first, hidden, maybe] } });

served('the settings reach the game', async server => {
  await guess(server, { person: first.id, player: player(1), guess: 'Osmíra' });
  await guess(server, { person: first.id, player: player(2), guess: 'Osmira' });
  assert.equal(JSON.parse((await guess(server, { person: first.id, player: player(3), guess: 'Osmira' })).text).score, 50);
}, { env: { MIN_VOTES: '2', GROUP_ACCENTS: 'no' } });

served('guesses made as a test are never votes', async server => {
  const trialScore = whole(predictAiAgreement({ person: first, guess: 'Osmira' }));
  for (let i = 0; i < 3; i++) assert.equal(JSON.parse((await guess(server, { person: first.id, player: player(i), guess: 'Osmira' })).text).score, trialScore);
  assert.deepEqual(server.votes.all().map(row => row.vote), [0, 0, 0]);
}, { env: { MIN_VOTES: '1', GUESSES_BY: 'test' } });

served('GET /api/people?mode=... deterministically serves daily, vintage, community, and free decks without leaking era or names', async server => {
  const today = utcToday();
  const yesterday = utcPrevDay(today);

  const unfiltered = JSON.parse((await ask(server, `/api/people?date=not-a-date`)).text);
  assert.equal(unfiltered.mode, undefined);
  assert.equal(unfiltered.people.length, madeUp.people.length);

  const badMode = await ask(server, '/api/people?mode=bogus');
  assert.equal(badMode.status, 400);

  const badDate = await ask(server, '/api/people?mode=daily&date=2020-01-01');
  assert.equal(badDate.status, 400);

  const badFreeDate = await ask(server, '/api/people?mode=free&date=2026-99-99');
  assert.equal(badFreeDate.status, 400);

  const d1Res = await ask(server, `/api/people?mode=daily&date=${today}`);
  assert.equal(d1Res.status, 200);
  const d1 = JSON.parse(d1Res.text);
  const d2 = JSON.parse((await ask(server, `/api/people?mode=daily`)).text);
  assert.equal(d1.mode, 'daily');
  assert.equal(d1.date, today);
  assert.equal(d1.people.length, 8);
  assert.deepEqual(d1.people, d2.people);
  for (const p of d1.people) {
    assert.deepEqual(Object.keys(p), ['id', 'face', 'alt', 'width', 'height']);
    assert.equal(p.id >= 'c37' && p.id <= 'c46', false, `vintage portrait leaked into daily: ${p.id}`);
  }
  assert.deepEqual(d1.modes, {
    daily: { count: 8, available: true },
    vintage: { count: 8, available: true },
    community: { count: 0, available: false },
    free: { count: madeUp.people.length, available: true }
  });

  const yRes = await ask(server, `/api/people?mode=daily&date=${yesterday}`);
  assert.equal(yRes.status, 200);
  assert.equal(JSON.parse(yRes.text).date, yesterday);

  const vintage = JSON.parse((await ask(server, '/api/people?mode=vintage')).text);
  assert.equal(vintage.people.length, 8);
  for (const p of vintage.people) {
    assert.ok(['c37', 'c38', 'c39', 'c40', 'c41', 'c43', 'c44', 'c46'].includes(p.id), p.id);
  }

  const community = JSON.parse((await ask(server, '/api/people?mode=community')).text);
  assert.deepEqual(community.people, []);
  assert.equal(community.modes.community.available, false);

  const free = JSON.parse((await ask(server, '/api/people?mode=free&date=2025-02-01')).text);
  assert.equal(free.people.length, madeUp.people.length);
});

served('GET /api/person/:id serves curated portraits cleanly and refuses unknown or non-GET methods', async server => {
  const res = await ask(server, `/api/person/${first.id}`);
  assert.equal(res.status, 200);
  const body = JSON.parse(res.text);
  assert.deepEqual(body, {
    status: 'active',
    person: {
      id: first.id,
      face: first.face,
      alt: first.alt,
      width: first.width,
      height: first.height,
      community: false
    }
  });
  const head = await ask(server, `/api/person/${first.id}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  const post = await ask(server, `/api/person/${first.id}`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');

  assert.equal((await ask(server, '/api/person/does-not-exist')).status, 404);
  assert.equal((await ask(server, '/api/person/u_0123456789abcdef')).status, 404);
});

served('POST /api/daily/complete and GET /api/daily/stats enforce idempotency, UTC filtering, and metric switching', async server => {
  const date = utcToday();
  const dailyIds = selectDailyDeck({ people: madeUp.people, date, mode: 'daily', size: 8 }).map(p => p.id);
  const p1 = madeUp.people.find(p => p.id === dailyIds[0]);
  const p2 = madeUp.people.find(p => p.id === dailyIds[1]);

  // Validation checks
  assert.equal((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ date, mode: 'daily', player: player(1) })
  })).status, 415);
  assert.equal((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'free', player: player(1) })
  })).status, 400);
  assert.equal((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '2020-01-01', mode: 'daily', player: player(1) })
  })).status, 400);
  assert.equal((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'daily', player: 'bad' })
  })).status, 400);
  assert.equal((await ask(server, '/api/daily/stats?player=bad')).status, 400);
  assert.equal((await ask(server, '/api/daily/stats?mode=free')).status, 400);

  // Give p1 minVotes (3) votes so guesses on p1 are vote-scored
  for (let i = 10; i < 13; i++) {
    await guess(server, { person: p1.id, player: player(i), guess: p1.name });
  }

  // Player 1 guesses p1 (votes-scored 100%, right) and p2 (ai_estimate, right)
  await guess(server, { person: p1.id, player: player(1), guess: p1.name });
  await guess(server, { person: p2.id, player: player(1), guess: p2.name });
  // Player 2 guesses p1 wrong (0% vote share)
  await guess(server, { person: p1.id, player: player(2), guess: 'Osmira' });
  // Player 3 only guesses p2 (avgVoteShare = null)
  await guess(server, { person: p2.id, player: player(3), guess: p2.name });

  const c1 = JSON.parse((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'daily', player: player(1) })
  })).text);
  assert.equal(c1.metric, 'matches');
  assert.equal(c1.totalPlayers, 1);
  assert.equal(c1.run.guessedCount, 2);
  assert.equal(c1.run.skippedCount, 6);
  assert.equal(c1.run.rightCount, 2);
  assert.equal(c1.run.voteScoredCount, 1);
  assert.equal(c1.run.avgVoteShare, 100);

  // Idempotent repeat does not duplicate
  const c1Repeat = JSON.parse((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'daily', player: player(1) })
  })).text);
  assert.equal(c1Repeat.totalPlayers, 1);

  // Second scored player unlocks vote_share metric
  const c2 = JSON.parse((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'daily', player: player(2) })
  })).text);
  assert.equal(c2.metric, 'vote_share');
  assert.equal(c2.totalPlayers, 2);
  assert.equal(c2.metricPoolCount, 2);
  assert.equal(c2.aheadPercent, 0);

  // Third player has avgVoteShare === null, so gets matches while totalPlayers = 3
  const c3 = JSON.parse((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'daily', player: player(3) })
  })).text);
  assert.equal(c3.metric, 'matches');
  assert.equal(c3.totalPlayers, 3);
  assert.equal(c3.metricPoolCount, 3);
  assert.equal(c3.playerValue, 1);

  // Anonymous stats uses vote_share because >= 2 scored players exist
  const anon = JSON.parse((await ask(server, `/api/daily/stats?date=${date}&mode=daily`)).text);
  assert.equal(anon.metric, 'vote_share');
  assert.equal(anon.totalPlayers, 3);
  assert.equal(anon.metricPoolCount, 2);
  assert.equal(anon.run, null);
  assert.ok(anon.buckets.every(b => b.isPlayer === false));
}, { env: { MIN_VOTES: '3' } });

served('POST /api/daily/complete returns 400 when daily deck is empty (PEOPLE=none)', async server => {
  const res = await ask(server, '/api/daily/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: utcToday(), mode: 'daily', player: player(1) })
  });
  assert.equal(res.status, 400);
}, { env: { PEOPLE: 'none' } });

served('page route /post-a-photo redirects 302 to /evaluate.html and worker rewrites /guess/:id and /results/:id', async server => {
  const redir = await ask(server, '/post-a-photo');
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.location, '/evaluate.html');
  assert.ok(redir.headers['content-security-policy']);

  const headRedir = await ask(server, '/post-a-photo', { method: 'HEAD' });
  assert.equal(headRedir.status, 302);
  assert.equal(headRedir.text, '');

  assert.equal((await ask(server, '/post-a-photo', { method: 'POST' })).status, 405);

  if (existsSync(new URL('../public/guess.html', import.meta.url))) {
    const g = await ask(server, '/guess/c01');
    assert.equal(g.status, 200);
    assert.equal(g.headers['cache-control'], 'no-store');
  }
  if (existsSync(new URL('../public/results.html', import.meta.url))) {
    const r = await ask(server, '/results/u_0123456789abcdef');
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
  }

  // Verify Worker page rewrites and security headers
  const fetchedPaths = [];
  const mockEnv = {
    ASSETS: {
      async fetch(req) {
        fetchedPaths.push(new URL(req.url).pathname);
        return new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    }
  };
  const wGuess = await worker.fetch(new Request('https://namemyface.com/guess/u_0123456789abcdef'), mockEnv);
  assert.equal(wGuess.status, 200);
  assert.equal(wGuess.headers.get('cache-control'), 'no-store');
  assert.ok(wGuess.headers.get('content-security-policy'));

  const wResults = await worker.fetch(new Request('https://namemyface.com/results/u_0123456789abcdef'), mockEnv);
  assert.equal(wResults.status, 200);
  assert.equal(wResults.headers.get('cache-control'), 'no-store');

  const wPost = await worker.fetch(new Request('https://namemyface.com/post-a-photo'), mockEnv);
  assert.equal(wPost.status, 302);
  assert.equal(wPost.headers.get('location'), '/evaluate.html');

  assert.deepEqual(fetchedPaths, ['/guess.html', '/results.html']);

  // Verify Worker handles Cloudflare Static Assets 307 .html-stripping redirects internally without redirecting /guess/:id or /results/:id
  const cfAssetsEnv = {
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        if (p.endsWith('.html')) {
          return new Response(null, { status: 307, headers: { Location: p.slice(0, -5) } });
        }
        return new Response(`<html>${p}</html>`, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    }
  };
  const cfGuess = await worker.fetch(new Request('https://namemyface.com/guess/c01'), cfAssetsEnv);
  assert.equal(cfGuess.status, 200);
  assert.equal(await cfGuess.text(), '<html>/guess</html>');
  assert.equal(cfGuess.headers.get('location'), null);

  const cfResults = await worker.fetch(new Request('https://namemyface.com/results/u_0123456789abcdef'), cfAssetsEnv);
  assert.equal(cfResults.status, 200);
  assert.equal(await cfResults.text(), '<html>/results</html>');
  assert.equal(cfResults.headers.get('location'), null);
});
