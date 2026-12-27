// What the site knows about first names, and how the names that the name model gave for a face become the names that
// players are likely to guess for it: only names of one gender, the likeliest first, each with a whole percentage,
// never more than 100 in all. tools/build-estimates.js saves these lists ahead of time for the deck, and the game
// shows what was saved.
import { isName, looseKey } from '../public/names.js';
import { NICKNAMES } from './ai.js';
import priors from './ai-priors.json' with { type: 'json' };
import { EVERYDAY, USED_FOR_BOTH } from './everyday-names.js';

const OTHER = { f: 'm', m: 'f' };
const keysOf = names => new Set(names.map(looseKey));
export const everyday = { f: keysOf(EVERYDAY.f), m: keysOf(EVERYDAY.m) };
const forBoth = keysOf(USED_FOR_BOTH);

// Whether the name bank of tools/build-ai-priors.py has a name only among women's names (F), only among men's (M) or both (U).
const tags = new Map();
priors.names.forEach((name, place) => {
  const key = looseKey(name), tag = priors.genders[place];
  tags.set(key, tags.has(key) && tags.get(key) !== tag ? 'U' : tag);
});

/** The group that the older picture model put a face of the deck in, such as 'male_older'. Null for a face it never saw. */
export const bankGroup = id => priors.portraits[id]?.cohort ?? null;

/** What the lists say about a name: 'f', 'm', 'both', or null for a name that is in none of them. */
function listed(key) {
  if (forBoth.has(key)) return 'both';
  if (everyday.f.has(key)) return 'f';
  if (everyday.m.has(key)) return 'm';
  const tag = tags.get(key);
  return tag === 'F' ? 'f' : tag === 'M' ? 'm' : tag === 'U' ? 'both' : null;
}

/** The full names a short form stands for, as keys. */
export const fullNames = key => (NICKNAMES[key] ?? []).map(looseKey);

/** The same as `listed`, and for a short form what its full names say: 'both' as soon as they disagree or one is unknown. */
function kindOf(key) {
  const direct = listed(key);
  if (direct) return direct;
  const kinds = new Set(fullNames(key).map(listed));
  return kinds.size === 1 ? [...kinds][0] : kinds.size ? 'both' : null;
}

/** 'f' or 'm' when only women or only men carry a first name, as far as the lists know. Otherwise null. */
export function nameGender(name) {
  if (typeof name !== 'string' || !isName(name)) return null;
  const kind = kindOf(looseKey(name));
  return kind === 'f' || kind === 'm' ? kind : null;
}

/**
 * Whether a name may be suggested for a gender: an everyday name of it, or a name that only this gender carries as far
 * as the lists know. The everyday lists decide first, so Carol is a woman's name here although a few men carry it.
 */
export const fits = (key, gender) => (gender === 'f' || gender === 'm')
  && (everyday[gender].has(key) || (!everyday[OTHER[gender]].has(key) && kindOf(key) === gender));

/** From so many players on, a word that the lists don't know counts as a name. */
export const UNKNOWN_FROM = 5;

/**
 * Whether a name that `count` players guessed may be listed for somebody of a gender, or of null when nobody said which.
 * Never a name that only the other gender carries, and a word that the lists don't know not before `UNKNOWN_FROM`
 * players guessed it: a joke of one or two must not end up under somebody's photo. Double names go by their parts.
 */
export function listable(name, count, gender) {
  const whole = looseKey(name), parts = kindOf(whole) ? [whole] : name.split(/[\s-]+/).map(looseKey).filter(Boolean);
  if (gender && parts.every(key => fits(key, OTHER[gender]))) return false;
  return parts.every(key => kindOf(key) !== null) || count >= UNKNOWN_FROM;
}

/**
 * What is kept of the names a model gave for a face, as { name, share }: the names of one gender, each once, the
 * likeliest first, with whole percentages that add up to at most 100. The model can slip, so a name of the other
 * gender, one that both carry and one that our lists don't know are left out. `answer` holds [name, share] pairs or
 * { name, score } entries.
 */
export function usableNames(answer, gender) {
  const taken = new Set();
  const kept = (Array.isArray(answer) ? answer : [])
    .map(entry => (Array.isArray(entry) ? { name: entry[0], share: entry[1] } : { name: entry?.name, share: entry?.score }))
    .filter(({ name, share }) => typeof name === 'string' && isName(name) && Number(share) >= 1 && fits(looseKey(name), gender))
    .map(({ name, share }) => ({ name, share: Math.min(99, Math.floor(Number(share))) }))
    .sort((one, two) => two.share - one.share)             // names of equal weight keep the model's order
    .filter(({ name }) => !taken.has(looseKey(name)) && taken.add(looseKey(name)));
  const total = kept.reduce((sum, { share }) => sum + share, 0);
  if (total <= 100) return kept;
  // Shares of the same players can't add up to more than all of them.
  return kept.map(({ name, share }) => ({ name, share: Math.floor(share * 100 / total) })).filter(({ share }) => share >= 1);
}

/**
 * Everything that is saved ahead of time: the names for every face of the deck that has a gender and an answer from
 * the name model. `answers` holds what the model gave for each face, by its id.
 */
export function listsToSave(people, answers) {
  const faces = {};
  for (const { id, gender } of people) {
    if ((gender !== 'f' && gender !== 'm') || !Array.isArray(answers?.[id])) continue;
    faces[id] = { gender, names: usableNames(answers[id], gender).map(({ name, share }) => [name, share]) };
  }
  return { faces };
}
