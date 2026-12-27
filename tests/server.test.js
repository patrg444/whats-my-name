// What the server gives away, what it accepts, and what it refuses.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selectDailyDeck, utcPrevDay, utcToday } from '../src/daily.js';
import saved from '../src/deck-estimates.json' with { type: 'json' };
import { MODEL_GUESSES, estimateGuess } from '../src/estimate.js';
import { madeUp } from '../src/people.js';
import { whole } from '../src/score.js';
import { startServer } from '../src/server.js';
import worker from '../src/worker.js';
import { guessed } from './sites.js';

const NAMES = madeUp.people.flatMap(({ name, alsoRight }) => [name, ...alsoRight]);
const [first] = madeUp.people;
const player = number => number.toString(16).padStart(32, '0');
/** A face that the name model has no scores for: only real guesses count for it, once there are enough of them. */
const plain = { id: 'syn-no-model', cleared: true, name: 'Brelka', alsoRight: [], face: first.face, alt: first.alt, width: 800, height: 1000 };
const PLAIN = { sample: true, people: [plain] };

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
  for (const leak of ['wikimedia', 'aipriors', 'ai_priors', '"cohort"', '"scores"', 'alsoright', 'credit', 'gender']) {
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
  for (const leak of ['wikimedia', 'aipriors', 'ai_priors', '"cohort"', '"scores"', 'alsoright', 'credit', 'topguesses', 'gender']) {
    assert.equal(personLower.includes(leak), false, `/api/person/:id must not expose ${leak}`);
  }
  assert.deepEqual(Object.keys(JSON.parse(personRes.text).person), ['id', 'face', 'alt', 'width', 'height', 'community']);
});

served("a guess gets the name, the name model's score with the real guesses added in, the five top names, and the photo credit", async server => {
  const lower = first.name.toLowerCase();
  const extra = first.credit ? { credit: first.credit } : {};
  const { minVotes } = server.settings;
  const scores = (typed, counts) => estimateGuess({ person: first, guess: typed, real: guessed(counts) });
  const answer = async (number, typed) => JSON.parse((await guess(server, { person: first.id, player: player(number), guess: typed })).text);

  // Nobody has guessed yet: the scores are the name model's, and no name has a count.
  const likely = scores(first.name, {});
  assert.equal(likely.top.length, 5);
  for (const { percent, count } of likely.top) assert.ok(Number.isInteger(percent) && percent >= 1 && percent <= 99 && count === 0);
  assert.deepEqual(likely.top.map(({ percent }) => percent), likely.top.map(({ percent }) => percent).sort((one, two) => two - one), 'the highest score comes first');

  const realTrial = await answer(1, ` ${lower}`);
  assert.deepEqual(realTrial, {
    guess: first.name,
    name: first.name,
    right: true,
    score: likely.score,
    source: 'estimate',
    voters: 0,
    minVotes,
    same: 0,
    topGuesses: likely.top,
    topGuessesSource: 'estimate',
    ...extra
  });
  assert.ok(Number.isInteger(realTrial.score) && realTrial.score >= 0 && realTrial.score <= likely.top[0].percent, 'the real name gets a score like any other name: 0 stands for less than one in a hundred');
  assert.equal('calibrated' in realTrial, false);

  // The next player's scores have the first player's guess in them, and never their own.
  const novelTrial = await answer(2, 'osmira');
  assert.deepEqual(novelTrial, {
    guess: 'Osmira',
    name: first.name,
    right: false,
    score: 0,
    source: 'estimate',
    voters: 1,
    minVotes,
    same: 0,
    topGuesses: scores('Osmira', { [first.name]: 1 }).top,
    topGuessesSource: 'estimate',
    ...extra
  });
  assert.equal('calibrated' in novelTrial, false);

  // 18 more players say Osmira. The next one sees 20 real guesses, 19 of them the same: 19 of 20 + 20, since the model counts as 20 guesses.
  for (let number = 3; number <= 20; number++) await answer(number, 'Osmira');
  const osmiraShare = await answer(998, 'Osmira');
  assert.deepEqual([osmiraShare.source, osmiraShare.topGuessesSource, osmiraShare.voters, osmiraShare.same, osmiraShare.score], ['estimate', 'estimate', 20, 19, 47],
    'the scores stay of one kind, however many have guessed: nothing switches at MIN_VOTES');
  assert.deepEqual(osmiraShare.topGuesses[0], { name: 'Osmira', percent: 47, count: 19 });
  assert.deepEqual(osmiraShare.topGuesses, scores('Osmira', { Osmira: 19, [first.name]: 1 }).top);

  // A name that nobody typed and that the model doesn't know gets nothing.
  const zeroShare = await answer(999, `${first.name}x`);
  assert.deepEqual([zeroShare.source, zeroShare.score, zeroShare.same, zeroShare.voters], ['estimate', 0, 0, 21]);

  // The real name once more: one player said it before, so it gets at least that one guess of 22 + 20.
  const communityReal = await answer(997, first.name);
  assert.deepEqual([communityReal.right, communityReal.source, communityReal.same, communityReal.voters], [true, 'estimate', 1, 22]);
  assert.equal(communityReal.score, scores(first.name, { Osmira: 20, [first.name]: 1, [`${first.name}x`]: 1 }).score);
  assert.ok(communityReal.score >= Math.floor(100 / (MODEL_GUESSES + 22)));

  // The score that a player was shown is the score that is kept.
  const rows = server.votes.all();
  assert.deepEqual(rows.map(row => row.score_source), rows.map(() => 'estimate'));
  assert.deepEqual([rows[0].score, rows[1].score, rows.at(-3).score, rows.at(-2).score, rows.at(-1).score], [likely.score, 0, 47, 0, communityReal.score]);
}, { env: { MIN_VOTES: '20' } });

