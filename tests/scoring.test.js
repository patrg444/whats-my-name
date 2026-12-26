// How names are compared, what a guess gets, and which guesses count. The votes in here are made up and never leave the test.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { exactKey, isName, looseKey, written } from '../public/names.js';
import { assessAiAgreement, predictAiAgreement } from '../src/ai.js';
import { madeUp } from '../src/people.js';
import { score, whole } from '../src/score.js';
import { readSettings } from '../src/settings.js';
import { openVotes } from '../src/votes.js';

const usual = readSettings(), enough = usual.minVotes;
const brelka = { id: 'person-x', name: 'Brelka', alsoRight: ['Brel'] }, kovrik = { id: 'person-y', name: 'Kóvrik', alsoRight: [] };
const player = number => number.toString(16).padStart(32, '0');
const times = (count, name) => Array(count).fill(name);

/** Earlier guesses by somebody else each, and then a way to guess as player 1. */
function after(earlier, { person = brelka, settings = usual, file } = {}) {
  const votes = openVotes(file);
  const guess = (typed, more) => votes.take({ ...settings, person, player: player(1), by: 'player', typed, ...more });
  earlier.forEach((typed, i) => guess(typed, { player: player(1000 + i) }));
  return { votes, guess };
}

test('Trial 1 surfaces honest unavailability when no photo-specific AI priors exist, and uncalibrated AI estimates when portrait priors exist', () => {
  for (const typed of ['Brelka', 'brelka', ' BRELKA. ', 'Brel']) {
    const res = after([]).guess(typed);
    assert.equal(res.right, true, typed);
    assert.equal(res.score, null, typed);
    assert.equal(res.source, 'unavailable', typed);
    assert.equal(res.voters, 0, typed);
    assert.equal(res.same, null, typed);
  }

  for (const person of madeUp.people) {
    for (const typed of [person.name, ...(person.alsoRight ?? [])]) {
      const res = after([], { person }).guess(typed);
      assert.equal(res.right, true, `${person.id} ${typed}`);
      assert.equal(res.source, 'ai_estimate', `${person.id} ${typed}`);
      assert.equal(res.calibrated, false, `${person.id} ${typed}`);
      assert.equal(typeof res.score, 'number', `${person.id} ${typed}`);
      assert.ok(res.score >= 0 && res.score < 100, `${person.id} ${typed}: got ${res.score}`);
      assert.equal(res.score, predictAiAgreement({ person, guess: typed }));
    }
    for (const novel of ['Osmira', 'Dunvel', 'Nemfa']) {
      const res = after([], { person }).guess(novel);
      assert.equal(res.right, false, `${person.id} ${novel}`);
      assert.equal(res.source, 'ai_estimate', `${person.id} ${novel}`);
      assert.equal(res.calibrated, false, `${person.id} ${novel}`);
      assert.ok(res.score >= 0 && res.score <= 1, `${person.id} ${novel}: expected 0..1, got ${res.score}`);
    }
  }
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

test('before minVotes it surfaces AI estimate or unavailability while preserving votes, and at minVotes switches to observed human vote share', () => {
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
  const apart = { settings: { ...usual, groupAccents: false } };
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
  assert.deepEqual([usual.groupAccents, usual.guessesBy, usual.people], [true, 'player', 'made-up']);
  assert.equal(readSettings({ MIN_VOTES: '7' }).minVotes, 7);
  for (const env of [{ MIN_VOTES: '0' }, { MIN_VOTES: '2.5' }, { MIN_VOTES: 'many' }, { GROUP_ACCENTS: 'maybe' }, { GUESSES_BY: 'anyone' }]) assert.throws(() => readSettings(env), JSON.stringify(env));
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
