// Interactive 4:5 portrait cropper, Free Community Share / Stripe Checkout launcher, and live Name-Evaluation Dashboard.
import { CONSENT } from './consent.js';
import { isName } from './names.js';
import { STAGES, showPhoto, whyGone } from './photo.js';

const $ = id => document.getElementById(id);
const canvas = $('crop-canvas'), ctx = canvas.getContext('2d');
const frame = $('crop-frame'), photoInput = $('photo-input'), zoomWrap = $('zoom-wrap'), zoomSlider = $('zoom-slider');
const realNameInput = $('real-name'), aliasesInput = $('also-right'), consentBox = $('consent-box');
const formError = $('form-error'), submitBtn = $('submit-btn'), submitLabel = $('submit-label');
const evalSection = $('my-evaluations'), evalList = $('eval-list'), banner = $('payment-banner'), copyKeyBtn = $('copy-key');
const planFieldset = $('plan-fieldset'), monthlyPlan = $('monthly-plan'), passPanel = $('pass-panel');
const builderTitle = $('builder-title'), builderLede = $('builder-lede');
const NEW_TITLE = builderTitle.textContent, NEW_LEDE = builderLede.textContent;
const freeSuccess = $('free-success'), freeGuessUrl = $('free-guess-url'), freeResultsUrl = $('free-results-url');
const evalForm = $('eval-form'), guidelines = $('photo-guidelines'), notices = $('notices'), replacementNote = $('replacement-note');
const copyFreeGuess = $('copy-free-guess'), openFreeGuess = $('open-free-guess');
const copyFreeResults = $('copy-free-results'), openFreeResults = $('open-free-results');
const restoreToggle = $('restore-key-toggle'), restorePanel = $('restore-key-panel');
const restoreInput = $('restore-key-input'), restoreError = $('restore-key-error');

let sourceImage = null;
let panX = 0, panY = 0, zoom = 1;
let dragging = false, lastPt = null;
let hasPass = false, passPhotoLive = false, canManagePass = false, replacementDue = false;
let busy = false;
let lastGuessUrl = '', lastResultsUrl = '';

$('consent-text').textContent = CONSENT.photo;

function ownerToken() {
  const hashMatch = location.hash.match(/key=([0-9a-f]{32})/i);
  if (hashMatch) {
    const adopted = hashMatch[1].toLowerCase();
    try { localStorage.setItem('profile_owner', adopted); } catch { /* ignore */ }
    return adopted;
  }
  let token = null;
  try { token = localStorage.getItem('profile_owner'); } catch { /* ignore */ }
  if (!/^[0-9a-f]{32}$/.test(token)) {
    token = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('profile_owner', token); } catch { /* ignore */ }
  }
  return token;
}

function make(tag, className = '', ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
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

function showError(msg = '') {
  formError.textContent = msg;
  formError.hidden = !msg;
}

function setBanner(msg = '', tone = 'info') {
  banner.textContent = msg;
  banner.dataset.tone = tone;
  banner.hidden = !msg;
}

/** 'f' or 'm' once the sender has said woman or man. It decides whose names the photo's estimate uses. */
const selectedGender = () => document.querySelector('input[name="gender"]:checked')?.value ?? '';

function selectedPlan() {
  return document.querySelector('input[name="plan"]:checked')?.value ?? 'free';
}

function syncSubmitLabel() {
  if (busy) return;
  if (hasPass) submitLabel.textContent = passPhotoLive ? 'Send a swap for approval (Included) →' : 'Send photo for approval (Included) →';
  else if (selectedPlan() === 'free') submitLabel.textContent = 'Send free photo for approval →';
  else if (selectedPlan() === 'single' && replacementDue) submitLabel.textContent = 'Send photo for approval (Already paid) →';
  else submitLabel.textContent = 'Continue to Stripe Checkout →';
}

/* 4:5 Portrait Canvas Cropper (800x1000) */

function clampPan() {
  if (!sourceImage) return;
  const scale = Math.max(canvas.width / sourceImage.naturalWidth, canvas.height / sourceImage.naturalHeight) * zoom;
  const maxX = Math.max(0, (sourceImage.naturalWidth * scale - canvas.width) / 2);
  const maxY = Math.max(0, (sourceImage.naturalHeight * scale - canvas.height) / 2);
  panX = Math.max(-maxX, Math.min(maxX, panX));
  panY = Math.max(-maxY, Math.min(maxY, panY));
  return scale;
}

function drawCrop() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!sourceImage) return;
  const scale = clampPan();
  const drawW = sourceImage.naturalWidth * scale;
  const drawH = sourceImage.naturalHeight * scale;
  const x = (canvas.width - drawW) / 2 + panX;
  const y = (canvas.height - drawH) / 2 + panY;
  ctx.fillStyle = '#18181b';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(sourceImage, x, y, drawW, drawH);
}

