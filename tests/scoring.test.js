// How names are compared, what a guess gets, and which guesses count. The votes in here are made up and never leave the test.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { exactKey, isName, looseKey, written } from '../public/names.js';
import { assessAiAgreement, predictAiAgreement, topAiGuesses } from '../src/ai.js';
import { buildDailyStatsResponse, selectDailyDeck, utcNextMidnight, utcPrevDay, utcToday } from '../src/daily.js';
import { summarizeTopGuesses } from '../src/evaluation.js';
import { madeUp } from '../src/people.js';
import { score, whole } from '../src/score.js';
import { readSettings } from '../src/settings.js';
import { openVotes } from '../src/votes.js';
import { openDurableVotes } from '../src/worker.js';

const usual = readSettings(), enough = 20, threshold20 = { ...usual, minVotes: enough };
const brelka = { id: 'person-x', name: 'Brelka', alsoRight: ['Brel'] }, kovrik = { id: 'person-y', name: 'Kóvrik', alsoRight: [] };
const player = number => number.toString(16).padStart(32, '0');
const times = (count, name) => Array(count).fill(name);

/** Earlier guesses by somebody else each, and then a way to guess as player 1. */
function after(earlier, { person = brelka, settings = threshold20, file } = {}) {
  const votes = openVotes(file);
  const guess = (typed, more) => votes.take({ ...settings, person, player: player(1), by: 'player', typed, ...more });
  earlier.forEach((typed, i) => guess(typed, { player: player(1000 + i) }));
  return { votes, guess };
}

test('below minVotes, score and votes.take return source: unavailable and score: null even when portrait AI priors or aiScore exist', () => {
  for (const typed of ['Brelka', 'brelka', ' BRELKA. ', 'Brel']) {
    const res = after([]).guess(typed);
    assert.deepEqual(res, {
      right: true,
      score: null,
      source: 'unavailable',
      voters: 0,
      same: null,
      minVotes: enough
    }, typed);
  }

  // Even when a portrait carries stored aiPriors (e.g. madeUp.people) or aiScore is passed, score() never invents an AI estimate
  for (const person of madeUp.people) {
    for (const typed of [person.name, ...(person.alsoRight ?? [])]) {
      const res = after([], { person }).guess(typed);
      assert.deepEqual(res, {
        right: true,
        score: null,
        source: 'unavailable',
        voters: 0,
        same: null,
        minVotes: enough
      }, `${person.id} ${typed}`);
      assert.equal('calibrated' in res, false);
    }
    for (const novel of ['Osmira', 'Dunvel', 'Nemfa']) {
      const res = after([], { person }).guess(novel);
      assert.deepEqual(res, {
        right: false,
        score: null,
        source: 'unavailable',
        voters: 0,
        same: null,
        minVotes: enough
      }, `${person.id} ${novel}`);
      assert.equal('calibrated' in res, false);
    }
  }

  const withAiScoreArg = score({ person: madeUp.people[0], guess: madeUp.people[0].name, voters: 0, same: 0, minVotes: enough, aiScore: 72 });
  assert.deepEqual(withAiScoreArg, {
    right: true,
    score: null,
    source: 'unavailable',
    voters: 0,
    same: null,
    minVotes: enough
  });
});

