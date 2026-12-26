// The game. Only the server knows the names; this page learns one after a guess at it has been sent.
import {
  buildShareText,
  recordDailyCompletion,
  renderDailyStats,
  renderStreakCard,
  utcToday
} from './daily-ui.js';
import { askName, fitResult, fitText, hasScore, isName, make, nameHint, showResult } from './board.js';

const $ = id => document.getElementById(id);
const play = $('play'), photo = $('photo'), tag = $('tag');
const field = $('guess'), guessWrap = $('guess-wrap');
const note = $('note');
const next = $('next'), nextWords = $('next-words'), skip = $('skip'), zoomBtn = $('zoom-btn');
const news = $('news'), meta = $('meta'), list = $('list');
const stepEl = $('step'), tallyEl = $('tally'), pipsEl = $('pips');
const zoomModal = $('zoom-modal'), zoomImg = $('zoom-img'), zoomClose = $('zoom-close');
const againBtn = $('again'), againWords = $('again-words'), shareBtn = $('share-result'), shareX = $('share-x'), shareToast = $('share-toast');
const streakCard = $('streak-card'), streakSummary = $('streak-summary'), streakDots = $('streak-dots');
const dailyStatsEl = $('daily-stats'), statsHeadline = $('stats-headline'), statsSub = $('stats-sub');
const histogramDetails = $('histogram-details'), histogramBars = $('histogram-bars');
const touch = matchMedia('(pointer: coarse)');

const BOUNCE_GUARD_MS = 140;
const ROUND_SIZE = 8;
const HEX_32 = /^[0-9a-f]{32}$/;

let isDailyRound = true;
let currentDate = utcToday();
let currentResetsAt = null;
let people = [];                                           // everybody cleared in the active pool
let round = [];                                            // portraits dealt in this round (up to ROUND_SIZE)
let seen = new Set();                                      // portrait ids already dealt across rounds in this session
let turn = 0;                                              // whose face is up
let history = [];                                          // { person, skipped, result? } for each completed turn
let phase = 'loading';                                     // loading | guessing | sending | revealing | ended | failed
let slowTimer = null;
let countdownTimer = null;
let toastTimer = null;
let phaseAt = 0;
let me = null;
let zoomTrigger = null;
let lastShareText = '';

