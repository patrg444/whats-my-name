// The game. Only the server knows the names; this page learns one after a guess at it has been sent.
import {
  buildShareText,
  recordDailyCompletion,
  renderDailyStats,
  renderStreakCard,
  utcToday
} from './daily-ui.js';
import { isName } from './names.js';
import { typeInto } from './typing.js';

const $ = id => document.getElementById(id);
const play = $('play'), photo = $('photo'), tag = $('tag');
const field = $('guess'), guessWrap = $('guess-wrap');
const note = $('note'), helloBand = $('hello-band'), verdictBand = $('verdict-band');
const verdictPill = $('verdict-pill'), verdictExtra = $('verdict-extra');
const reveal = $('reveal'), revealMatch = $('reveal-match'), revealName = $('reveal-name');
const revealSub = $('reveal-sub'), revealTop = $('reveal-top');
const revealTopTitle = $('reveal-top-title'), revealTopList = $('reveal-top-list');
const next = $('next'), nextWords = $('next-words'), skip = $('skip'), zoomBtn = $('zoom-btn');
const playBlurb = play.querySelector('.play-blurb'), news = $('news');
const stepEl = $('step'), tallyDotEl = $('tally-dot'), tallyEl = $('tally'), pipsEl = $('pips');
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

function make(tagName, className = '', ...content) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

/** Shows one of the three screens: play, end or trouble. */
function show(part) {
  for (const id of ['play', 'end', 'trouble']) $(id).hidden = id !== part;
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
  helloBand.hidden = Boolean(message) || phase === 'revealing';
}