test('AI open-vocabulary fallback handles accent grouping, nickname inheritance, and short-name Jaro-Winkler guardrails', () => {
  const c02 = madeUp.people.find(p => p.id === 'c02');
  const c23 = madeUp.people.find(p => p.id === 'c23');
  assert.ok(c02 && c23);

  // Accent grouping in Trial 1
  const elodieGrouped = predictAiAgreement({ person: c02, guess: 'elodie', groupAccents: true });
  const elodieExact = predictAiAgreement({ person: c02, guess: 'elodie', groupAccents: false });
  assert.ok(elodieGrouped > elodieExact, `expected grouped (${elodieGrouped}) > exact (${elodieExact})`);

  // Nickname inheritance (60% of canonical bank name)
  const claire = predictAiAgreement({ person: c02, guess: 'Claire' });
  const clairey = predictAiAgreement({ person: c02, guess: 'clairey' });
  assert.equal(clairey, Math.round(claire * 0.6));

  const barbara = predictAiAgreement({ person: c23, guess: 'Barbara' });
  const babs = predictAiAgreement({ person: c23, guess: 'babs' });
  assert.equal(babs, Math.round(barbara * 0.6));

  // Long (>= 5 chars) Jaro-Winkler near-miss inherits 50% of bank name; short (<= 4 chars) must NOT collide
  const c01 = madeUp.people.find(p => p.id === 'c01');
  const jonathan = predictAiAgreement({ person: c01, guess: 'Jonathan' });
  const jonathn = predictAiAgreement({ person: c01, guess: 'Jonathn' });
  assert.equal(jonathn, Math.round(jonathan * 0.5));

  const ianBoosted = { id: 'synth-short', aiPriors: { cohort: 'neutral', top: [{ name: 'Ian', score: 30 }] } };
  assert.deepEqual(assessAiAgreement({ person: ianBoosted, guess: 'Ian' }), { score: 30, source: 'ai_estimate', calibrated: false, origin: 'workers_ai' });
  assert.equal(predictAiAgreement({ person: ianBoosted, guess: 'Dan' }), 0, 'no static cohort blending or short-name JW collision');
  assert.equal(predictAiAgreement({ person: ianBoosted, guess: 'Zan' }), 0);

  const noPriors = { id: 'u_0123456789abcdef', name: 'Alex' };
  assert.deepEqual(assessAiAgreement({ person: noPriors, guess: 'Alex' }), { score: null, source: 'unavailable', calibrated: false, origin: null });
});

test('before minVotes it surfaces unavailable while preserving votes, and at minVotes switches to observed human vote share', () => {
  const firstNovel = after([]).guess('Osmira');
  assert.deepEqual(firstNovel, { right: false, score: null, source: 'unavailable', voters: 0, same: null, minVotes: enough });

  const justBefore = after(times(enough - 1, 'Osmira')).guess('Osmira');
  assert.deepEqual(justBefore, { right: false, score: null, source: 'unavailable', voters: enough - 1, same: null, minVotes: enough });

  assert.deepEqual(after(times(enough, 'Osmira')).guess('Osmira'), { right: false, score: 100, source: 'votes', voters: enough, same: enough, minVotes: enough }, 'everybody said it');
  assert.deepEqual(after(times(enough, 'Dunvel')).guess('Osmira'), { right: false, score: 0, source: 'votes', voters: enough, same: 0, minVotes: enough }, 'nobody said it');
  assert.deepEqual(after(times(enough, 'Brelka')).guess('Brelka'), { right: true, score: 100, source: 'votes', voters: enough, same: enough, minVotes: enough }, 'everybody said the real name');
  assert.deepEqual(after([...times(3, 'Brelka'), ...times(enough - 3, 'Osmira')]).guess('Brelka'), { right: true, score: 100 * 3 / enough, source: 'votes', voters: enough, same: 3, minVotes: enough });
});

test('the number is the share of all earlier voters, right and wrong, who said the same', () => {
  const { guess } = after([...times(5, 'Osmira'), ...times(enough - 8, 'Dunvel'), ...times(3, 'Brelka')]);
  assert.equal(guess('osmira').score, 100 * 5 / enough);
  assert.equal(guess('Brelka', { player: player(2) }).score, 100 * 3 / (enough + 1));
});

test('what somebody else guesses about another person does not count here', () => {
  const { votes, guess } = after(times(enough, 'Osmira'));
  const res = guess('Osmira', { person: kovrik });
  assert.equal(res.score, null);
  assert.equal(res.source, 'unavailable');
  assert.equal(res.voters, 0);
  assert.equal(votes.all().length, enough + 1);
});

test("a player's own vote is never part of their number, however often they guess", () => {
  const { votes, guess } = after([...times(10, 'Osmira'), ...times(enough - 5, 'Dunvel')]);
  const share = 100 * 10 / (enough + 5);
  for (let i = 0; i < 3; i++) assert.equal(guess('Osmira').score, share);
  assert.deepEqual(votes.all().filter(row => row.player === player(1)).map(row => row.vote), [1, 0, 0]);
});