served("a face without scores from the name model shows nothing before MIN_VOTES players have guessed, and then only their guesses", async server => {
  const { minVotes } = server.settings;
  const answer = async (number, typed) => JSON.parse((await guess(server, { person: plain.id, player: player(number), guess: typed })).text);

  const early = await answer(1, 'brelka');
  assert.deepEqual(early, { guess: 'Brelka', name: 'Brelka', right: true, score: null, source: 'unavailable', voters: 0, minVotes, same: null, topGuesses: [], topGuessesSource: 'unavailable' });
  for (let number = 2; number <= minVotes; number++) assert.equal((await answer(number, 'Osmira')).source, 'unavailable');

  const zeroShare = await answer(999, 'Brelkax');
  assert.deepEqual([zeroShare.score, zeroShare.source, zeroShare.same, zeroShare.voters, zeroShare.topGuessesSource], [0, 'votes', 0, minVotes, 'votes']);
  assert.deepEqual(zeroShare.topGuesses, [
    { name: 'Osmira', percent: whole(100 * (minVotes - 1) / minVotes), count: minVotes - 1 },
    { name: 'Brelka', percent: whole(100 / minVotes), count: 1 }
  ]);

  const osmiraShare = await answer(998, 'Osmira');
  assert.deepEqual([osmiraShare.score, osmiraShare.source, osmiraShare.same, osmiraShare.voters], [Math.round(100 * (minVotes - 1) / (minVotes + 1)), 'votes', minVotes - 1, minVotes + 1]);

  const communityReal = await answer(997, 'Brelka');
  assert.deepEqual([communityReal.right, communityReal.source, communityReal.same, communityReal.voters, communityReal.score], [true, 'votes', 1, minVotes + 2, whole(100 / (minVotes + 2))]);
}, { env: { MIN_VOTES: '20' }, deck: PLAIN });

served('default MIN_VOTES = 1 scores a face without scores from the name model from the second guess onward, with real percentages and topGuesses', async server => {
  assert.equal(server.settings.minVotes, 1);
  const firstGuess = JSON.parse((await guess(server, { person: plain.id, player: player(1), guess: 'Norma' })).text);
  assert.equal(firstGuess.source, 'unavailable');
  assert.equal(firstGuess.score, null);
  assert.equal(firstGuess.voters, 0);
  assert.equal(firstGuess.minVotes, 1);
  assert.deepEqual(firstGuess.topGuesses, []);

  const secondGuess = JSON.parse((await guess(server, { person: plain.id, player: player(2), guess: 'Norma' })).text);
  assert.equal(secondGuess.source, 'votes');
  assert.equal(secondGuess.score, 100);
  assert.equal(secondGuess.same, 1);
  assert.equal(secondGuess.voters, 1);
  assert.equal(secondGuess.minVotes, 1);
  assert.equal(secondGuess.topGuessesSource, 'votes');
  assert.deepEqual(secondGuess.topGuesses, [{ name: 'Norma', percent: 100, count: 1 }]);
}, { deck: PLAIN });

