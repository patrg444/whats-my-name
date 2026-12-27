// The scores of a photo: every name's share, in percent. How they are made is explained once, on the privacy page.
// The server marks them 'estimate', because real guesses are only a part of them: no page may call them a share of players.
import { looseKey } from './names.js';

export const hasEstimate = result => result?.source === 'estimate' && Number.isFinite(result.score);
const shown = percent => (percent < 1 ? '<1%' : `${percent}%`);
/** The score of a guess, as it is shown. */
export const percentOf = result => (hasEstimate(result) ? shown(result.score) : `${result.score}%`);
/** The names to list for a result, five at most. */
export const listOf = result => (['votes', 'estimate'].includes(result?.topGuessesSource) && Array.isArray(result.topGuesses) ? result.topGuesses.slice(0, 5) : []);
/** What stands above that list. */
export const listTitle = result => (result.topGuessesSource === 'estimate'
  ? `Top ${listOf(result).length} names for this photo`
  : `Top 5 community guesses (${result.voters} ${result.voters === 1 ? 'vote' : 'votes'})`);
/** Behind a listed name: its share, and in brackets how many people really guessed it. */
export const countOf = ({ percent, count }) => `${shown(percent)}${count > 0 ? ` (${count})` : ''}`;
/** The same for screen readers. */
export const spokenCount = ({ percent, count }) => `${percent < 1 ? 'less than 1%' : `${percent}%`}${count > 0 ? `, ${count} ${count === 1 ? 'guess' : 'guesses'}` : ''}`;
/** An uploaded photo's scores for its owner, with the owner's own name marked. Null while it has none. */
export function scoresOf(item) {
  if (item.status !== 'active' || !item.estimate?.topGuesses?.length) return null;
  const own = new Set([item.name, ...item.alsoRight].map(looseKey));
  return item.estimate.topGuesses.map(row => ({ ...row, isRight: own.has(looseKey(row.name)) }));
}
/** The line above them. Without scores it is the one from the server: how far the photo is, or what was guessed. */
export function headlineOf(item) {
  const [first, second] = scoresOf(item) ?? [];
  return first ? `Your top name is ${first.name} (${shown(first.percent)})${second ? `, followed by ${second.name} (${shown(second.percent)})` : ''}.` : item.headline;
}
