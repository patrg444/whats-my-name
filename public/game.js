// The game. Only the server knows the names; this page learns one after a guess at it has been sent.
import { isName } from './names.js';

const $ = id => document.getElementById(id);
const play = $('play'), photo = $('photo'), tag = $('tag'), field = $('guess'), guessWrap = $('guess-wrap');
const note = $('note'), helloBand = $('hello-band'), verdictBand = $('verdict-band'), verdictPill = $('verdict-pill'), verdictExtra = $('verdict-extra');
const reveal = $('reveal'), revealName = $('reveal-name'), revealSub = $('reveal-sub'), timer = $('timer'), timerBar = $('timer-bar');
const next = $('next'), nextWords = $('next-words'), skip = $('skip'), last = $('last'), news = $('news');
const stepEl = $('step'), tallyDotEl = $('tally-dot'), tallyEl = $('tally'), pipsEl = $('pips');
const touch = matchMedia('(pointer: coarse)');

const REVEAL_MS = 1_150;
const BOUNCE_GUARD_MS = 140;
const ROUND_SIZE = 8;

let people = [];                                           // everybody cleared in the game
let round = [];                                            // portraits dealt in this round (up to ROUND_SIZE)
let seen = new Set();                                      // portrait ids already dealt across rounds in this session
let turn = 0;                                              // whose face is up
let history = [];                                          // { person, skipped, result? } for each completed turn
let phase = 'loading';                                     // loading | guessing | sending | revealing | ended | failed
let revealTimer = null;
let slowTimer = null;
let phaseAt = 0;
let me = null;

function make(tagName, className = '', ...content) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

/** Shows one of the three screens: play, end or trouble. */
function show(part) {
  for (const id of ['play', 'end', 'trouble']) $(id).hidden = id !== part;
}

function clearTimers() {
  if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
  if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
}

const canSend = () => phase === 'guessing' && isName(field.value);

function setNote(message = '') {
  note.textContent = message;
  note.hidden = !message;
  helloBand.hidden = Boolean(message) || phase === 'revealing';
}

function syncControls() {
  if (phase === 'revealing') {
    nextWords.textContent = turn + 1 >= round.length ? 'See results' : 'Next';
    next.setAttribute('aria-disabled', 'false');
    skip.hidden = true;
  } else {
    if (phase !== 'sending') nextWords.textContent = 'Guess';
    next.setAttribute('aria-disabled', String(!canSend()));
    skip.hidden = false;
    skip.disabled = phase !== 'guessing';
  }
}

function resolveResultSource(result) {
  if (
    result?.source === 'votes' &&
    typeof result.score === 'number' &&
    Number.isFinite(result.score) &&
    Number.isFinite(result.voters) &&
    result.voters > 0 &&
    Number.isFinite(result.same)
  ) return 'votes';
  if (
    result?.source === 'ai_estimate' &&
    typeof result.score === 'number' &&
    Number.isFinite(result.score)
  ) return 'ai_estimate';
  return 'unavailable';
}

const hasVoteProgress = result =>
  Number.isFinite(result?.voters) && result.voters >= 0 &&
  Number.isFinite(result?.minVotes) && result.minVotes > 0;

function syncProgress() {
  const voteScored = history.filter(item => !item.skipped && resolveResultSource(item.result) === 'votes');
  const shownTurn = Math.min(turn + 1, Math.max(1, round.length));
  stepEl.textContent = `${shownTurn} / ${round.length}`;
  if (voteScored.length) {
    const avg = Math.round(voteScored.reduce((sum, item) => sum + item.result.score, 0) / voteScored.length);
    tallyEl.textContent = `${avg}% avg`;
    tallyEl.hidden = false;
    tallyDotEl.hidden = false;
  } else {
    tallyEl.textContent = '';
    tallyEl.hidden = true;
    tallyDotEl.hidden = true;
  }
  pipsEl.replaceChildren(...round.map((_, index) => {
    const entry = history[index];
    const status = entry
      ? (entry.skipped ? 'skip' : 'done')
      : (index === turn ? 'now' : '');
    return make('span', `pip${status ? ` ${status}` : ''}`);
  }));
}