served('POST /api/guess returns top 5 community guesses ranked by count DESC, name ASC when >= 6 distinct names exist, for a face without scores from the name model', async server => {
  const person = plain;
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
}, { env: { MIN_VOTES: '5' }, deck: PLAIN });

served("for a face with scores from the name model, real guesses come on top of them: each name with the number of players who guessed it", async server => {
  const person = madeUp.people[1], names = saved.faces[person.id].names;
  const [top, topShare] = names[0], [sixth, sixthShare] = names[5];
  // Four players say the model's sixth name, three its first, and one a name that it doesn't have
  const seeded = [...Array(4).fill(sixth), ...Array(3).fill(top), 'Osmira'];
  for (let i = 0; i < seeded.length; i++) assert.equal((await guess(server, { person: person.id, player: player(100 + i), guess: seeded[i] })).status, 200);

  const reply = JSON.parse((await guess(server, { person: person.id, player: player(999), guess: sixth.toLowerCase() })).text);
  const lifted = Math.floor((MODEL_GUESSES * sixthShare + 100 * 4) / (MODEL_GUESSES + 8));
  assert.deepEqual([reply.source, reply.topGuessesSource, reply.voters, reply.same, reply.score], ['estimate', 'estimate', 8, 4, lifted]);
  assert.ok(lifted > sixthShare, `${sixthShare} became ${lifted}`);
  assert.deepEqual(reply.topGuesses, estimateGuess({ person, guess: sixth, real: guessed({ [sixth]: 4, [top]: 3, Osmira: 1 }) }).top);
  assert.deepEqual(reply.topGuesses.find(({ name }) => name === sixth), { name: sixth, percent: lifted, count: 4 }, 'the score in the list is the score of whoever types that name');
  assert.deepEqual(reply.topGuesses.find(({ name }) => name === top), { name: top, percent: Math.floor((MODEL_GUESSES * topShare + 100 * 3) / (MODEL_GUESSES + 8)), count: 3 });
  assert.ok(reply.topGuesses.filter(({ count }) => count === 0).length >= 1, "names that only the model gave stay in the list, without a count");
  assert.ok(reply.topGuesses.reduce((total, { percent }) => total + percent, 0) <= 100);
});

served('guesses that arrive at the same moment are each scored on the votes before them, and saved once', async server => {
  const { minVotes } = server.settings, count = minVotes * 3;
  await Promise.all(Array.from({ length: count }, (_, i) => guess(server, { person: plain.id, player: player(i), guess: 'Osmira' })));
  await Promise.all(Array.from({ length: 10 }, () => guess(server, { person: plain.id, player: player(5000), guess: 'Osmira' })));
  const rows = server.votes.all();
  assert.deepEqual(rows.map(row => row.number), Array.from({ length: count + 10 }, (_, i) => i + 1));
  assert.deepEqual(rows.slice(0, count).map(row => row.score), Array.from({ length: count }, (_, i) => i < minVotes ? null : 100));
  assert.deepEqual(rows.slice(0, count).map(row => row.score_source), Array.from({ length: count }, (_, i) => i < minVotes ? 'unavailable' : 'votes'));
  assert.equal(rows.filter(row => row.vote).length, count + 1, 'ten guesses at once by one player are one vote');
}, { deck: PLAIN });

