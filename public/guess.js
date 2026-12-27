// Dedicated friend-share guessing page (/guess/:id).
import { countOf, hasEstimate, listOf, listTitle, percentOf, spokenCount } from '/estimate.js';
import { isName } from '/names.js';
import { typeInto } from '/typing.js';

const $ = id => document.getElementById(id);
const loadingEl = $('guess-loading'), missingEl = $('guess-missing'), ownerEl = $('owner-notice');
const stageEl = $('guess-stage'), imgEl = $('guess-img'), badgeEl = $('portrait-badge');
const tag = $('tag'), field = $('guess'), guessWrap = $('guess-wrap');
const note = $('note'), helloBand = $('hello-band'), verdictBand = $('verdict-band');
const verdictPill = $('verdict-pill'), verdictExtra = $('verdict-extra');
const reveal = $('reveal'), revealMatch = $('reveal-match'), revealName = $('reveal-name'), revealSub = $('reveal-sub'), revealTop = $('reveal-top');
const revealTopTitle = $('reveal-top-title'), revealTopList = $('reveal-top-list');
const guessRow = $('guess-row'), next = $('next'), nextWords = $('next-words'), ctas = $('guess-ctas'), news = $('news');
const reportBox = $('report-box'), reportToggle = $('report-toggle'), reportPanel = $('report-panel');
const reportReason = $('report-reason'), reportError = $('report-error');
const reportSubmit = $('report-submit'), reportCancel = $('report-cancel'), reportDone = $('report-done');

const HEX_32 = /^[0-9a-f]{32}$/;
const touch = matchMedia('(pointer: coarse)');
let personId = '';
let personStatus = 'active';
let phase = 'loading', shownAt = 0;
let me = null;

function extractPersonId() {
  const pathMatch = location.pathname.match(/^\/guess\/([a-zA-Z0-9_-]{1,40})\/?$/);
  if (pathMatch) return pathMatch[1];
  return new URLSearchParams(location.search).get('id') ?? '';
}

function showPanel(target) {
  loadingEl.hidden = target !== 'loading';
  missingEl.hidden = target !== 'missing';
  ownerEl.hidden = target !== 'owner';
  stageEl.hidden = target !== 'stage';
}

function player() {
  if (!me) try { me = localStorage.getItem('player'); } catch { /* ignore */ }
  if (!HEX_32.test(me ?? '')) {
    me = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('player', me); } catch { /* ignore */ }
  }
  return me;
}

function setNote(message = '') {
  note.textContent = message;
  note.hidden = !message;
  helloBand.hidden = Boolean(message) || phase === 'revealing';
}

function syncControls() {
  const canSend = phase === 'guessing' && isName(field.value);
  next.setAttribute('aria-disabled', String(!canSend));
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
  return hasEstimate(result) ? 'estimate' : 'unavailable';
}

function make(tagName, className = '', ...content) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

const voteWord = count => (count === 1 ? 'vote' : 'votes');

function renderTopGuesses(result, hasProgress) {
  const topList = listOf(result);
  if (topList.length) {
    const titleText = listTitle(result);
    revealTopTitle.textContent = titleText;
    const items = topList.map((item, idx) => {
      const rank = make('span', 'top-rank', `${idx + 1}.`);
      const topName = make('span', 'top-name', item.name);
      const pctVal = Math.max(0, Math.min(100, Number(item.percent) || 0));
      const meta = make('span', 'top-meta', countOf(item));
      const rowHead = make('span', 'top-row-head', rank, ' ', topName, ' ', meta);
      const fill = make('span', 'top-bar-fill');
      fill.style.setProperty('--bar-w', `${pctVal}%`);
      const bar = make('span', 'top-bar-track', fill);
      bar.setAttribute('aria-hidden', 'true');
      const li = make('li', `top-item${idx === 0 ? ' is-leader' : ''}`, rowHead, bar);
      li.setAttribute('aria-label', `${idx + 1}. ${item.name}, ${spokenCount(item)}`);
      return li;
    });
    revealTopList.replaceChildren(...items);
    revealTopList.hidden = false;
    revealTop.hidden = false;

    const spokenTop = topList.map((item, idx) => `${idx + 1}. ${item.name} ${countOf(item)}`).join(', ');
    return `${titleText}: ${spokenTop}.`;
  }
  if (resolveResultSource(result) === 'votes') {
    revealTopList.replaceChildren();                       // only words that are not listed were guessed: the score stands alone
    revealTop.hidden = true;
    return '';
  }

  let statusText = 'Community guesses are still being collected.';
  if (hasProgress && result.minVotes === 1) {
    statusText = 'Crowd shares start with the next vote.';
  } else if (hasProgress && result.voters === 0) {
    statusText = `No community votes yet. Scores appear once ${result.minVotes} votes are collected.`;
  } else if (hasProgress) {
    statusText = `Community guesses are still being collected (${result.voters}/${result.minVotes} community votes).`;
  }
  revealTopTitle.textContent = statusText;
  revealTopList.replaceChildren();
  revealTopList.hidden = true;
  revealTop.hidden = false;
  return statusText;
}

