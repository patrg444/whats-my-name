import { exactKey } from '../public/names.js';

/** Scores a guess against prior human votes once `minVotes` exist; before `minVotes`
    human votes are collected (`voters < minVotes`), returns `score: null` and
    `source: 'unavailable'` without leaking pre-threshold counts or inventing probabilities. */
export function score({ person, guess, voters, same, minVotes }) {
  const right = Boolean(person && typeof guess === 'string') &&
    [person.name, ...(person.alsoRight ?? [])].some(name => typeof name === 'string' && exactKey(name) === exactKey(guess));
  if (voters <= 0 || voters < minVotes) {
    return {
      right,
      score: null,
      source: 'unavailable',
      voters,
      same: null,
      minVotes
    };
  }
  return {
    right,
    score: 100 * same / voters,
    source: 'votes',
    voters,
    same,
    minVotes
  };
}

/** The sources of a saved score that count for a finished round: the guesses of other players, or the name model's scores with those guesses added in. */
export const SCORED = new Set(['votes', 'estimate']);

/** A share as a whole number: 0 only if nobody said it, 100 only if everybody did, or null when unavailable. */
export const whole = share => share == null || !Number.isFinite(share)
  ? null
  : (share === 0 || share === 100 ? share : Math.min(99, Math.max(1, Math.round(share))));
