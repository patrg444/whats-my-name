// The result of a guess: the real name on a sticker over the photo, and what other players guessed next to it. The game and the page behind a friend's link share it.
import { isName, looseKey } from './names.js';

const $ = id => document.getElementById(id);

export function make(tagName, className = '', ...content) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

/** Whether enough people have guessed this face for a real score. */
export const hasScore = result =>
  result?.source === 'votes' && Number.isFinite(result.score) && Number.isFinite(result.same) && result.voters > 0;
/** Until then there can be an estimate. It is always called one, and it never counts as anybody's guess. */
export const hasEstimate = result => result?.source === 'estimate' && Number.isFinite(result.score);
export const percentOf = result => hasEstimate(result) && result.score < 1 ? '<1%' : `${result.score}%`;

/** Makes a long name smaller until it fits on one line, never below the given size. */
export function fitText(element, smallest = 16) {
  element.style.fontSize = '';
  let size = parseFloat(getComputedStyle(element).fontSize);
  while (size > smallest && element.scrollWidth > element.clientWidth) {
    size = Math.max(smallest, Math.min(size - 1, Math.floor(size * element.clientWidth / element.scrollWidth)));
    element.style.fontSize = `${size}px`;
  }
}

/** One guessed name with its bar. The name a player typed and the real name stand out. */
export function guessRow(item, place, { yours = false, theirs = false } = {}) {
  const counted = Number.isFinite(item.count), percent = Math.max(0, Math.min(100, Number(item.percent) || 0));
  const bar = make('span', 'top-bar');
  bar.style.setProperty('--bar-w', `${percent}%`);
  const who = yours && theirs ? 'You got it' : yours ? 'You' : theirs ? 'Real name' : '';
  const line = make('li', `top-item${yours ? ' is-you' : ''}${theirs ? ' is-them' : ''}`,
    bar,
    make('span', 'top-rank', `${place}.`), ' ',
    make('span', 'top-name', item.name), ' ',
    ...(who ? [make('span', 'top-who', who), ' '] : []),
    make('span', 'top-percent', `${percent}%`),
    ...(counted ? [' ', make('span', 'top-meta', `(${item.count})`)] : []));
  line.setAttribute('aria-label', `${place}. ${item.name}, ${counted ? `${item.count} ${item.count === 1 ? 'guess' : 'guesses'}, ` : ''}${percent}%`);
  return line;
}

/** Puts the tag back so that the next name can be written on it. */
export function askName() {
  $('tag').dataset.mode = 'guess';
  $('hello-band').hidden = $('guess-wrap').hidden = false;
  $('reveal').hidden = $('sticker').hidden = $('verdict-band').hidden = $('reveal-match').hidden = $('reveal-top').hidden = true;
  $('reveal-top-title').textContent = '';
  $('reveal-top-list').replaceChildren();
  $('vote-meter').replaceChildren();
}

/** Keeps both names on one line, also after the window changed its size. */
export function fitResult() {
  if ($('reveal').hidden) return;
  fitText($('reveal-name'), 15);
  fitText($('reveal-sub'), 18);
}

/** Shows what came back for a guess, and returns the same in words for screen readers. */
export function showResult(result) {
  const guess = result?.guess ?? '', name = result?.name ?? '', scored = hasScore(result), estimated = hasEstimate(result), right = result?.right === true;
  const counting = result?.voters >= 0 && result?.minVotes > 0;
  const list = (scored || estimated) && result.topGuessesSource === result.source && Array.isArray(result.topGuesses) ? result.topGuesses.slice(0, 5) : [];

  $('tag').dataset.mode = 'reveal';
  $('hello-band').hidden = $('note').hidden = $('guess-wrap').hidden = true;
  $('reveal').hidden = $('sticker').hidden = $('reveal-top').hidden = false;
  $('reveal').scrollTop = 0;
  $('reveal-name').textContent = guess;
  $('reveal-match').hidden = !right;
  $('reveal-sub').replaceChildren(make('span', 'unseen', 'Real name: '), name);
  $('verdict-band').hidden = !scored && !estimated;
  $('verdict-pill').replaceChildren(...(scored || estimated ? [make('b', '', percentOf(result)), make('span', 'verdict-words', ` ${scored ? 'guessed' : 'would guess'} ${guess}`)] : []));
  $('verdict-extra').textContent = scored ? `${result.same} of ${result.voters} votes` : '';

  let title;
  const until = counting ? `, estimated until ${result.minVotes} players have guessed` : ', an estimate for now';
  if (list.length) title = scored ? `Top 5 community guesses (${result.voters} votes)` : `Most likely guesses${until}`;
  else if (!counting) title = 'The top guesses show up here once enough people have guessed.';
  else {
    const more = Math.max(1, result.minVotes - result.voters), others = result.voters;
    const who = others === 0 ? "You're the first to guess this face." : others === 1 ? '1 other player has guessed this face.' : `${others} other players have guessed this face.`;
    title = `${who} The top guesses show up here after ${more} more ${more === 1 ? 'vote' : 'votes'}.`;
  }
  $('reveal-top-title').textContent = title;
  $('reveal-top-list').replaceChildren(...list.map((item, index) => guessRow(item, index + 1, {
    yours: looseKey(item.name) === looseKey(guess),
    theirs: looseKey(item.name) === looseKey(name)
  })));
  $('reveal-top-list').hidden = !list.length;
  const ticks = !list.length && counting && result.minVotes <= 40 ? result.minVotes : 0;
  $('vote-meter').replaceChildren(...Array.from({ length: ticks }, (_, index) => make('span', index < result.voters ? 'is-in' : '')));
  $('vote-meter').hidden = !ticks;
  fitResult();

  const votes = scored ? ` ${result.score}% of ${result.voters} community votes (${result.same} of ${result.voters}).` : estimated ? ` An estimated ${percentOf(result)} would guess it.` : '';
  const spoken = list.length ? `${title}: ${list.map((item, index) => `${index + 1}. ${item.name} (${scored ? item.count ?? 0 : `${item.percent}%`})`).join(', ')}.` : title;
  return `${right ? 'Name match! ' : ''}Your guess: ${guess}.${votes} Real name: ${name}. ${spoken}`;
}

/** Says what is wrong with a name that can't be sent. */
export const nameHint = (typed, skippable) => typed.trim() ? 'Use letters for a first name.' : (skippable ? 'Type a first name, or press Skip.' : 'Type a first name to guess.');
export { isName };
