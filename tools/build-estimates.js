// Calculates ahead of time which first names players are likely to guess for every face in the deck, with a percentage
// for each, and saves them in src/deck-estimates.json. That file is what the game shows until enough players have guessed.
// Run it whenever the deck or the name model's numbers change:
//   node tools/build-estimates.js           saves the lists, then checks them
//   node tools/build-estimates.js --check   changes nothing, and fails if the saved lists are out of date or wrong
//   node tools/build-estimates.js --show    also prints every face with its five likeliest names
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { looseKey } from '../public/names.js';
import { everyday, listsToSave, modelGroup, modelSays, nameGender } from '../src/name-ranks.js';
import { madeUp } from '../src/people.js';

export const FILE = fileURLToPath(new URL('../src/deck-estimates.json', import.meta.url));
const WHOSE = { f: "women's", m: "men's" }, WHO = { f: 'a woman', m: 'a man' }, OTHER = { f: 'm', m: 'f' };

/** The lists as they are written to the file: one face on each line, so that a change shows which face it is about. */
export function fileText({ faces, general }) {
  const line = ([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  return `{\n  "faces": {\n${Object.entries(faces).map(line).join(',\n')}\n  },\n  "general": {\n${Object.entries(general).map(line).join(',\n')}\n  }\n}\n`;
}

/** Everything that is wrong with the saved lists, in plain sentences. People are named by their id only, so that no real name ends up in a log. */
export function problems({ people, saved }) {
  const wrong = [], faces = saved?.faces ?? {}, general = saved?.general ?? {};

  for (const { id, name, gender } of people) {
    if (gender !== 'f' && gender !== 'm') {
      wrong.push(`${id}: the deck doesn't say whether this is a woman or a man, so no names can be chosen.`);
      continue;
    }
    // Two things that were decided apart from the deck have to agree with it: the model's group for the face, and the person's own first name.
    const group = modelGroup(id), own = nameGender(name);
    if (!group) wrong.push(`${id}: the name model has no numbers for this face. Run tools/build-ai-priors.py first.`);
    else if (!group.startsWith(gender === 'f' ? 'female_' : 'male_')) wrong.push(`${id}: the deck says ${WHO[gender]}, but the name model's group for this face is ${group}.`);
    if (own && own !== gender) wrong.push(`${id}: the deck says ${WHO[gender]}, but the person's own first name is one of the ${WHOSE[own]} names.`);
    if (!faces[id]) wrong.push(`${id}: no names are saved for this face. Run node tools/build-estimates.js.`);
    else if (faces[id].gender !== gender) wrong.push(`${id}: the saved names are ${WHOSE[faces[id].gender] ?? 'nobody\'s'} names, but the deck says ${WHO[gender]}. Run node tools/build-estimates.js.`);
  }
  for (const id of Object.keys(faces)) {
    if (!people.some(person => person.id === id)) wrong.push(`${id}: names are saved for a face that isn't in the deck. Run node tools/build-estimates.js.`);
  }

  const lists = [
    ...Object.entries(faces).map(([id, { gender, names }]) => [id, gender, names]),
    ...['f', 'm'].map(gender => [`the general list of ${WHOSE[gender]} names`, gender, general[gender]])
  ];
  for (const [where, gender, names] of lists) {
    if (!Array.isArray(names) || names.length < 5) {
      wrong.push(`${where}: fewer than five names are saved.`);
      continue;
    }
    if (gender !== 'f' && gender !== 'm') continue;
    let before = 99;
    for (const [name, share] of names) {
      const key = looseKey(name);
      if (everyday[OTHER[gender]].has(key) || modelSays(key) === OTHER[gender]) wrong.push(`${where}: ${name} is one of the ${WHOSE[OTHER[gender]]} names, and this is ${WHO[gender]}.`);
      else if (!everyday[gender].has(key)) wrong.push(`${where}: ${name} isn't on the list of everyday ${WHOSE[gender]} names.`);
      if (!Number.isInteger(share) || share < 1 || share > before) wrong.push(`${where}: ${name} has ${share}, which is not a whole percentage or is higher than the name before it.`);
      before = share;
    }
  }

  if (JSON.stringify(saved) !== JSON.stringify(listsToSave(people))) wrong.push('The saved names are not what the deck and the name model give today. Run node tools/build-estimates.js.');
  return wrong;
}

/** Every face with its five likeliest names, to read through. */
export const shown = ({ faces }) => Object.entries(faces)
  .map(([id, { gender, names }]) => `${id.padEnd(6)}${WHO[gender].slice(2).padEnd(7)}${names.slice(0, 5).map(([name, share]) => `${name} ${share}%`).join(', ')}`);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const people = madeUp.people, checkOnly = process.argv.includes('--check');
  if (!checkOnly) writeFileSync(FILE, fileText(listsToSave(people)));
  const saved = JSON.parse(readFileSync(FILE, 'utf8'));
  if (process.argv.includes('--show')) console.log(shown(saved).join('\n'));
  const wrong = problems({ people, saved });
  for (const sentence of wrong) console.error(sentence);
  console.log(wrong.length
    ? `${wrong.length} ${wrong.length === 1 ? 'thing is' : 'things are'} wrong with the saved names.`
    : `${checkOnly ? 'Checked' : 'Saved and checked'}: ${Object.keys(saved.faces).length} faces, each with only names of its own gender.`);
  process.exitCode = wrong.length ? 1 : 0;
}
