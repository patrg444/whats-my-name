// The scores for a face that the name model has looked at: the model's scores, with the real guesses of the players
// added in. For a face of the deck the model's scores are the list that tools/build-estimates.js saved ahead of time.
// For a submitted photo they are what the model gave for that very photo after it was approved. Only names of the
// person's gender come from the model. A face that the model has not looked at has no scores here: it shows real
// guesses only.
import { exactKey, looseKey } from '../public/names.js';
import saved from './deck-estimates.json' with { type: 'json' };
import { everyday, fits, fullNames, listable, usableNames } from './name-ranks.js';

export { nameGender } from './name-ranks.js';

/**
 * How many guesses the model's scores count as. Real guesses are added to them one by one: after N real guesses the
 * players make up N of every N + 20 parts of a score. So one real guess moves a name by at most about 5 points, and
 * after 20 real guesses the players weigh as much as the model.
 */
export const MODEL_GUESSES = 20;

const OTHER = { f: 'm', m: 'f' };
const savedFaces = new Map(Object.entries(saved.faces)
  .map(([id, { gender, names }]) => [id, { gender, names: names.map(([name, share]) => ({ name, share })) }]));

/**
 * Whose names the model's scores may hold for a person: what our own deck says about a face, and what the owner of a
 * submitted photo answered when sending it. Null when neither says so, and then there are no scores from the model.
 */
export const genderOf = person => (person?.gender === 'f' || person?.gender === 'm' ? person.gender : null);

/** The names that the model gave for a submitted photo and that may be shown for its owner's gender. None before it answered. */
export const photoNames = person => usableNames(person?.aiPriors?.top, genderOf(person));

/** The model's names for one person as { name, share }, the likeliest first. None for a face that it has no scores for. */
function modelNames(person) {
  const gender = genderOf(person);
  if (!gender) return [];
  if (person.community) return photoNames(person);
  const face = savedFaces.get(person.id);
  return face?.gender === gender ? face.names : [];
}

/**
 * Of the names that players guessed for a person, as { name, count }, the ones that may be listed. The person's own
 * names always may. The others still count: in the total, and for whoever types them.
 */
export function listedGuesses(person, guesses) {
  const own = new Set([person.name, ...(person.alsoRight ?? [])].filter(name => typeof name === 'string').map(looseKey));
  return guesses.filter(({ name, count }) => own.has(looseKey(name)) || listable(name, count, genderOf(person)));
}

/** Whether the model has scores for this very face. */
export const hasScores = person => modelNames(person).length > 0;

/** What the model gives a name, as a whole percentage: 0 stands for less than one in a hundred. */
function modelShare({ person, gender, all, key }) {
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
 * The scores for one guess. `real` holds the real guesses of the other players for this face as { name, count }.
 * A score is (20 x the model's share + 100 x the real guesses for the name) / (20 + all real guesses), rounded down:
 * with no real guess it is the model's share, and every real guess moves it towards what the players say.
 * Gives `score` for the typed name, `same` (how many real guesses said that name) and `top`, the names with the
 * highest scores as { name, percent, count }, where count is the real guesses for the name. Only names that may be
 * listed are in it, see listedGuesses. Null for a face that the model has no scores for. Real guesses that differ only
 * in their accents are one name, unless `groupAccents` is off.
 */
export function estimateGuess({ person, guess, real = [], groupAccents = true, limit = 5 }) {
  const all = modelNames(person);
  if (!all.length) return null;
  const gender = genderOf(person), keyOf = groupAccents ? looseKey : exactKey;

  // The real guesses by name, in the spelling that most players typed.
  const guessed = new Map();
  for (const { name, count } of Array.isArray(real) ? real.filter(Boolean) : []) {
    if (typeof name !== 'string' || !looseKey(name) || !Number.isInteger(count) || count < 1) continue;
    const key = keyOf(name), had = guessed.get(key);
    guessed.set(key, had ? { name: had.most >= count ? had.name : name, most: Math.max(had.most, count), count: had.count + count } : { name, most: count, count });
  }
  const voters = [...guessed.values()].reduce((sum, { count }) => sum + count, 0);
  const said = name => guessed.get(keyOf(name))?.count ?? 0;
  const share = name => (MODEL_GUESSES * modelShare({ person, gender, all, key: looseKey(name) }) + 100 * said(name)) / (MODEL_GUESSES + voters);

  // Every name that the model or a player gave, the highest score first. Names of equal score keep the model's order.
  const names = new Map(all.map(({ name }) => [keyOf(name), name]));
  for (const { name } of listedGuesses(person, [...guessed.values()])) if (!names.has(keyOf(name))) names.set(keyOf(name), name);
  const ranked = [...names.values()].map(name => ({ name, share: share(name), count: said(name) }))
    .sort((one, two) => two.share - one.share || two.count - one.count)
    .slice(0, limit);
  // A short form's quarter comes on top of the model's list. Should the names that are shown ever pass 100 through it, all scores shrink alike.
  const shrink = Math.min(1, 100 / ranked.reduce((sum, row) => sum + row.share, 0));
  const shown = value => Math.min(99, Math.floor(value * shrink));

  const typed = typeof guess === 'string' && looseKey(guess) ? guess : null;
  return {
    score: typed ? shown(share(typed)) : 0,
    same: typed ? said(typed) : 0,
    top: ranked.map(row => ({ name: row.name, percent: shown(row.share), count: row.count })).filter(({ percent }) => percent >= 1)
  };
}
