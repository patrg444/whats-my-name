// Interactive 4:5 portrait cropper, Stripe Checkout launcher, and live Name-Evaluation Dashboard.
import { isName } from './names.js';

const $ = id => document.getElementById(id);
const canvas = $('crop-canvas'), ctx = canvas.getContext('2d');
const frame = $('crop-frame'), photoInput = $('photo-input'), zoomWrap = $('zoom-wrap'), zoomSlider = $('zoom-slider');
const realNameInput = $('real-name'), aliasesInput = $('also-right'), consentBox = $('consent-box');
const formError = $('form-error'), submitBtn = $('submit-btn'), submitLabel = $('submit-label');
const evalSection = $('my-evaluations'), evalList = $('eval-list'), banner = $('payment-banner'), copyKeyBtn = $('copy-key');
const planFieldset = $('plan-fieldset');

let sourceImage = null;
let panX = 0, panY = 0, zoom = 1;
let dragging = false, lastPt = null;
let hasActiveMonthly = false;
let busy = false;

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

function showError(msg = '') {
  formError.textContent = msg;
  formError.hidden = !msg;
}

function setBanner(msg = '', tone = 'info') {
  banner.textContent = msg;
  banner.dataset.tone = tone;
  banner.hidden = !msg;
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
    // Slight top bias so head-and-shoulders portraits start centered naturally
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

/* Dashboard rendering */

function renderProfileCard(item) {
  const statusLabel = item.status === 'active'
    ? '● Live in rotation'
    : (item.status === 'pending' ? 'Awaiting Stripe checkout' : 'Paused');
  const statusClass = item.status === 'active' ? 'right' : (item.status === 'pending' ? 'agree' : 'skip');
  const planBadge = make('span', 'status-chip skip', item.plan === 'monthly' ? 'Unlimited Pass' : 'Single Evaluation');

  const statsLine = make('p', 'eval-stats',
    `${item.voters} ${item.voters === 1 ? 'stranger guessed' : 'strangers guessed'} · `,
    `${item.rightCount} guessed ${item.name} (${item.rightPercent}%)`
  );

  const bars = make('ol', 'eval-bars');
  for (const row of item.breakdown) {
    const label = make('span', 'bar-name', row.name);
    if (row.isRight) label.append(' ', make('span', 'status-chip right', 'Real name'));
    const fill = make('span', 'bar-fill');
    fill.style.width = `${Math.max(3, row.percent)}%`;
    const track = make('span', 'bar-track', fill);
    const pct = make('span', 'bar-pct', `${row.percent}% (${row.count})`);
    bars.append(make('li', 'bar-row', make('div', 'bar-top', label, pct), track));
  }

  const removeBtn = make('button', 'secondary small-btn', 'Remove photo');
  removeBtn.type = 'button';
  removeBtn.addEventListener('click', async () => {
    if (removeBtn.dataset.confirm !== 'yes') {
      removeBtn.dataset.confirm = 'yes';
      removeBtn.textContent = 'Click again to confirm removal';
      setTimeout(() => {
        if (removeBtn.isConnected) {
          delete removeBtn.dataset.confirm;
          removeBtn.textContent = 'Remove photo';
        }
      }, 3500);
      return;
    }
    removeBtn.disabled = true;
    await fetch('/api/profile/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, ownerToken: ownerToken() })
    });
    await refreshDashboard();
  });

  const thumb = make('img', 'eval-thumb');
  thumb.src = item.face;
  thumb.alt = `Submitted portrait for ${item.name}`;
  thumb.width = 800;
  thumb.height = 1000;

  return make('article', 'prose-card eval-card',
    make('div', 'eval-card-head',
      thumb,
      make('div', 'eval-card-meta',
        make('div', 'eval-chips', make('span', `status-chip ${statusClass}`, statusLabel), planBadge),
        make('h3', 'eval-headline', item.headline),
        statsLine,
        item.alsoRight.length ? make('p', 'muted-copy', `Also accepted: ${item.alsoRight.join(', ')}`) : '',
        make('div', 'eval-actions', removeBtn)
      )
    ),
    item.breakdown.length ? bars : ''
  );
}

async function refreshDashboard() {
  const res = await fetch(`/api/profile?owner=${ownerToken()}`).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json();
  const profiles = data.profiles ?? [];

  hasActiveMonthly = profiles.some(p => p.plan === 'monthly' && p.status === 'active');
  evalSection.hidden = profiles.length === 0;
  copyKeyBtn.hidden = profiles.length === 0;
  evalList.replaceChildren(...profiles.map(renderProfileCard));

  if (hasActiveMonthly) {
    planFieldset.hidden = true;
    $('builder-title').textContent = 'Swap your active Unlimited Pass photo';
    $('builder-lede').textContent = 'Your Unlimited Pass is active! Upload a new portrait anytime to start a fresh name-perception report.';
    submitLabel.textContent = 'Swap active photo now (Included) →';
  } else {
    planFieldset.hidden = false;
    submitLabel.textContent = 'Continue to Stripe Checkout →';
  }
  return data;
}

/* Checkout / Swap Submission */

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
  const prevLabel = submitLabel.textContent;
  submitLabel.textContent = hasActiveMonthly ? 'Swapping portrait…' : 'Preparing Stripe Checkout…';

  try {
    const imageBase64 = exportCroppedJpeg();
    const endpoint = hasActiveMonthly ? '/api/profile/swap' : '/api/profile/draft';
    const plan = document.querySelector('input[name="plan"]:checked')?.value ?? 'single';

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: ownerToken(),
        name: realNameInput.value,
        alsoRight: aliasesInput.value,
        plan,
        imageBase64
      })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      showError(payload.error || 'Could not save your profile draft. Please try again.');
      return;
    }

    if (hasActiveMonthly) {
      setBanner('Your new portrait is now live in priority rotation!', 'success');
      sourceImage = null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      $('crop-empty').hidden = false;
      zoomWrap.hidden = true;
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
    submitLabel.textContent = prevLabel;
  }
});

$('refresh-evals').addEventListener('click', () => refreshDashboard());

copyKeyBtn.addEventListener('click', async () => {
  const url = `${location.origin}/evaluate.html#key=${ownerToken()}`;
  try {
    await navigator.clipboard.writeText(url);
    copyKeyBtn.textContent = '✓ Copied private link!';
    setTimeout(() => { copyKeyBtn.textContent = 'Copy private dashboard link'; }, 2500);
  } catch {
    location.hash = `key=${ownerToken()}`;
  }
});

/* Post-checkout polling when returning from Stripe (?paid=1) */
async function init() {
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