test("only a player's first guess counts for everybody else", () => {
  const { guess } = after(times(enough - 1, 'Dunvel'));
  guess('Osmira');
  for (let i = 0; i < 30; i++) guess('Dunvel');
  assert.equal(guess('Osmira', { player: player(2) }).score, 100 / enough);
});

test('guesses by the owner, an AI or a test are kept, but they are not votes', () => {
  const { votes, guess } = after(times(enough - 1, 'Osmira'));
  ['owner', 'ai', 'test'].forEach((by, i) => guess('Osmira', { by, player: player(50 + i) }));
  const res = guess('Osmira');
  assert.equal(res.score, null);
  assert.equal(res.source, 'unavailable');
  assert.equal(res.voters, enough - 1, 'non-player guesses do not push voters to minVotes');
  assert.deepEqual(votes.all().slice(-4).map(row => [row.guessed_by, row.vote]), [['owner', 0], ['ai', 0], ['test', 0], ['player', 1]]);
});

test('with and without its accents, a wrong name is one name in the tally, unless that is switched off', () => {
  const earlier = [...times(6, 'Osmíra'), ...times(4, 'Osmira'), ...times(enough - 10, 'Dunvel')];
  for (const typed of ['Osmira', 'Osmíra', 'ÖSMIRA']) assert.equal(after(earlier).guess(typed).score, 1000 / enough, typed);
  const apart = { settings: { ...threshold20, groupAccents: false } };
  assert.equal(after(earlier, apart).guess('Osmíra').score, 600 / enough);
  assert.equal(after(earlier, apart).guess('Osmira').score, 400 / enough);
});

test('a name is only right in a listed spelling, so without its accent it is not', () => {
  const { guess } = after([], { person: kovrik });
  assert.equal(guess('Kóvrik').right, true);
  assert.equal(guess('Ko\u0301vrik').right, true, 'the same letters, stored another way');
  assert.equal(guess('Kovrik').right, false);
});

test('changing the number of voters it takes changes the results', () => {
  const few = { settings: { ...usual, minVotes: 4 } };
  const trialRes = after(['Osmira', 'Dunvel', 'Dunvel'], few).guess('Osmira');
  assert.equal(trialRes.score, null);
  assert.equal(trialRes.source, 'unavailable');
  assert.equal(trialRes.voters, 3);
  const voteRes = after(['Osmira', 'Dunvel', 'Dunvel', 'Brelka'], few).guess('Osmira');
  assert.equal(voteRes.score, 25);
  assert.equal(voteRes.source, 'votes');
  assert.equal(voteRes.same, 1);
  assert.equal(voteRes.voters, 4);
});

test('guesses are kept as typed, in order, with the time, and a score never changes afterwards', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'votes-')), 'deeper/guesses.db');
  const { votes, guess } = after(times(enough, 'Osmira'), { file });
  guess('  dúnvel ');
  const saved = votes.all(), row = saved.at(-1);
  assert.deepEqual([row.typed, row.exact, row.loose, row.is_right, row.score, row.vote], ['  dúnvel ', 'dúnvel', 'dunvel', 0, 0, 1]);
  assert.match(row.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(saved.map(one => one.number), saved.map((_, i) => i + 1));
  for (let i = 0; i < 9; i++) guess('Dunvel', { player: player(70 + i) });
  votes.close();
  assert.deepEqual(openVotes(file).all().slice(0, saved.length), saved, 'still the same after a restart');
});

test('capitals, spaces and punctuation make no difference; accents do', () => {
  for (const same of ['Fen-Lorro', 'fen lorro', 'FENLORRO.', ' Fen\u00a0Lorro ', 'Fen\u200bLorro', 'Ｆen Lorro']) assert.equal(exactKey(same), 'fenlorro', same);
  assert.equal(exactKey('Maya.'), exactKey('Maya'));
  assert.notEqual(exactKey('Zéluna'), exactKey('Zeluna'));
  assert.equal(looseKey('Zéluna'), looseKey('Zeluna'));
  assert.equal(looseKey('Søłveig'), 'solveig');
});

