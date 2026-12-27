// Until enough players have guessed a face, the server sends an estimate instead of a score. It is always called one, and it never counts as anybody's guess.
export const hasEstimate = result => result?.source === 'estimate' && Number.isFinite(result.score);
/** The share of players for a result, as it is shown. */
export const percentOf = result => (hasEstimate(result) && result.score < 1 ? '<1%' : `${result.score}%`);
/** What stands above the list of names. */
export const listTitle = result => (result.topGuessesSource === 'estimate'
  ? `Most likely guesses, estimated until ${result.minVotes} players have guessed`
  : `Top 5 community guesses (${result.voters} votes)`);
/** Puts it there. On the smallest screens only its first part shows: the word Estimate stands right above. */
export function putTitle(element, result) {
  const [short, ...rest] = listTitle(result).split(/(?=, )/), more = document.createElement('span');
  more.className = 'top-until';
  more.textContent = rest.join('');
  element.replaceChildren(short, more);
}
/** The names to list for a result, five at most. */
export const listOf = result => (['votes', 'estimate'].includes(result?.topGuessesSource) && Array.isArray(result.topGuesses) ? result.topGuesses.slice(0, 5) : []);
/** Behind a listed name: how many players guessed it, or the estimated share. */
export const countOf = item => (Number.isFinite(item.count) ? `(${item.count})` : `${item.percent}%`);
/** The same for screen readers. */
export const spokenCount = item => (Number.isFinite(item.count) ? `${item.count} ${item.count === 1 ? 'guess' : 'guesses'}, ${item.percent}%` : `${item.percent}%`);
