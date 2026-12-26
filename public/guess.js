// Dedicated friend-share guessing page (/guess/:id).
import { isName } from '/names.js';

const $ = id => document.getElementById(id);
const loadingEl = $('guess-loading'), missingEl = $('guess-missing'), ownerEl = $('owner-notice');
const stageEl = $('guess-stage'), imgEl = $('guess-img'), badgeEl = $('portrait-badge');
const tag = $('tag'), field = $('guess'), guessWrap = $('guess-wrap');
const note = $('note'), helloBand = $('hello-band'), verdictBand = $('verdict-band');
const verdictPill = $('verdict-pill'), verdictExtra = $('verdict-extra');
const reveal = $('reveal'), revealMatch = $('reveal-match'), revealName = $('reveal-name'), revealSub = $('reveal-sub'), revealTop = $('reveal-top');
const revealTopTitle = $('reveal-top-title'), revealTopList = $('reveal-top-list');
const guessRow = $('guess-row'), next = $('next'), nextWords = $('next-words'), ctas = $('guess-ctas'), news = $('news');

const HEX_32 = /^[0-9a-f]{32}$/;
const touch = matchMedia('(pointer: coarse)');
let personId = '';
let phase = 'loading';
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
  if (
    result?.source === 'ai_estimate' &&
    typeof result.score === 'number' &&
    Number.isFinite(result.score)
  ) return 'ai_estimate';
  return 'unavailable';
}

function make(tagName, className = '', ...content) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.append(...content);
  return element;
}

function renderTopGuesses(result, hasProgress) {
  const topList = Array.isArray(result?.topGuesses) ? result.topGuesses.slice(0, 5) : [];
  const topSource = result?.topGuessesSource;
  if (topList.length > 0 && (topSource === 'ai_estimate' || topSource === 'votes')) {
    const titleText = topSource === 'votes'
      ? `Top 5 community guesses (${result.voters} votes)`
      : 'AI model top 5 probabilities';
    revealTopTitle.textContent = titleText;
    const items = topList.map((item, idx) => {
      const rank = make('span', 'top-rank', `${idx + 1}.`);
      const topName = make('span', 'top-name', item.name);
      if (topSource === 'votes') {
        const countVal = Number.isFinite(item.count) ? item.count : 0;
        const meta = make('span', 'top-meta', `(${countVal})`);
        const li = make('li', 'top-item', rank, ' ', topName, ' ', meta);
        const guessWord = countVal === 1 ? 'guess' : 'guesses';
        li.setAttribute('aria-label', `${idx + 1}. ${item.name}, ${countVal} ${guessWord}, ${item.percent}%`);
        return li;
      }
      const meta = make('span', 'top-meta', `${item.percent}%`);
      const li = make('li', 'top-item', rank, ' ', topName, ' ', meta);
      li.setAttribute('aria-label', `${idx + 1}. ${item.name}, ${item.percent}%`);
      return li;
    });
    revealTopList.replaceChildren(...items);
    revealTopList.hidden = false;
    revealTop.hidden = false;

    const spokenTop = topList.map((item, idx) => (
      topSource === 'votes' ? `${idx + 1}. ${item.name} (${item.count ?? 0})` : `${idx + 1}. ${item.name} ${item.percent}%`
    )).join(', ');
    return `${titleText}: ${spokenTop}.`;
  }

  revealTopTitle.textContent = hasProgress
    ? `Community guesses are still being collected (${result.voters}/${result.minVotes} community votes).`
    : 'Community guesses are still being collected.';
  revealTopList.replaceChildren();
  revealTopList.hidden = true;
  revealTop.hidden = false;
  return revealTopTitle.textContent;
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
    verdictExtra.textContent = `${result.same}/${result.voters} votes`;
  } else {
    verdictPill.textContent = result?.right ? 'Name match' : 'Real name revealed';
    verdictExtra.textContent = hasProgress ? `${result.voters}/${result.minVotes} community votes` : '';
  }

  revealMatch.hidden = result?.right !== true;
  revealName.textContent = guess;
  revealSub.textContent = `Real name: ${name}`;
  const topLine = renderTopGuesses(result, hasProgress);

  guessWrap.hidden = true;
  reveal.hidden = false;
  guessRow.hidden = true;
  ctas.hidden = false;

  const baseNews = source === 'votes'
    ? `Your guess: ${guess}. ${result.score}% of ${result.voters} community votes (${result.same} of ${result.voters}). Real name: ${name}.`
    : `Your guess: ${guess}. Real name: ${name}.${hasProgress ? ` ${result.voters} of ${result.minVotes} community votes collected.` : ''}`;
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
    const err = "That didn't send — press Enter to retry.";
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

next.addEventListener('mousedown', event => event.preventDefault());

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
  const ownerKey = await checkOwnership(personId);
  if (ownerKey) {
    const shareUrl = `${location.origin}/guess/${personId}`;
    $('owner-results-link').href = `/results/${personId}#key=${ownerKey}`;
    $('owner-copy-share').addEventListener('click', async () => {
      const ok = await copyText(shareUrl);
      $('owner-copy-share').textContent = ok ? '✓ Copied share link!' : shareUrl;
      setTimeout(() => { $('owner-copy-share').textContent = 'Copy /guess/ share link'; }, 2500);
    });
    showPanel('owner');
    return;
  }

  imgEl.src = person.face;
  imgEl.alt = person.alt;
  imgEl.width = person.width;
  imgEl.height = person.height;
  badgeEl.hidden = !person.community;

  phase = 'guessing';
  syncControls();
  showPanel('stage');
  if (!touch.matches) field.focus({ preventScroll: true });
}

init();