async function checkOwnership(id) {
  let storedOwner = null;
  try { storedOwner = localStorage.getItem('profile_owner'); } catch { /* ignore */ }
  if (!HEX_32.test(storedOwner ?? '')) return null;
  try {
    const res = await fetch(`/api/profile?owner=${storedOwner}`);
    if (!res.ok) return null;
    const data = await res.json();
    const owned = (data.profiles ?? []).some(p => p.id === id);
    return owned ? storedOwner : null;
  } catch {
    return null;
  }
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fallback below */ }
  }
  try {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.className = 'unseen';
    helper.setAttribute('readonly', '');
    document.body.append(helper);
    helper.select();
    const ok = document.execCommand('copy');
    helper.remove();
    return ok;
  } catch {
    return false;
  }
}

function showReveal(result) {
  phase = 'revealing';
  shownAt = performance.now();
  tag.dataset.mode = 'reveal';
  helloBand.hidden = true;
  note.hidden = true;
  verdictBand.hidden = false;

  const source = resolveResultSource(result);
  verdictBand.dataset.source = source;
  const guess = result?.guess ?? '';
  const name = result?.name ?? '';
  const hasProgress = Number.isFinite(result?.voters) && result.voters >= 0 && Number.isFinite(result?.minVotes) && result.minVotes > 0;

  if (source === 'votes') {
    verdictPill.textContent = `${result.score}% guessed ${guess}`;
    verdictExtra.textContent = `${result.same}/${result.voters} ${voteWord(result.voters)}`;
  } else if (source === 'estimate') {
    verdictPill.textContent = `Your score: ${percentOf(result)}`;
    verdictExtra.textContent = '';
  } else {
    verdictPill.textContent = result?.right ? 'Name match' : 'Real name revealed';
    verdictExtra.textContent = hasProgress
      ? (result.minVotes === 1 ? 'First vote recorded' : `${result.voters}/${result.minVotes} community votes`)
      : '';
  }

  revealMatch.hidden = result?.right !== true;
  revealName.textContent = guess;
  revealSub.textContent = `Real name: ${name}`;
  const topLine = renderTopGuesses(result, hasProgress);

  guessWrap.hidden = true;
  reveal.hidden = false;
  guessRow.hidden = true;
  ctas.hidden = false;

  let baseNews;
  if (source === 'votes') {
    baseNews = `Your guess: ${guess}. ${result.score}% of ${result.voters} community ${voteWord(result.voters)} (${result.same} of ${result.voters}). Real name: ${name}.`;
  } else if (source === 'estimate') {
    baseNews = `Your guess: ${guess}. Your score: ${percentOf(result)}. Real name: ${name}.`;
  } else if (hasProgress && result.minVotes === 1) {
    baseNews = `Your guess: ${guess}. Real name: ${name}. First vote recorded.`;
  } else {
    baseNews = `Your guess: ${guess}. Real name: ${name}.${hasProgress ? ` ${result.voters} of ${result.minVotes} community votes collected.` : ''}`;
  }
  news.textContent = `${result?.right ? 'Name match! ' : ''}${baseNews}${topLine ? ` ${topLine}` : ''}`;
  $('play-daily-cta').focus({ preventScroll: true });
}

stageEl.addEventListener('submit', async event => {
  event.preventDefault();
  if (phase !== 'guessing') return;
  if (!isName(field.value)) {
    const hint = field.value.trim() ? 'Use letters for a first name.' : 'Type a first name to guess.';
    setNote(hint);
    news.textContent = hint;
    tag.classList.remove('nudge');
    void tag.offsetWidth;
    tag.classList.add('nudge');
    if (!touch.matches) field.focus({ preventScroll: true });
    return;
  }

  phase = 'sending';
  field.readOnly = true;
  setNote('');
  syncControls();
  nextWords.textContent = 'Checking…';

  try {
    const res = await fetch('/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: personId, player: player(), guess: field.value })
    });
    if (!res.ok) throw new Error(`${res.status}`);
    const result = await res.json();
    field.readOnly = false;
    showReveal(result);
  } catch {
    phase = 'guessing';
    field.readOnly = false;
    nextWords.textContent = 'Guess';
    const err = "That didn't send. Press Enter to retry.";
    setNote(err);
    news.textContent = err;
    syncControls();
    if (!touch.matches) field.focus({ preventScroll: true });
  }
});