function resetCropper() {
  sourceImage = null;
  zoom = 1;
  panX = 0;
  panY = 0;
  zoomSlider.value = '1';
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $('crop-empty').hidden = false;
  zoomWrap.hidden = true;
  $('file-btn-label').textContent = 'Choose photo…';
}

photoInput.addEventListener('change', () => {
  const file = photoInput.files?.[0];
  photoInput.value = '';
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    sourceImage = img;
    zoom = 1;
    panX = 0;
    const baseScale = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
    const extraH = Math.max(0, img.naturalHeight * baseScale - canvas.height);
    panY = extraH * 0.25;
    zoomSlider.value = '1';
    $('crop-empty').hidden = true;
    zoomWrap.hidden = false;
    $('file-btn-label').textContent = 'Change photo…';
    showError('');
    drawCrop();
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showError('Could not read that image. Please choose a JPEG, PNG, or WebP photo.');
  };
  img.src = url;
});

zoomSlider.addEventListener('input', () => {
  zoom = Number(zoomSlider.value);
  drawCrop();
});

frame.addEventListener('pointerdown', event => {
  if (!sourceImage) { photoInput.click(); return; }
  dragging = true;
  lastPt = { x: event.clientX, y: event.clientY };
  try { frame.setPointerCapture(event.pointerId); } catch { /* ignore */ }
});

frame.addEventListener('pointermove', event => {
  if (!dragging || !sourceImage || !lastPt) return;
  const rect = frame.getBoundingClientRect();
  const factor = canvas.width / Math.max(1, rect.width);
  panX += (event.clientX - lastPt.x) * factor;
  panY += (event.clientY - lastPt.y) * factor;
  lastPt = { x: event.clientX, y: event.clientY };
  drawCrop();
});

for (const evt of ['pointerup', 'pointercancel']) {
  frame.addEventListener(evt, () => { dragging = false; lastPt = null; });
}

for (const radio of document.querySelectorAll('input[name="plan"]')) {
  radio.addEventListener('change', syncSubmitLabel);
}

/* Dashboard rendering */