served("guesses that arrive at the same moment for a face with scores from the name model each get the score of that moment, and that score is saved", async server => {
  const count = 6;
  await Promise.all(Array.from({ length: count }, (_, i) => guess(server, { person: first.id, player: player(i), guess: 'Osmira' })));
  await Promise.all(Array.from({ length: 10 }, () => guess(server, { person: first.id, player: player(5000), guess: 'Osmira' })));
  const rows = server.votes.all();
  assert.deepEqual(rows.map(row => row.number), Array.from({ length: count + 10 }, (_, i) => i + 1));
  // Osmira is no name of the model's, so its score is what the players before made of it: i of i + 20
  assert.deepEqual(rows.slice(0, count).map(row => row.score), Array.from({ length: count }, (_, i) => Math.floor(100 * i / (MODEL_GUESSES + i))));
  assert.deepEqual(rows.slice(count).map(row => row.score), Array(10).fill(Math.floor(100 * count / (MODEL_GUESSES + count))), "a player's own guesses never count for their own score");
  assert.deepEqual(rows.map(row => row.score_source), rows.map(() => 'estimate'));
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
  const folder = mkdtempSync(join(tmpdir(), 'mime-test-'));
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
    const server = await startServer({ folder });
    try {
      for (const [file, type] of fixtures) {
        const res = await ask(server, `/${file}`);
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
  for (const { id } of [plain, first]) {
    await guess(server, { person: id, player: player(1), guess: 'Osmíra' });
    await guess(server, { person: id, player: player(2), guess: 'Osmira' });
  }
  // Without its accent Osmira is another name here, so one of the two players before said the same
  assert.equal(JSON.parse((await guess(server, { person: plain.id, player: player(3), guess: 'Osmira' })).text).score, 50);
  const scored = JSON.parse((await guess(server, { person: first.id, player: player(3), guess: 'Osmira' })).text);
  assert.deepEqual([scored.minVotes, scored.voters, scored.same, scored.score], [2, 2, 1, Math.floor(100 / (MODEL_GUESSES + 2))], 'also where the real guesses are added to the scores of the name model');
}, { env: { MIN_VOTES: '2', GROUP_ACCENTS: 'no' }, deck: { sample: true, people: [first, plain] } });

served('guesses made as a test are never votes', async server => {
  for (let i = 0; i < 3; i++) {
    const res = JSON.parse((await guess(server, { person: first.id, player: player(i), guess: 'Osmira' })).text);
    assert.deepEqual([res.source, res.voters, res.same, res.score], ['estimate', 0, 0, 0], "only the name model's scores, since nobody has voted");
  }
  assert.deepEqual(server.votes.all().map(row => row.vote), [0, 0, 0]);
}, { env: { MIN_VOTES: '1', GUESSES_BY: 'test' } });

served('GET /api/people?mode=daily deterministically serves the 8-portrait daily deck and rejects removed modes', async server => {
  const today = utcToday();
  const yesterday = utcPrevDay(today);

  const unfiltered = JSON.parse((await ask(server, `/api/people?date=not-a-date`)).text);
  assert.equal(unfiltered.mode, undefined);
  assert.equal(unfiltered.people.length, madeUp.people.length);

  for (const removed of ['bogus', 'vintage', 'community', 'free']) {
    assert.equal((await ask(server, `/api/people?mode=${removed}`)).status, 400, removed);
  }

  const badDate = await ask(server, '/api/people?mode=daily&date=2020-01-01');
  assert.equal(badDate.status, 400);

  const d1Res = await ask(server, `/api/people?mode=daily&date=${today}`);
  assert.equal(d1Res.status, 200);
  const d1 = JSON.parse(d1Res.text);
  const d2 = JSON.parse((await ask(server, `/api/people?mode=daily`)).text);
  assert.equal(d1.mode, 'daily');
  assert.equal(d1.date, today);
  assert.equal(d1.modes, undefined);
  assert.equal(d1.people.length, 8);
  assert.deepEqual(d1.people, d2.people);
  for (const p of d1.people) {
    assert.deepEqual(Object.keys(p), ['id', 'face', 'alt', 'width', 'height']);
    assert.equal(p.id >= 'c37' && p.id <= 'c46', false, `vintage portrait leaked into daily: ${p.id}`);
  }

  const yRes = await ask(server, `/api/people?mode=daily&date=${yesterday}`);
  assert.equal(yRes.status, 200);
  assert.equal(JSON.parse(yRes.text).date, yesterday);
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

  // Player 1 guesses p1 (votes-scored 100%, right) and p2 (unavailable, right)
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
}, { env: { MIN_VOTES: '3' }, deck: { ...madeUp, people: madeUp.people.map(({ gender, ...face }) => face) } });   // faces that the name model has no scores for

served('a finished round averages the scores that the player was shown, also where only the name model has scored a face', async server => {
  const date = utcToday();
  const [one, two] = selectDailyDeck({ people: madeUp.people, date, mode: 'daily', size: 8 });
  const [[likeliest, share]] = saved.faces[one.id].names;
  const score = async (who, person, typed) => JSON.parse((await guess(server, { person: person.id, player: player(who), guess: typed })).text).score;
  const complete = async who => JSON.parse((await ask(server, '/api/daily/complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, mode: 'daily', player: player(who) })
  })).text);

  // The first player of the day: the model's likeliest name for one face, and a name that nobody has for another
  assert.equal(await score(1, one, likeliest), share);
  assert.equal(await score(1, two, 'Osmira'), 0);
  const c1 = await complete(1);
  assert.deepEqual([c1.run.guessedCount, c1.run.voteScoredCount, c1.run.avgVoteShare, c1.metric], [2, 2, Math.round(share / 2), 'matches'], 'both guesses have a score, and the average is of the scores that the player saw');

  // The second player says the same name for the first face: the first player's guess has lifted it
  const lifted = Math.floor((MODEL_GUESSES * share + 100) / (MODEL_GUESSES + 1));
  assert.equal(await score(2, one, likeliest), lifted);
  const c2 = await complete(2);
  assert.deepEqual([c2.run.guessedCount, c2.run.voteScoredCount, c2.run.avgVoteShare], [1, 1, lifted]);
  assert.deepEqual([c2.metric, c2.totalPlayers, c2.metricPoolCount, c2.aheadPercent], ['vote_share', 2, 2, 100], 'the two are compared by their average scores');
  assert.equal((await complete(1)).run.avgVoteShare, Math.round(share / 2), 'a finished round keeps its average, whatever is guessed afterwards');
});

test('the page only hears where to support the site once there is a safe address for it', async () => {
  for (const [link, expected] of [[undefined, undefined], ['', undefined], ['http://buymeacoffee.com/somebody', undefined], ['javascript:alert(1)', undefined], ['https://buymeacoffee.com/somebody', 'https://buymeacoffee.com/somebody']]) {
    const server = await startServer({ env: link === undefined ? {} : { SUPPORT_LINK: link } });
    try {
      for (const list of ['/api/people', '/api/people?mode=daily']) assert.equal(JSON.parse((await ask(server, list)).text).supportUrl, expected, `${link} ${list}`);
    } finally {
      await server.close();
    }
  }
});

served('GET /api/people?mode=daily places up to 2 active priority/community portraits first and POST /api/daily/complete scores ids including mid-round deletions', async server => {
  const date = utcToday();
  const baseDaily = selectDailyDeck({ people: madeUp.people, date, mode: 'daily', size: 8 }).map(p => p.id);
  const jpegBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 7)]);

  // 0 active community profiles -> exact deterministic baseDaily
  const emptyCommunity = JSON.parse((await ask(server, `/api/people?mode=daily&date=${date}`)).text);
  assert.deepEqual(emptyCommunity.people.map(p => p.id), baseDaily);

  // Add 1 free active, 2 paid active, 1 review, 1 quarantined, 1 pending, 1 paused
  const add = (id, plan, status) => {
    server.votes.saveConsent({ id, version: '2026-12-27', ai: false });
    server.votes.createProfileDraft({ id, ownerToken: player(900), name: 'Maren', alsoRight: [], plan, imageBytes: jpegBytes, status: status === 'active' ? 'review' : status });
    if (status === 'active') server.votes.approvePhoto(id);
  };
  add('u_00000000000000a1', 'free', 'active');
  add('u_00000000000000a2', 'single', 'active');
  add('u_00000000000000a3', 'monthly', 'active');
  add('u_00000000000000a4', 'single', 'review');
  add('u_00000000000000a5', 'free', 'quarantined');
  server.votes.saveConsent({ id: 'u_00000000000000a6', version: '2026-12-27', ai: false });
  server.votes.createProfileDraft({ id: 'u_00000000000000a6', ownerToken: player(900), name: 'Maren', alsoRight: [], plan: 'single', imageBytes: jpegBytes, status: 'pending' });

  // Give paid a2 1 vote so paid a3 (0 votes) ranks before a2, and both paid outrank free a1
  await guess(server, { person: 'u_00000000000000a2', player: player(801), guess: 'Maren' });

  const opening = JSON.parse((await ask(server, `/api/people?mode=daily&date=${date}`)).text);
  assert.equal(opening.people.length, 8);
  assert.deepEqual(opening.people.map(p => p.id), ['u_00000000000000a3', 'u_00000000000000a2', ...baseDaily.slice(0, 6)]);
  for (const hiddenId of ['u_00000000000000a4', 'u_00000000000000a5', 'u_00000000000000a6']) {
    assert.equal(opening.people.some(p => p.id === hiddenId), false);
  }

  // Player guesses u_00000000000000a3 and baseDaily[0]; then u_00000000000000a2 is removed mid-round before completion
  await guess(server, { person: 'u_00000000000000a3', player: player(10), guess: 'Maren' });
  await guess(server, { person: baseDaily[0], player: player(10), guess: 'Osmira' });
  assert.equal(server.votes.removeProfile({ id: 'u_00000000000000a2', ownerToken: player(900) }), true);

  const dealtIds = opening.people.map(p => p.id);
  const completedRes = await ask(server, '/api/daily/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date, mode: 'daily', player: player(10), ids: dealtIds })
  });
  assert.equal(completedRes.status, 200);
  const completed = JSON.parse(completedRes.text);
  assert.equal(completed.roundSize, 8);
  assert.equal(completed.run.guessedCount, 2);
  assert.equal(completed.run.skippedCount, 6);
  assert.equal(completed.run.rightCount, 1);

  // Invalid ids cases return 400
  for (const badIds of [[], [...dealtIds, 'c01'], ['c01', 'c01'], ['c37'], ['u_ffffffffffffffff']]) {
    assert.equal((await ask(server, '/api/daily/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, mode: 'daily', player: player(11), ids: badIds })
    })).status, 400, JSON.stringify(badIds));
  }
});