function syncControls() {
  if (phase === 'revealing') {
    nextWords.textContent = turn + 1 >= round.length ? 'See results' : 'Next';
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

function resolveResultSource(result) {
  if (
    result?.source === 'votes' &&
    typeof result.score === 'number' &&
    Number.isFinite(result.score) &&
    Number.isFinite(result.voters) &&
    result.voters > 0 &&
    Number.isFinite(result.same)
  ) return 'votes';
  return 'unavailable';
}

const hasVoteProgress = result =>
  Number.isFinite(result?.voters) && result.voters >= 0 &&
  Number.isFinite(result?.minVotes) && result.minVotes > 0;

const isCrowdLeader = result =>
  resolveResultSource(result) === 'votes' &&
  result.same > 0 &&
  result.same >= (result.topGuesses?.[0]?.count ?? 0);

function syncProgress() {
  const voteScored = history.filter(item => !item.skipped && resolveResultSource(item.result) === 'votes');
  const shownTurn = Math.min(turn + 1, Math.max(1, round.length));
  stepEl.textContent = round.length ? `${shownTurn} / ${round.length}` : '0 / 0';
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

/** Submits a guess during 'guessing', or advances to the next portrait during 'revealing'. */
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
    const err = "That didn't send. Press Enter to retry.";
    setNote(err);
    news.textContent = err;
    syncControls();
    if (!touch.matches) field.focus({ preventScroll: true });
  }
}

/** Shows the community agreement, Top 5 guesses/probabilities, and real name in place on the nametag (player-paced). */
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
    const voteWord = result.voters === 1 ? 'vote' : 'votes';
    verdictPill.textContent = `${result.score}% guessed ${guess}`;
    verdictExtra.textContent = `${result.same}/${result.voters} ${voteWord}`;
    newsText = `Your guess: ${guess}. ${result.score}% of ${result.voters} community ${voteWord} (${result.same} of ${result.voters}). Real name: ${name}.`;
  } else {
    verdictPill.textContent = result.right ? 'Name match' : 'Real name revealed';
    if (showProgress && result.minVotes === 1) {
      verdictExtra.textContent = 'First vote recorded';
      newsText = `Your guess: ${guess}. Real name: ${name}. First vote recorded. Crowd shares start with the next vote.`;
    } else {
      verdictExtra.textContent = showProgress ? `${result.voters}/${result.minVotes} community votes` : '';
      newsText = showProgress
        ? `Your guess: ${guess}. Real name: ${name}. ${result.voters} of ${result.minVotes} community votes collected.`
        : `Your guess: ${guess}. Real name: ${name}.`;
    }
  }

  revealMatch.hidden = result.right !== true;
  revealName.textContent = guess;
  revealSub.textContent = `Real name: ${name}`;

  const topList = Array.isArray(result.topGuesses) ? result.topGuesses.slice(0, 5) : [];
  const topSource = result.topGuessesSource;
  if (topList.length > 0 && topSource === 'votes') {
    const titleText = `Top 5 community guesses (${result.voters} ${result.voters === 1 ? 'vote' : 'votes'})`;
    revealTopTitle.textContent = titleText;
    const items = topList.map((item, idx) => {
      const rank = make('span', 'top-rank', `${idx + 1}.`);
      const topName = make('span', 'top-name', item.name);
      const countVal = Number.isFinite(item.count) ? item.count : 0;
      const pctVal = Math.max(0, Math.min(100, Number(item.percent) || 0));
      const meta = make('span', 'top-meta', `(${countVal})`);
      const rowHead = make('span', 'top-row-head', rank, ' ', topName, ' ', meta);
      const fill = make('span', 'top-bar-fill');
      fill.style.setProperty('--bar-w', `${pctVal}%`);
      const bar = make('span', 'top-bar-track', fill);
      bar.setAttribute('aria-hidden', 'true');
      const isGuess = item.name.toLowerCase() === guess.toLowerCase();
      const isReal = item.name.toLowerCase() === name.toLowerCase();
      const li = make('li', `top-item${idx === 0 ? ' is-leader' : ''}${isGuess ? ' is-you' : ''}${isReal ? ' is-real' : ''}`, rowHead, bar);
      const guessWord = countVal === 1 ? 'guess' : 'guesses';
      li.setAttribute('aria-label', `${idx + 1}. ${item.name}, ${countVal} ${guessWord}, ${item.percent}%`);
      return li;
    });
    revealTopList.replaceChildren(...items);
    revealTopList.hidden = false;
    revealTop.hidden = false;

    const spokenTop = topList.map((item, idx) => `${idx + 1}. ${item.name} (${item.count ?? 0})`).join(', ');
    newsText += ` ${titleText}: ${spokenTop}.`;
  } else {
    const statusText = showProgress && result.minVotes === 1
      ? 'Crowd shares start with the next vote.'
      : (showProgress && result.voters === 0
        ? `No community votes yet. Scores appear once ${result.minVotes} votes are collected.`
        : (showProgress
          ? `Community guesses are still being collected (${result.voters}/${result.minVotes} community votes).`
          : 'Community guesses are still being collected.'));
    revealTopTitle.textContent = statusText;
    revealTopList.replaceChildren();
    revealTopList.hidden = true;
    revealTop.hidden = false;
    if (!(source !== 'votes' && showProgress && result.minVotes === 1)) {
      newsText += ` ${statusText}`;
    }
  }

  guessWrap.hidden = true;
  reveal.hidden = false;

  syncProgress();
  syncControls();

  news.textContent = newsText;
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
  playBlurb.textContent = "Guess each person's first name in an 8-portrait round.";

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
  tag.dataset.mode = 'guess';
  tag.classList.remove('nudge');
  verdictBand.hidden = true;
  delete verdictBand.dataset.source;
  helloBand.hidden = false;
  setNote('');
  reveal.hidden = true;
  revealMatch.hidden = true;
  revealTop.hidden = true;
  revealTopTitle.textContent = '';
  revealTopList.replaceChildren();
  revealTopList.hidden = true;
  guessWrap.hidden = false;
  field.readOnly = false;

  const img = face(person);
  photo.replaceChildren(img);
  play.style.setProperty('--shape', person.width / person.height);
  round.slice(turn + 1, turn + 3).forEach(face);

  syncProgress();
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
  if (skipped) {
    return make('li', 'card is-skip',
      thumb,
      make('div', 'card-body',
        make('div', 'card-top', make('span', 'status-chip skip', 'Skipped')),
        make('p', 'card-detail', 'Skipped this turn. Play again to guess')
      )
    );
  }
  const { score, voters, same, credit } = result;
  const guess = result?.guess ?? '';
  const name = result?.name ?? '';
  const source = resolveResultSource(result);
  const isRight = result?.right === true;

  let badge = '';
  if (isRight) {
    badge = make('span', 'status-chip right', 'Matched');
  } else if (source === 'votes') {
    const voteWord = voters === 1 ? 'vote' : 'votes';
    badge = make(
      'span',
      'status-chip agree',
      isCrowdLeader(result) ? `#1 crowd · ${score}% (${same}/${voters})` : `${score}% (${same}/${voters} ${voteWord})`
    );
  }

  const detail = isRight && source === 'votes'
    ? `Your guess: ${guess} · ${score}% agreed (${same}/${voters})`
    : `Your guess: ${guess}`;

  return make('li', `card${isRight ? ' is-right' : ''}`,
    thumb,
    make('div', 'card-body',
      make('div', 'card-top', make('p', 'card-name', `Real name: ${name}`), badge),
      make('p', 'card-detail', detail),
      creditNode(credit)
    )
  );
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

  if (typeof run.avgVoteShare === 'number') {
    $('count').textContent = `${run.avgVoteShare}% avg community agreement`;
    const parts = [`${run.guessedCount} of ${total} guessed`];
    if (run.rightCount > 0) {
      parts.push(`${run.rightCount} exact ${run.rightCount === 1 ? 'match' : 'matches'}`);
    }
    $('subcount').textContent = parts.join(' · ');
  } else if (run.guessedCount === 0) {
    $('count').textContent = `You skipped all ${total} portraits.`;
    $('subcount').textContent = 'Press Play again for another round while waiting for tomorrow.';
  } else {
    $('count').textContent = `You guessed ${run.guessedCount} of ${total} portraits.`;
    $('subcount').textContent = run.rightCount > 0
      ? `${run.rightCount} of ${total} name ${run.rightCount === 1 ? 'match' : 'matches'} today · Press Play again for more faces.`
      : 'First guesses recorded today · Press Play again for more faces.';
  }

  $('list').replaceChildren();
  renderEndSuites(stats);
  show('end');
  scrollTo(0, 0);
  againBtn.focus({ preventScroll: true });
}

