// Interactive 4:5 portrait cropper, Free Community Share / Stripe Checkout launcher, and live Name-Evaluation Dashboard.
import { isName } from './names.js';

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
const copyFreeGuess = $('copy-free-guess'), openFreeGuess = $('open-free-guess');
const copyFreeResults = $('copy-free-results'), openFreeResults = $('open-free-results');

let sourceImage = null;
let panX = 0, panY = 0, zoom = 1;
let dragging = false, lastPt = null;
let hasPass = false, passPhotoLive = false, canManagePass = false;
let busy = false;
let lastFreeLinks = { guessUrl: '', resultsUrl: '' };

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

function selectedPlan() {
  return document.querySelector('input[name="plan"]:checked')?.value ?? 'free';
}

function syncSubmitLabel() {
  if (busy) return;
  submitLabel.textContent = hasPass
    ? (passPhotoLive ? 'Swap active photo now (Included) →' : 'Put this photo live (Included) →')
    : (selectedPlan() === 'free' ? 'Publish free & get share link →' : 'Continue to Stripe Checkout →');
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
  const statusLabel = item.status === 'active'
    ? '● Live in rotation'
    : (item.status === 'pending' ? 'Awaiting Stripe checkout' : 'Paused');
  const statusClass = item.status === 'active' ? 'right' : (item.status === 'pending' ? 'agree' : 'skip');
  const planText = item.plan === 'monthly'
    ? 'Unlimited Pass'
    : (item.plan === 'single' ? 'Single Priority' : 'Free Community');
  const planBadge = make('span', 'status-chip skip', planText);

  const statsLine = make('p', 'eval-stats',
    `${item.voters} ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'} · `,
    `${item.rightCount} guessed ${item.name} (${item.rightPercent}%)`
  );

  const bars = make('ol', 'eval-bars');
  for (const row of item.breakdown) {
    const label = make('span', 'bar-name', row.name);
    if (row.isRight) label.append(' ', make('span', 'status-chip right', 'Real name'));
    const pctValue = Math.max(0, Math.min(100, Number(row.percent) || 0));
    const progress = make('progress', `bar-progress${row.isRight ? ' is-right' : ''}`, `${pctValue}%`);
    progress.value = pctValue;
    progress.max = 100;
    progress.setAttribute('aria-label', `${row.name} ${pctValue}%`);
    const pct = make('span', 'bar-pct', `${pctValue}% (${row.count})`);
    bars.append(make('li', 'bar-row', make('div', 'bar-top', label, pct), progress));
  }

  const guessPath = item.guessUrl || `/guess/${item.id}`;
  const resultsPath = `${item.resultsUrl || `/results/${item.id}`}#key=${token}`;

  const actions = [];
  if (item.status === 'active') {
    const copyGuessBtn = make('button', 'secondary small-btn', 'Copy /guess/ link');
    copyGuessBtn.type = 'button';
    copyGuessBtn.setAttribute('aria-label', `Copy friend-share link ${guessPath}`);
    copyGuessBtn.addEventListener('click', async () => {
      const ok = await copyText(`${location.origin}${guessPath}`);
      copyGuessBtn.textContent = ok ? '✓ Copied /guess/ link' : guessPath;
      setTimeout(() => {
        if (copyGuessBtn.isConnected) copyGuessBtn.textContent = 'Copy /guess/ link';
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
    const passNote = hasPass ? ` Your Unlimited Pass is still active${canManagePass ? ', and you can cancel it below' : ''}.` : '';
    setBanner(`Photo and report deleted.${passNote}`, 'success');
    scrollTo({ top: 0, behavior: 'smooth' });
  });
  actions.push(removeBtn);

  const thumb = make('img', 'eval-thumb');
  thumb.src = item.face;
  thumb.alt = `Submitted portrait for ${item.name}`;
  thumb.width = 800;
  thumb.height = 1000;

  const card = make('article', 'prose-card eval-card',
    make('div', 'eval-card-head',
      thumb,
      make('div', 'eval-card-meta',
        make('div', 'eval-chips', make('span', `status-chip ${statusClass}`, statusLabel), planBadge),
        make('h3', 'eval-headline', item.headline),
        statsLine,
        item.alsoRight.length ? make('p', 'muted-copy', `Also accepted: ${item.alsoRight.join(', ')}`) : '',
        make('div', 'eval-actions', ...actions),
        removeError
      )
    ),
    item.breakdown.length ? bars : ''
  );
  return card;
}

async function refreshDashboard() {
  const res = await fetch(`/api/profile?owner=${ownerToken()}`).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json();
  const profiles = data.profiles ?? [], manageUrl = data.pass?.manageUrl ?? '';

  hasPass = data.pass?.active === true;
  passPhotoLive = profiles.some(p => p.plan === 'monthly' && p.status === 'active');
  canManagePass = Boolean(manageUrl);
  evalSection.hidden = profiles.length === 0;
  copyKeyBtn.hidden = profiles.length === 0 && !hasPass;
  evalList.replaceChildren(...profiles.map(renderProfileCard));

  passPanel.hidden = !hasPass;
  for (const el of document.querySelectorAll('[data-manage-pass]')) {
    if (canManagePass && el.matches('a')) el.href = manageUrl;
    el.hidden = !canManagePass;
  }

  planFieldset.hidden = hasPass;
  monthlyPlan.hidden = !data.plans?.monthlyConfigured;     // not sold unless there is somewhere to cancel it
  if (monthlyPlan.hidden && selectedPlan() === 'monthly') document.querySelector('input[name="plan"][value="free"]').checked = true;

  if (!hasPass) {
    builderTitle.textContent = NEW_TITLE;
    builderLede.textContent = NEW_LEDE;
  } else if (passPhotoLive) {
    builderTitle.textContent = 'Swap your active Unlimited Pass photo';
    builderLede.textContent = 'Your Unlimited Pass is active! Upload a new portrait anytime to start a fresh name-perception report.';
  } else {
    builderTitle.textContent = 'Add a photo to your Unlimited Pass';
    builderLede.textContent = 'Your Unlimited Pass is active, but no photo is live. Upload a portrait to start a new report.';
  }
  syncSubmitLabel();
  return data;
}

function showFreeSuccess(payload) {
  const token = ownerToken();
  const guessPath = payload.guessUrl || `/guess/${payload.id}`;
  const resultsPath = `${payload.resultsUrl || `/results/${payload.id}`}#key=${token}`;
  lastFreeLinks = {
    guessUrl: `${location.origin}${guessPath}`,
    resultsUrl: `${location.origin}${resultsPath}`
  };
  freeGuessUrl.textContent = lastFreeLinks.guessUrl;
  freeResultsUrl.textContent = lastFreeLinks.resultsUrl;
  openFreeGuess.href = guessPath;
  openFreeResults.href = resultsPath;
  freeSuccess.hidden = false;
}

/* Checkout / Free Publish / Swap Submission */

function exportCroppedJpeg() {
  for (const quality of [0.85, 0.72, 0.58]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= 460_000) return dataUrl;
  }
  return canvas.toDataURL('image/jpeg', 0.45);
}

$('eval-form').addEventListener('submit', async event => {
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
  if (!consentBox.checked) {
    showError('Please check the 18+ consent box before continuing.');
    return;
  }

  busy = true;
  submitBtn.disabled = true;
  const plan = selectedPlan(), usingPass = hasPass;
  submitLabel.textContent = usingPass
    ? (passPhotoLive ? 'Swapping portrait…' : 'Adding portrait…')
    : (plan === 'free' ? 'Publishing portrait…' : 'Preparing Stripe Checkout…');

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
        plan,
        consent: consentBox.checked,
        imageBase64
      })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      showError(payload.error || 'Could not save your portrait. Please try again.');
      return;
    }

    if (usingPass) {
      setBanner('Your new portrait is now live in priority rotation!', 'success');
      resetCropper();
      await refreshDashboard();
      scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (payload.status === 'active') {
      setBanner('Published! Your portrait is live in Community Faces & Free Play.', 'success');
      showFreeSuccess(payload);
      resetCropper();
      realNameInput.value = '';
      aliasesInput.value = '';
      consentBox.checked = false;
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
    showError('Network error — please check your connection and try again.');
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
    copyKeyBtn.textContent = '✓ Copied private link!';
    setTimeout(() => { copyKeyBtn.textContent = 'Copy private dashboard link'; }, 2500);
  } else {
    location.hash = `key=${ownerToken()}`;
  }
});

copyFreeGuess.addEventListener('click', async () => {
  if (!lastFreeLinks.guessUrl) return;
  const ok = await copyText(lastFreeLinks.guessUrl);
  copyFreeGuess.textContent = ok ? '✓ Copied!' : 'Copy /guess/ link';
  setTimeout(() => { copyFreeGuess.textContent = 'Copy /guess/ link'; }, 2500);
});

copyFreeResults.addEventListener('click', async () => {
  if (!lastFreeLinks.resultsUrl) return;
  const ok = await copyText(lastFreeLinks.resultsUrl);
  copyFreeResults.textContent = ok ? '✓ Copied!' : 'Copy results link';
  setTimeout(() => { copyFreeResults.textContent = 'Copy results link'; }, 2500);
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
      if (latest?.profiles?.some(p => p.status === 'active')) {
        setBanner('Payment confirmed — your portrait is now live in priority rotation!', 'success');
        history.replaceState(null, '', '/evaluate.html');
        return;
      }
      await new Promise(r => setTimeout(r, 1200));
    }
    setBanner('Payment received! Your portrait will activate as soon as Stripe finishes notifying the server (click Refresh in a moment).', 'info');
  }
}

init();
