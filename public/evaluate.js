// Sending a photo of yourself: choose it, frame it, say your name. Then the photos you sent, with what people guessed.
import { guessRow, make } from './board.js';
import { CONSENT } from './consent.js';
import { headlineOf, scoresOf } from './estimate.js';
import { isName } from './names.js';
import { PLANS, STAGES, canShare, showPhoto, whyGone } from './photo.js';
import { copyText, followScreen, touch } from './screen.js';

const $ = id => document.getElementById(id);
const canvas = $('crop-canvas'), ctx = canvas.getContext('2d');
const frame = $('crop-frame'), photoInput = $('photo-input'), zoomWrap = $('zoom-wrap'), zoomSlider = $('zoom-slider');
const realNameInput = $('real-name'), aliasesInput = $('also-right'), consentBox = $('consent-box');
const formError = $('form-error'), submitBtn = $('submit-btn'), submitLabel = $('submit-label');
const chooseBtn = $('choose-photo'), changeBtn = $('change-photo'), dropBtn = $('drop-button'), builder = $('builder-section'), stage = $('drop-stage');
const views = $('views'), showPhotosBtn = $('show-photos'), showNewBtn = $('show-new');
const evalSection = $('my-evaluations'), evalList = $('eval-list'), banner = $('payment-banner'), copyKeyBtn = $('copy-key');
const planFieldset = $('plan-fieldset'), monthlyPlan = $('monthly-plan'), passPanel = $('pass-panel');
const builderTitle = $('builder-title'), builderLede = $('builder-lede');
const NEW_TITLE = builderTitle.textContent, NEW_LEDE = builderLede.textContent;
const evalForm = $('eval-form'), guidelines = $('photo-guidelines'), notices = $('notices'), replacementNote = $('replacement-note'), sent = $('free-success');
const restoreToggle = $('restore-key-toggle'), restorePanel = $('restore-key-panel');
const restoreInput = $('restore-key-input'), restoreError = $('restore-key-error');
const sentLink = $('free-guess-url'), copySentLink = $('copy-free-guess');

let sourceImage = null;
let panX = 0, panY = 0, zoom = 1;
let dragging = false, lastPt = null, gridTimer = null;

function flashCropGrid() {
  frame.classList.add('is-moving');
  if (gridTimer) clearTimeout(gridTimer);
  gridTimer = setTimeout(() => { if (!dragging) frame.classList.remove('is-moving'); }, 420);
}
let hasPass = false, passPhotoLive = false, canManagePass = false, replacementDue = false;
let busy = false;
let taking = true;                                         // whether a photo can be sent right now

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

function showError(msg = '') {
  formError.textContent = msg;
  formError.hidden = !msg;
}

function setBanner(msg = '', tone = 'info') {
  banner.textContent = msg;
  banner.dataset.tone = tone;
  banner.hidden = !msg;
}

const selectedPlan = () => document.querySelector('input[name="plan"]:checked')?.value ?? 'free';
/** 'f' or 'm' once the sender has said woman or man. It decides whose names the photo is scored with. */
const selectedGender = () => document.querySelector('input[name="gender"]:checked')?.value ?? '';

/** One of two screens: the photos that were sent, or sending one. */
function showView(name) {
  const photos = name === 'photos';
  evalSection.hidden = !photos;
  builder.hidden = photos;
  showPhotosBtn.setAttribute('aria-pressed', String(photos));
  showNewBtn.setAttribute('aria-pressed', String(!photos));
}

/** First a photo, then the details that go with it. */
function syncStep() {
  const details = taking && sourceImage !== null;
  $('choose-step').hidden = details;
  dropBtn.hidden = details || !taking;
  for (const part of [evalForm, frame, zoomWrap, submitBtn, changeBtn]) part.hidden = !details;
  guidelines.hidden = !taking;
  chooseBtn.hidden = details || !taking;
}

function syncSubmitLabel() {
  if (busy) return;
  if (hasPass) submitLabel.textContent = passPhotoLive ? 'Send this swap (included)' : 'Send for approval (included)';
  else if (selectedPlan() === 'free') submitLabel.textContent = 'Send for approval';
  else if (selectedPlan() === 'single' && replacementDue) submitLabel.textContent = 'Send for approval (already paid)';
  else submitLabel.textContent = 'Continue to payment';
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
  syncStep();
}

function loadPhoto(file) {
  if (!file || !taking) return;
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
    showError('');
    if (evalForm.hidden) { syncStep(); evalForm.scrollTop = 0; }
    drawCrop();
    if (!touch.matches) realNameInput.focus({ preventScroll: true });
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showError("That file didn't open as a photo. Choose a JPEG, PNG or WebP.");
  };
  img.src = url;
}

