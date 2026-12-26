import { exactKey } from '../public/names.js';

/** 100 for a right name, even if nobody has played before. Any other name gets the share of earlier voters who said it too,
    or null while there are fewer of them than `minVotes`. */
export function score({ person, guess, voters, same, minVotes }) {
  const right = [person.name, ...(person.alsoRight ?? [])].some(name => exactKey(name) === exactKey(guess));
  if (right) return { right, score: 100 };
  return { right, score: voters < minVotes ? null : 100 * same / voters };
}

/** A share as a whole number: 0 only if nobody said it, 100 only if everybody did. */
export const whole = share => share === null || share === 0 || share === 100 ? share : Math.min(99, Math.max(1, Math.round(share)));