/** Shows one of the three screens: play, end or trouble. */
function show(part) {
  for (const id of ['play', 'end', 'trouble']) $(id).hidden = id !== part;
  meta.hidden = part !== 'play';
  if (part !== 'end' && countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function clearTimers() {
  if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
}

const canSend = () => phase === 'guessing' && isName(field.value);

function setNote(message = '') {
  note.textContent = message;
  note.hidden = !message;
}

function syncControls() {
  if (phase === 'revealing') {
    nextWords.textContent = turn + 1 >= round.length ? 'See your score' : 'Next face';
    next.setAttribute('aria-disabled', 'false');
    skip.hidden = true;
    zoomBtn.hidden = false;
  } else {
    if (phase !== 'sending') nextWords.textContent = 'Guess';
    next.setAttribute('aria-disabled', String(!canSend()));
    skip.hidden = false;
    skip.disabled = phase !== 'guessing';
    zoomBtn.hidden = !round[turn];
  }
}

function syncProgress() {
  const voteScored = history.filter(item => !item.skipped && hasScore(item.result));
  const shownTurn = Math.min(turn + 1, Math.max(1, round.length));
  stepEl.textContent = round.length ? `${shownTurn} / ${round.length}` : '0 / 0';
  if (voteScored.length) {
    const avg = Math.round(voteScored.reduce((sum, item) => sum + item.result.score, 0) / voteScored.length);
    tallyEl.textContent = `Score ${avg}%`;
    tallyEl.hidden = false;
  } else {
    tallyEl.textContent = '';
    tallyEl.hidden = true;
  }
  pipsEl.replaceChildren(...round.map((_, index) => {
    const entry = history[index];
    const status = entry
      ? (entry.skipped ? 'skip' : 'done')
      : (index === turn ? 'now' : '');
    return make('span', `pip${status ? ` ${status}` : ''}`);
  }));
}

/** Submits a guess during 'guessing', or advances to the next portrait during 'revealing'. */
async function submitOrAdvance() {
  if (phase === 'revealing') {
    advanceFromReveal();
    return;
  }
  if (phase !== 'guessing') return;
  if (!isName(field.value)) {
    const hint = nameHint(field.value, true);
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
    showReveal(result);
  } else if (person.broken) {
    delete person.broken;
    phase = 'guessing';
    leaveOut(person);
  } else {
    phase = 'guessing';
    const err = "That didn't send. Press Enter to retry.";
    setNote(err);
    news.textContent = err;
    syncControls();
    if (!touch.matches) field.focus({ preventScroll: true });
  }
}

/** The real name and everybody's guesses stay up until the player moves on. */
function showReveal(result) {
  phase = 'revealing';
  phaseAt = performance.now();
  field.blur();
  const spoken = showResult(result);
  syncProgress();
  syncControls();
  news.textContent = spoken;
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

/** Reads existing anonymous player id without writing to localStorage. */
function readExistingPlayer() {
  if (HEX_32.test(me)) return me;
  try {
    const stored = localStorage.getItem('player');
    if (HEX_32.test(stored)) {
      me = stored;
      return me;
    }
  } catch { /* storage is switched off */ }
  return null;
}

/** A random identifier for this browser so it gets one vote per person without identifying who is playing. */
function player() {
  if (readExistingPlayer()) return me;
  me = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  try { localStorage.setItem('player', me); } catch { /* lasts until the tab closes */ }
  return me;
}

/* Zoom modal */

function openZoom() {
  const person = round[turn];
  if (!person || (phase !== 'guessing' && phase !== 'revealing' && phase !== 'sending')) return;
  zoomTrigger = document.activeElement;
  zoomImg.src = person.face;
  zoomImg.alt = person.alt;
  zoomImg.width = person.width;
  zoomImg.height = person.height;
  zoomModal.hidden = false;
  zoomClose.focus({ preventScroll: true });
}

function closeZoom() {
  if (zoomModal.hidden) return;
  zoomModal.hidden = true;
  const target = zoomTrigger && typeof zoomTrigger.focus === 'function' && zoomTrigger.isConnected ? zoomTrigger : zoomBtn;
  zoomTrigger = null;
  if (target && target.checkVisibility?.()) target.focus({ preventScroll: true });
}

/* Round lifecycle */

async function load({ daily = true, skipReturningCheck = false } = {}) {
  clearTimers();
  closeZoom();
  isDailyRound = daily;
  phase = 'loading';
  syncControls();
  show('play');

  const endpoint = daily ? '/api/people?mode=daily' : '/api/people';
  const sent = await ask(endpoint).catch(() => null);
  if (!sent || !Array.isArray(sent.people)) {
    fail("The portraits didn't load.");
    return;
  }

  if (daily) {
    currentDate = sent.date ?? utcToday();
    currentResetsAt = sent.resetsAt ?? null;
  }
  if (!sent.people.length) {
    fail('No portraits yet.', false);
    return;
  }

  const existingPlayer = readExistingPlayer();
  if (daily && !skipReturningCheck && existingPlayer) {
    const stats = await ask(
      `/api/daily/stats?date=${encodeURIComponent(currentDate)}&mode=daily&player=${existingPlayer}`
    ).catch(() => null);
    if (stats && stats.run !== null && stats.run !== undefined) {
      people = sent.people;
      seen = new Set(sent.people.map(p => p.id));
      round = [];
      history = [];
      showReturningDailyEnd(stats);
      return;
    }
  }

  people = sent.people;
  if (daily) {
    seen = new Set(sent.people.map(p => p.id));
    begin(dealNextDeck(people, false));
  } else {
    begin(dealNextDeck(people, true));
  }
}

function dealNextDeck(pool, randomize = true) {
  const count = Math.min(ROUND_SIZE, pool.length);
  if (!randomize) return pool.slice(0, count);
  if (pool.length <= count) {
    const community = pool.filter(p => p.id.startsWith('u_'));
    const curated = shuffled(pool.filter(p => !p.id.startsWith('u_')));
    return [...community, ...curated];
  }
  let unseen = pool.filter(p => !seen.has(p.id));
  if (unseen.length < count) {
    seen.clear();
    unseen = [...pool];
  }
  const communityUnseen = unseen.filter(p => p.id.startsWith('u_'));
  const curatedUnseen = shuffled(unseen.filter(p => !p.id.startsWith('u_')));
  const picked = [...communityUnseen, ...curatedUnseen].slice(0, count);
  for (const p of picked) seen.add(p.id);
  return picked;
}

function begin(list) {
  clearTimers();
  closeZoom();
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
  tag.classList.remove('nudge');
  askName();
  setNote('');
  field.readOnly = false;

  const img = face(person);
  photo.replaceChildren(img);
  round.slice(turn + 1, turn + 3).forEach(face);

  syncProgress();
  syncControls();
  show('play');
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
  closeZoom();
  phase = 'failed';
  $('why').textContent = why;
  $('retry').hidden = !again;
  show('trouble');
}

function creditNode(credit) {
  if (!credit?.sourceUrl) return '';
  const sourceLink = Object.assign(make('a', 'credit-link', 'Photo origin ↗'), {
    href: credit.sourceUrl,
    target: '_blank',
    rel: 'noopener noreferrer'
  });
  // The full credit stays one hover away, so the card itself carries a single link.
  const full = [credit.by && `Photo: ${credit.by}`, credit.license, credit.edits === 'cropped' && 'Cropped'].filter(Boolean);
  if (full.length) sourceLink.title = full.join(' · ');
  return make('p', 'card-credit', sourceLink);
}

function summaryCard(entry) {
  const { person, skipped, result } = entry;
  const thumb = face(person).cloneNode(false);
  if (skipped) return make('li', 'card is-skip', thumb, make('div', 'card-body', make('p', 'card-name', 'Skipped')));
  const { score, credit } = result;
  const guess = result?.guess ?? '';
  const name = result?.name ?? '';
  const isRight = result?.right === true;
  return make('li', `card${isRight ? ' is-right' : ''}`,
    thumb,
    make('div', 'card-body',
      make('p', 'card-name', make('span', 'unseen', 'Real name: '), name),
      make('p', 'card-detail', `Your guess: ${guess}`),
      isRight ? make('p', 'status-chip right', 'Name match') : '',
      hasScore(result) ? make('p', 'card-agree', `${score}% agreed`) : '',
      creditNode(credit)
    )
  );
}

/** Lays the faces of a round out so that they fill their half of the screen. */
function showTiles(cards) {
  list.style.setProperty('--cols', cards.length < 4 ? Math.max(1, cards.length) : Math.ceil(cards.length / 2));
  list.replaceChildren(...cards);
}

const countMatches = count => `${count || 'No'} name ${count === 1 ? 'match' : 'matches'}`;

/** The score, with its number large. */
function showScore(big, words, more) {
  $('count').replaceChildren(...(big ? [make('b', '', big), ' '] : []), words);
  $('subcount').textContent = more;
}

function applyEndHeadingAndCta() {
  $('over').textContent = isDailyRound ? 'Daily round complete' : 'Round complete';
  againWords.textContent = 'Play again';
}

function updateShareControls(stats) {
  shareBtn.hidden = !isDailyRound;
  shareX.hidden = !isDailyRound;
  shareToast.hidden = true;
  if (!isDailyRound) {
    lastShareText = '';
    return;
  }
  lastShareText = buildShareText({
    date: currentDate,
    history,
    stats,
    roundSize: round.length || stats?.roundSize || ROUND_SIZE
  });
  shareX.href = `https://x.com/intent/tweet?text=${encodeURIComponent(lastShareText)}`;
}

function startCountdownLoop(statsRun) {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (!isDailyRound) return;
  countdownTimer = setInterval(() => {
    if ($('end').hidden) return;
    renderStreakCard({
      streakCard,
      streakSummary,
      streakDots,
      date: currentDate,
      resetsAt: currentResetsAt,
      statsRun
    });
  }, 30_000);
}

function renderEndSuites(stats) {
  updateShareControls(stats);

  if (isDailyRound) {
    renderStreakCard({
      streakCard,
      streakSummary,
      streakDots,
      date: currentDate,
      resetsAt: currentResetsAt,
      statsRun: stats?.run ?? null
    });
    renderDailyStats({
      dailyStats: dailyStatsEl,
      statsHeadline,
      statsSub,
      histogramDetails,
      histogramBars,
      stats
    });
    startCountdownLoop(stats?.run ?? null);
  } else {
    streakCard.hidden = true;
    dailyStatsEl.hidden = true;
  }
}

function showReturningDailyEnd(stats) {
  clearTimers();
  closeZoom();
  phase = 'ended';
  phaseAt = performance.now();

  const run = stats.run;
  const total = stats.roundSize || ROUND_SIZE;
  applyEndHeadingAndCta();

  const matches = countMatches(run.rightCount);
  if (typeof run.avgVoteShare === 'number') showScore(`${run.avgVoteShare}%`, 'of players agreed with you', `${matches} · ${run.guessedCount} guessed`);
  else if (run.guessedCount === 0) showScore('', `You skipped all ${total} portraits.`, "Play again while you wait for tomorrow's round.");
  else showScore('', `You guessed ${run.guessedCount} of ${total} portraits.`, `${matches} today`);

  showTiles(people.map(person => make('li', 'card', face(person).cloneNode(false))));
  renderEndSuites(stats);
  show('end');
  $('end').scrollTo(0, 0);
  againBtn.focus({ preventScroll: true });
}

async function finish() {
  clearTimers();
  closeZoom();
  phase = 'ended';
  phaseAt = performance.now();

  const total = history.length;
  const guessed = history.filter(item => !item.skipped);
  const voteScored = guessed.filter(item => hasScore(item.result));
  const skippedCount = total - guessed.length;
  const rightCount = guessed.filter(item => item.result?.right === true).length;

  applyEndHeadingAndCta();

  const matches = countMatches(rightCount), skips = skippedCount ? ` · ${skippedCount} skipped` : '';
  if (!guessed.length) showScore('', `You skipped all ${total} portraits.`, 'Play again whenever you want to take a guess.');
  else if (voteScored.length) {
    const avg = Math.round(voteScored.reduce((sum, item) => sum + item.result.score, 0) / voteScored.length);
    showScore(`${avg}%`, 'of players agreed with you', `${matches} · ${guessed.length} guessed${skips}`);
  } else showScore('', `You guessed ${guessed.length} of ${total} portraits.`, `${matches}${skips}`);

  showTiles(history.map(summaryCard));

  let stats = null;
  if (isDailyRound) {
    recordDailyCompletion({ date: currentDate });
    stats = await ask('/api/daily/complete', {
      date: currentDate,
      mode: 'daily',
      player: player()
    }).catch(() => null);
  }

  renderEndSuites(stats);
  show('end');
  $('end').scrollTo(0, 0);
  againBtn.focus({ preventScroll: true });
}

function handleAgain() {
  if (isDailyRound) {
    load({ daily: false });
  } else {
    begin(dealNextDeck(people, true));
  }
}

async function copyShareResult() {
  if (!lastShareText) return;
  try {
    await navigator.clipboard.writeText(lastShareText);
  } catch {
    const helper = document.createElement('textarea');
    helper.value = lastShareText;
    helper.setAttribute('readonly', '');
    helper.className = 'unseen';
    document.body.append(helper);
    helper.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    helper.remove();
  }
  shareToast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { shareToast.hidden = true; }, 2500);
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
zoomBtn.addEventListener('click', openZoom);
zoomClose.addEventListener('click', closeZoom);
zoomModal.addEventListener('click', event => {
  if (event.target === zoomModal) closeZoom();
});

againBtn.addEventListener('click', handleAgain);
shareBtn.addEventListener('click', copyShareResult);
$('retry').addEventListener('click', () => load({ daily: isDailyRound }));

// Keep focus in the field on mousedown so tapping Guess or Skip on mobile leaves the virtual keyboard open.
for (const control of [next, skip]) control.addEventListener('mousedown', event => event.preventDefault());

// Keyboard navigation: Escape closes zoom modal, Enter submits/advances/restarts, Space advances player-paced reveal.
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !zoomModal.hidden) {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeZoom();
    return;
  }
  if (!zoomModal.hidden) return;

  if (event.key === ' ') {
    if (phase !== 'revealing') return;
    if (event.repeat || event.isComposing || event.keyCode === 229) return;
    if (event.target.closest('button, a, input, dialog, [role="dialog"]')) return;
    event.preventDefault();
    if (performance.now() - phaseAt >= BOUNCE_GUARD_MS) advanceFromReveal();
    return;
  }

  if (event.key !== 'Enter') return;
  if (event.repeat || event.isComposing || event.keyCode === 229) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (phase === 'revealing') {
    if (event.target.closest('button:not(#next), a, summary, details, dialog, [role="dialog"]')) return;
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
    if (!event.target.closest('button, a, summary, details, input')) {
      event.preventDefault();
      handleAgain();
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

function fit() {
  if (guessWrap.hidden) fitResult();
  else fitText(field);
}

/** Tracks visualViewport on mobile so an open on-screen keyboard never covers the nametag or buttons. */
function fill() {
  const { height, offsetTop, scale } = visualViewport;
  if (scale > 1.01) return;
  document.documentElement.style.setProperty('--h', `${height}px`);
  document.documentElement.style.setProperty('--y', `${offsetTop}px`);
  document.body.classList.toggle('typing', touch.matches && height < screen.height * 0.6);
  fit();
}

visualViewport.addEventListener('resize', fill);
visualViewport.addEventListener('scroll', fill);
fill();
load({ daily: true });
