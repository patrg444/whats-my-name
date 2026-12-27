// The scores that a result shows for a face: the lists that were calculated and saved ahead of time for every face of
// the deck from what the name model gave, what a submitted photo gets, how the real guesses of the players are added
// to them, and the rules that the model only ever gives a face names of its own gender and that the scores of one
// face never pass 100.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { looseKey } from '../public/names.js';
import { ensureProfileAiPriors, WORKERS_AI_MODELS } from '../src/ai.js';
import { MODEL_GUESSES, estimateGuess, hasScores, photoNames } from '../src/estimate.js';
import { EVERYDAY } from '../src/everyday-names.js';
import { everyday, fits, listsToSave, usableNames } from '../src/name-ranks.js';
import { madeUp } from '../src/people.js';
import { ANSWERS, FILE, fileText, modelAnswers, problems } from '../tools/build-estimates.js';
import nameWorker from '../tools/name-model/worker.js';
import { MENS_NAMES, MODEL_ANSWER, guessed, madeUpModel } from './sites.js';

const people = madeUp.people, OTHER = { f: 'm', m: 'f' };
const savedText = readFileSync(FILE, 'utf8'), saved = JSON.parse(savedText), answers = modelAnswers();
const priors = JSON.parse(readFileSync(new URL('../src/ai-priors.json', import.meta.url), 'utf8'));
const woman = people.find(({ gender }) => gender === 'f'), man = people.find(({ gender }) => gender === 'm');
const sum = names => names.reduce((total, [, share]) => total + share, 0);
const asShown = names => names.slice(0, 5).map(([name, percent]) => ({ name, percent, count: 0 }));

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

    const { score, same, top } = estimateGuess({ person, guess: 'Osmira' });
    assert.deepEqual([hasScores(person), top.length, score, same], [true, 5, 0, 0], `${id}: five names from this very face, and nothing for a name nobody has`);
    assert.deepEqual(top, asShown(names), `${id}: while nobody has guessed, the game shows what was saved`);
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

test('a face without saved names, or without the answer whose names fit it, has no scores from the model', () => {
  assert.equal(estimateGuess({ person: { ...man, id: 'c99' }, guess: 'Michael' }), null, 'a face that nothing was saved for');
  assert.equal(estimateGuess({ person: { ...man, gender: null }, guess: 'Michael' }), null);
  assert.equal(estimateGuess({ person: { ...man, gender: 'f' }, guess: 'Michael' }), null, 'the saved names are for the other gender');
  assert.equal(estimateGuess({ person: { ...man, gender: 'x' }, guess: 'Michael' }), null);
  assert.equal(estimateGuess({ person: { ...man, id: 'c99' }, guess: 'Michael', real: guessed({ Michael: 30 }) }), null, 'real guesses alone are not scores of the model');
  assert.deepEqual([hasScores(man), hasScores({ ...man, id: 'c99' }), hasScores({ ...man, gender: null }), hasScores(null)], [true, false, false, false]);
  assert.equal('general' in saved, false, 'no names are saved that were not given for one face');
});

test('a submitted photo gets the names of the gender its owner chose, and none before that is known', () => {
  const upload = (gender, top) => ({ id: 'u_0123456789abcdef', community: true, name: 'Rowan', alsoRight: [], gender, aiPriors: top ? { top } : null });

  // The model answered with men's names, a woman's, one that both carry and one that nobody has
  const asMan = estimateGuess({ person: upload('m', MODEL_ANSWER.top), guess: 'Michael' });
  assert.deepEqual(asMan, { score: 15, same: 0, top: MENS_NAMES });
  assert.deepEqual(['Claire', 'Ashley', 'Osmira', 'Rowan'].map(guess => estimateGuess({ person: upload('m', MODEL_ANSWER.top), guess }).score), [0, 0, 0, 0],
    "a woman's name gets nothing for a man, also when the model gave it, and so do the names that were left out");
  assert.deepEqual(photoNames(upload('m', MODEL_ANSWER.top)).map(({ name }) => name), ['Daniel', 'Michael', 'James', 'Robert', 'William']);

  // The same answer for a woman: only the woman's name is kept, and no name is added that the model did not give for this photo
  assert.deepEqual(estimateGuess({ person: upload('f', MODEL_ANSWER.top), guess: 'Daniel' }), { score: 0, same: 0, top: [{ name: 'Claire', percent: 14, count: 0 }] });

  // Before the model has answered, and when it only gave names that can't be shown: no scores, and never what is usual for the gender
  for (const top of [null, [], [{ name: 'Claire', score: 30 }, { name: 'Ashley', score: 20 }, { name: 'Osmira', score: 10 }]]) {
    assert.equal(estimateGuess({ person: upload('m', top), guess: 'Osmira', real: guessed({ Osmira: 3 }) }), null);
    assert.deepEqual([photoNames(upload('m', top)), hasScores(upload('m', top))], [[], false]);
  }

  // Without the owner's answer there is nothing to show, whatever the model said
  for (const gender of [null, undefined, '', 'x', 'F']) assert.equal(estimateGuess({ person: upload(gender, MODEL_ANSWER.top), guess: 'Michael' }), null, String(gender));
});

