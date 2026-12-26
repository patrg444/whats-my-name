// The game. Only the server knows the names; this page learns one after a guess at it has been sent.
import {
  buildShareText,
  formatCountdown,
  readStreak,
  recordDailyCompletion,
  renderDailyStats,
  renderModeChecklist,
  renderStreakCard,
  utcToday
} from './daily-ui.js';
import { isName } from './names.js';

const $ = id => document.getElementById(id);
const play = $('play'), screenEl = play.querySelector('.screen'), photo = $('photo'), tag = $('tag');
const field = $('guess'), guessWrap = $('guess-wrap'), communityEmpty = $('community-empty');
const note = $('note'), helloBand = $('hello-band'), verdictBand = $('verdict-band');
const verdictPill = $('verdict-pill'), verdictExtra = $('verdict-extra');
const reveal = $('reveal'), revealMatch = $('reveal-match'), revealName = $('reveal-name');
const revealSub = $('reveal-sub'), revealTop = $('reveal-top');
const next = $('next'), nextWords = $('next-words'), skip = $('skip'), zoomBtn = $('zoom-btn');
const last = $('last'), playBlurb = play.querySelector('.play-blurb'), news = $('news');
const stepEl = $('step'), tallyDotEl = $('tally-dot'), tallyEl = $('tally'), pipsEl = $('pips');
const modeButtons = [...document.querySelectorAll('#mode-bar .mode-pill')];
const zoomModal = $('zoom-modal'), zoomImg = $('zoom-img'), zoomClose = $('zoom-close');
const againBtn = $('again'), againWords = $('again-words'), shareBtn = $('share-result'), shareX = $('share-x'), shareToast = $('share-toast');
const streakCard = $('streak-card'), streakSummary = $('streak-summary'), streakDots = $('streak-dots');
const dailyStatsEl = $('daily-stats'), statsHeadline = $('stats-headline'), statsSub = $('stats-sub');
const histogramDetails = $('histogram-details'), histogramBars = $('histogram-bars');
const checklistCount = $('checklist-count'), checklistGrid = $('checklist-grid');
const touch = matchMedia('(pointer: coarse)');

const BOUNCE_GUARD_MS = 140;
const ROUND_SIZE = 8;
const HEX_32 = /^[0-9a-f]{32}$/;

const MODE_BLURBS = {
  daily: "Guess each person's first name in today's 8-portrait Daily Classic.",
  vintage: "Guess each person's first name in today's 8-portrait 1940s Archive.",
  community: 'Guess first names for real portraits submitted by players.',
  free: "Guess each person's first name in an 8-portrait round."
};

let mode = 'daily';
let currentDate = utcToday();
let currentResetsAt = null;
let modesMeta = null;
let people = [];                                           // everybody cleared in the active mode
let round = [];                                            // portraits dealt in this round (up to ROUND_SIZE)
let seen = new Set();                                      // portrait ids already dealt across rounds in this session
let turn = 0;                                              // whose face is up
let history = [];                                          // { person, skipped, result? } for each completed turn
let phase = 'loading';                                     // loading | guessing | sending | revealing | ended | empty | failed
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

function syncModeBar() {
  for (const btn of modeButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
  }
}

function syncControls() {
  if (phase === 'revealing') {
    nextWords.textContent = turn + 1 >= round.length ? 'See results' : 'Next';
    next.setAttribute('aria-disabled', 'false');
    skip.hidden = true;
    zoomBtn.hidden = false;
  } else if (phase === 'empty') {
    skip.hidden = true;
    zoomBtn.hidden = true;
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
    const err = "That didn't send — press Enter to retry.";
    setNote(err);
    news.textContent = err;
    syncControls();
    if (!touch.matches) field.focus({ preventScroll: true });
  }
}

