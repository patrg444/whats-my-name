// Calculates ahead of time which first names players are likely to guess for every face in the deck, with a percentage
// for each, and saves them in src/deck-estimates.json. That file is what the game shows until enough players have guessed.
// The names come from src/deck-model-names.json: what the name model gave for each face, asked once with
// tools/ask-name-model.js. Run this whenever the deck or those answers change:
//   node tools/build-estimates.js           saves the lists, then checks them
//   node tools/build-estimates.js --check   changes nothing, and fails if the saved lists are out of date or wrong
//   node tools/build-estimates.js --show    also prints every face with its five likeliest names
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { looseKey } from '../public/names.js';
import { bankGroup, fits, listsToSave, nameGender, usableNames } from '../src/name-ranks.js';
import { madeUp } from '../src/people.js';

export const FILE = fileURLToPath(new URL('../src/deck-estimates.json', import.meta.url));
export const ANSWERS = fileURLToPath(new URL('../src/deck-model-names.json', import.meta.url));
const WHOSE = { f: "women's", m: "men's" }, WHO = { f: 'a woman', m: 'a man' }, OTHER = { f: 'm', m: 'f' };
const SHOWN = 5;

/** What the name model gave for each face, by its id, as [name, share] pairs. */
export const modelAnswers = () => JSON.parse(readFileSync(ANSWERS, 'utf8')).faces;

/** The lists as they are written to the file: one face on each line, so that a change shows which face it is about. */
export function fileText({ faces, general }) {
  const line = ([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  return `{\n  "faces": {\n${Object.entries(faces).map(line).join(',\n')}\n  },\n  "general": {\n${Object.entries(general).map(line).join(',\n')}\n  }\n}\n`;
}

/** Everything that is wrong with the saved lists, in plain sentences. People are named by their id only, so that no real name ends up in a log. */
export function problems({ people, saved, answers }) {
  const wrong = [], faces = saved?.faces ?? {}, general = saved?.general ?? {};

  for (const { id, name, gender } of people) {
    if (gender !== 'f' && gender !== 'm') {
      wrong.push(`${id}: the deck doesn't say whether this is a woman or a man, so no names can be chosen.`);
      continue;
    }
    // Two things that were decided apart from the deck have to agree with it: the group the older picture model put the face in, and the person's own first name.
    const group = bankGroup(id), own = nameGender(name);
    if (group && !group.startsWith(gender === 'f' ? 'female_' : 'male_')) wrong.push(`${id}: the deck says ${WHO[gender]}, but the picture model's group for this face is ${group}.`);
    if (own && own !== gender) wrong.push(`${id}: the deck says ${WHO[gender]}, but the person's own first name is one of the ${WHOSE[own]} names.`);
    if (!Array.isArray(answers?.[id])) wrong.push(`${id}: the name model was never asked about this face. Run node tools/ask-name-model.js ${id}.`);
    if (!faces[id]) wrong.push(`${id}: no names are saved for this face. Run node tools/build-estimates.js.`);
    else if (faces[id].gender !== gender) wrong.push(`${id}: the saved names are ${WHOSE[faces[id].gender] ?? 'nobody\'s'} names, but the deck says ${WHO[gender]}. Run node tools/build-estimates.js.`);
  }
  for (const id of Object.keys(faces)) {
    if (!people.some(person => person.id === id)) wrong.push(`${id}: names are saved for a face that isn't in the deck. Run node tools/build-estimates.js.`);
  }

  // What to do about a face with too few names, when that is what the model's answer leaves: it named people our lists don't know, or the other gender.
  const tooFew = (id, gender) => (Array.isArray(answers?.[id]) && usableNames(answers[id], gender).length < SHOWN
    ? ` The name model gave too few names that our lists know: ask again with node tools/ask-name-model.js ${id}, or add the right ones to src/everyday-names.js.`
    : '');
  const lists = [
    ...Object.entries(faces).map(([id, { gender, names }]) => [id, gender, names, tooFew(id, gender)]),
    ...['f', 'm'].map(gender => [`the general list of ${WHOSE[gender]} names`, gender, general[gender], ''])
  ];
  for (const [where, gender, names, whatToDo] of lists) {
    if (!Array.isArray(names) || names.length < SHOWN) {
      wrong.push(`${where}: fewer than five names are saved.${whatToDo}`);
      continue;
    }
    if (gender !== 'f' && gender !== 'm') continue;
    let before = 99, total = 0;
    for (const [name, share] of names) {
      const key = looseKey(name);
      if (fits(key, OTHER[gender])) wrong.push(`${where}: ${name} is one of the ${WHOSE[OTHER[gender]]} names, and this is ${WHO[gender]}.`);
      else if (!fits(key, gender)) wrong.push(`${where}: ${name} isn't on our lists as one of the ${WHOSE[gender]} names.`);
      if (!Number.isInteger(share) || share < 1 || share > before) wrong.push(`${where}: ${name} has ${share}, which is not a whole percentage or is higher than the name before it.`);
      before = share;
      total += Number(share) || 0;
    }
    if (total > 100) wrong.push(`${where}: the shares add up to ${total}, and no more than 100 of 100 players can guess.`);
  }

  // One name on top of most faces says that the numbers have little to do with the faces.
  for (const gender of ['f', 'm']) {
    const tops = Object.values(faces).filter(face => face.gender === gender && face.names?.length).map(({ names }) => names[0][0]);
    for (const name of new Set(tops)) {
      const times = tops.filter(top => top === name).length;
      if (tops.length >= 6 && times > tops.length / 2) wrong.push(`${name} is the likeliest name for ${times} of the ${tops.length} ${gender === 'f' ? 'women' : 'men'}. That is more than half, so the names don't follow the faces.`);
    }
  }

  if (JSON.stringify(saved) !== JSON.stringify(listsToSave(people, answers))) wrong.push('The saved names are not what the deck and the name model\'s answers give today. Run node tools/build-estimates.js.');
  return wrong;
}

/** Every face with its five likeliest names and what all its names add up to, to read through. */
export const shown = ({ faces }) => Object.entries(faces)
  .map(([id, { gender, names }]) => `${id.padEnd(6)}${WHO[gender].slice(2).padEnd(7)}${names.slice(0, SHOWN).map(([name, share]) => `${name} ${share}%`).join(', ')}   (all ${names.length} names: ${names.reduce((sum, [, share]) => sum + share, 0)}%)`);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const people = madeUp.people, answers = modelAnswers(), checkOnly = process.argv.includes('--check');
  if (!checkOnly) writeFileSync(FILE, fileText(listsToSave(people, answers)));
  const saved = JSON.parse(readFileSync(FILE, 'utf8'));
  if (process.argv.includes('--show')) console.log(shown(saved).join('\n'));
  const wrong = problems({ people, saved, answers });
  for (const sentence of wrong) console.error(sentence);
  console.log(wrong.length
    ? `${wrong.length} ${wrong.length === 1 ? 'thing is' : 'things are'} wrong with the saved names.`
    : `${checkOnly ? 'Checked' : 'Saved and checked'}: ${Object.keys(saved.faces).length} faces, each with only names of its own gender, and no list above 100%.`);
  process.exitCode = wrong.length ? 1 : 0;
}
