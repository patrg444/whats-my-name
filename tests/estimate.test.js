// The name estimate that a result shows until enough players have guessed: the lists that were calculated and saved
// ahead of time for every face of the deck, what a submitted photo gets, and the rule that a face only ever gets names
// of its own gender.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { looseKey } from '../public/names.js';
import { ensureProfileAiPriors } from '../src/ai.js';
import { estimateGuess } from '../src/estimate.js';
import { EVERYDAY } from '../src/everyday-names.js';
import { everyday, listsToSave, modelSays } from '../src/name-ranks.js';
import { madeUp } from '../src/people.js';
import { FILE, fileText, problems } from '../tools/build-estimates.js';
import { MENS_NAMES, MODEL_ANSWER, madeUpModel } from './sites.js';

const people = madeUp.people, OTHER = { f: 'm', m: 'f' };
const savedText = readFileSync(FILE, 'utf8'), saved = JSON.parse(savedText);
const priors = JSON.parse(readFileSync(new URL('../src/ai-priors.json', import.meta.url), 'utf8'));
/** Whether a name belongs to the other gender, as far as our own lists or the model's list say. */
const ofOther = (name, gender) => everyday[OTHER[gender]].has(looseKey(name)) || modelSays(looseKey(name)) === OTHER[gender];
const woman = people.find(({ gender }) => gender === 'f'), man = people.find(({ gender }) => gender === 'm');

test('names are saved for every face of the deck, and the check finds nothing wrong with them', () => {
  assert.deepEqual(problems({ people, saved }), []);
  assert.deepEqual(Object.keys(saved.faces).sort(), people.map(({ id }) => id).sort(), 'every face of the deck, and no other');
  assert.equal(savedText, fileText(listsToSave(people)), 'the file is what node tools/build-estimates.js writes today');
  for (const { id, gender } of people) {
    assert.ok(gender === 'f' || gender === 'm', `${id} says whether it is a woman or a man`);
    assert.equal(saved.faces[id].gender, gender, id);
  }
});

test('no face of the deck is ever shown a name of the other gender, and typing one gets nothing', () => {
  for (const person of people) {
    const { id, gender } = person;
    for (const [name, share] of saved.faces[id].names) {
      assert.equal(ofOther(name, gender), false, `${id}: ${name} is saved for the wrong gender`);
      assert.ok(everyday[gender].has(looseKey(name)), `${id}: ${name} is not an everyday name of this gender`);
      assert.ok(Number.isInteger(share) && share >= 1 && share <= 99, `${id}: ${name} has ${share}`);
    }

    const { seen, score, top } = estimateGuess({ person, guess: 'Osmira' });
    assert.deepEqual([seen, top.length, score], [true, 5, 0], `${id}: five names from this very face, and nothing for a name nobody has`);
    assert.deepEqual(top, saved.faces[id].names.slice(0, 5).map(([name, percent]) => ({ name, percent, count: null })), `${id}: the game shows what was saved`);
    assert.deepEqual(top.map(({ percent }) => percent), top.map(({ percent }) => percent).sort((one, two) => two - one), `${id}: the likeliest first`);
    assert.equal(estimateGuess({ person, guess: top[0].name }).score, top[0].percent, `${id}: a name in the list gets the share that the list shows`);

    // Every everyday name of the other gender gets nothing, unless this person really has it
    const own = new Set([person.name, ...person.alsoRight].map(looseKey));
    for (const name of EVERYDAY[OTHER[gender]]) {
      if (own.has(looseKey(name))) continue;
      assert.equal(estimateGuess({ person, guess: name }).score, 0, `${id}: ${name} is a name of the other gender`);
    }
    const ownScore = estimateGuess({ person, guess: person.name }).score;
    assert.ok(Number.isInteger(ownScore) && ownScore >= 0 && ownScore <= top[0].percent, `${id}: the real name gets a share like any other name`);
  }
});

