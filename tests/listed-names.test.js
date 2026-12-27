// Which guessed names are listed under a photo. Every guess counts, but a joke of one or two players must not end up under somebody's face.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateGuess, listedGuesses } from '../src/estimate.js';
import { UNKNOWN_FROM, listable } from '../src/name-ranks.js';
import { AGREED, backends, eventually, madeUpModel, openSite, photo } from './sites.js';

const OWNER = 'a'.repeat(32), player = number => number.toString(16).padStart(32, '0');
const both = (name, run) => { for (const backend of backends) test(`${name} (${backend})`, () => run(backend)); };

/** One photo and the ways this file looks at it. */
async function upload(site, more) {
  const { status, body } = await site.call('/api/profile/draft', { ownerToken: OWNER, name: 'Thomas', plan: 'single', imageBase64: photo('a picture '), ...AGREED, ...more });
  assert.equal(status, 201, JSON.stringify(body));
  assert.equal((await site.pay(body.id)).status, 200);
  let guesses = 0;
  return {
    id: body.id,
    guess: async typed => (await site.call('/api/guess', { person: body.id, player: player(guesses += 1), guess: typed })).body,
    report: async () => (await site.call(`/api/profile?owner=${OWNER}`)).body.profiles.find(({ id }) => id === body.id)
  };
}
const names = ({ topGuesses }) => topGuesses.map(({ name }) => name);

test('a name of the other gender is never listed, an unknown word from five players on, everything else at once', () => {
  for (const [name, count, gender, listed] of [
    ['Edgar', 1, 'm', true], ['Norma', 1, 'f', true], ['Norma', 1, 'm', false], ['Norma', 99, 'm', false], ['Edgar', 99, 'f', false],
    ['NÓRMA', 99, 'm', false], ['Jordan', 1, 'm', true], ['Jordan', 1, 'f', true], ['Mary Ann', 1, 'f', true], ['Mary-Ann', 99, 'm', false],
    ['John Paul', 1, 'm', true], ['Dunvel', 1, 'm', false], ['Dunvel', UNKNOWN_FROM - 1, 'f', false], ['Dunvel', UNKNOWN_FROM, 'f', true],
    ['Norma', 1, null, true], ['Dunvel', 1, null, false], ['Dunvel', UNKNOWN_FROM, null, true]
  ]) assert.equal(listable(name, count, gender), listed, `${name}, ${count} times, for ${gender}`);
  const guesses = [{ name: 'Dunvel', count: 1 }, { name: 'Norma', count: 1 }, { name: 'Brélka', count: 1 }];
  assert.deepEqual(listedGuesses({ name: 'Brelka', alsoRight: ['Norma'], gender: 'm' }, guesses).map(({ name }) => name), ['Norma', 'Brélka'], "a person's own names always are");
});

test('names that differ only in their accents are one line, and two when the settings keep accents apart', () => {
  const person = { id: 'u_1', community: true, name: 'Thomas', alsoRight: [], gender: 'm', aiPriors: { top: [{ name: 'Michael', score: 20 }] } };
  const list = groupAccents => estimateGuess({ person, guess: 'Osmira', real: [{ name: 'José', count: 4 }, { name: 'Jose', count: 3 }], groupAccents }).top.map(({ name, count }) => [name, count]);
  assert.deepEqual(list(true), [['José', 7], ['Michael', 0]]);
  assert.deepEqual(list(false), [['José', 4], ['Michael', 0], ['Jose', 3]]);
});

both('jokes count, but never show under a photo that has scores, nor in its report', async backend => {
  const model = madeUpModel(), site = openSite(backend, { ai: model });
  try {
    const his = await upload(site, { alsoRight: 'Brelka' });
    await site.approve(his.id);
    assert.equal(await eventually(async () => (await his.report()).estimate), true, 'it has scores');
    const before = await his.guess('Norma');
    for (const typed of ['Norma', 'Norma', 'Dunvel', 'Dunvel', 'Dunvel', 'Dunvel', 'Edgar', 'Edgar', 'Edgar']) {
      const said = names(await his.guess(typed));
      assert.deepEqual([said.length, said.includes('Norma'), said.includes('Dunvel')], [5, false, false], said.join(', '));
    }
    const answer = await his.guess('Norma');
    assert.deepEqual([before.score, before.same, answer.same, answer.voters], [0, 0, 3, 10], 'but they count for whoever types them');
    assert.ok(answer.score > 0 && names(answer).includes('Edgar'));
    let report = await his.report();
    assert.deepEqual([report.voters, report.breakdown.map(({ name, count }) => [name, count]), report.unlisted], [11, [['Edgar', 3]], 8]);
    assert.equal(report.headline, '27% of strangers so far think you look like an Edgar.');
    assert.doesNotMatch(JSON.stringify(report), /Norma|Dunvel/);

    assert.ok(names(await his.guess('Dunvel')).every(name => name !== 'Dunvel'), 'the fifth player does not see it yet');
    assert.ok(names(await his.guess('Brelka')).includes('Dunvel'), 'five players typed it, so it is a name');
    report = await his.report();
    assert.deepEqual([report.breakdown.map(({ name, count, isRight }) => [name, count, isRight]), report.unlisted], [[['Dunvel', 5, false], ['Edgar', 3, false], ['Brelka', 1, true]], 4]);
  } finally {
    site.close();
  }
});

both('a photo that only goes by real guesses follows the same rule', async backend => {
  const site = openSite(backend, { env: { MIN_VOTES: '1' } });
  try {
    const hers = await upload(site, { name: 'Dunvel', gender: 'f' });
    await site.approve(hers.id);
    await hers.guess('Edgar');
    const second = await hers.guess('Edgar');
    assert.deepEqual([second.source, second.score, second.topGuesses], ['votes', 100, []]);
    assert.deepEqual((await hers.report()).headline, 'No clear name yet.');
    await hers.guess('Norma');
    await hers.guess('Dunvel');
    assert.deepEqual((await hers.guess('Osmira')).topGuesses, [{ name: 'Dunvel', percent: 25, count: 1 }, { name: 'Norma', percent: 25, count: 1 }], 'her own name shows, his does not');
    assert.deepEqual([(await hers.report()).unlisted, (await hers.report()).voters], [3, 5]);
  } finally {
    site.close();
  }
});