function renderProfileCard(item) {
  const token = ownerToken();
  const stage = STAGES[item.status] ?? STAGES.paused;
  const planText = item.plan === 'monthly'
    ? 'Unlimited Pass'
    : (item.plan === 'single' ? 'Single Priority' : 'Free Community');
  const planBadge = make('span', 'status-chip skip', planText);

  const statsLine = make('p', 'eval-stats',
    `${item.voters} ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'} · `,
    `${item.rightCount} guessed ${item.name} (${item.rightPercent}%)`
  );

  // Until enough players have guessed, the names they are likely to guess, and that it is an estimate
  const likely = item.status === 'active' && item.voters < item.minVotes && item.estimate?.topGuesses?.length
    ? make('p', 'muted-copy eval-estimate', `Estimated until ${item.minVotes} players have guessed: ${item.estimate.topGuesses.slice(0, 3).map(({ name, percent }) => `${name} ${percent}%`).join(', ')}`)
    : '';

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

  const guessPath = item.guessUrl || `/guess/${item.id}`;
  const resultsPath = `${item.resultsUrl || `/results/${item.id}`}#key=${token}`;

  const actions = [];
  if (item.status === 'active' || item.status === 'review') {
    const copyGuessBtn = make('button', 'secondary small-btn', 'Copy link for friends');
    copyGuessBtn.type = 'button';
    copyGuessBtn.setAttribute('aria-label', `Copy the link to send to friends, where they guess ${item.name}'s name`);
    copyGuessBtn.addEventListener('click', async () => {
      const ok = await copyText(`${location.origin}${guessPath}`);
      copyGuessBtn.textContent = ok ? '✓ Link copied' : `${location.origin}${guessPath}`;
      setTimeout(() => {
        if (copyGuessBtn.isConnected) copyGuessBtn.textContent = 'Copy link for friends';
      }, 2500);
    });
    actions.push(copyGuessBtn);
  }

  const openResultsLink = make('a', 'action-link-btn', 'Open results page');
  openResultsLink.href = resultsPath;
  actions.push(openResultsLink);

  const removeBtn = make('button', 'secondary small-btn danger-btn', 'Remove photo');
  removeBtn.type = 'button';
  const removeError = make('p', 'form-error');
  removeError.setAttribute('role', 'alert');
  removeError.hidden = true;
  let undoConfirm;
  const resetRemove = () => {
    clearTimeout(undoConfirm);
    delete removeBtn.dataset.confirm;
    removeBtn.disabled = false;
    removeBtn.textContent = 'Remove photo';
  };
  removeBtn.addEventListener('click', async () => {
    removeError.hidden = true;
    if (removeBtn.dataset.confirm !== 'yes') {
      removeBtn.dataset.confirm = 'yes';
      removeBtn.textContent = 'Click again to delete photo and report';
      undoConfirm = setTimeout(resetRemove, 3500);
      return;
    }
    clearTimeout(undoConfirm);
    removeBtn.disabled = true;
    removeBtn.textContent = 'Deleting…';
    const res = await fetch('/api/profile/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, ownerToken: token })
    }).catch(() => null);
    if (!res?.ok && res?.status !== 404) {                 // 404 means it is already gone, for example removed in another tab
      resetRemove();
      removeError.textContent = "This photo wasn't deleted. Check your connection and try again.";
      removeError.hidden = false;
      return;
    }
    if (!await refreshDashboard()) card.remove();
    let note = '';
    if (hasPass) note = ` Your Unlimited Pass is still active${canManagePass ? ', and you can cancel it below' : ''}.`;
    else if (replacementDue && item.status === 'review' && item.plan === 'single') note = ' You can send another one without paying again.';
    setBanner(`Photo and report deleted.${note}`, 'success');
    scrollTo({ top: 0, behavior: 'smooth' });
  });
  actions.push(removeBtn);

  const thumb = make('img', 'eval-thumb');
  showPhoto(thumb, item.face, token);
  thumb.alt = `Submitted portrait for ${item.name}`;
  thumb.width = 800;
  thumb.height = 1000;

  const card = make('article', 'prose-card eval-card',
    make('div', 'eval-card-head',
      thumb,
      make('div', 'eval-card-meta',
        make('div', 'eval-chips', make('span', `status-chip ${stage.tone}`, stage.label), planBadge),
        make('h3', 'eval-headline', item.headline),
        item.status === 'active' || item.status === 'review' || item.voters ? statsLine : '',
        likely,
        item.alsoRight.length ? make('p', 'muted-copy', `Also accepted: ${item.alsoRight.join(', ')}`) : ''
      )
    ),
    make('div', 'eval-actions', ...actions),
    removeError,
    item.breakdown.length ? bars : ''
  );
  return card;
}

/** Tells the owner about a photo that is gone. One that comes with a replacement stays until that is used. */
function renderNotice(notice) {
  const text = make('p', '', whyGone(notice));
  if (notice.replacement) return make('div', 'banner notice', text);
  const dismiss = make('button', 'secondary small-btn', 'OK');
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', 'Dismiss this message');
  dismiss.addEventListener('click', async () => {
    dismiss.disabled = true;
    await fetch('/api/profile/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: notice.id, ownerToken: ownerToken() })
    }).catch(() => null);
    if (!await refreshDashboard()) dismiss.disabled = false;
  });
  return make('div', 'banner notice', text, dismiss);
}

