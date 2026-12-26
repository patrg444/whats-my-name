import { exactKey } from '../public/names.js';
import { predictAiAgreement } from './ai.js';

/** Scores a guess against prior human votes once `minVotes` exist; during Trial 1 (`voters < minVotes`),
    returns the calibrated AI model agreement score (never null and never hardcoded 100). */
export function score({ person, guess, voters, same, minVotes, groupAccents = true, aiScore = null }) {
  const right = [person.name, ...(person.alsoRight ?? [])].some(name => exactKey(name) === exactKey(guess));
  if (voters < minVotes) {
    const raw = aiScore ?? predictAiAgreement({ person, guess, groupAccents });
    const calibrated = Number.isFinite(raw) ? Math.min(99, Math.max(0, raw)) : 0;
    return { right, score: calibrated };
  }
  return { right, score: 100 * same / voters };
}

/** A share as a whole number: 0 only if nobody said it, 100 only if everybody did. */
export const whole = share => share === null || share === 0 || share === 100 ? share : Math.min(99, Math.max(1, Math.round(share)));
