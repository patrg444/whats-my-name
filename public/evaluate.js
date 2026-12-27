// Sending a photo of yourself: choose it, frame it, say your name. Then the photos you sent, with what people guessed.
import { guessRow, make } from './board.js';
import { CONSENT } from './consent.js';
import { headlineOf, scoresOf } from './estimate.js';
import { isName } from './names.js';
import { STAGES, showPhoto, whyGone } from './photo.js';
import { copyText, followScreen, touch } from './screen.js';

const $ = id => document.getElementById(id);
const canvas = $('crop-canvas'), ctx = canvas.getContext('2d');
const frame = $('crop-frame'), photoInput = $('photo-input'), zoomWrap = $('zoom-wrap'), zoomSlider = $('zoom-slider');
const realNameInput = $('real-name'), aliasesInput = $('also-right'), consentBox = $('consent-box');
const formError = $('form-error'), submitBtn = $('submit-btn'), submitLabel = $('submit-label'), SEND = submitLabel.textContent;
const chooseBtn = $('choose-photo'), changeBtn = $('change-photo'), dropBtn = $('drop-button'), builder = $('builder-section'), stage = $('drop-stage');
const views = $('views'), showPhotosBtn = $('show-photos'), showNewBtn = $('show-new');
const evalSection = $('my-evaluations'), evalList = $('eval-list'), banner = $('payment-banner'), copyKeyBtn = $('copy-key');
const builderTitle = $('builder-title'), builderLede = $('builder-lede');
const NEW_TITLE = builderTitle.textContent, NEW_LEDE = builderLede.textContent;
const evalForm = $('eval-form'), guidelines = $('photo-guidelines'), notices = $('notices');
const restoreToggle = $('restore-key-toggle'), restorePanel = $('restore-key-panel');
const restoreInput = $('restore-key-input'), restoreError = $('restore-key-error');

let sourceImage = null;
let panX = 0, panY = 0, zoom = 1;
let dragging = false, lastPt = null, gridTimer = null;

function flashCropGrid() {
  frame.classList.add('is-moving');
  if (gridTimer) clearTimeout(gridTimer);
  gridTimer = setTimeout(() => { if (!dragging) frame.classList.remove('is-moving'); }, 420);
}
let busy = false;
let taking = true, full = false;                           // whether photos are taken right now, and whether this sender already has two
const SENT = 'Photo sent for approval. A person checks every photo before it joins the game.';
const FULL = 'You already have 2 photos in the game or waiting for approval. Remove one to send another.';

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
  builder.classList.toggle('is-closed', !taking);
  chooseBtn.hidden = details || !taking;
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

/* Dashboard rendering */

/** Asks for something about one of the photos. Gives null without a connection. */
const askAbout = (id, what) => fetch(`/api/profile/${what}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id, ownerToken: ownerToken() })
}).catch(() => null);

function renderProfileCard(item) {
  const token = ownerToken();
  const stage = STAGES[item.status] ?? STAGES.paused;

  const statsLine = make('p', 'eval-stats', item.voters
    ? `${item.voters} ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'} · ${item.rightCount} guessed ${item.name} (${item.rightPercent}%)`
    : 'No guesses yet.');

  // The scores of the photo, as players see them. A photo without scores shows what was guessed.
  const scores = scoresOf(item), rows = (scores ?? item.breakdown).slice(0, 5);
  const bars = make('ol', 'reveal-top-list');
  bars.setAttribute('aria-label', scores ? `Top names for the photo of ${item.name}` : `Names people guessed for ${item.name}`);
  bars.append(...rows.map((row, index) => guessRow(row, index + 1, { theirs: row.isRight })));

  const resultsPath = `${item.resultsUrl || `/results/${item.id}`}#key=${token}`;

  const actions = [];
  const openResultsLink = make('a', 'btn is-quiet action-link-btn', 'Open results page');
  openResultsLink.href = resultsPath;
  actions.push(openResultsLink);

  const removeBtn = make('button', 'btn is-quiet danger-btn', 'Remove photo');
  removeBtn.type = 'button';
  const problem = make('p', 'form-error');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  let undoConfirm;
  const resetRemove = () => {
    clearTimeout(undoConfirm);
    delete removeBtn.dataset.confirm;
    removeBtn.disabled = false;
    removeBtn.textContent = 'Remove photo';
  };
  removeBtn.addEventListener('click', async () => {
    problem.hidden = true;
    if (removeBtn.dataset.confirm !== 'yes') {
      removeBtn.dataset.confirm = 'yes';
      removeBtn.textContent = 'Click again to delete photo and results';
      undoConfirm = setTimeout(resetRemove, 3500);
      return;
    }
    clearTimeout(undoConfirm);
    removeBtn.disabled = true;
    removeBtn.textContent = 'Deleting…';
    const res = await askAbout(item.id, 'remove');
    if (!res?.ok && res?.status !== 404) {                 // 404 means it is already gone, for example removed in another tab
      resetRemove();
      problem.textContent = "This photo wasn't deleted. Check your connection and try again.";
      problem.hidden = false;
      return;
    }
    if (!await refreshDashboard()) card.remove();
    setBanner('Photo and results deleted.', 'success');
    $('photos-scroll').scrollTo(0, 0);
  });
  actions.push(removeBtn);

  // Sending a photo used to cost money, and one that was never paid for was never sent. It still can be, for free.
  if (item.status === 'pending') {
    const sendBtn = make('button', 'btn', SEND);
    sendBtn.type = 'button';
    sendBtn.addEventListener('click', async () => {
      problem.hidden = true;
      sendBtn.disabled = true;
      const res = await askAbout(item.id, 'send');
      if (res?.ok) {
        await refreshDashboard();
        setBanner(SENT, 'success');
        $('photos-scroll').scrollTo(0, 0);
        return;
      }
      sendBtn.disabled = false;
      problem.textContent = (await res?.json().catch(() => null))?.error ?? "This photo wasn't sent. Check your connection and try again.";
      problem.hidden = false;
    });
    actions.unshift(sendBtn);
  }

  const thumb = make('img', 'eval-thumb');
  showPhoto(thumb, item.face, token);
  thumb.alt = `Submitted portrait for ${item.name}`;
  thumb.width = 800;
  thumb.height = 1000;

  const card = make('article', 'eval-card',
    make('div', 'eval-thumb-box', thumb),
    make('div', 'eval-side',
      make('div', 'eval-intro',
        make('div', 'eval-chips', make('span', `status-chip ${stage.tone}`, stage.label)),
        make('h2', 'eval-headline', headlineOf(item)),
        item.status === 'active' || item.voters > 0 ? statsLine : '',
        item.alsoRight.length ? make('p', 'eval-note', `Also right: ${item.alsoRight.join(', ')}`) : ''
      ),
      rows.length ? bars : '',
      make('div', 'eval-actions', ...actions),
      problem
    )
  );
  return card;
}

