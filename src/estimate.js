// What a result shows until enough players have guessed a face: an estimate. For a face of the deck it is the list
// that tools/build-estimates.js calculated and saved ahead of time. For a submitted photo it is what the name model
// made of the photo, as far as those are names of the gender its owner gave. It never counts as anybody's guess.
import { looseKey } from '../public/names.js';
import saved from './deck-estimates.json' with { type: 'json' };
import { everyday, fullNames, kindOf, modelKnows, numberFor, percent, tableFor } from './name-ranks.js';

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

/**
 * Whether a name may be suggested for a gender: an everyday name of it, or a name that only this gender carries as far
 * as the lists know. The everyday lists decide first, so Carol is a woman's name here although a few men carry it.
 */
const fits = (key, gender) => everyday[gender].has(key) || (!everyday[OTHER[gender]].has(key) && kindOf(key) === gender);

/** The model's names for a submitted photo with their shares, as far as there are any. */
const fromModel = person => (Array.isArray(person?.aiPriors?.top) ? person.aiPriors.top : [])
  .filter(item => typeof item?.name === 'string' && Number(item.score) > 0);

/**
 * All names to choose from for one person, the likeliest first. `seen` says that the numbers come from this very face,
 * not only from what is usual for the gender. Null for a face of the deck that has no saved names of its gender.
 */
function namesFor(person, gender) {
  if (!person.community) {
    const face = savedFaces.get(person.id);
    return face?.gender === gender ? { all: face.names, seen: true } : null;
  }
  // The model can slip, so only its names of the right gender are kept: no name of the other gender, none that both
  // carry unless it is an everyday name of this one, and none that the lists don't know. The general list fills up what is left.
  const usual = savedGeneral[gender], taken = new Set();
  const fromPhoto = fromModel(person)
    .filter(({ name }) => fits(looseKey(name), gender))
    .map(({ name, score }) => ({ name, share: percent(Number(score)) }))
    .sort((one, two) => two.share - one.share)
    .filter(({ name }) => !taken.has(looseKey(name)) && taken.add(looseKey(name)));
  if (!fromPhoto.length) return { all: usual, seen: false };
  const lowest = fromPhoto.at(-1).share;
  const others = usual.filter(({ name }) => !taken.has(looseKey(name))).map(item => ({ ...item, share: Math.min(item.share, lowest) }));
  return { all: [...fromPhoto, ...others], seen: true };
}

/** The share for the name somebody typed. */
function typedShare({ person, gender, all, top, key }) {
  if (!key) return 0;
  // A name that isn't shown in the list never gets more than the last one that is.
  const last = top.at(-1).share;
  const place = all.findIndex(({ name }) => looseKey(name) === key);
  if (place >= 0) return place < top.length ? all[place].share : Math.min(all[place].share, last);

  const own = [person.name, ...(person.alsoRight ?? [])].some(name => typeof name === 'string' && looseKey(name) === key);
  const kind = kindOf(key);
  // A name of the other gender gets nothing, unless it is the person's own name.
  if (!own && fits(key, OTHER[gender])) return 0;

  const full = fullNames(key), table = tableFor(person.id, gender);
  const everydayName = everyday[gender].has(key) || full.some(name => everyday[gender].has(name));
  // The model's number: its own for the name, or six tenths of the best full name for a short form it doesn't list.
  const known = modelKnows(key) ? numberFor(table, key)
    : full.some(modelKnows) ? 0.6 * Math.max(...full.map(name => numberFor(table, name))) : null;
  const middle = all[Math.floor(all.length / 2)].share;
  const share = own || everydayName || kind === 'both'
    ? known ?? (everydayName || kind === 'both' ? middle : 0)   // an everyday name the model doesn't list counts as a middling one
    : Math.min(known ?? 0, 1);                                  // any other name is a rare guess
  // A submitted photo has no table of its own: a name that is neither in its list nor an everyday one stays a rare guess.
  return Math.min(Math.round(share), person.community && !everydayName ? 1 : last);
}

/**
 * The estimate for one guess: `score` is the share of players who would guess the typed name, `top` the most likely names,
 * and `seen` whether the numbers come from this very face. Null when there is nothing to go on: nothing says whether
 * women's or men's names fit the person, or no names were saved for the face.
 */
export function estimateGuess({ person, guess, limit = 5 }) {
  const gender = genderOf(person), names = gender ? namesFor(person, gender) : null;
  if (!names) return null;
  const { all, seen } = names, top = all.slice(0, limit);
  if (!top.length) return null;
  return {
    seen,
    score: typedShare({ person, gender, all, top, key: typeof guess === 'string' ? looseKey(guess) : '' }),
    top: top.map(({ name, share }) => ({ name, percent: share, count: null }))
  };
}