photoInput.addEventListener('change', () => {
  const file = photoInput.files?.[0];
  photoInput.value = '';
  loadPhoto(file);
});
for (const button of [chooseBtn, changeBtn, dropBtn]) button.addEventListener('click', () => photoInput.click());

// A photo can also be dropped anywhere on the screen.
for (const kind of ['dragover', 'dragleave', 'drop']) document.addEventListener(kind, event => {
  if (![...event.dataTransfer?.types ?? []].includes('Files')) return;
  event.preventDefault();
  stage.classList.toggle('is-over', kind === 'dragover' && taking);
  if (kind !== 'drop' || !taking) return;
  showView('new');
  loadPhoto(event.dataTransfer.files[0]);
});

zoomSlider.addEventListener('input', () => {
  zoom = Number(zoomSlider.value);
  flashCropGrid();
  drawCrop();
});

frame.addEventListener('pointerdown', event => {
  if (!sourceImage) return;
  dragging = true;
  frame.classList.add('is-moving');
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
  frame.addEventListener(evt, () => { dragging = false; lastPt = null; frame.classList.remove('is-moving'); });
}

frame.addEventListener('keydown', event => {
  const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? [];
  if (x === undefined) return;
  event.preventDefault();
  panX += x * 20;
  panY += y * 20;
  flashCropGrid();
  drawCrop();
});

for (const radio of document.querySelectorAll('input[name="plan"]')) {
  radio.addEventListener('change', syncSubmitLabel);
}

/* Dashboard rendering */

function renderProfileCard(item) {
  const token = ownerToken();
  const stage = STAGES[item.status] ?? STAGES.paused;
  const planBadge = make('span', 'status-chip skip', PLANS[item.plan] ?? PLANS.free);

  const statsLine = make('p', 'eval-stats', item.voters
    ? `${item.voters} ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'} · ${item.rightCount} guessed ${item.name} (${item.rightPercent}%)`
    : 'No guesses yet.');

  // The scores of the photo, as players see them. A photo without scores shows what was guessed.
  const scores = scoresOf(item), rows = (scores ?? item.breakdown).slice(0, 5);
  const bars = make('ol', 'reveal-top-list');
  bars.setAttribute('aria-label', scores ? `Top names for the photo of ${item.name}` : `Names people guessed for ${item.name}`);
  bars.append(...rows.map((row, index) => guessRow(row, index + 1, { theirs: row.isRight })));

  const guessPath = item.guessUrl || `/guess/${item.id}`;
  const resultsPath = `${item.resultsUrl || `/results/${item.id}`}#key=${token}`;

  const actions = [];
  if (canShare(item)) {
    const copyGuessBtn = make('button', 'btn', 'Copy link for friends');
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

  const openResultsLink = make('a', 'btn is-quiet action-link-btn', 'Open results page');
  openResultsLink.href = resultsPath;
  actions.push(openResultsLink);

  const removeBtn = make('button', 'btn is-quiet danger-btn', 'Remove photo');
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
      removeBtn.textContent = 'Click again to delete photo and results';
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
    setBanner(`Photo and results deleted.${note}`, 'success');
    $('photos-scroll').scrollTo(0, 0);
  });
  actions.push(removeBtn);

  const thumb = make('img', 'eval-thumb');
  showPhoto(thumb, item.face, token);
  thumb.alt = `Submitted portrait for ${item.name}`;
  thumb.width = 800;
  thumb.height = 1000;

  const card = make('article', 'eval-card',
    make('div', 'eval-thumb-box', thumb),
    make('div', 'eval-side',
      make('div', 'eval-intro',
        make('div', 'eval-chips', make('span', `status-chip ${stage.tone}`, stage.label), planBadge),
        make('h2', 'eval-headline', headlineOf(item)),
        canShare(item) || item.voters ? statsLine : '',
        item.alsoRight.length ? make('p', 'eval-note', `Also right: ${item.alsoRight.join(', ')}`) : ''
      ),
      rows.length ? bars : '',
      make('div', 'eval-actions', ...actions),
      removeError
    )
  );
  return card;
}

