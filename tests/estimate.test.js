// The name estimate that a result shows until enough players have guessed: the lists that were calculated and saved
// ahead of time for every face of the deck from what the name model gave, what a submitted photo gets, and the rules
// that a face only ever gets names of its own gender and that the shares of one face never pass 100.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { looseKey } from '../public/names.js';
import { ensureProfileAiPriors, WORKERS_AI_MODELS } from '../src/ai.js';
import { estimateGuess, photoNames } from '../src/estimate.js';
import { EVERYDAY } from '../src/everyday-names.js';
import { everyday, fits, listsToSave, usableNames } from '../src/name-ranks.js';
import { madeUp } from '../src/people.js';
import { ANSWERS, FILE, fileText, modelAnswers, problems } from '../tools/build-estimates.js';
import nameWorker from '../tools/name-model/worker.js';
import { MENS_NAMES, MODEL_ANSWER, madeUpModel } from './sites.js';

const people = madeUp.people, OTHER = { f: 'm', m: 'f' };
const savedText = readFileSync(FILE, 'utf8'), saved = JSON.parse(savedText), answers = modelAnswers();
const priors = JSON.parse(readFileSync(new URL('../src/ai-priors.json', import.meta.url), 'utf8'));
const woman = people.find(({ gender }) => gender === 'f'), man = people.find(({ gender }) => gender === 'm');
const sum = names => names.reduce((total, [, share]) => total + share, 0);
const asShown = names => names.slice(0, 5).map(([name, percent]) => ({ name, percent, count: null }));

test('names are saved for every face of the deck, and the check finds nothing wrong with them', () => {
  assert.deepEqual(problems({ people, saved, answers }), []);
  assert.deepEqual(Object.keys(saved.faces).sort(), people.map(({ id }) => id).sort(), 'every face of the deck, and no other');
  assert.deepEqual(Object.keys(answers).sort(), people.map(({ id }) => id).sort(), 'the name model was asked about every face');
  assert.equal(savedText, fileText(listsToSave(people, answers)), 'the file is what node tools/build-estimates.js writes today');
  assert.equal(JSON.parse(readFileSync(ANSWERS, 'utf8')).model, WORKERS_AI_MODELS[0], 'the answers come from the model that the site asks about submitted photos');
  for (const { id, gender } of people) {
    assert.ok(gender === 'f' || gender === 'm', `${id} says whether it is a woman or a man`);
    assert.equal(saved.faces[id].gender, gender, id);
  }
});

test('no face of the deck is ever shown a name of the other gender, its shares never pass 100, and typing a name of the other gender gets nothing', () => {
  for (const person of people) {
    const { id, gender } = person, names = saved.faces[id].names;
    assert.ok(names.length >= 5 && sum(names) <= 100, `${id}: ${names.length} names that add up to ${sum(names)}`);
    for (const [name, share] of names) {
      assert.equal(fits(looseKey(name), OTHER[gender]), false, `${id}: ${name} is saved for the wrong gender`);
      assert.equal(fits(looseKey(name), gender), true, `${id}: ${name} is not on our lists as a name of this gender`);
      assert.ok(Number.isInteger(share) && share >= 1 && share <= 99, `${id}: ${name} has ${share}`);
    }

    const { seen, score, top } = estimateGuess({ person, guess: 'Osmira' });
    assert.deepEqual([seen, top.length, score], [true, 5, 0], `${id}: five names from this very face, and nothing for a name nobody has`);
    assert.deepEqual(top, asShown(names), `${id}: the game shows what was saved`);
    assert.deepEqual(top.map(({ percent }) => percent), top.map(({ percent }) => percent).sort((one, two) => two - one), `${id}: the likeliest first`);
    // Every saved name gets its own share when it is typed, also the ones below the five that are shown
    for (const [name, share] of names) assert.equal(estimateGuess({ person, guess: name }).score, share, `${id}: ${name}`);

    // Every everyday name of the other gender gets nothing, unless this person really has it
    const own = new Set([person.name, ...person.alsoRight].map(looseKey));
    for (const name of EVERYDAY[OTHER[gender]]) {
      if (!own.has(looseKey(name))) assert.equal(estimateGuess({ person, guess: name }).score, 0, `${id}: ${name} is a name of the other gender`);
    }
    // What a typed name outside the list gets: the everyday names share what the list leaves of 100, so 0 or 1
    for (const name of EVERYDAY[gender].filter(one => !names.some(([saved]) => looseKey(saved) === looseKey(one))).slice(0, 40)) {
      const share = estimateGuess({ person, guess: name }).score;
      assert.ok(Number.isInteger(share) && share >= 0 && share < names[0][1], `${id}: ${name} gets ${share}`);
    }
    const ownScore = estimateGuess({ person, guess: person.name }).score;
    assert.ok(Number.isInteger(ownScore) && ownScore >= 0 && ownScore <= names[0][1], `${id}: the real name gets a share like any other name`);
  }
});