async function finish() {
  clearTimers();
  closeZoom();
  phase = 'ended';
  phaseAt = performance.now();

  const total = history.length;
  const guessed = history.filter(item => !item.skipped);
  const voteScored = guessed.filter(item => resolveResultSource(item.result) === 'votes');
  const skippedCount = total - guessed.length;
  const rightCount = guessed.filter(item => item.result?.right === true).length;

  applyEndHeadingAndCta();

  if (!guessed.length) {
    $('count').textContent = `You skipped all ${total} portraits.`;
    $('subcount').textContent = 'Press Play again whenever you are ready to take a guess.';
  } else if (voteScored.length) {
    const avg = Math.round(voteScored.reduce((sum, item) => sum + item.result.score, 0) / voteScored.length);
    const leaderHits = voteScored.filter(item => isCrowdLeader(item.result)).length;
    $('count').textContent = `${avg}% avg community agreement`;
    $('subcount').textContent = `${leaderHits} of ${voteScored.length} #1 crowd ${leaderHits === 1 ? 'call' : 'calls'}${rightCount > 0 ? ` · ${rightCount} exact ${rightCount === 1 ? 'match' : 'matches'}` : ''} · ${guessed.length} guessed${skippedCount > 0 ? ` · ${skippedCount} skipped` : ''}`;
  } else {
    $('count').textContent = `You guessed ${guessed.length} of ${total} portraits.`;
    if (rightCount > 0) {
      const matchWord = rightCount === 1 ? 'match' : 'matches';
      $('subcount').textContent = `${rightCount} of ${total} name ${matchWord}${skippedCount > 0 ? ` · ${skippedCount} skipped` : ''}`;
    } else {
      $('subcount').textContent = `First guesses recorded · crowd shares start with the next vote${skippedCount > 0 ? ` · ${skippedCount} skipped` : ''}`;
    }
  }

  $('list').replaceChildren(...history.map(summaryCard));

  let stats = null;
  if (isDailyRound) {
    recordDailyCompletion({ date: currentDate });
    stats = await ask('/api/daily/complete', {
      date: currentDate,
      mode: 'daily',
      player: player(),
      ids: history.map(entry => entry.person.id)
    }).catch(() => null);
  }

  renderEndSuites(stats);
  show('end');
  scrollTo(0, 0);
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
// The second half of a double click on Guess must not press Next and skip the answer.
next.addEventListener('click', event => { if (event.detail > 1 && phase === 'revealing' && !touch.matches && performance.now() - phaseAt < 500) event.preventDefault(); });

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
typeInto(field, () => phase === 'guessing' && zoomModal.hidden);
load({ daily: true });
