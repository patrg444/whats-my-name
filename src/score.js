import { exactKey } from '../public/names.js';
import { assessAiAgreement } from './ai.js';

/** Scores a guess against prior human votes once `minVotes` exist; before `minVotes`
    human votes are collected (`voters < minVotes`), returns an uncalibrated AI heuristic
    estimate when available, or marks the score unavailable (`score: null`) without leaking
    pre-threshold human vote counts (`same: null`). */
export function score({ person, guess, voters, same, minVotes, groupAccents = true, aiScore = null }) {
  const right = Boolean(person && typeof guess === 'string') &&
    [person.name, ...(person.alsoRight ?? [])].some(name => typeof name === 'string' && exactKey(name) === exactKey(guess));
  if (voters <= 0 || voters < minVotes) {
    if (aiScore !== null && aiScore !== undefined) {
      if (Number.isFinite(aiScore)) {
        const aiEstimate = Math.min(99, Math.max(0, Math.round(aiScore)));
        return {
          right,
          score: aiEstimate,
          source: 'ai_estimate',
          voters,
          same: null,
          minVotes,
          calibrated: false
        };
      }
      return {
        right,
        score: null,
        source: 'unavailable',
        voters,
        same: null,
        minVotes
      };
    }

    const assessment = assessAiAgreement({ person, guess, groupAccents });
    if (assessment.source === 'ai_estimate' && assessment.score !== null) {
      return {
        right,
        score: assessment.score,
        source: 'ai_estimate',
        voters,
        same: null,
        minVotes,
        calibrated: false
      };
    }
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

/** A share as a whole number: 0 only if nobody said it, 100 only if everybody did, or null when unavailable. */
export const whole = share => share == null || !Number.isFinite(share)
  ? null
  : (share === 0 || share === 100 ? share : Math.min(99, Math.max(1, Math.round(share))));