async function refreshDashboard() {
  const res = await fetch(`/api/profile?owner=${ownerToken()}`).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json();
  const profiles = data.profiles ?? [], manageUrl = data.pass?.manageUrl ?? '';

  hasPass = data.pass?.active === true;
  passPhotoLive = profiles.some(p => p.plan === 'monthly' && p.status === 'active');
  canManagePass = Boolean(manageUrl);
  const waitingOnPass = hasPass && profiles.some(p => p.plan === 'monthly' && (p.status === 'review' || p.status === 'quarantined'));
  const wasDue = replacementDue;
  replacementDue = !hasPass && data.replacementDue === true;
  evalSection.hidden = profiles.length === 0;
  copyKeyBtn.hidden = profiles.length === 0 && !hasPass && !data.replacementDue && !data.notices?.length;
  evalList.replaceChildren(...profiles.map(renderProfileCard));
  notices.replaceChildren(...(data.notices ?? []).map(renderNotice));
  notices.hidden = !data.notices?.length;

  passPanel.hidden = !hasPass;
  for (const el of document.querySelectorAll('[data-manage-pass]')) {
    if (canManagePass && el.matches('a')) el.href = manageUrl;
    el.hidden = !canManagePass;
  }

  planFieldset.hidden = hasPass;
  monthlyPlan.hidden = !data.plans?.monthlyConfigured;     // not sold unless there is somewhere to cancel it
  if (monthlyPlan.hidden && selectedPlan() === 'monthly') document.querySelector('input[name="plan"][value="free"]').checked = true;
  replacementNote.hidden = !replacementDue;
  if (replacementDue && !wasDue) document.querySelector('input[name="plan"][value="single"]').checked = true;

  evalForm.hidden = guidelines.hidden = !data.open || waitingOnPass;
  if (!data.open) {
    builderTitle.textContent = NEW_TITLE;
    builderLede.textContent = "We're not taking new photos right now. Please check back soon.";
  } else if (!hasPass) {
    builderTitle.textContent = NEW_TITLE;
    builderLede.textContent = NEW_LEDE;
  } else if (waitingOnPass) {
    builderTitle.textContent = 'Your Unlimited Pass photo is waiting for approval';
    builderLede.textContent = 'You can send another one once this one is checked. To send a different one now, remove it above first.';
  } else if (passPhotoLive) {
    builderTitle.textContent = 'Swap your active Unlimited Pass photo';
    builderLede.textContent = 'Your Unlimited Pass is active! Send a new portrait anytime to start a new report. Your current one stays live until the new one is approved.';
  } else {
    builderTitle.textContent = 'Add a photo to your Unlimited Pass';
    builderLede.textContent = 'Your Unlimited Pass is active, but no photo is live. Upload a portrait to start a new report.';
  }
  syncSubmitLabel();
  return data;
}

function showSent(id) {
  const guessPath = `/guess/${id}`;
  const resultsPath = `/results/${id}#key=${ownerToken()}`;
  lastGuessUrl = `${location.origin}${guessPath}`;
  lastResultsUrl = `${location.origin}${resultsPath}`;
  freeGuessUrl.textContent = lastGuessUrl;
  openFreeGuess.href = guessPath;
  freeResultsUrl.textContent = lastResultsUrl;
  openFreeResults.href = resultsPath;
  freeSuccess.hidden = false;
}

/* Checkout / Free Submission / Swap Submission */

function exportCroppedJpeg() {
  for (const quality of [0.85, 0.72, 0.58]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= 460_000) return dataUrl;
  }
  return canvas.toDataURL('image/jpeg', 0.45);
}

evalForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  showError('');

  if (!sourceImage) {
    showError('Choose a portrait photo first.');
    return;
  }
  if (!isName(realNameInput.value)) {
    showError('Enter your real first name using letters.');
    realNameInput.focus();
    return;
  }
  if (!selectedGender()) {
    showError('Choose woman or man, so that your name estimate uses the right names.');
    document.querySelector('input[name="gender"]').focus();
    return;
  }
  if (!consentBox.checked) {
    showError('Please tick the box to agree before continuing.');
    consentBox.focus();
    return;
  }

  busy = true;
  submitBtn.disabled = true;
  const plan = selectedPlan(), usingPass = hasPass;
  submitLabel.textContent = usingPass || plan === 'free' || (plan === 'single' && replacementDue) ? 'Sending portrait…' : 'Preparing Stripe Checkout…';

  try {
    const imageBase64 = exportCroppedJpeg();
    const endpoint = usingPass ? '/api/profile/swap' : '/api/profile/draft';

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: ownerToken(),
        name: realNameInput.value,
        alsoRight: aliasesInput.value,
        gender: selectedGender(),
        plan,
        consent: consentBox.checked,
        consentVersion: CONSENT.version,
        imageBase64
      })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      showError(payload.error || 'Could not save your portrait. Please try again.');
      return;
    }

    if (payload.status === 'review') {
      setBanner('');
      showSent(payload.id);
      resetCropper();
      realNameInput.value = '';
      aliasesInput.value = '';
      consentBox.checked = false;
      for (const choice of document.querySelectorAll('input[name="gender"]')) choice.checked = false;
      await refreshDashboard();
      scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (payload.checkoutUrl) {
      location.assign(payload.checkoutUrl);
      return;
    }

    await refreshDashboard();
    setBanner('Draft saved! Stripe checkout link is being finalized.', 'info');
  } catch {
    showError('Network error. Please check your connection and try again.');
  } finally {
    busy = false;
    submitBtn.disabled = false;
    syncSubmitLabel();
  }
});