field.addEventListener('input', () => {
  if (note.textContent) setNote('');
  tag.classList.remove('nudge');
  syncControls();
});

// Links take the place of Guess once the answer shows. A second press that was meant for Guess must not follow them.
$('guess-ctas').addEventListener('click', event => { if (performance.now() - shownAt < 500) event.preventDefault(); });
document.addEventListener('keydown', event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); });
next.addEventListener('mousedown', event => event.preventDefault());
typeInto(field, () => phase === 'guessing');

function closeReportPanel() {
  reportPanel.hidden = true;
  reportToggle.setAttribute('aria-expanded', 'false');
  reportError.textContent = '';
  reportError.hidden = true;
}

reportToggle.addEventListener('click', () => {
  const nextOpen = reportPanel.hidden;
  reportPanel.hidden = !nextOpen;
  reportToggle.setAttribute('aria-expanded', String(nextOpen));
  reportError.hidden = true;
  if (nextOpen) reportReason.focus();
});

reportCancel.addEventListener('click', () => {
  closeReportPanel();
  reportToggle.focus();
});

reportSubmit.addEventListener('click', async () => {
  reportError.hidden = true;
  const reason = reportReason.value;
  if (!reason) {
    reportError.textContent = 'Choose a reason first.';
    reportError.hidden = false;
    reportReason.focus();
    return;
  }

  reportSubmit.disabled = true;
  reportCancel.disabled = true;
  reportSubmit.textContent = 'Sending…';

  const res = await fetch('/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: personId, player: player(), reason })
  }).catch(() => null);

  if (!res?.ok) {
    const errPayload = await res?.json().catch(() => ({}));
    reportSubmit.disabled = false;
    reportCancel.disabled = false;
    reportSubmit.textContent = 'Submit report';
    reportError.textContent = errPayload?.error || 'Could not send report. Please try again.';
    reportError.hidden = false;
    return;
  }

  const msg = 'Report received. This photo has been flagged for review.';
  news.textContent = msg;
  closeReportPanel();
  if (personStatus === 'review') {
    phase = 'missing';
    $('missing-title').textContent = 'Portrait unavailable';
    $('missing-copy').textContent = msg;
    showPanel('missing');
  } else {
    reportToggle.hidden = true;
    reportDone.textContent = msg;
    reportDone.hidden = false;
  }
});

async function init() {
  personId = extractPersonId();
  if (!personId) {
    showPanel('missing');
    return;
  }

  const res = await fetch(`/api/person/${encodeURIComponent(personId)}`).catch(() => null);
  if (!res) {
    $('missing-title').textContent = 'Could not load portrait';
    $('missing-copy').textContent = 'Please check your connection and try again.';
    showPanel('missing');
    return;
  }
  if (res.status === 410) {
    $('missing-title').textContent = 'Portrait removed';
    $('missing-copy').textContent = 'This portrait was removed by its owner and is no longer available for guessing.';
    showPanel('missing');
    return;
  }
  if (!res.ok) {
    $('missing-title').textContent = 'Portrait not found';
    $('missing-copy').textContent = 'This portrait link may be invalid or no longer active.';
    showPanel('missing');
    return;
  }

  const data = await res.json();
  const person = data.person;
  personStatus = data.status ?? 'active';
  const ownerKey = await checkOwnership(personId);
  if (ownerKey) {
    const shareUrl = `${location.origin}/guess/${personId}`;
    $('owner-results-link').href = `/results/${personId}#key=${ownerKey}`;
    $('owner-copy-share').addEventListener('click', async () => {
      const ok = await copyText(shareUrl);
      $('owner-copy-share').textContent = ok ? '✓ Link copied' : shareUrl;
      setTimeout(() => { $('owner-copy-share').textContent = 'Copy link for friends'; }, 2500);
    });
    showPanel('owner');
    return;
  }

  imgEl.src = person.face;
  imgEl.alt = person.alt;
  imgEl.width = person.width;
  imgEl.height = person.height;
  badgeEl.hidden = !person.community;
  reportBox.hidden = !person.community;
  closeReportPanel();
  reportToggle.hidden = false;
  reportDone.hidden = true;
  reportReason.value = '';

  phase = 'guessing';
  syncControls();
  showPanel('stage');
  if (!touch.matches) field.focus({ preventScroll: true });
}

init();