/** Tells the owner about a photo that is gone. */
function renderNotice(notice) {
  const text = make('p', '', whyGone(notice));
  const dismiss = make('button', 'btn', 'OK');
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', 'Dismiss this message');
  dismiss.addEventListener('click', async () => {
    dismiss.disabled = true;
    await askAbout(notice.id, 'remove');
    if (!await refreshDashboard()) dismiss.disabled = false;
  });
  return make('div', 'strip notice', text, dismiss);
}

async function refreshDashboard() {
  const res = await fetch(`/api/profile?owner=${ownerToken()}`).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json();
  const profiles = data.profiles ?? [];

  const something = profiles.length > 0 || Boolean(data.notices?.length);
  views.hidden = !something;
  showPhotosBtn.textContent = profiles.length ? `Your photos (${profiles.length})` : 'Your photos';
  if (!something) showView('new');
  copyKeyBtn.hidden = !something;
  evalList.replaceChildren(...profiles.map(renderProfileCard));
  notices.replaceChildren(...(data.notices ?? []).map(renderNotice));
  notices.hidden = !data.notices?.length;

  taking = Boolean(data.open);
  full = taking && Boolean(data.enough);
  syncStep();
  builderTitle.textContent = NEW_TITLE;
  builderLede.textContent = taking ? NEW_LEDE : "We're not taking new photos right now. Please check back soon.";
  return data;
}

/* Sending a photo */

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
  submitLabel.textContent = 'Sending…';

  try {
    const imageBase64 = exportCroppedJpeg();
    const res = await fetch('/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: ownerToken(),
        name: realNameInput.value,
        alsoRight: aliasesInput.value,
        gender: selectedGender(),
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

    resetCropper();
    realNameInput.value = '';
    aliasesInput.value = '';
    consentBox.checked = false;
    for (const choice of document.querySelectorAll('input[name="gender"]')) choice.checked = false;
    await refreshDashboard();
    showView('photos');
    $('photos-scroll').scrollTo(0, 0);
    setBanner(SENT, 'success');
  } catch {
    showError('Network error. Please check your connection and try again.');
  } finally {
    busy = false;
    submitBtn.disabled = false;
    submitLabel.textContent = SEND;
  }
});

$('refresh-evals').addEventListener('click', () => refreshDashboard());
for (const [button, view] of [[showPhotosBtn, 'photos'], [showNewBtn, 'new'], [$('another-photo'), 'new']]) button.addEventListener('click', () => {
  const stay = view === 'new' && full;                     // there is nothing to fill in, only a photo to remove first
  setBanner(stay ? FULL : '');
  showView(stay ? 'photos' : view);
  if (button.id === 'another-photo' && !stay && !chooseBtn.hidden) chooseBtn.focus({ preventScroll: true });
});
realNameInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !touch.matches) return;
  event.preventDefault();                                  // on a phone this only puts the keyboard away
  realNameInput.blur();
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

async function init() {
  followScreen();
  setTimeout(() => document.body.classList.remove('loading'), 1500);   // on a slow connection it doesn't stay empty
  await refreshDashboard();
  if (!views.hidden) showView('photos');
  document.body.classList.remove('loading');
}

// Nothing shows for a moment, so that somebody with photos doesn't see the empty screen first.
document.body.classList.add('loading');
init();