test('a name outside the list gets what rounds to nothing, and a short form a quarter of its full name', () => {
  const person = { id: 'u_0123456789abcdef', community: true, name: 'Rowan', alsoRight: [], gender: 'm', aiPriors: { top: [{ name: 'Michael', score: 20 }, { name: 'David', score: 16 }, { name: 'Thomas', score: 6 }] } };
  const score = guess => estimateGuess({ person, guess }).score;
  assert.deepEqual(['Michael', 'David', 'Thomas'].map(score), [20, 16, 6]);
  assert.deepEqual(['Mike', 'Dave', 'Tom'].map(score), [5, 4, 2], 'Mike for Michael, Dave for David, Tom for Thomas');
  assert.deepEqual(['Kevin', 'Rowan', 'Osmira', 'Claire'].map(score), [0, 0, 0, 0], "an everyday name outside the list, the owner's own rare name, a name nobody has, a woman's name");
});

test('the check notices a name of the other gender, shares above 100, a missing face, a wrong gender and a list that is out of date', () => {
  const found = change => {
    const copy = structuredClone(saved), deck = people.map(person => ({ ...person })), given = structuredClone(answers);
    change(copy, deck, given);
    return problems({ people: deck, saved: copy, answers: given }).join('\n');
  };

  // A man's name on top of a woman's list, with the percentage that was there
  assert.match(found(copy => { copy.faces[woman.id].names[0][0] = 'Michael'; }), new RegExp(`^${woman.id}: Michael is one of the men's names, and this is a woman\\.$`, 'm'));
  assert.match(found(copy => { copy.faces[man.id].names[2][0] = 'Claire'; }), new RegExp(`^${man.id}: Claire is one of the women's names, and this is a man\\.$`, 'm'));
  assert.match(found(copy => { copy.general.m[0][0] = 'Susan'; }), /^the general list of men's names: Susan is one of the women's names, and this is a man\.$/m);
  // A name that our lists don't know, and one that both carry
  assert.match(found(copy => { copy.faces[man.id].names[0][0] = 'Osmira'; }), new RegExp(`^${man.id}: Osmira isn't on our lists as one of the men's names\\.$`, 'm'));
  assert.match(found(copy => { copy.faces[man.id].names[0][0] = 'Ashley'; }), new RegExp(`^${man.id}: Ashley isn't on our lists as one of the men's names\\.$`, 'm'));

  // More players than there are
  assert.match(found(copy => { copy.faces[man.id].names[0][1] = 99; }), new RegExp(`^${man.id}: the shares add up to \\d{3}, and no more than 100 of 100 players can guess\\.$`, 'm'));
  // The same name on top of most faces, as the first numbers had it
  assert.match(found(copy => { for (const face of Object.values(copy.faces)) if (face.gender === 'f') face.names[0][0] = 'Chloe'; }), /^Chloe is the likeliest name for 15 of the 15 women\. That is more than half, so the names don't follow the faces\.$/m);

  assert.match(found(copy => { delete copy.faces[man.id]; }), new RegExp(`^${man.id}: no names are saved for this face\\.`, 'm'));
  assert.match(found((copy, deck, given) => { delete given[man.id]; }), new RegExp(`^${man.id}: the name model was never asked about this face\\. Run node tools/ask-name-model\\.js ${man.id}\\.$`, 'm'));
  assert.match(found(copy => { copy.faces.c99 = copy.faces[man.id]; }), /^c99: names are saved for a face that isn't in the deck\./m);
  assert.match(found(copy => { copy.faces[man.id].names.length = 3; }), new RegExp(`^${man.id}: fewer than five names are saved\\.$`, 'm'));
  // The model named a man with names that our lists don't know: the check says what to do about it
  assert.match(found((copy, deck, given) => {
    given[man.id] = [['David', 20], ['Michael', 15], ['Osmira', 10], ['Claire', 9]];
    copy.faces[man.id].names = [['David', 20], ['Michael', 15]];
  }), new RegExp(`^${man.id}: fewer than five names are saved\\. The name model gave too few names that our lists know: ask again with node tools/ask-name-model\\.js ${man.id}, or add the right ones to src/everyday-names\\.js\\.$`, 'm'));

  // The deck calls a man a woman: the older picture model's group for the face and the saved list say otherwise
  const flipped = found((copy, deck) => { deck.find(({ id }) => id === man.id).gender = 'f'; });
  assert.match(flipped, new RegExp(`^${man.id}: the deck says a woman, but the picture model's group for this face is male_`, 'm'));
  assert.match(flipped, new RegExp(`^${man.id}: the saved names are men's names, but the deck says a woman\\.`, 'm'));
  assert.match(found((copy, deck) => { delete deck.find(({ id }) => id === woman.id).gender; }), new RegExp(`^${woman.id}: the deck doesn't say whether this is a woman or a man`, 'm'));

  // A percentage that somebody changed by hand
  const edited = found(copy => { copy.faces[woman.id].names[1][1] = copy.faces[woman.id].names[0][1] + 1; });
  assert.match(edited, /which is not a whole percentage or is higher than the name before it\.$/m);
  assert.match(edited, /^The saved names are not what the deck and the name model's answers give today\./m);

  // No sentence gives away who is in a photo: what the check says about the deck itself names every person by the id only.
  // (A sentence about a saved name gives that name, which is one the model suggested and says nothing about who it is.)
  const allFlipped = found((copy, deck) => { for (const person of deck) person.gender = OTHER[person.gender]; });
  for (const { id, name } of people) {
    assert.match(allFlipped, new RegExp(`^${id}: the (deck says|saved names are) `, 'm'), id);
    assert.equal(new RegExp(`\\b${name}\\b`).test(allFlipped), false, `${id}: the person's own name is in a sentence about the deck`);
  }
});

test("what the model gave is kept only where it fits: no name of the other gender, none that both carry, none that nobody knows, and never more than 100", () => {
  const names = (answer, gender) => usableNames(answer, gender).map(({ name, share }) => `${name} ${share}`);
  assert.deepEqual(names(MODEL_ANSWER.top, 'm'), ['Daniel 20', 'Michael 15', 'James 8', 'Robert 7', 'William 6']);
  assert.deepEqual(names(MODEL_ANSWER.top, 'f'), ['Claire 14']);
  assert.deepEqual(names([['John', 8], ['David', 20], ['john', 5], ['Mary', 30], ['Robert', 8]], 'm'), ['David 20', 'John 8', 'Robert 8'], 'the likeliest first, each name once, equal ones in the order they came');
  assert.deepEqual(names(['David', 'Michael', 'James', 'Robert'].map(name => ({ name, score: 35 })), 'm'), ['David 25', 'Michael 25', 'James 25', 'Robert 25']);
  assert.deepEqual(names([{ name: 'David', score: 0 }, { name: 'Michael', score: 'many' }, { name: 12, score: 5 }, { name: 'J0hn', score: 5 }, null], 'm'), []);
  for (const [answer, gender] of [[null, 'm'], [undefined, 'f'], ['David', 'm'], [MODEL_ANSWER.top, null], [MODEL_ANSWER.top, 'x']]) assert.deepEqual(usableNames(answer, gender), []);
  // Carol and Ryan are on the list of names that both carry, and still everyday names of one gender
  assert.deepEqual([fits('carol', 'f'), fits('carol', 'm'), fits('ryan', 'm'), fits('ryan', 'f'), fits('ashley', 'f'), fits('ashley', 'm')], [true, false, true, false, false, false]);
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
  assert.deepEqual(['Claire', 'Ashley', 'Osmira', 'Rowan'].map(guess => estimateGuess({ person: upload('m', MODEL_ANSWER.top), guess }).score), [0, 0, 0, 0],
    "a woman's name gets nothing for a man, also when the model gave it, and so do the names that were left out");
  assert.deepEqual(photoNames(upload('m', MODEL_ANSWER.top)).map(({ name }) => name), ['Daniel', 'Michael', 'James', 'Robert', 'William']);

  // The same answer for a woman: only the woman's name is kept, and usual women's names fill the list up without ranking above it
  const asWoman = estimateGuess({ person: upload('f', MODEL_ANSWER.top), guess: 'Daniel' });
  assert.deepEqual([asWoman.seen, asWoman.score, asWoman.top[0]], [true, 0, { name: 'Claire', percent: 14, count: null }]);
  assert.equal(asWoman.top.length, 5);
  assert.ok(asWoman.top.reduce((total, { percent }) => total + percent, 0) <= 100);
  for (const { name, percent } of asWoman.top) {
    assert.equal(fits(looseKey(name), 'm'), false, `${name} is shown to a woman`);
    assert.ok(percent <= 14 && percent >= 1, `${name} has ${percent}`);
  }

  // Before the model has answered, and when it only gave names that can't be shown: what is usual for the gender, and it says so
  for (const top of [null, [], [{ name: 'Claire', score: 30 }, { name: 'Ashley', score: 20 }, { name: 'Osmira', score: 10 }]]) {
    const usual = estimateGuess({ person: upload('m', top), guess: 'Osmira' });
    assert.deepEqual([usual.seen, usual.score, usual.top], [false, 0, asShown(saved.general.m)]);
    assert.deepEqual(photoNames(upload('m', top)), []);
  }
  for (const gender of ['f', 'm']) assert.ok(saved.general[gender].length >= 5 && sum(saved.general[gender]) <= 100, `the general ${gender} list adds up to ${sum(saved.general[gender])}`);

  // Without the owner's answer there is nothing to show, whatever the model said
  for (const gender of [null, undefined, '', 'x', 'F']) assert.equal(estimateGuess({ person: upload(gender, MODEL_ANSWER.top), guess: 'Michael' }), null, String(gender));
});

test("the name model gets the photo and is told whether it shows a woman or a man, and it isn't asked without that answer", async () => {
  const imageBytes = new Uint8Array(Buffer.from('a face '.repeat(40)));
  for (const [gender, said, never] of [['f', ['a portrait of a woman', "Choose only women's names"], /\bman\b|(?<![a-z])men's/], ['m', ['a portrait of a man', "Choose only men's names"], /woman|women/]]) {
    const model = madeUpModel();
    const found = await ensureProfileAiPriors({ ai: model, imageBytes, gender });
    assert.deepEqual(found, { top: MODEL_ANSWER.top }, 'the names come back as the model gave them: the game sorts out which may be shown');
    assert.equal(model.asked.length, 1);
    const [{ id, input }] = model.asked, [picture, words] = input.messages[0].content;
    assert.equal(id, '@cf/mistralai/mistral-small-3.1-24b-instruct');
    assert.deepEqual(Object.keys(input), ['messages', 'response_format', 'temperature', 'max_tokens']);
    assert.deepEqual([input.messages.length, input.messages[0].role, input.messages[0].content.length], [1, 'user', 2]);
    assert.equal(picture.image_url.url, `data:image/jpeg;base64,${Buffer.from(imageBytes).toString('base64')}`);
    for (const part of said) assert.ok(words.text.includes(part), words.text);
    assert.equal(never.test(words.text), false, words.text);
    assert.equal(/\d\d/.test(words.text.replace('8 to 12', '').replace('1 and 35', '').replace('100', '')), false, 'no number that the model could copy as a score');
  }

  for (const gender of [null, undefined, '', 'x', 'F']) {
    const model = madeUpModel();
    assert.equal(await ensureProfileAiPriors({ ai: model, imageBytes, gender }), null);
    assert.equal(model.asked.length, 0, `asked with ${gender}`);
  }

  // Shares of the same players can't add up to more than all of them, also not through rounding
  const model = madeUpModel();
  model.answer = { top: ['Daniel', 'Michael', 'James', 'Robert'].map(name => ({ name, score: 35 })) };
  assert.deepEqual((await ensureProfileAiPriors({ ai: model, imageBytes, gender: 'm' })).top.map(({ score }) => score), [25, 25, 25, 25]);
  model.answer = { top: [22, 10, 10, 10, 10, 8, 8, 8, 8, 8].map((score, place) => ({ name: ['Betty', 'Doris', 'Joyce', 'Patricia', 'Dorothy', 'Margaret', 'Barbara', 'Carol', 'Helen', 'Evelyn'][place], score })) };
  const scaled = (await ensureProfileAiPriors({ ai: model, imageBytes, gender: 'f' })).top.map(({ score }) => score);
  assert.ok(scaled.reduce((total, score) => total + score, 0) <= 100 && scaled.every(score => score >= 1), scaled.join(' '));
  // An answer of 125 in all: the five names that fall below one player in a hundred are left out, and nothing is rounded up past 100
  model.answer = { top: [35, 35, 35, 15, 1, 1, 1, 1, 1].map((score, place) => ({ name: ['Daniel', 'Michael', 'James', 'Robert', 'William', 'David', 'John', 'Thomas', 'Paul'][place], score })) };
  assert.deepEqual((await ensureProfileAiPriors({ ai: model, imageBytes, gender: 'm' })).top, [['Daniel', 28], ['Michael', 28], ['James', 28], ['Robert', 12]].map(([name, score]) => ({ name, score })));

  model.answer = null;
  assert.equal(await ensureProfileAiPriors({ ai: model, imageBytes, gender: 'm' }), null, 'no answer, no names');
  assert.equal(await ensureProfileAiPriors({ ai: null, imageBytes, gender: 'm' }), null, 'no model, no names');
});

test('the worker that asks about the faces of the deck asks as the site does, and answers nobody but the computer it runs on', async () => {
  const model = madeUpModel(), body = new Uint8Array(Buffer.from('a face '.repeat(40)));
  const ask = (address, names) => nameWorker.fetch(new Request(address, { method: 'POST', headers: { 'X-Names': names }, body }), { AI: model });

  const answer = await ask('http://127.0.0.1:8798/', 'women');
  assert.deepEqual([answer.status, await answer.json()], [200, { top: MODEL_ANSWER.top }]);
  assert.ok(model.asked[0].text.includes("Choose only women's names"));
  assert.ok((await ask('http://localhost:8798/', 'men')).ok && model.asked[1].text.includes("Choose only men's names"));
  assert.deepEqual(await (await ask('http://127.0.0.1:8798/', 'anybody')).json(), { top: null }, 'without woman or man the model is not asked');
  assert.equal(model.asked.length, 2);

  for (const address of ['https://only-a-local-name-model-run.example.workers.dev/', 'https://namemyface.com/']) {
    assert.equal((await ask(address, 'women')).status, 403, address);
    assert.equal((await nameWorker.fetch(new Request(address), { AI: model })).status, 403, address);
  }
  assert.equal(model.asked.length, 2, 'nothing is asked for a request from elsewhere');
  assert.equal(await (await nameWorker.fetch(new Request('http://127.0.0.1:8798/'), { AI: model })).text(), 'ready');
});

test("the lists of names hold every name once, on one side only, and the name bank says of each name whose it is", () => {
  for (const gender of ['f', 'm']) {
    assert.equal(everyday[gender].size, EVERYDAY[gender].length, `a name is twice in the everyday ${gender} list`);
    for (const name of EVERYDAY[gender]) assert.equal(everyday[OTHER[gender]].has(looseKey(name)), false, `${name} is in both everyday lists`);
  }
  assert.equal(priors.genders.length, priors.names.length);
  assert.equal(/^[FMU]+$/.test(priors.genders), true);
});