/** Tells the owner about a photo that is gone. One that comes with a replacement stays until that is used. */
function renderNotice(notice) {
  const text = make('p', '', whyGone(notice));
  if (notice.replacement) return make('div', 'strip notice', text);
  const dismiss = make('button', 'btn', 'OK');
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
  return make('div', 'strip notice', text, dismiss);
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
  const something = profiles.length > 0 || hasPass || Boolean(data.notices?.length);
  views.hidden = !something;
  showPhotosBtn.textContent = profiles.length ? `Your photos (${profiles.length})` : 'Your photos';
  if (!something) showView('new');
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

  taking = Boolean(data.open) && !waitingOnPass;
  syncStep();
  if (!data.open) {
    builderTitle.textContent = NEW_TITLE;
    builderLede.textContent = "We're not taking new photos right now. Please check back soon.";
  } else if (!hasPass) {
    builderTitle.textContent = NEW_TITLE;
    builderLede.textContent = NEW_LEDE;
  } else if (waitingOnPass) {
    builderTitle.textContent = 'Your Unlimited Pass photo is waiting for approval';
    builderLede.textContent = 'You can send another one once this one is checked. To send a different one now, remove it first under "Your photos".';
  } else if (passPhotoLive) {
    builderTitle.textContent = 'Swap your active Unlimited Pass photo';
    builderLede.textContent = 'Send a new photo anytime. Your current one stays in the game until the new one is approved, and its results stay under "Your photos".';
  } else {
    builderTitle.textContent = 'Add a photo to your Unlimited Pass';
    builderLede.textContent = 'Your Unlimited Pass is active, but no photo of yours is in the game.';
  }
  syncSubmitLabel();
  return data;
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
    showError('Choose woman or man, so that the names fit you.');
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
  submitLabel.textContent = usingPass || plan === 'free' || (plan === 'single' && replacementDue) ? 'Sending…' : 'Opening the payment page…';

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
      resetCropper();
      realNameInput.value = '';
      aliasesInput.value = '';
      consentBox.checked = false;
      for (const choice of document.querySelectorAll('input[name="gender"]')) choice.checked = false;
      await refreshDashboard();
      sentLink.textContent = `${location.origin}/guess/${payload.id}`;
      sent.hidden = false;
      showView('photos');
      $('photos-scroll').scrollTo(0, 0);
      return;
    }

    if (payload.checkoutUrl) {
      location.assign(payload.checkoutUrl);
      return;
    }

    await refreshDashboard();
    setBanner("Your photo is saved, but the payment page didn't open. Please try again in a moment.", 'info');
  } catch {
    showError('Network error. Please check your connection and try again.');
  } finally {
    busy = false;
    submitBtn.disabled = false;
    syncSubmitLabel();
  }
});

$('refresh-evals').addEventListener('click', () => refreshDashboard());
for (const [button, view] of [[showPhotosBtn, 'photos'], [showNewBtn, 'new'], [$('another-photo'), 'new']]) button.addEventListener('click', () => {
  setBanner('');
  if (view === 'new') sent.hidden = true;
  showView(view);
  if (button.id === 'another-photo' && !chooseBtn.hidden) chooseBtn.focus({ preventScroll: true });
});
realNameInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !touch.matches) return;
  event.preventDefault();                                  // on a phone this only puts the keyboard away
  realNameInput.blur();
});

copySentLink.addEventListener('click', async () => {
  if (!await copyText(sentLink.textContent)) return;       // the link stands right next to the button, to copy by hand
  copySentLink.textContent = '✓ Link copied';
  setTimeout(() => { copySentLink.textContent = 'Copy link for friends'; }, 2500);
});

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
  if (!data) {
    restoreError.textContent = "Your photos didn't load. Check your connection and try again.";
    restoreError.hidden = false;
    return;
  }
  restorePanel.hidden = true;
  restoreToggle.setAttribute('aria-expanded', 'false');
  restoreInput.value = '';
  if (!views.hidden) showView('photos');
  const count = data.profiles?.length ?? 0;
  setBanner(
    count > 0
      ? `Found ${count} ${count === 1 ? 'photo' : 'photos'} for that private link.`
      : 'That private link works, but there are no photos for it.',
    count > 0 ? 'success' : 'info'
  );
});

/* Post-checkout polling when returning from Stripe (?paid=1) */
async function init() {
  followScreen();
  syncSubmitLabel();
  const params = new URLSearchParams(location.search);
  setTimeout(() => document.body.classList.remove('loading'), 1500);   // on a slow connection it doesn't stay empty
  const data = await refreshDashboard();
  if (!views.hidden) showView('photos');
  document.body.classList.remove('loading');
  if (params.get('paid') === '1') {
    setBanner('Confirming your Stripe payment…', 'info');
    for (let attempt = 0; attempt < 8; attempt++) {
      const latest = attempt === 0 ? data : await refreshDashboard();
      const newest = latest?.profiles?.find(p => p.plan !== 'free');
      if (newest && newest.status !== 'pending') {
        setBanner(newest.status === 'review' ? 'Payment confirmed. Your link for friends works now. A person checks your photo before it joins the game.' : 'Payment confirmed.', 'success');
        history.replaceState(null, '', '/evaluate.html');
        return;
      }
      await new Promise(r => setTimeout(r, 1200));
    }
    setBanner("We haven't heard from Stripe about your payment yet. This can take a minute, so press Refresh in a moment.", 'info');
  }
}

// Nothing shows for a moment, so that somebody with photos doesn't see the empty screen first.
document.body.classList.add('loading');
init();