function syncRecap() {
  const prev = history.at(-1);
  if (!prev) {
    last.hidden = true;
    last.replaceChildren();
    return;
  }
  last.hidden = false;
  if (prev.skipped) {
    last.replaceChildren(
      face(prev.person).cloneNode(false),
      make('span', 'status-chip skip', 'Skipped'),
      make('span', 'recap-text', 'Previous portrait skipped')
    );
    return;
  }
  const { score, voters, same } = prev.result;
  const guess = prev.result?.guess ?? '';
  const name = prev.result?.name ?? '';
  const source = resolveResultSource(prev.result);
  let chip;
  if (source === 'votes') {
    chip = make('span', 'status-chip agree', `${score}% (${same}/${voters})`);
  } else if (source === 'ai_estimate') {
    chip = make('span', 'status-chip estimate', `AI est. ${score}`);
  } else {
    chip = make('span', 'status-chip unavail', 'No AI est.');
  }
  const detail = make('span', 'recap-text', make('b', '', guess), ` · Real name: ${name}`);
  last.replaceChildren(face(prev.person).cloneNode(false), chip, detail);
}

/** Submits a guess during 'guessing', or immediately finishes the reveal beat during 'revealing'. */
async function submitOrAdvance() {
  if (phase === 'revealing') {
    advanceFromReveal();
    return;
  }
  if (phase !== 'guessing') return;
  if (!isName(field.value)) {
    const hint = field.value.trim() ? 'Use letters for a first name.' : 'Type a first name, or press Skip.';
    setNote(hint);
    news.textContent = hint;
    tag.classList.remove('nudge');
    void tag.offsetWidth;
    tag.classList.add('nudge');
    if (!touch.matches) field.focus({ preventScroll: true });
    return;
  }

  const person = round[turn];
  phase = 'sending';
  phaseAt = performance.now();
  field.readOnly = true;
  setNote('');
  syncControls();
  slowTimer = setTimeout(() => { if (phase === 'sending') nextWords.textContent = 'Checking…'; }, 150);

  const result = await ask('/api/guess', { person: person.id, player: player(), guess: field.value }).catch(() => null);
  clearTimers();
  field.readOnly = false;

  if (result) {
    delete person.broken;
    history.push({ person, skipped: false, result });
    showReveal(person, result);
  } else if (person.broken) {
    delete person.broken;
    phase = 'guessing';
    leaveOut(person);
  } else {
    phase = 'guessing';
    const err = "That didn't send — press Enter to retry.";
    setNote(err);
    news.textContent = err;
    syncControls();
    if (!touch.matches) field.focus({ preventScroll: true });
  }
}

/** Shows the community agreement and real name in place on the current person's nametag, then auto-advances smoothly unless skipped early. */
function showReveal(_person, result) {
  phase = 'revealing';
  phaseAt = performance.now();
  tag.dataset.mode = 'reveal';
  helloBand.hidden = true;
  note.hidden = true;
  verdictBand.hidden = false;

  const source = resolveResultSource(result);
  verdictBand.dataset.source = source;
  const guess = result?.guess ?? '';
  const name = result?.name ?? '';
  const showProgress = hasVoteProgress(result);

  let newsText;
  if (source === 'votes') {
    verdictPill.textContent = `${result.score}% guessed ${guess}`;
    verdictExtra.textContent = `${result.same}/${result.voters} votes`;
    newsText = `Your guess: ${guess}. ${result.score}% of ${result.voters} human votes (${result.same} of ${result.voters}). Real name: ${name}`;
  } else if (source === 'ai_estimate') {
    verdictPill.textContent = `AI est. ${result.score} (uncalibrated)`;
    verdictExtra.textContent = showProgress ? `${result.voters}/${result.minVotes} votes` : '';
    newsText = showProgress
      ? `Your guess: ${guess}. Uncalibrated AI estimate: ${result.score}. ${result.voters} of ${result.minVotes} human votes collected. Real name: ${name}`
      : `Your guess: ${guess}. Uncalibrated AI estimate: ${result.score}. Real name: ${name}`;
  } else {
    verdictPill.textContent = 'AI estimate unavailable';
    verdictExtra.textContent = showProgress ? `${result.voters}/${result.minVotes} votes` : '';
    newsText = showProgress
      ? `Your guess: ${guess}. AI estimate unavailable. ${result.voters} of ${result.minVotes} human votes collected. Real name: ${name}`
      : `Your guess: ${guess}. AI estimate unavailable. Real name: ${name}`;
  }

  revealName.textContent = result.guess;
  revealSub.textContent = `Real name: ${result.name}`;

  guessWrap.hidden = true;
  reveal.hidden = false;
  timer.hidden = false;
  timer.style.setProperty('--reveal-ms', `${REVEAL_MS}ms`);
  const freshBar = timerBar.cloneNode(false);
  timer.replaceChildren(freshBar);

  syncProgress();
  syncControls();

  news.textContent = newsText;

  revealTimer = setTimeout(advanceFromReveal, REVEAL_MS);
}