$('refresh-evals').addEventListener('click', () => refreshDashboard());

copyKeyBtn.addEventListener('click', async () => {
  const url = `${location.origin}/evaluate.html#key=${ownerToken()}`;
  const ok = await copyText(url);
  if (ok) {
    copyKeyBtn.textContent = '✓ Private link copied';
    setTimeout(() => { copyKeyBtn.textContent = 'Copy my private link'; }, 2500);
  } else {
    location.hash = `key=${ownerToken()}`;
  }
});

copyFreeGuess.addEventListener('click', async () => {
  if (!lastGuessUrl) return;
  const ok = await copyText(lastGuessUrl);
  copyFreeGuess.textContent = ok ? '✓ Link copied' : 'Copy link for friends';
  setTimeout(() => { copyFreeGuess.textContent = 'Copy link for friends'; }, 2500);
});

copyFreeResults.addEventListener('click', async () => {
  if (!lastResultsUrl) return;
  const ok = await copyText(lastResultsUrl);
  copyFreeResults.textContent = ok ? '✓ Copied!' : 'Copy results link';
  setTimeout(() => { copyFreeResults.textContent = 'Copy results link'; }, 2500);
});

function parseRestoreKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const hashMatch = trimmed.match(/key=([0-9a-f]{32})/i);
  if (hashMatch) return hashMatch[1].toLowerCase();
  return /^[0-9a-f]{32}$/i.test(trimmed) ? trimmed.toLowerCase() : '';
}

restoreToggle.addEventListener('click', () => {
  const nextOpen = restorePanel.hidden;
  restorePanel.hidden = !nextOpen;
  restoreToggle.setAttribute('aria-expanded', String(nextOpen));
  restoreError.hidden = true;
  if (nextOpen) restoreInput.focus();
});

restorePanel.addEventListener('submit', async event => {
  event.preventDefault();
  restoreError.hidden = true;
  const parsed = parseRestoreKey(restoreInput.value);
  if (!parsed) {
    restoreError.textContent = "That isn't a complete private link. Paste the whole link you copied.";
    restoreError.hidden = false;
    restoreInput.focus();
    return;
  }
  try { localStorage.setItem('profile_owner', parsed); } catch { /* ignore */ }
  history.replaceState(null, '', `${location.pathname}${location.search}#key=${parsed}`);
  const data = await refreshDashboard();
  restorePanel.hidden = true;
  restoreToggle.setAttribute('aria-expanded', 'false');
  restoreInput.value = '';
  const count = data?.profiles?.length ?? 0;
  setBanner(
    count > 0
      ? `Found ${count} ${count === 1 ? 'photo' : 'photos'} for that private link.`
      : 'That private link works, but there are no photos for it.',
    count > 0 ? 'success' : 'info'
  );
});

/* Post-checkout polling when returning from Stripe (?paid=1) */
async function init() {
  syncSubmitLabel();
  const params = new URLSearchParams(location.search);
  const data = await refreshDashboard();
  if (params.get('paid') === '1') {
    setBanner('Confirming your Stripe payment…', 'info');
    for (let attempt = 0; attempt < 8; attempt++) {
      const latest = attempt === 0 ? data : await refreshDashboard();
      const newest = latest?.profiles?.find(p => p.plan !== 'free');
      if (newest && newest.status !== 'pending') {
        setBanner(newest.status === 'review' ? 'Payment confirmed. Your friend link is ready now, and we check every photo before it joins the public game.' : 'Payment confirmed.', 'success');
        history.replaceState(null, '', '/evaluate.html');
        return;
      }
      await new Promise(r => setTimeout(r, 1200));
    }
    setBanner("We haven't heard from Stripe about your payment yet. This can take a minute, so press Refresh in a moment.", 'info');
  }
}

init();