test('a name needs a letter, and one letter is enough', () => {
  for (const name of ['伟', 'O', 'é', "D'Arn", 'علي']) assert.equal(isName(name), true, name);
  for (const nothing of ['', ' ', '\t\n', '\u00a0\u3000', '\u200b\u200d\u2060\ufeff', '\u3164\u115f', '...', '-', '42']) assert.equal(isName(nothing), false, JSON.stringify(nothing));
});

test('a guess is shown back tidily', () => {
  for (const [typed, shown] of [[' osmira ', 'Osmira'], ['mira-lou  ann.', 'Mira-Lou Ann'], ['McDunvel', 'McDunvel'], ['OSMIRA', 'OSMIRA'], ['伟', '伟'], ['"élo"', 'Élo']]) assert.equal(written(typed), shown);
});

test('a share is shown as a whole number, 0 only for nobody and 100 only for everybody', () => {
  assert.deepEqual([null, 0, 0.2, 33.4, 34.5, 99.7, 100].map(whole), [null, 0, 1, 33, 35, 99, 100]);
});

test('settings that make no sense stop the server from starting', () => {
  assert.deepEqual([usual.minVotes, usual.groupAccents, usual.guessesBy, usual.people], [1, true, 'player', 'made-up']);
  assert.equal(readSettings({ MIN_VOTES: '7' }).minVotes, 7);
  for (const env of [{ MIN_VOTES: '0' }, { MIN_VOTES: '2.5' }, { MIN_VOTES: 'many' }, { GROUP_ACCENTS: 'maybe' }, { GUESSES_BY: 'anyone' }]) assert.throws(() => readSettings(env), JSON.stringify(env));
});

test('default MIN_VOTES = 1 returns unavailable on the first guess and real vote share from the second guess onward', () => {
  const first = after([], { settings: usual }).guess('Osmira');
  assert.deepEqual(first, { right: false, score: null, source: 'unavailable', voters: 0, same: null, minVotes: 1 });

  const secondSame = after(['Osmira'], { settings: usual }).guess('Osmira');
  assert.deepEqual(secondSame, { right: false, score: 100, source: 'votes', voters: 1, same: 1, minVotes: 1 });

  const thirdOther = after(['Osmira', 'Dunvel'], { settings: usual }).guess('Osmira');
  assert.deepEqual(thirdOther, { right: false, score: 50, source: 'votes', voters: 2, same: 1, minVotes: 1 });
});

test('score works when person.alsoRight is omitted', () => {
  const withoutAliases = { id: 'person-z', name: 'Tovrin' };
  const s0 = score({ person: withoutAliases, guess: 'tovrin', voters: 0, same: 0, minVotes: enough });
  assert.equal(s0.right, true);
  assert.equal(s0.score, null);
  assert.equal(s0.source, 'unavailable');
  assert.deepEqual(score({ person: withoutAliases, guess: 'Osmira', voters: 10, same: 4, minVotes: 5 }), {
    right: false,
    score: 40,
    source: 'votes',
    voters: 10,
    same: 4,
    minVotes: 5
  });
  const g0 = after([], { person: withoutAliases }).guess('Tovrin');
  assert.equal(g0.right, true);
  assert.equal(g0.score, null);
  assert.equal(g0.source, 'unavailable');
});

