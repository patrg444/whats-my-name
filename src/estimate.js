// What a result shows until enough players have guessed a face: an estimate. For a face of the deck it is the list
// that tools/build-estimates.js saved ahead of time, made from what the name model gave for the face. For a submitted
// photo it is what the name model gave for that photo. Either way only names of the person's gender are kept, and the
// shares never add up to more than 100. An estimate never counts as anybody's guess.
import { looseKey } from '../public/names.js';
import saved from './deck-estimates.json' with { type: 'json' };
import { everyday, fits, fullNames, usableNames } from './name-ranks.js';

export { nameGender } from './name-ranks.js';

const OTHER = { f: 'm', m: 'f' };
const asList = pairs => pairs.map(([name, share]) => ({ name, share }));
const savedFaces = new Map(Object.entries(saved.faces).map(([id, { gender, names }]) => [id, { gender, names: asList(names) }]));
const savedGeneral = { f: asList(saved.general.f), m: asList(saved.general.m) };

/**
 * Whose names an estimate may suggest for a person: what our own deck says about a face, and what the owner of a
 * submitted photo answered when sending it. Null when neither says so, and then there is no estimate.
 */
export const genderOf = person => (person?.gender === 'f' || person?.gender === 'm' ? person.gender : null);

/** The names that the model gave for a submitted photo and that may be shown for its owner's gender. None before it answered. */
export const photoNames = person => usableNames(person?.aiPriors?.top, genderOf(person));

/**
 * The names to choose from for one person, the likeliest first. `seen` says that they come from this very face, not
 * only from what is usual for the gender. Null for a face of the deck that has no saved names of its gender.
 */
function namesFor(person, gender, limit) {
  if (!person.community) {
    const face = savedFaces.get(person.id);
    return face?.gender === gender ? { all: face.names, seen: true } : null;
  }
  const fromPhoto = photoNames(person);
  if (!fromPhoto.length) return { all: savedGeneral[gender], seen: false };
  // When few of the model's names could be kept, usual names fill the list up: none above the photo's last name, and never past 100 in all.
  const all = [...fromPhoto], taken = new Set(fromPhoto.map(({ name }) => looseKey(name)));
  let left = 100 - fromPhoto.reduce((sum, { share }) => sum + share, 0);
  for (const { name, share } of savedGeneral[gender]) {
    const fill = Math.min(share, fromPhoto.at(-1).share, left);
    if (all.length >= limit || fill < 1) break;
    if (taken.has(looseKey(name))) continue;
    all.push({ name, share: fill });
    left -= fill;
  }
  return { all, seen: true };
}

/** The share for the name somebody typed: 0 stands for less than one in a hundred. */
function typedShare({ person, gender, all, key }) {
  if (!key) return 0;
  const shareOf = wanted => all.find(({ name }) => looseKey(name) === wanted)?.share ?? null;
  const listed = shareOf(key);
  if (listed !== null) return listed;

  const own = [person.name, ...(person.alsoRight ?? [])].some(name => typeof name === 'string' && looseKey(name) === key);
  // A name of the other gender gets nothing, unless it is the person's own name.
  if (!own && fits(key, OTHER[gender])) return 0;
  // A short form counts as a quarter of its full name, as far as that one is in the list: Mike for Michael.
  const full = Math.max(0, ...fullNames(key).map(name => shareOf(name) ?? 0));
  if (full) return Math.round(full / 4);
  // All other everyday names of this gender share what the list leaves of 100, so each of them gets what rounds to 0 or 1.
  if (!own && !everyday[gender].has(key)) return 0;
  const left = Math.max(0, 100 - all.reduce((sum, { share }) => sum + share, 0));
  const others = [...everyday[gender]].filter(name => shareOf(name) === null).length;
  return Math.round(left / Math.max(1, others));
}

/**
 * The estimate for one guess: `score` is the share of players who would guess the typed name, `top` the most likely names,
 * and `seen` whether the names come from this very face. Null when there is nothing to go on: nothing says whether
 * women's or men's names fit the person, or no names were saved for the face.
 */
export function estimateGuess({ person, guess, limit = 5 }) {
  const gender = genderOf(person), names = gender ? namesFor(person, gender, limit) : null;
  if (!names?.all.length) return null;
  const { all, seen } = names;
  return {
    seen,
    score: typedShare({ person, gender, all, key: typeof guess === 'string' ? looseKey(guess) : '' }),
    top: all.slice(0, limit).map(({ name, share }) => ({ name, percent: share, count: null }))
  };
}