test('the check notices a name of the other gender, a missing face, a wrong gender and a list that is out of date', () => {
  const found = change => {
    const copy = structuredClone(saved), deck = people.map(person => ({ ...person }));
    change(copy, deck);
    return problems({ people: deck, saved: copy }).join('\n');
  };

  // A man's name on top of a woman's list, with the percentage that was there
  assert.match(found(copy => { copy.faces[woman.id].names[0][0] = 'Michael'; }), new RegExp(`^${woman.id}: Michael is one of the men's names, and this is a woman\\.$`, 'm'));
  assert.match(found(copy => { copy.faces[man.id].names[2][0] = 'Claire'; }), new RegExp(`^${man.id}: Claire is one of the women's names, and this is a man\\.$`, 'm'));
  assert.match(found(copy => { copy.general.m[0][0] = 'Susan'; }), /^the general list of men's names: Susan is one of the women's names, and this is a man\.$/m);
  // A name that nobody checked
  assert.match(found(copy => { copy.faces[man.id].names[0][0] = 'Osmira'; }), new RegExp(`^${man.id}: Osmira isn't on the list of everyday men's names\\.$`, 'm'));

  assert.match(found(copy => { delete copy.faces[man.id]; }), new RegExp(`^${man.id}: no names are saved for this face\\.`, 'm'));
  assert.match(found(copy => { copy.faces.c99 = copy.faces[man.id]; }), /^c99: names are saved for a face that isn't in the deck\./m);
  assert.match(found(copy => { copy.faces[man.id].names.length = 3; }), new RegExp(`^${man.id}: fewer than five names are saved\\.$`, 'm'));

  // The deck calls a man a woman: the model's group for the face, his own first name and the saved list all say otherwise
  const flipped = found((copy, deck) => { deck.find(({ id }) => id === man.id).gender = 'f'; });
  assert.match(flipped, new RegExp(`^${man.id}: the deck says a woman, but the name model's group for this face is male_`, 'm'));
  assert.match(flipped, new RegExp(`^${man.id}: the saved names are men's names, but the deck says a woman\\.`, 'm'));
  assert.match(found((copy, deck) => { delete deck.find(({ id }) => id === woman.id).gender; }), new RegExp(`^${woman.id}: the deck doesn't say whether this is a woman or a man`, 'm'));

  // A percentage that somebody changed by hand
  const edited = found(copy => { copy.faces[woman.id].names[1][1] = copy.faces[woman.id].names[0][1] + 1; });
  assert.match(edited, /which is not a whole percentage or is higher than the name before it\.$/m);
  assert.match(edited, /^The saved names are not what the deck and the name model give today\./m);

  // No sentence gives away who is in a photo
  for (const { name } of people) assert.equal(flipped.includes(name) || edited.includes(name), false);
});

test('a face without saved names, or without the answer whose names fit it, gets no estimate', () => {
  assert.equal(estimateGuess({ person: { ...man, id: 'c99' }, guess: 'Michael' }), null, 'a face that nothing was saved for');
  assert.equal(estimateGuess({ person: { ...man, gender: null }, guess: 'Michael' }), null);
  assert.equal(estimateGuess({ person: { ...man, gender: 'f' }, guess: 'Michael' }), null, 'the saved names are for the other gender');
  assert.equal(estimateGuess({ person: { ...man, gender: 'x' }, guess: 'Michael' }), null);
});

test('a submitted photo gets the names of the gender its owner chose, and none before that is known', () => {
  const upload = (gender, top) => ({ id: 'u_0123456789abcdef', community: true, name: 'Rowan', alsoRight: [], gender, aiPriors: top ? { top } : null });

  // The model answered with men's names, a woman's, one that both carry and one that nobody has
  const asMan = estimateGuess({ person: upload('m', MODEL_ANSWER.top), guess: 'Michael' });
  assert.deepEqual([asMan.seen, asMan.score, asMan.top], [true, 15, MENS_NAMES]);
  assert.equal(estimateGuess({ person: upload('m', MODEL_ANSWER.top), guess: 'Claire' }).score, 0, "a woman's name gets nothing for a man, also when the model gave it");
  // Names that are not in the list: the owner's own rare name, one that both carry, one that nobody has
  assert.deepEqual(['Rowan', 'Ashley', 'Osmira'].map(guess => estimateGuess({ person: upload('m', MODEL_ANSWER.top), guess }).score), [1, 1, 0]);

  // The same answer for a woman: only the woman's name is kept, and the list is filled up with women's names that never rank above it
  const asWoman = estimateGuess({ person: upload('f', MODEL_ANSWER.top), guess: 'Daniel' });
  assert.deepEqual([asWoman.seen, asWoman.score, asWoman.top[0]], [true, 0, { name: 'Claire', percent: 14, count: null }]);
  assert.equal(asWoman.top.length, 5);
  for (const { name, percent } of asWoman.top) {
    assert.equal(ofOther(name, 'f'), false, `${name} is shown to a woman`);
    assert.ok(percent <= 14 && percent >= 1, `${name} has ${percent}`);
  }

  // Before the model has answered, and when it only gave names that can't be used: what is usual for the gender, and it says so
  for (const top of [null, [], [{ name: 'Claire', score: 30 }, { name: 'Ashley', score: 20 }, { name: 'Osmira', score: 10 }]]) {
    const usual = estimateGuess({ person: upload('m', top), guess: 'Osmira' });
    assert.deepEqual([usual.seen, usual.score, usual.top], [false, 0, saved.general.m.slice(0, 5).map(([name, percent]) => ({ name, percent, count: null }))]);
  }

  // Without the owner's answer there is nothing to show, whatever the model said
  for (const gender of [null, undefined, '', 'x', 'F']) assert.equal(estimateGuess({ person: upload(gender, MODEL_ANSWER.top), guess: 'Michael' }), null, String(gender));
});

test("the name model gets the photo and is told women's or men's names, and it isn't asked without that answer", async () => {
  const imageBytes = new Uint8Array(Buffer.from('a face '.repeat(40)));
  for (const [gender, whose, never] of [['f', "women's names", "men's names"], ['m', "men's names", "women's names"]]) {
    const model = madeUpModel();
    const found = await ensureProfileAiPriors({ ai: model, imageBytes, gender });
    assert.deepEqual(found, { top: MODEL_ANSWER.top }, 'the names come back as the model gave them: the game sorts out which may be shown');
    assert.equal(model.asked.length, 1);
    const [{ id, input }] = model.asked, [picture, words] = input.messages[0].content;
    assert.equal(id, '@cf/mistralai/mistral-small-3.1-24b-instruct');
    assert.deepEqual(Object.keys(input), ['messages', 'response_format', 'temperature', 'max_tokens']);
    assert.deepEqual([input.messages.length, input.messages[0].role, input.messages[0].content.length], [1, 'user', 2]);
    assert.equal(picture.image_url.url, `data:image/jpeg;base64,${Buffer.from(imageBytes).toString('base64')}`);
    assert.ok(words.text.includes(`Choose ${whose} that were common`), words.text);
    assert.equal(new RegExp(`(?<![a-z])${never}`).test(words.text), false, words.text);
  }

  for (const gender of [null, undefined, '', 'x', 'F']) {
    const model = madeUpModel();
    assert.equal(await ensureProfileAiPriors({ ai: model, imageBytes, gender }), null);
    assert.equal(model.asked.length, 0, `asked with ${gender}`);
  }

  // Shares of the same players can't add up to more than all of them
  const model = madeUpModel();
  model.answer = { top: ['Daniel', 'Michael', 'James', 'Robert'].map(name => ({ name, score: 35 })) };
  const { top } = await ensureProfileAiPriors({ ai: model, imageBytes, gender: 'm' });
  assert.deepEqual(top.map(({ score }) => score), [25, 25, 25, 25]);

  model.answer = null;
  assert.equal(await ensureProfileAiPriors({ ai: model, imageBytes, gender: 'm' }), null, 'no answer, no names');
  assert.equal(await ensureProfileAiPriors({ ai: null, imageBytes, gender: 'm' }), null, 'no model, no names');
});

test('the lists of names hold every name once, on one side only, and the model\'s list says of each name whose it is', () => {
  for (const gender of ['f', 'm']) {
    assert.equal(everyday[gender].size, EVERYDAY[gender].length, `a name is twice in the everyday ${gender} list`);
    for (const name of EVERYDAY[gender]) {
      assert.equal(everyday[OTHER[gender]].has(looseKey(name)), false, `${name} is in both everyday lists`);
    }
    assert.ok(saved.general[gender].length >= 5);
  }
  assert.equal(priors.genders.length, priors.names.length);
  assert.equal(/^[FMU]+$/.test(priors.genders), true);
});