test('real guesses are added to the scores of the name model, which count as 20 guesses', () => {
  const person = { id: 'u_0123456789abcdef', community: true, name: 'Rowan', alsoRight: ['Ro'], gender: 'm', aiPriors: { top: MODEL_ANSWER.top } };
  const scores = (guess, counts, more) => estimateGuess({ person, guess, real: guessed(counts), ...more });
  const row = (name, percent, count = 0) => ({ name, percent, count });
  assert.equal(MODEL_GUESSES, 20);

  // Nobody has guessed: the model's scores as they are
  assert.deepEqual(scores('Daniel', {}), { score: 20, same: 0, top: MENS_NAMES });
  // One real guess moves a name by a few points, James from 8 to (20 x 8 + 100) / 21, and the other names give a little
  assert.deepEqual(scores('James', { James: 1 }), { score: 12, same: 1, top: [row('Daniel', 19), row('Michael', 14), row('James', 12, 1), row('Robert', 6), row('William', 5)] });
  // A name that the model never gave comes in through real guesses, and of two equal scores the name that was really guessed comes first
  assert.deepEqual(scores('Kevin', { Kevin: 3, Daniel: 2 }), { score: 12, same: 3, top: [row('Daniel', 24, 2), row('Kevin', 12, 3), row('Michael', 12), row('James', 6), row('Robert', 5)] });
  // With 20 real guesses the players weigh as much as the model, and after many the model hardly counts
  assert.deepEqual(scores('Osmira', { Osmira: 20 }), { score: 50, same: 20, top: [row('Osmira', 50, 20), row('Daniel', 10), row('Michael', 7), row('James', 4), row('Robert', 3)] });
  assert.deepEqual(scores('Daniel', { Osmira: 180 }), { score: 2, same: 0, top: [row('Osmira', 90, 180), row('Daniel', 2), row('Michael', 1)] }, 'a score below 1 is not listed');
  // A short form keeps its quarter of the full name and gets its own real guesses on top: Mike is (20 x 4 + 500) / 25
  assert.deepEqual(scores('Mike', { Mike: 5 }), { score: 23, same: 5, top: [row('Mike', 23, 5), row('Daniel', 16), row('Michael', 12), row('James', 6), row('Robert', 5)] });
  // The owner's own rare name starts at nothing and counts like any other name once it is guessed
  assert.deepEqual([scores('Rowan', {}).score, scores('Rowan', { Rowan: 5 }).score, scores('rowan', { Rowan: 5 }).same], [0, 20, 5]);

  // With and without its accent a name is one name, unless that is switched off
  const accents = { Osmira: 1, 'Osmíra': 1 };
  assert.deepEqual([scores('Osmira', accents).same, scores('Osmira', accents).score], [2, 9]);
  assert.deepEqual([scores('Osmira', accents, { groupAccents: false }).same, scores('Osmira', accents, { groupAccents: false }).score], [1, 4]);
  // What is not a count of guesses changes nothing
  assert.deepEqual(estimateGuess({ person, guess: 'Daniel', real: [null, { name: 'Daniel', count: 0 }, { name: 12, count: 3 }, { name: 'Daniel', count: 1.5 }, { name: '', count: 2 }] }), scores('Daniel', {}));
  assert.deepEqual(estimateGuess({ person, guess: 'Daniel', real: 'Daniel' }), scores('Daniel', {}));
  assert.deepEqual([estimateGuess({ person, guess: '' }).score, estimateGuess({ person, guess: 7 }).score], [0, 0]);

  // A short form that is guessed comes on top of a list that is already full: the names that are shown still never pass 100
  const full = { ...person, aiPriors: { top: [['Daniel', 28], ['Michael', 28], ['James', 28], ['Robert', 12]].map(([name, score]) => ({ name, score })) } };
  const tight = estimateGuess({ person: full, guess: 'Mike', real: guessed({ Mike: 1 }) });
  assert.deepEqual(tight, { score: 11, same: 1, top: [row('Daniel', 25), row('Michael', 25), row('James', 25), row('Mike', 11, 1), row('Robert', 11)] });

  // Every face of the deck, with nobody, one player and many players: whole scores from 1 to 99, the highest first, never more than 100 together
  for (const face of people) {
    const [[first]] = saved.faces[face.id].names;
    for (const counts of [{}, { [face.name]: 1 }, { [first]: 7, Osmira: 3 }, { Osmira: 40, [face.name]: 2 }, { [first]: 400 }]) {
      const { score, same, top } = estimateGuess({ person: face, guess: face.name, real: guessed(counts) }), told = `${face.id} with ${JSON.stringify(Object.values(counts))}`;
      assert.ok(top.length >= 1 && top.length <= 5, told);
      assert.ok(top.every(({ percent, count }) => Number.isInteger(percent) && percent >= 1 && percent <= 99 && Number.isInteger(count) && count >= 0), told);
      assert.ok(top.reduce((total, { percent }) => total + percent, 0) <= 100, told);
      assert.deepEqual(top.map(({ percent }) => percent), top.map(({ percent }) => percent).sort((one, two) => two - one), told);
      assert.equal(same, counts[face.name] ?? 0, told);
      const mine = top.find(({ name }) => looseKey(name) === looseKey(face.name));
      if (mine) assert.equal(mine.percent, score, `${told}: the score of the typed name is the one in the list`);
    }
  }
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