served('POST /api/daily/complete returns 400 when daily deck is empty (PEOPLE=none)', async server => {
  const res = await ask(server, '/api/daily/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: utcToday(), mode: 'daily', player: player(1) })
  });
  assert.equal(res.status, 400);
}, { env: { PEOPLE: 'none' } });

served('page route /post-a-photo redirects 302 to /evaluate.html, worker rewrites /results/:id, and /guess* returns 404 with noindex', async server => {
  const redir = await ask(server, '/post-a-photo');
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.location, '/evaluate.html');
  assert.ok(redir.headers['content-security-policy']);

  const headRedir = await ask(server, '/post-a-photo', { method: 'HEAD' });
  assert.equal(headRedir.status, 302);
  assert.equal(headRedir.text, '');

  assert.equal((await ask(server, '/post-a-photo', { method: 'POST' })).status, 405);

  for (const removed of ['/guess', '/guess.html', '/guess/c01', '/guess/u_0123456789abcdef']) {
    const g = await ask(server, removed);
    assert.equal(g.status, 404, removed);
    assert.equal(g.headers['x-robots-tag'], 'noindex', removed);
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
        const pathname = new URL(req.url).pathname;
        fetchedPaths.push(pathname);
        if (/^\/guess(?:\.html|\/|$)/.test(pathname)) {
          return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    }
  };
  for (const removed of ['/guess', '/guess.html', '/guess/u_0123456789abcdef']) {
    const wGuess = await worker.fetch(new Request(`https://namemyface.com${removed}`), mockEnv);
    assert.equal(wGuess.status, 404, removed);
    assert.equal(wGuess.headers.get('x-robots-tag'), 'noindex', removed);
    assert.ok(wGuess.headers.get('content-security-policy'));
  }

  const wResults = await worker.fetch(new Request('https://namemyface.com/results/u_0123456789abcdef'), mockEnv);
  assert.equal(wResults.status, 200);
  assert.equal(wResults.headers.get('cache-control'), 'no-store');

  const wPost = await worker.fetch(new Request('https://namemyface.com/post-a-photo'), mockEnv);
  assert.equal(wPost.status, 302);
  assert.equal(wPost.headers.get('location'), '/evaluate.html');

  assert.deepEqual(fetchedPaths, ['/guess', '/guess.html', '/guess/u_0123456789abcdef', '/results.html']);

  // Verify Worker handles Cloudflare Static Assets 307 .html-stripping redirects internally without redirecting /results/:id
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
  const cfResults = await worker.fetch(new Request('https://namemyface.com/results/u_0123456789abcdef'), cfAssetsEnv);
  assert.equal(cfResults.status, 200);
  assert.equal(await cfResults.text(), '<html>/results</html>');
  assert.equal(cfResults.headers.get('location'), null);
});
