// A photo's private results (/results/:id): the photo with its owner's name on it, what players guessed, and the buttons to pass the link on or remove the photo.
import { PLANS, STAGES, showPhoto, whyGone } from '/photo.js';
import { fitText, guessRow, make } from '/board.js';
import { looseKey } from '/names.js';
import { copyText, followScreen } from '/screen.js';

const $ = id => document.getElementById(id);
const banner = $('results-banner');
const loadingEl = $('results-loading');
const tokenSection = $('token-section');
const tokenForm = $('token-form');
const keyInput = $('owner-key-input');
const tokenError = $('token-error');
const notFoundEl = $('results-not-found');
const panelEl = $('results-panel');
const refreshBtn = $('refresh-results');

const HEX_32 = /^[0-9a-f]{32}$/;
let personId = '';
let activeKey = '';
let nameOnTag = null;

function extractPersonId() {
  const pathMatch = location.pathname.match(/^\/results\/([a-zA-Z0-9_-]{1,40})\/?$/);
  if (pathMatch) return pathMatch[1];
  return new URLSearchParams(location.search).get('id') ?? '';
}

function showPanel(target) {
  loadingEl.hidden = target !== 'loading';
  tokenSection.hidden = target !== 'token';
  notFoundEl.hidden = target !== 'not-found';
  panelEl.hidden = target !== 'results';
  refreshBtn.hidden = target !== 'results';
}

function setBanner(msg = '') {
  banner.textContent = msg;
  banner.hidden = !msg;
}

function parseKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const hashMatch = trimmed.match(/key=([0-9a-f]{32})/i);
  if (hashMatch) return hashMatch[1].toLowerCase();
  return HEX_32.test(trimmed.toLowerCase()) ? trimmed.toLowerCase() : '';
}

function resolveInitialKey() {
  const fromHash = parseKey(location.hash);
  if (fromHash) {
    try { localStorage.setItem('profile_owner', fromHash); } catch { /* ignore */ }
    return fromHash;
  }
  try {
    const stored = localStorage.getItem('profile_owner') ?? '';
    return HEX_32.test(stored) ? stored : '';
  } catch {
    return '';
  }
}

/** A button along the bottom that copies a link, and says so for a moment. If copying isn't possible, the link is shown to copy by hand. */
function copyButton(className, words, done, link) {
  const button = make('button', className, words);
  button.type = 'button';
  button.addEventListener('click', async () => {
    if (!await copyText(link)) return setBanner(`Copy this link: ${link}`);
    setBanner('');
    button.textContent = done;
    setTimeout(() => { if (button.isConnected) button.textContent = words; }, 2500);
  });
  return button;
}

