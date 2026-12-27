// What the site knows about first names, and how the name model's numbers become the names that players are likely to
// guess for a face: only everyday names of one gender, the likeliest first, each with a whole percentage.
// tools/build-estimates.js saves these lists ahead of time, and the game shows what was saved.
import { isName, looseKey } from '../public/names.js';
import { NICKNAMES } from './ai.js';
import priors from './ai-priors.json' with { type: 'json' };
import { EVERYDAY, USED_FOR_BOTH } from './everyday-names.js';

const keysOf = names => new Set(names.map(looseKey));
export const everyday = { f: keysOf(EVERYDAY.f), m: keysOf(EVERYDAY.m) };
const forBoth = keysOf(USED_FOR_BOTH);

// Where each name sits in the model's list, and whether its groups there are women's (F), men's (M) or both (U).
const places = new Map();
const tags = new Map();
priors.names.forEach((name, place) => {
  const key = looseKey(name), tag = priors.genders[place];
  places.set(key, [...(places.get(key) ?? []), place]);
  tags.set(key, tags.has(key) && tags.get(key) !== tag ? 'U' : tag);
});

/** Whether the model has a number for a name at all. */
export const modelKnows = key => places.has(key);
/** 'f' or 'm' when the model's own list has a name only among women's or only among men's names. Otherwise null. */
export const modelSays = key => ({ F: 'f', M: 'm' })[tags.get(key)] ?? null;
/** The group the model's numbers put a face of the deck in, such as 'male_older'. Null for a face it has no numbers for. */
export const modelGroup = id => priors.portraits[id]?.cohort ?? null;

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
export function kindOf(key) {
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

// A submitted photo has no table of its own: it starts from the model's tables for younger and older adults of its
// owner's gender, in equal parts.
const mix = (one, two) => one.map((value, place) => (value + two[place]) / 2);
const general = {
  f: mix(priors.cohorts.female_young, priors.cohorts.female_older),
  m: mix(priors.cohorts.male_young, priors.cohorts.male_older)
};

/** The model's table for a face of the deck, or the general one for a gender. */
export const tableFor = (id, gender) => priors.portraits[id]?.scores ?? general[gender];
/** The model's number for a name in one table, 0 if the name isn't in its list. */
export const numberFor = (table, key) => Math.max(0, ...(places.get(key) ?? []).map(place => Number(table[place]) || 0));
/** A share as the whole percentage that is shown. */
export const percent = share => Math.min(99, Math.max(1, Math.round(share)));

/** The everyday names of one gender that a table gives a number, as [name, percentage], the highest first. Names of equal weight keep the order of the list. */
function rankNames(table, gender) {
  return EVERYDAY[gender]
    .map((name, order) => ({ name, order, share: numberFor(table, looseKey(name)) }))
    .filter(({ share }) => share > 0)
    .sort((one, two) => two.share - one.share || one.order - two.order)
    .map(({ name, share }) => [name, percent(share)]);
}

/**
 * Everything that is saved ahead of time: the names for every face of the deck that has a gender and numbers from the
 * model, and the two general lists that a submitted photo starts from.
 */
export function listsToSave(people) {
  const faces = {};
  for (const { id, gender } of people) {
    if ((gender === 'f' || gender === 'm') && priors.portraits[id]) faces[id] = { gender, names: rankNames(priors.portraits[id].scores, gender) };
  }
  return { faces, general: { f: rankNames(general.f, 'f'), m: rankNames(general.m, 'm') } };
}
