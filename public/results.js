// Dedicated private owner results page (/results/:id).
import { STAGES, showPhoto, whyGone } from '/photo.js';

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

function extractPersonId() {
  const pathMatch = location.pathname.match(/^\/results\/([a-zA-Z0-9_-]{1,40})\/?$/);
  if (pathMatch) return pathMatch[1];
  return new URLSearchParams(location.search).get('id') ?? '';
}

function make(tag, className = '', ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

function showPanel(target) {
  loadingEl.hidden = target !== 'loading';
  tokenSection.hidden = target !== 'token';
  notFoundEl.hidden = target !== 'not-found';
  panelEl.hidden = target !== 'results';
  refreshBtn.hidden = target !== 'results';
}

function setBanner(msg = '', tone = 'info') {
  banner.textContent = msg;
  banner.dataset.tone = tone;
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

function renderResults(item) {
  const stage = STAGES[item.status] ?? STAGES.paused;
  const planText = item.plan === 'monthly'
    ? 'Unlimited Pass'
    : (item.plan === 'single' ? 'Single Priority' : 'Free Community');
  const mlBadge = make(
    'span',
    `status-chip ${item.mlConsent ? 'estimate' : 'skip'} ml-status-chip`,
    item.mlConsent ? 'ML training: Opted in' : 'ML training: Off'
  );

  const thumb = make('img', 'eval-thumb');
  showPhoto(thumb, item.face, activeKey);
  thumb.alt = `Submitted portrait for ${item.name}`;
  thumb.width = 800;
  thumb.height = 1000;

  const statsLine = make('p', 'eval-stats',
    `${item.voters} ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'} · `,
    `${item.rightCount} guessed ${item.name} (${item.rightPercent}%)`
  );

  const guessPath = item.guessUrl || `/guess/${item.id}`;
  const resultsPath = `${item.resultsUrl || `/results/${item.id}`}#key=${activeKey}`;
  const shareUrl = `${location.origin}${guessPath}`;
  const privateUrl = `${location.origin}${resultsPath}`;

  const copyShareBtn = make('button', 'primary small-btn', `Copy friend-share /guess/${item.id} link`);
  copyShareBtn.type = 'button';
  copyShareBtn.addEventListener('click', async () => {
    const ok = await copyText(shareUrl);
    copyShareBtn.textContent = ok ? '✓ Copied friend-share link!' : shareUrl;
    setTimeout(() => {
      if (copyShareBtn.isConnected) copyShareBtn.textContent = `Copy friend-share /guess/${item.id} link`;
    }, 2500);
  });

  const copyPrivateBtn = make('button', 'secondary small-btn', 'Copy private results link');
  copyPrivateBtn.type = 'button';
  copyPrivateBtn.addEventListener('click', async () => {
    const ok = await copyText(privateUrl);
    copyPrivateBtn.textContent = ok ? '✓ Copied private results link!' : privateUrl;
    setTimeout(() => {
      if (copyPrivateBtn.isConnected) copyPrivateBtn.textContent = 'Copy private results link';
    }, 2500);
  });

  const openGuessLink = make('a', 'action-link-btn', 'Open /guess/ page');
  openGuessLink.href = guessPath;

  const mlToggleBtn = make(
    'button',
    'secondary small-btn ml-consent-btn',
    item.mlConsent ? 'Withdraw ML consent' : 'Allow ML training'
  );
  mlToggleBtn.type = 'button';
  mlToggleBtn.addEventListener('click', async () => {
    mlToggleBtn.disabled = true;
    try {
      const res = await fetch('/api/profile/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, ownerToken: activeKey, mlConsent: !item.mlConsent })
      });
      if (!res.ok) throw new Error('Failed');
      await loadResults(activeKey);
      setBanner(
        !item.mlConsent
          ? 'Opted in to offline ML score calibration for this portrait.'
          : 'ML score-calibration consent withdrawn for this portrait.',
        'info'
      );
    } catch {
      mlToggleBtn.disabled = false;
      setBanner('Could not update ML consent right now. Please try again.', 'info');
    }
  });

  const withdrawBtn = make('button', 'secondary small-btn danger-btn', 'Withdraw & remove photo');
  withdrawBtn.type = 'button';
  withdrawBtn.addEventListener('click', async () => {
    if (withdrawBtn.dataset.confirm !== 'yes') {
      withdrawBtn.dataset.confirm = 'yes';
      withdrawBtn.textContent = 'Click again to confirm removal';
      setTimeout(() => {
        if (withdrawBtn.isConnected) {
          delete withdrawBtn.dataset.confirm;
          withdrawBtn.textContent = 'Withdraw & remove photo';
        }
      }, 3500);
      return;
    }
    withdrawBtn.disabled = true;
    withdrawBtn.textContent = 'Removing…';
    try {
      const res = await fetch('/api/profile/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, ownerToken: activeKey })
      });
      if (!res.ok) throw new Error('Failed');
      setBanner('Portrait permanently removed. Public viewing and guessing are disabled.', 'success');
      $('not-found-title').textContent = 'Portrait removed';
      $('not-found-copy').textContent = 'Your portrait and its photo file have been permanently removed from What\'s My Name?.';
      showPanel('not-found');
    } catch {
      withdrawBtn.disabled = false;
      delete withdrawBtn.dataset.confirm;
      withdrawBtn.textContent = 'Withdraw & remove photo';
      setBanner('Could not remove portrait. Please refresh and try again.', 'info');
    }
  });

  const actionItems = item.status === 'active'
    ? [copyShareBtn, copyPrivateBtn, openGuessLink, mlToggleBtn]
    : [copyPrivateBtn, mlToggleBtn];

  const bars = make('ol', 'rank-list');
  bars.setAttribute('aria-label', `Guessed name breakdown for ${item.name}`);
  item.breakdown.forEach((row, index) => {
    const rankStr = String(index + 1).padStart(2, '0');
    const label = make('span', 'rank-label', make('span', 'rank-num', rankStr), row.name);
    if (row.isRight) label.append(' ', make('span', 'rank-match-mark', '✓ Real name'));
    const pctValue = Math.max(0, Math.min(100, Number(row.percent) || 0));
    const stat = make('span', 'rank-stat', `${pctValue}% (${row.count})`);
    const fill = make('span', 'rank-fill');
    fill.style.setProperty('--bar-w', `${pctValue}%`);
    const meter = make('span', 'rank-meter', fill);
    meter.setAttribute('aria-hidden', 'true');
    const rowClass = `rank-row${index === 0 ? ' is-top' : ''}${row.isRight ? ' is-right' : ''}`;
    bars.append(make('li', rowClass, make('div', 'rank-top', label, stat), meter));
  });

  const emptyNote = !item.breakdown.length && item.status === 'active'
    ? make('p', 'muted-copy', '0 guesses recorded yet. Share your /guess/ link with friends or wait for Community Faces players to vote!')
    : '';

  panelEl.replaceChildren(
    make('div', 'eval-card-head',
      thumb,
      make('div', 'eval-card-meta',
        make('div', 'eval-chips', make('span', `status-chip ${stage.tone}`, stage.label), make('span', 'status-chip skip', planText), mlBadge),
        make('h1', 'eval-headline', item.headline),
        item.status === 'active' || item.voters ? statsLine : '',
        item.alsoRight.length ? make('p', 'muted-copy', `Also accepted: ${item.alsoRight.join(', ')}`) : ''
      )
    ),
    make('div', 'eval-actions', ...actionItems),
    emptyNote,
    item.breakdown.length ? bars : '',
    make('div', 'withdraw-section', withdrawBtn)
  );
  showPanel('results');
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
      $('not-found-title').textContent = notice ? 'This photo is gone' : 'Portrait not found for this key';
      $('not-found-copy').textContent = notice ? whyGone(notice) : 'This portrait may have already been removed, or it belongs to a different owner key.';
      showPanel('not-found');
      return;
    }
    activeKey = key;
    renderResults(match);
  } catch {
    setBanner('Could not load results right now. Please try again.', 'info');
    showPanel('not-found');
  }
}

tokenForm.addEventListener('submit', event => {
  event.preventDefault();
  tokenError.hidden = true;
  const parsed = parseKey(keyInput.value);
  if (!parsed) {
    tokenError.textContent = 'Enter a valid 32-character hex owner key (or paste your full private link).';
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
  showPanel('token');
  keyInput.focus();
});

refreshBtn.addEventListener('click', () => {
  if (activeKey) loadResults(activeKey);
});

function init() {
  personId = extractPersonId();
  if (!personId) {
    $('not-found-title').textContent = 'No portrait specified';
    $('not-found-copy').textContent = 'Open a portrait results link from your Evaluation Dashboard.';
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