function renderResults(item) {
  const stage = STAGES[item.status] ?? STAGES.paused;
  const live = item.status === 'active';

  const photo = make('img');
  showPhoto(photo, item.face, activeKey);
  photo.alt = `Submitted portrait for ${item.name}`;
  photo.width = 800;
  photo.height = 1000;
  const hello = make('p', 'sticker-hello', make('b', '', 'HELLO'), ' my name is');
  hello.setAttribute('aria-hidden', 'true');
  nameOnTag = make('p', 'sticker-name', item.name);

  const guessPath = item.guessUrl || `/guess/${item.id}`;
  const resultsPath = `${item.resultsUrl || `/results/${item.id}`}#key=${activeKey}`;

  const removeBtn = make('button', 'danger-btn', 'Remove photo');
  removeBtn.type = 'button';
  removeBtn.addEventListener('click', async () => {
    if (removeBtn.dataset.confirm !== 'yes') {
      removeBtn.dataset.confirm = 'yes';
      removeBtn.textContent = 'Click again to confirm removal';
      setTimeout(() => {
        if (removeBtn.isConnected && !removeBtn.disabled) {
          delete removeBtn.dataset.confirm;
          removeBtn.textContent = 'Remove photo';
        }
      }, 3500);
      return;
    }
    removeBtn.disabled = true;
    removeBtn.textContent = 'Removing…';
    try {
      const res = await fetch('/api/profile/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, ownerToken: activeKey })
      });
      if (!res.ok) throw new Error('Failed');
      setBanner('');
      $('not-found-title').textContent = 'Portrait removed';
      $('not-found-copy').textContent = "Your photo, the name you gave and every guess about it are deleted. The link you sent to friends doesn't work any more.";
      showPanel('not-found');
    } catch {
      removeBtn.disabled = false;
      delete removeBtn.dataset.confirm;
      removeBtn.textContent = 'Remove photo';
      setBanner("Your photo wasn't removed. Check your connection and try again.");
    }
  });

  const list = make('ol', 'reveal-top-list', ...item.breakdown.map((entry, index) => guessRow(entry, index + 1, { theirs: entry.isRight })));
  list.setAttribute('aria-label', `What players guessed for ${item.name}`);

  // Until enough players have guessed, the results also show which names players are likely to guess, and say that it is an estimate.
  const estimate = live && item.voters < item.minVotes && item.estimate?.topGuesses?.length ? item.estimate : null;
  const own = new Set([item.name, ...item.alsoRight].map(looseKey));
  const likely = make('ol', 'reveal-top-list', ...(estimate?.topGuesses ?? []).map((entry, index) => guessRow(entry, index + 1, { theirs: own.has(looseKey(entry.name)) })));
  likely.setAttribute('aria-label', `Estimated guesses for ${item.name}`);
  const friendsPage = make('a', '', 'Open the page your friends see');
  friendsPage.href = guessPath;

  panelEl.replaceChildren(
    make('div', 'stage', photo, make('div', 'sticker', hello, nameOnTag)),
    make('div', 'side',
      make('div', 'side-scroll',
        make('div', 'res',
          make('p', 'res-state', make('span', `status-chip ${stage.tone}`, stage.label), ' ', make('span', 'status-chip skip', PLANS[item.plan] ?? PLANS.free)),
          make('h1', 'res-headline', item.headline),
          item.voters ? make('div', 'res-numbers',
            make('p', 'res-stat', make('b', '', String(item.voters)), ` ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'}`),
            make('p', 'res-stat', make('b', '', `${item.rightPercent}%`), ` guessed ${item.name} (${item.rightCount} of ${item.voters})`)) : '',
          item.alsoRight.length ? make('p', 'res-note', `Also accepted: ${item.alsoRight.join(', ')}`) : '',
          !item.breakdown.length && live ? make('p', 'res-note', 'No guesses yet. Send your link to friends, or wait for players to guess.') : '',
          item.breakdown.length ? make('h2', 'res-list-title', 'What players guessed') : '',
          item.breakdown.length ? list : '',
          estimate ? make('h2', 'res-list-title', `Most likely guesses, estimated until ${item.minVotes} players have guessed`) : '',
          estimate ? likely : '',
          estimate ? make('p', 'res-note', `An estimated ${estimate.percent < 1 ? '<1%' : `${estimate.percent}%`} would guess ${item.name}.`) : '',
          live ? make('p', 'res-more', friendsPage) : '')),
      make('div', 'dock',
        removeBtn,
        ...(live
          ? [copyButton('', 'Copy private link', '✓ Private link copied', `${location.origin}${resultsPath}`),
            copyButton('go', 'Copy link for friends', '✓ Link copied', `${location.origin}${guessPath}`)]
          : [copyButton('go', 'Copy private link', '✓ Private link copied', `${location.origin}${resultsPath}`)])))
  );
  showPanel('results');
  fitText(nameOnTag, 15);
}

async function loadResults(key) {
  showPanel('loading');
  setBanner('');
  try {
    const res = await fetch(`/api/profile?owner=${encodeURIComponent(key)}`);
    if (!res.ok) throw new Error('Request failed');
    const data = await res.json();
    const match = (data.profiles ?? []).find(p => p.id === personId);
    if (!match) {
      const notice = (data.notices ?? []).find(n => n.id === personId);
      $('not-found-title').textContent = notice ? 'This photo is gone' : 'Portrait not found';
      $('not-found-copy').textContent = notice ? whyGone(notice) : 'This photo may have been removed already, or this private link belongs to a different photo.';
      showPanel('not-found');
      return;
    }
    activeKey = key;
    renderResults(match);
  } catch {
    $('not-found-title').textContent = "The results didn't load";
    $('not-found-copy').textContent = 'Check your connection and try again.';
    showPanel('not-found');
  }
}

tokenForm.addEventListener('submit', event => {
  event.preventDefault();
  tokenError.hidden = true;
  const parsed = parseKey(keyInput.value);
  if (!parsed) {
    tokenError.textContent = "That isn't a complete private link. Paste the whole link you copied.";
    tokenError.hidden = false;
    keyInput.focus();
    return;
  }
  try { localStorage.setItem('profile_owner', parsed); } catch { /* ignore */ }
  activeKey = parsed;
  loadResults(parsed);
});

$('try-different-key').addEventListener('click', () => {
  tokenError.hidden = true;
  setBanner('');
  showPanel('token');
  keyInput.focus();
});

refreshBtn.addEventListener('click', () => {
  if (activeKey) loadResults(activeKey);
});

// The page stays inside the visible part of the window, and the name stays on one line.
followScreen(() => {
  if (nameOnTag?.isConnected) fitText(nameOnTag, 15);
});

function init() {
  personId = extractPersonId();
  if (!personId) {
    $('not-found-title').textContent = 'No portrait specified';
    $('not-found-copy').textContent = 'Open the results of one of your photos from the Upload your photo page.';
    showPanel('not-found');
    return;
  }
  activeKey = resolveInitialKey();
  if (!activeKey) {
    showPanel('token');
    return;
  }
  loadResults(activeKey);
}

init();
