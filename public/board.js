// The result of a guess: the guess with its score, the real name, and the top names of the photo. The game and the page behind a friend's link share it.
import { countOf, hasEstimate, listOf, listTitle, percentOf, spokenCount } from './estimate.js';
import { isName, looseKey } from './names.js';

const $ = id => document.getElementById(id);

export function make(tagName, className = '', ...content) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

/** A photo without scores of its own counts what people guessed. */
const hasVotes = result =>
  result?.source === 'votes' && Number.isFinite(result.score) && Number.isFinite(result.same) && result.voters > 0;
export const hasScore = result => hasVotes(result) || hasEstimate(result);
export { percentOf };

/** Makes a long name smaller until it fits on one line, never below the given size. A box that is 616.4 wide says 616 for itself and 617 for its content, so one pixel more is no overflow. */
export function fitText(element, smallest = 16) {
  element.style.fontSize = '';
  let size = parseFloat(getComputedStyle(element).fontSize);
  while (size > smallest && element.scrollWidth > element.clientWidth + 1) {
    size = Math.max(smallest, Math.min(size - 1, Math.floor(size * element.clientWidth / element.scrollWidth)));
    element.style.fontSize = `${size}px`;
  }
}

/** One name of a photo with its share, and in brackets how many people really guessed it. The name a player typed and the real name stand out. */
export function guessRow(item, place, { yours = false, theirs = false } = {}) {
  const bar = make('span', 'top-bar');
  bar.style.setProperty('--bar-w', `${Math.max(0, Math.min(100, Number(item.percent) || 0))}%`);
  const track = make('span', 'top-track', bar);
  track.setAttribute('aria-hidden', 'true');
  const who = yours && theirs ? 'You got it' : yours ? 'You' : theirs ? 'Real name' : '';
  const line = make('li', `top-item${yours ? ' is-you' : ''}${theirs ? ' is-them' : ''}`,
    make('span', 'top-rank', `${place}.`), ' ',
    make('span', 'top-name', item.name), ' ',
    ...(who ? [make('span', 'top-who', who), ' '] : []),
    track,
    make('span', 'top-percent', countOf({ percent: item.percent })),
    ...(item.count > 0 ? [' ', make('span', 'top-meta', `(${item.count})`)] : []));
  line.setAttribute('aria-label', `${place}. ${item.name}, ${spokenCount(item)}`);
  return line;
}

/** Clears the answer away, so that the next name can be written. */
export function askName() {
  $('tag').dataset.mode = 'guess';
  $('guess-wrap').hidden = false;
  $('reveal').hidden = $('verdict-band').hidden = $('reveal-match').hidden = $('reveal-top').hidden = true;
  $('reveal-top-title').textContent = '';
  $('reveal-top-list').replaceChildren();
}

/** Keeps the guess on one line, also after the window changed its size. */
export function fitResult() {
  if (!$('reveal').hidden) fitText($('reveal-name'), 15);
}

/** While a photo has no scores yet: how many more guesses it takes. */
function waitingFor({ voters, minVotes } = {}) {
  if (!(voters >= 0) || !(minVotes > 0)) return 'The top names show up here once more people have guessed.';
  const more = Math.max(1, minVotes - voters);
  return `${voters ? '' : "You're the first to guess this photo. "}The top names show up here after ${more} more ${more === 1 ? 'guess' : 'guesses'}.`;
}

/** Shows what came back for a guess, and returns the same in words for screen readers. */
export function showResult(result) {
  const guess = result?.guess ?? '', name = result?.name ?? '', right = result?.right === true;
  const voted = hasVotes(result), scored = hasScore(result), list = listOf(result);
  // A score without a list: people only typed words that aren't listed. Then the score stands alone.
  const title = list.length ? listTitle(result) : scored ? '' : waitingFor(result);

  $('tag').dataset.mode = 'reveal';
  $('note').hidden = $('guess-wrap').hidden = true;
  $('reveal').hidden = false;
  $('reveal').scrollTop = 0;
  $('reveal-match').hidden = !right;
  $('reveal-name').textContent = guess;
  $('reveal-sub').textContent = `Real name: ${name}`;
  $('verdict-band').hidden = !scored;
  $('verdict-pill').replaceChildren(...(scored ? [make('b', '', percentOf(result)), ' ', make('span', 'verdict-words', voted ? `guessed ${guess}` : 'your score')] : []));
  $('verdict-extra').textContent = voted ? `${result.same} of ${result.voters} ${result.voters === 1 ? 'guess' : 'guesses'}` : '';
  $('reveal-top').hidden = !title;
  $('reveal-top-title').textContent = title;
  $('reveal-top-list').replaceChildren(...list.map((item, index) => guessRow(item, index + 1, {
    yours: looseKey(item.name) === looseKey(guess),
    theirs: looseKey(item.name) === looseKey(name)
  })));
  $('reveal-top-list').hidden = !list.length;
  fitResult();

  const score = voted ? ` ${percentOf(result)} guessed it, ${result.same} of ${result.voters}.` : scored ? ` Your score: ${percentOf(result)}.` : '';
  const names = list.length ? ` ${title}: ${list.map((item, index) => `${index + 1}. ${item.name} ${countOf(item)}`).join(', ')}.` : title && ` ${title}`;
  return `${right ? 'Name match! ' : ''}Your guess: ${guess}.${score} Real name: ${name}.${names}`;
}

/** Says what is wrong with a name that can't be sent. */
export const nameHint = (typed, skippable) => typed.trim() ? 'Use letters for a first name.' : (skippable ? 'Type a first name, or press Skip.' : 'Type a first name to guess.');
export { isName };
