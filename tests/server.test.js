// What the server gives away, what it accepts, and what it refuses.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { predictAiAgreement } from '../src/ai.js';
import { madeUp } from '../src/people.js';
import { whole } from '../src/score.js';
import { startServer } from '../src/server.js';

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
  for (const leak of ['wikimedia', 'aipriors', 'ai_priors', '"cohort"', '"scores"']) {
    assert.equal(peopleLower.includes(leak), false, `/api/people must not expose ${leak}`);
  }
  const { sample, people } = JSON.parse(peopleRes.text);
  assert.equal(sample, false);
  assert.equal(people.length, madeUp.people.length);
  for (const person of people) assert.deepEqual(Object.keys(person), ['id', 'face', 'alt', 'width', 'height']);
});

served('a guess gets the name, explicit score provenance and denominator, and photo credit', async server => {
  const lower = first.name.toLowerCase();
  const extra = first.credit ? { credit: first.credit } : {};
  const { minVotes } = server.settings;

  const realTrial = JSON.parse((await guess(server, { person: first.id, player: player(1), guess: ` ${lower}` })).text);
  const expectedRealAi = whole(predictAiAgreement({ person: first, guess: first.name }));
  assert.deepEqual(realTrial, {
    guess: first.name,
    name: first.name,
    right: true,
    score: expectedRealAi,
    source: 'ai_estimate',
    voters: 0,
    minVotes,
    same: null,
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