function advanceFromReveal() {
  clearTimers();
  field.value = '';
  turn += 1;
  deal();
  if (phase === 'guessing' && round[turn]) {
    if (!touch.matches) field.focus({ preventScroll: true });
    news.textContent = round[turn].alt;
  }
}

function skipTurn() {
  if (phase !== 'guessing') return;
  clearTimers();
  history.push({ person: round[turn], skipped: true });
  field.value = '';
  turn += 1;
  deal();
  if (phase === 'guessing' && round[turn]) {
    if (!touch.matches) field.focus({ preventScroll: true });
    news.textContent = `Skipped. ${round[turn].alt}`;
  }
}

async function ask(path, body) {
  const post = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const response = await fetch(path, { ...(body && post), signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

/** A random identifier for this browser so it gets one vote per person without identifying who is playing. */
function player() {
  if (!me) try { me = localStorage.getItem('player'); } catch { /* storage is switched off */ }
  if (!/^[0-9a-f]{32}$/.test(me)) {
    me = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('player', me); } catch { /* lasts until the tab closes */ }
  }
  return me;
}

/* Round lifecycle */

async function load() {
  clearTimers();
  phase = 'loading';
  syncControls();
  show('play');
  const sent = await ask('/api/people').catch(() => null);
  if (!sent || !Array.isArray(sent.people)) fail("The portraits didn't load.");
  else if (!sent.people.length) fail('No portraits yet.', false);
  else {
    people = sent.people;
    seen = new Set();
    begin(dealNextDeck(people, false));
  }
}

function dealNextDeck(pool, randomize = true) {
  const count = Math.min(ROUND_SIZE, pool.length);
  if (pool.length <= count) return randomize ? shuffled(pool) : [...pool];
  let unseen = pool.filter(p => !seen.has(p.id));
  if (unseen.length < count) {
    seen.clear();
    unseen = [...pool];
  }
  const source = randomize ? shuffled(unseen) : unseen;
  const picked = source.slice(0, count);
  for (const p of picked) seen.add(p.id);
  return picked;
}

function begin(list) {
  clearTimers();
  for (const person of list) {
    delete person.broken;
    if (person.picture?.complete && !person.picture.naturalWidth) delete person.picture;
  }
  round = [...list];
  turn = 0;
  history = [];
  field.value = '';
  deal();
  if (phase === 'guessing' && !touch.matches) field.focus({ preventScroll: true });
}

/** Puts up the current portrait in write-in mode, or finishes the round when none remain. */
function deal() {
  const person = round[turn];
  if (!person) { finish(); return; }
  phase = 'guessing';
  phaseAt = performance.now();
  tag.dataset.mode = 'guess';
  tag.classList.remove('nudge');
  verdictBand.hidden = true;
  delete verdictBand.dataset.source;
  helloBand.hidden = false;
  setNote('');
  reveal.hidden = true;
  timer.hidden = true;
  guessWrap.hidden = false;
  field.readOnly = false;

  const img = face(person);
  photo.replaceChildren(img);
  play.style.setProperty('--shape', person.width / person.height);
  round.slice(turn + 1, turn + 3).forEach(face);

  syncProgress();
  syncRecap();
  syncControls();
  show('play');
  play.scrollTo(0, 0);
  fit();
}

/** Preloads and caches a clean master Image element per person. */
function face(person) {
  if (!person.picture) {
    const picture = new Image(person.width, person.height);
    picture.alt = person.alt;
    picture.addEventListener('error', () => leaveOut(person));
    picture.src = person.face;
    person.picture = picture;
  }
  return person.picture;
}

/** Drops any unguessed portrait that failed to load so the player is never stuck guessing a broken image. */
function leaveOut(person) {
  const place = round.indexOf(person);
  if (place === -1 || place < turn) return;
  if (place === turn && phase === 'sending') { person.broken = true; return; }
  if (place === turn && phase === 'revealing') return;
  delete person.broken;
  delete person.picture;
  round.splice(place, 1);
  if (!round.length) fail("The portraits didn't load.");
  else if (place === turn) deal();
  else syncProgress();
}

function fail(why, again = true) {
  clearTimers();
  phase = 'failed';
  $('why').textContent = why;
  $('retry').hidden = !again;
  show('trouble');
}

function creditNode(credit) {
  if (!credit) return '';
  const sourceLink = Object.assign(make('a', 'credit-link', credit.by), {
    href: credit.sourceUrl,
    target: '_blank',
    rel: 'noopener noreferrer'
  });
  const licenseLink = Object.assign(make('a', 'credit-link', credit.license), {
    href: credit.licenseUrl,
    target: '_blank',
    rel: 'noopener noreferrer'
  });
  return make('p', 'card-credit', 'Photo: ', sourceLink, ' · ', licenseLink, credit.edits ? ` (${credit.edits})` : '');
}

function summaryCard(entry) {
  const { person, skipped, result } = entry;
  const thumb = face(person).cloneNode(false);
  if (skipped) {
    return make('li', 'card is-skip',
      thumb,
      make('div', 'card-body',
        make('div', 'card-top', make('span', 'status-chip skip', 'Skipped')),
        make('p', 'card-detail', 'Skipped this turn — play again to guess')
      )
    );
  }
  const { score, voters, minVotes, same, credit } = result;
  const guess = result?.guess ?? '';
  const name = result?.name ?? '';
  const source = resolveResultSource(result);
  const showProgress = hasVoteProgress(result);
  let badge;
  let detail;
  if (source === 'votes') {
    badge = make('span', 'status-chip agree', `${score}% (${same}/${voters} votes)`);
    detail = `Observed human votes · Real name: ${name}`;
  } else if (source === 'ai_estimate') {
    badge = make('span', 'status-chip estimate', `AI est. ${score} (uncalibrated)`);
    detail = showProgress
      ? `Real name: ${name} · ${voters}/${minVotes} human votes`
      : `Real name: ${name}`;
  } else {
    badge = make('span', 'status-chip unavail', 'AI est. unavailable');
    detail = showProgress
      ? `Real name: ${name} · ${voters}/${minVotes} human votes`
      : `Real name: ${name}`;
  }

  return make('li', 'card',
    thumb,
    make('div', 'card-body',
      make('div', 'card-top', make('p', 'card-name', guess), badge),
      make('p', 'card-detail', detail),
      creditNode(credit)
    )
  );
}

function finish() {
  clearTimers();
  phase = 'ended';
  phaseAt = performance.now();

  const total = history.length;
  const guessed = history.filter(item => !item.skipped);
  const voteScored = guessed.filter(item => resolveResultSource(item.result) === 'votes');
  const aiEstimated = guessed.filter(item => resolveResultSource(item.result) === 'ai_estimate');
  const unavailable = guessed.filter(item => resolveResultSource(item.result) === 'unavailable');
  const skippedCount = total - guessed.length;

  if (!guessed.length) {
    $('count').textContent = `You skipped all ${total} portraits.`;
    $('subcount').textContent = 'Press Play again whenever you are ready to take a guess.';
  } else if (voteScored.length) {
    const avg = Math.round(voteScored.reduce((sum, item) => sum + item.result.score, 0) / voteScored.length);
    const best = voteScored.reduce((a, b) => (b.result.score > a.result.score ? b : a));
    $('count').textContent = `${avg}% avg human vote share`;
    const parts = [`Top human vote share: ${best.result.guess} (${best.result.score}%, ${best.result.same}/${best.result.voters} votes)`];
    if (aiEstimated.length > 0) parts.push(`${aiEstimated.length} uncalibrated AI est. excluded`);
    if (unavailable.length > 0) parts.push(`${unavailable.length} no AI est.`);
    if (skippedCount > 0) parts.push(`${skippedCount} skipped`);
    $('subcount').textContent = parts.join(' · ');
  } else {
    $('count').textContent = `You guessed ${guessed.length} of ${total} portraits.`;
    const parts = [];
    if (aiEstimated.length > 0) parts.push(`${aiEstimated.length} uncalibrated AI ${aiEstimated.length === 1 ? 'estimate' : 'estimates'} (not human votes)`);
    if (unavailable.length > 0) parts.push(`${unavailable.length} without AI estimate`);
    if (skippedCount > 0) parts.push(`${skippedCount} skipped`);
    $('subcount').textContent = parts.length ? parts.join(' · ') : 'Press Play again for another round.';
  }

  $('list').replaceChildren(...history.map(summaryCard));
  show('end');
  scrollTo(0, 0);
  $('again').focus({ preventScroll: true });
}

function shuffled(list) {
  const mixed = [...list];
  for (let end = mixed.length - 1; end > 0; end--) {
    const other = Math.floor(Math.random() * (end + 1));
    [mixed[end], mixed[other]] = [mixed[other], mixed[end]];
  }
  return mixed;
}

/* Controls */

play.addEventListener('submit', event => {
  event.preventDefault();
  submitOrAdvance();
});

field.addEventListener('input', () => {
  if (note.textContent) setNote('');
  tag.classList.remove('nudge');
  syncControls();
  fit();
});

skip.addEventListener('click', skipTurn);
$('again').addEventListener('click', () => begin(dealNextDeck(people, true)));
$('retry').addEventListener('click', load);

// Keep focus in the field on mousedown so tapping Guess or Skip on mobile leaves the virtual keyboard open.
for (const control of [next, skip]) control.addEventListener('mousedown', event => event.preventDefault());

// Seamless Enter flow everywhere: submits guess, skips reveal countdown early, or restarts from Round complete.
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  if (event.repeat || event.isComposing || event.keyCode === 229) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (phase === 'revealing') {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (performance.now() - phaseAt >= BOUNCE_GUARD_MS) advanceFromReveal();
    return;
  }
  if (phase === 'ended') {
    if (performance.now() - phaseAt < BOUNCE_GUARD_MS) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!event.target.closest('button, a')) {
      event.preventDefault();
      begin(dealNextDeck(people, true));
    }
    return;
  }
  if (phase === 'guessing' && !event.target.closest('button, a, input')) {
    event.preventDefault();
    submitOrAdvance();
  }
}, true);

// Ensures iOS Safari clears :active highlight promptly after touch release.
document.addEventListener('touchstart', () => {}, { passive: true });

/* Fitting & viewport tracking */

/** Shrinks extra-long typed names smoothly so they never clip horizontally, never below 16px. */
function fit() {
  field.style.fontSize = '';
  if (guessWrap.hidden) return;
  let size = parseFloat(getComputedStyle(field).fontSize);
  while (size > 16 && field.scrollWidth > field.clientWidth) {
    size = Math.max(16, Math.min(size - 1, Math.floor(size * field.clientWidth / field.scrollWidth)));
    field.style.fontSize = `${size}px`;
  }
}

/** Tracks visualViewport on mobile so an open on-screen keyboard never covers the nametag or buttons. */
function fill() {
  const { height, offsetTop, scale } = visualViewport;
  if (scale > 1.01) return;
  document.documentElement.style.setProperty('--h', `${height}px`);
  document.documentElement.style.setProperty('--y', `${offsetTop}px`);
  fit();
}

visualViewport.addEventListener('resize', fill);
visualViewport.addEventListener('scroll', fill);
fill();
load();