/** Shows the community agreement, Top 3 guesses, and real name in place on the nametag (player-paced). */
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

  revealMatch.hidden = result.right !== true;
  revealName.textContent = guess;
  revealSub.textContent = `Real name: ${name}`;

  const topList = Array.isArray(result.topGuesses) ? result.topGuesses.slice(0, 3) : [];
  if (topList.length > 0 && result.topGuessesSource !== 'unavailable') {
    const label = result.topGuessesSource === 'votes' ? 'Top crowd guesses' : 'Top AI priors';
    const formatted = topList.map((item, idx) => `${idx + 1}. ${item.name} (${item.percent}%)`).join(' · ');
    revealTop.textContent = `${label}: ${formatted}`;
    revealTop.hidden = false;
  } else {
    revealTop.textContent = '';
    revealTop.hidden = true;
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

function showEmptyMode(title, copy) {
  clearTimers();
  closeZoom();
  phase = 'empty';
  round = [];
  history = [];
  screenEl.classList.add('is-empty');
  photo.hidden = true;
  tag.hidden = true;
  play.querySelector('.row').hidden = true;
  last.hidden = true;
  communityEmpty.querySelector('#community-empty-title').textContent = title;
  communityEmpty.querySelector('.empty-copy').textContent = copy;
  communityEmpty.hidden = false;
  syncProgress();
  syncControls();
  show('play');
}

function clearEmptyMode() {
  screenEl.classList.remove('is-empty');
  communityEmpty.hidden = true;
  photo.hidden = false;
  tag.hidden = false;
  play.querySelector('.row').hidden = false;
}

async function load(nextMode = mode, { skipReturningCheck = false } = {}) {
  clearTimers();
  closeZoom();
  mode = nextMode;
  syncModeBar();
  clearEmptyMode();
  phase = 'loading';
  syncControls();
  show('play');

  const sent = await ask(`/api/people?mode=${encodeURIComponent(mode)}`).catch(() => null);
  if (!sent || !Array.isArray(sent.people)) {
    fail("The portraits didn't load.");
    return;
  }

  currentDate = sent.date ?? utcToday();
  currentResetsAt = sent.resetsAt ?? null;
  modesMeta = sent.modes ?? null;
  playBlurb.textContent = MODE_BLURBS[mode] ?? MODE_BLURBS.free;

  if (!sent.people.length) {
    if (mode === 'community') {
      showEmptyMode(
        'No community portraits live yet',
        "Upload a portrait for free friend sharing and Community Faces rotation, or jump into today's 8-face Daily Classic."
      );
      return;
    }
    if ((sent.modes?.free?.count ?? 0) === 0) {
      fail('No portraits yet.', false);
      return;
    }
    showEmptyMode(
      'No 1940s Archive portraits available',
      "Switch to today's Daily Classic or Free Play to keep guessing."
    );
    return;
  }

  const existingPlayer = readExistingPlayer();
  if (!skipReturningCheck && (mode === 'daily' || mode === 'vintage') && existingPlayer) {
    const stats = await ask(
      `/api/daily/stats?date=${encodeURIComponent(currentDate)}&mode=${encodeURIComponent(mode)}&player=${existingPlayer}`
    ).catch(() => null);
    if (stats && stats.run !== null && stats.run !== undefined) {
      people = sent.people;
      seen = new Set();
      round = [];
      history = [];
      showReturningDailyEnd(stats);
      return;
    }
  }

  people = sent.people;
  seen = new Set();
  begin(dealNextDeck(people, mode === 'free' || mode === 'community'));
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
  clearEmptyMode();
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
  revealTop.textContent = '';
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
  closeZoom();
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

function applyEndHeadingAndCta() {
  if (mode === 'daily') $('over').textContent = 'Daily Challenge complete';
  else if (mode === 'vintage') $('over').textContent = '1940s Archive complete';
  else $('over').textContent = 'Round complete';

  againWords.textContent = (mode === 'daily' || mode === 'vintage') ? 'Play Free Play' : 'Play again';
}

function updateShareControls(stats) {
  const isDaily = mode === 'daily' || mode === 'vintage';
  shareBtn.hidden = !isDaily;
  shareX.hidden = !isDaily;
  shareToast.hidden = true;
  if (!isDaily) {
    lastShareText = '';
    return;
  }
  lastShareText = buildShareText({
    mode,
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
  if (mode !== 'daily' && mode !== 'vintage') return;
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
  const isDaily = mode === 'daily' || mode === 'vintage';
  updateShareControls(stats);

  if (isDaily) {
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

  renderModeChecklist({
    checklistCount,
    checklistGrid,
    date: currentDate,
    activeMode: mode,
    modesMeta,
    onSwitchMode: targetMode => load(targetMode)
  });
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
    $('count').textContent = `${run.avgVoteShare}% avg human vote share`;
    $('subcount').textContent = `${run.guessedCount} of ${total} guessed · ${run.rightCount} name ${run.rightCount === 1 ? 'match' : 'matches'}`;
  } else if (run.guessedCount === 0) {
    $('count').textContent = `You skipped all ${total} portraits.`;
    $('subcount').textContent = 'Try Free Play or 1940s Archive while waiting for tomorrow.';
  } else {
    $('count').textContent = `You guessed ${run.guessedCount} of ${total} portraits.`;
    $('subcount').textContent = `${run.rightCount} name ${run.rightCount === 1 ? 'match' : 'matches'} today · Play Free Play for more faces.`;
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
  const aiEstimated = guessed.filter(item => resolveResultSource(item.result) === 'ai_estimate');
  const unavailable = guessed.filter(item => resolveResultSource(item.result) === 'unavailable');
  const skippedCount = total - guessed.length;
  const rightCount = guessed.filter(item => item.result?.right === true).length;

  applyEndHeadingAndCta();

  if (!guessed.length) {
    $('count').textContent = `You skipped all ${total} portraits.`;
    $('subcount').textContent = mode === 'daily' || mode === 'vintage'
      ? 'Play Free Play whenever you are ready to take a guess.'
      : 'Press Play again whenever you are ready to take a guess.';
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

  // Only write wmn_streak and wmn_daily_progress on round completion.
  recordDailyCompletion({
    date: currentDate,
    mode,
    summary: { guessedCount: guessed.length, skippedCount, rightCount }
  });

  let stats = null;
  if (mode === 'daily' || mode === 'vintage') {
    stats = await ask('/api/daily/complete', {
      date: currentDate,
      mode,
      player: player()
    }).catch(() => null);
  }

  renderEndSuites(stats);
  show('end');
  scrollTo(0, 0);
  againBtn.focus({ preventScroll: true });
}

function handleAgain() {
  if (mode === 'daily' || mode === 'vintage') {
    load('free');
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

for (const btn of modeButtons) {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.mode;
    if (nextMode && nextMode !== mode) load(nextMode);
  });
}

$('empty-daily').addEventListener('click', () => load('daily'));
$('empty-free').addEventListener('click', () => load('free'));
againBtn.addEventListener('click', handleAgain);
shareBtn.addEventListener('click', copyShareResult);
$('retry').addEventListener('click', () => load(mode));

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
load('daily');