test('file-backed openVotes sets WAL journal mode and 5000ms busy timeout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'votes-pragma-'));
  const file = join(dir, 'guesses.db');
  const votes = openVotes(file);
  try {
    const check = new DatabaseSync(file);
    try {
      assert.equal(check.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    } finally {
      check.close();
    }
    const worker = new Worker(`
      import { DatabaseSync } from 'node:sqlite';
      import { parentPort, workerData } from 'node:worker_threads';
      const db = new DatabaseSync(workerData.file);
      db.exec('BEGIN IMMEDIATE');
      parentPort.postMessage('locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
      db.exec('COMMIT');
      db.close();
    `, { eval: true, workerData: { file } });
    try {
      await new Promise((resolve, reject) => {
        worker.once('error', reject);
        worker.once('message', msg => { if (msg === 'locked') resolve(); });
      });
      const result = votes.take({ ...usual, person: brelka, player: player(1), by: 'player', typed: 'Brelka' });
      assert.equal(result.right, true);
      assert.equal(result.score, null);
      assert.equal(result.source, 'unavailable');
      assert.equal(votes.all().length, 1);
    } finally {
      await worker.terminate();
    }
  } finally {
    votes.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('topAiGuesses defaults to limit 5, filters score > 0, deduplicates by looseKey/exactKey, and sorts score DESC, name ASC', () => {
  const synth = {
    id: 'u_0123456789abcdef',
    aiPriors: {
      cohort: 'neutral',
      top: [
        { name: 'ZeroName', score: 0 },
        { name: 'Élodie', score: 18 },
        { name: 'Elodie', score: 14 },
        { name: 'Bram', score: 18 },
        { name: 'claire', score: 22 },
        { name: 'Nora', score: 12 },
        { name: 'Arthur', score: 12 },
        { name: 'Zara', score: 9 },
        { name: 'Neg', score: -5 }
      ]
    }
  };
  // Default limit is 5
  assert.deepEqual(topAiGuesses({ person: synth, groupAccents: true }), [
    { name: 'Claire', percent: 22, count: null },
    { name: 'Bram', percent: 18, count: null },
    { name: 'Élodie', percent: 18, count: null },
    { name: 'Arthur', percent: 12, count: null },
    { name: 'Nora', percent: 12, count: null }
  ]);
  // Explicit limit override still works
  assert.deepEqual(topAiGuesses({ person: synth, groupAccents: true, limit: 3 }), [
    { name: 'Claire', percent: 22, count: null },
    { name: 'Bram', percent: 18, count: null },
    { name: 'Élodie', percent: 18, count: null }
  ]);
  assert.deepEqual(topAiGuesses({ person: synth, groupAccents: false }), [
    { name: 'Claire', percent: 22, count: null },
    { name: 'Bram', percent: 18, count: null },
    { name: 'Élodie', percent: 18, count: null },
    { name: 'Elodie', percent: 14, count: null },
    { name: 'Arthur', percent: 12, count: null }
  ]);
  assert.equal(topAiGuesses({ person: madeUp.people[0] }).length, 5);
  assert.deepEqual(topAiGuesses({ person: { id: 'u_ffffffffffffffff' } }), []);
});

test('summarizeTopGuesses and votes.topGuesses default to limit 5, exclude player and non-votes, and sort count DESC, name ASC', () => {
  const earlier = [
    ...times(3, 'José'),
    ...times(2, 'Jose'),
    ...times(4, 'mark'),
    ...times(1, 'Mark'),
    ...times(3, 'claire'),
    ...times(3, 'Alice'),
    ...times(2, 'Liam'),
    ...times(2, 'Lucas'),
    'Noah'
  ];
  const { votes } = after(earlier);
  // Owner/test non-votes must not appear in topGuesses
  votes.take({ ...usual, person: brelka, player: player(500), by: 'owner', typed: 'OwnerOnly' });

  // Default limit is 5, sorted count DESC, name ASC (total 21 votes)
  assert.deepEqual(votes.topGuesses({ personId: brelka.id, player: player(1), groupAccents: true }), [
    { name: 'José', percent: 24, count: 5 },
    { name: 'Mark', percent: 24, count: 5 },
    { name: 'Alice', percent: 14, count: 3 },
    { name: 'Claire', percent: 14, count: 3 },
    { name: 'Liam', percent: 10, count: 2 }
  ]);

  // Explicit limit override still works
  assert.deepEqual(votes.topGuesses({ personId: brelka.id, player: player(1), groupAccents: true, limit: 3 }), [
    { name: 'José', percent: 24, count: 5 },
    { name: 'Mark', percent: 24, count: 5 },
    { name: 'Alice', percent: 14, count: 3 }
  ]);

  assert.deepEqual(votes.topGuesses({ personId: brelka.id, player: player(1), groupAccents: false, limit: 3 }), [
    { name: 'Mark', percent: 24, count: 5 },
    { name: 'Alice', percent: 14, count: 3 },
    { name: 'Claire', percent: 14, count: 3 }
  ]);

  // Direct summarizeTopGuesses defaults to limit 5
  const rawRows = [
    { typed: 'Zara', exact: 'zara', loose: 'zara' },
    { typed: 'Zara', exact: 'zara', loose: 'zara' },
    { typed: 'Liam', exact: 'liam', loose: 'liam' },
    { typed: 'Liam', exact: 'liam', loose: 'liam' },
    { typed: 'Mark', exact: 'mark', loose: 'mark' },
    { typed: 'Claire', exact: 'claire', loose: 'claire' },
    { typed: 'Alice', exact: 'alice', loose: 'alice' },
    { typed: 'Noah', exact: 'noah', loose: 'noah' }
  ];
  assert.deepEqual(summarizeTopGuesses(rawRows), [
    { name: 'Liam', percent: 25, count: 2 },
    { name: 'Zara', percent: 25, count: 2 },
    { name: 'Alice', percent: 13, count: 1 },
    { name: 'Claire', percent: 13, count: 1 },
    { name: 'Mark', percent: 13, count: 1 }
  ]);
  votes.close();
});

test('selectDailyDeck deterministically selects 8 portraits, is invariant to input order, and rejects removed modes', () => {
  const date = '2026-12-26';
  assert.equal(utcPrevDay(date), '2026-12-25');
  assert.equal(utcNextMidnight(date), '2026-12-27T00:00:00.000Z');
  assert.match(utcToday(new Date('2026-12-26T23:59:59.000Z')), /^2026-12-26$/);

  const dailyA = selectDailyDeck({ people: madeUp.people, date, mode: 'daily', size: 8 });
  const dailyB = selectDailyDeck({ people: [...madeUp.people].reverse(), date, mode: 'daily', size: 8 });
  assert.equal(dailyA.length, 8);
  assert.deepEqual(dailyA.map(p => p.id), dailyB.map(p => p.id));

  for (const removed of ['vintage', 'community', 'free']) {
    assert.deepEqual(selectDailyDeck({ people: madeUp.people, date, mode: removed, size: 8 }), []);
  }
});

test('openVotes safely migrates pre-existing DBs without score_source or daily_runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'votes-migrate-'));
  const file = join(dir, 'legacy.db');
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE guesses (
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
      );
      CREATE TABLE profiles (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        owner_token TEXT NOT NULL,
        name TEXT NOT NULL,
        also_right TEXT NOT NULL DEFAULT '[]',
        plan TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        image_jpeg BLOB NOT NULL,
        stripe_session_id TEXT,
        stripe_customer_id TEXT,
        stripe_subscription_id TEXT
      );
    `);
    legacy.close();

    const votes = openVotes(file);
    try {
      votes.take({ ...usual, person: brelka, player: player(1), by: 'player', typed: 'Brelka' });
      const rows = votes.all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].score_source, 'unavailable');
    } finally {
      votes.close();
    }

    const check = new DatabaseSync(file);
    try {
      const cols = check.prepare('PRAGMA table_info(guesses)').all().map(c => c.name);
      assert.ok(cols.includes('score_source'));
      const tables = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name);
      assert.ok(tables.includes('daily_runs'));
    } finally {
      check.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Cloudflare DO openDurableVotes matches openVotes behavior across guesses, topGuesses, profiles, and dailyStats', () => {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: {
      exec(query, ...params) {
        const trimmed = query.trim();
        if (/^(CREATE|ALTER|INSERT|UPDATE|DELETE)\b/i.test(trimmed)) {
          db.prepare(trimmed).run(...params);
          return { toArray: () => [] };
        }
        const rows = db.prepare(trimmed).all(...params);
        return { toArray: () => rows };
      }
    },
    transactionSync(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  };

  try {
    const nodeVotes = openVotes(':memory:');
    const doVotes = openDurableVotes(storage);
    const date = utcToday();
    const dailyIds = selectDailyDeck({ people: madeUp.people, date, mode: 'daily', size: 8 }).map(p => p.id);
    const p1 = madeUp.people.find(p => p.id === dailyIds[0]);
    const p2 = madeUp.people.find(p => p.id === dailyIds[1]);

    try {
      const seededGuesses = [
        ...times(3, 'Mark'),
        ...times(2, 'Zara'),
        ...times(2, 'Alice'),
        'Claire',
        'Liam',
        'Noah'
      ];
      for (const votes of [nodeVotes, doVotes]) {
        for (let i = 0; i < seededGuesses.length; i++) {
          votes.take({ person: p1, player: player(100 + i), by: 'player', typed: seededGuesses[i], groupAccents: true, minVotes: 3 });
        }
        votes.take({ person: p1, player: player(1), by: 'player', typed: 'Mark', groupAccents: true, minVotes: 3 });
        votes.take({ person: p2, player: player(1), by: 'player', typed: p2.name, groupAccents: true, minVotes: 3 });
      }

      const doTop5 = doVotes.topGuesses({ personId: p1.id, player: player(1), groupAccents: true });
      const nodeTop5 = nodeVotes.topGuesses({ personId: p1.id, player: player(1), groupAccents: true });
      assert.equal(doTop5.length, 5);
      assert.deepEqual(doTop5, nodeTop5);
      assert.deepEqual(doTop5, [
        { name: 'Mark', percent: 30, count: 3 },
        { name: 'Alice', percent: 20, count: 2 },
        { name: 'Zara', percent: 20, count: 2 },
        { name: 'Claire', percent: 10, count: 1 },
        { name: 'Liam', percent: 10, count: 1 }
      ]);
      assert.deepEqual(
        doVotes.topGuesses({ personId: p1.id, player: player(1), groupAccents: true, limit: 3 }),
        nodeVotes.topGuesses({ personId: p1.id, player: player(1), groupAccents: true, limit: 3 })
      );

      const nodeRun = nodeVotes.completeDailyRun({ date, mode: 'daily', player: player(1), dailyIds });
      const doRun = doVotes.completeDailyRun({ date, mode: 'daily', player: player(1), dailyIds });
      assert.deepEqual(doRun, nodeRun);
      assert.equal(doRun.run.guessedCount, 2);
      assert.equal(doRun.run.voteScoredCount, 1);

      // A score that the player was shown in place of the share of votes is the one that is kept, and a finished round averages it: the same in both stores
      for (const votes of [nodeVotes, doVotes]) {
        const shown = votes.take({ person: p1, player: player(2), by: 'player', typed: 'Mark', groupAccents: true, minVotes: 3, shown: () => ({ score: 17, source: 'estimate', same: 4, top: [{ name: 'Mark', percent: 17, count: 4 }] }) });
        assert.deepEqual([shown.score, shown.source, shown.same, shown.voters, shown.minVotes, shown.top], [17, 'estimate', 4, 11, 3, [{ name: 'Mark', percent: 17, count: 4 }]]);
        const nothing = votes.take({ person: p2, player: player(2), by: 'player', typed: 'Osmira', groupAccents: true, minVotes: 3, shown: () => null });
        assert.deepEqual([nothing.score, nothing.source, nothing.voters], [null, 'unavailable', 1], 'nothing else to show: the votes decide, and here they are too few');
        assert.deepEqual(votes.all().filter(row => row.player === player(2)).map(row => [row.score, row.score_source, row.vote]), [[17, 'estimate', 1], [null, 'unavailable', 1]]);
        const { run } = votes.completeDailyRun({ date, mode: 'daily', player: player(2), dailyIds });
        assert.deepEqual([run.guessedCount, run.voteScoredCount, run.avgVoteShare], [2, 1, 17], 'the shown score counts for the round, the guess without a score does not');
      }

      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(64).fill(1)]);
      doVotes.createProfileDraft({ id: 'u_0000000000000001', ownerToken: player(9), name: 'FreeOne', alsoRight: [], plan: 'free', imageBytes: fakeJpeg, status: 'active' });
      doVotes.createProfileDraft({ id: 'u_0000000000000002', ownerToken: player(9), name: 'PaidOne', alsoRight: [], plan: 'single', imageBytes: fakeJpeg, status: 'active' });
      assert.equal(doVotes.countActiveFreeProfiles(player(9)), 1);
      assert.equal(doVotes.profileStatus('u_0000000000000001'), 'active');
      assert.deepEqual(doVotes.activeProfiles().map(p => p.id), ['u_0000000000000002', 'u_0000000000000001']);
    } finally {
      nodeVotes.close();
    }
  } finally {
    db.close();
  }
});

test('buildDailyStatsResponse switches between matches and vote_share accurately', () => {
  const rows = [
    { player: player(1), guessed_count: 8, skipped_count: 0, right_count: 3, vote_scored_count: 8, avg_vote_share: 42 },
    { player: player(2), guessed_count: 8, skipped_count: 0, right_count: 1, vote_scored_count: 8, avg_vote_share: 18 },
    { player: player(3), guessed_count: 8, skipped_count: 0, right_count: 5, vote_scored_count: 0, avg_vote_share: null }
  ];
  const p1Stats = buildDailyStatsResponse({ date: '2026-12-26', mode: 'daily', roundSize: 8, rows, player: player(1) });
  assert.equal(p1Stats.metric, 'vote_share');
  assert.equal(p1Stats.totalPlayers, 3);
  assert.equal(p1Stats.metricPoolCount, 2);
  assert.equal(p1Stats.aheadPercent, 100);
  assert.equal(p1Stats.buckets.length, 10);
  assert.equal(p1Stats.buckets[4].isPlayer, true);

  const p3Stats = buildDailyStatsResponse({ date: '2026-12-26', mode: 'daily', roundSize: 8, rows, player: player(3) });
  assert.equal(p3Stats.metric, 'matches');
  assert.equal(p3Stats.totalPlayers, 3);
  assert.equal(p3Stats.metricPoolCount, 3);
  assert.equal(p3Stats.aheadPercent, 100);
  assert.equal(p3Stats.buckets.length, 9);
  assert.equal(p3Stats.buckets[5].isPlayer, true);

  const anonStats = buildDailyStatsResponse({ date: '2026-12-26', mode: 'daily', roundSize: 8, rows, player: null });
  assert.equal(anonStats.metric, 'vote_share');
  assert.equal(anonStats.run, null);
  assert.equal(anonStats.aheadPercent, null);
  assert.ok(anonStats.buckets.every(b => b.isPlayer === false));
});

test('completeDailyRun filters guesses by time >= dateT00:00:00.000Z to block prior-day Free Play leaks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'daily-utc-'));
  const file = join(dir, 'guesses.db');
  const today = utcToday();
  const yesterday = utcPrevDay(today);
  const todayDeck = selectDailyDeck({ people: madeUp.people, date: today, mode: 'daily', size: 8 });
  const yesterdayDeck = selectDailyDeck({ people: madeUp.people, date: yesterday, mode: 'daily', size: 8 });
  const sharedOrTodayId = todayDeck[0].id;
  const yesterdayId = yesterdayDeck[0].id;

  const votes = openVotes(file);
  votes.close();

  const raw = new DatabaseSync(file);
  try {
    raw.prepare(`INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score, score_source)
      VALUES (?, ?, ?, 'player', 'Mark', 'mark', 'mark', 1, 1, 50, 'votes')`).run(`${yesterday}T23:59:59.999Z`, sharedOrTodayId, player(1));
    if (yesterdayId !== sharedOrTodayId) {
      raw.prepare(`INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score, score_source)
        VALUES (?, ?, ?, 'player', 'Mark', 'mark', 'mark', 1, 1, 50, 'votes')`).run(`${yesterday}T23:59:59.999Z`, yesterdayId, player(1));
    }
  } finally {
    raw.close();
  }

  const reopened = openVotes(file);
  try {
    const todayRun = reopened.completeDailyRun({
      date: today,
      mode: 'daily',
      player: player(1),
      dailyIds: todayDeck.map(p => p.id)
    });
    assert.equal(todayRun.run.guessedCount, 0, 'prior-day guess must not leak into today daily run');

    const yesterdayRun = reopened.completeDailyRun({
      date: yesterday,
      mode: 'daily',
      player: player(1),
      dailyIds: yesterdayDeck.map(p => p.id)
    });
    // On some days today's first face was in yesterday's round too. Then both guesses belong to yesterday.
    const theirs = new Set([sharedOrTodayId, yesterdayId].filter(id => yesterdayDeck.some(person => person.id === id)));
    assert.equal(yesterdayRun.run.guessedCount, theirs.size, 'yesterday guess counts for yesterday daily run');
  } finally {
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
