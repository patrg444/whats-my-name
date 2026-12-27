// The page behind a link that somebody sent to a friend: one photo, one guess (/guess/:id).
import { askName, fitResult, fitText, isName, nameHint, showResult } from './board.js';
import { copyText, followScreen, touch, typeInto } from './screen.js';

const $ = id => document.getElementById(id);
const PANELS = { loading: 'guess-loading', missing: 'guess-missing', owner: 'owner-notice', stage: 'guess-stage' };
const photo = $('guess-img'), tag = $('tag'), field = $('guess'), note = $('note'), news = $('news');
const next = $('next'), nextWords = $('next-words');
const reportBox = $('report-box'), reportToggle = $('report-toggle'), reportPanel = $('report-panel'), reportReason = $('report-reason');
const reportError = $('report-error'), reportSubmit = $('report-submit'), reportCancel = $('report-cancel'), reportDone = $('report-done');
const HEX_32 = /^[0-9a-f]{32}$/;

let personId = '';
let waiting = false;                                       // the photo isn't approved yet: only somebody with its link sees it
let phase = 'loading', shownAt = 0;
let me = null;

function showPanel(name) {
  for (const [panel, id] of Object.entries(PANELS)) $(id).hidden = panel !== name;
}

function showMissing(title, words) {
  $('missing-title').textContent = title;
  $('missing-copy').textContent = words;
  showPanel('missing');
}

function idFromAddress() {
  const inPath = location.pathname.match(/^\/guess\/([a-zA-Z0-9_-]{1,40})\/?$/);
  return inPath ? inPath[1] : new URLSearchParams(location.search).get('id') ?? '';
}

/** A random identifier for this browser so it gets one vote per person without identifying who is playing. */
function player() {
  if (!me) try { me = localStorage.getItem('player'); } catch { /* storage is switched off */ }
  if (!HEX_32.test(me ?? '')) {
    me = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('player', me); } catch { /* lasts until the tab closes */ }
  }
  return me;
}

function setNote(message = '') {
  note.textContent = message;
  note.hidden = !message;
  if (message) news.textContent = message;
}

const syncControls = () => next.setAttribute('aria-disabled', String(phase !== 'guessing' || !isName(field.value)));

/** The key of the person who sent this photo, if they sent it from this browser. */
async function ownKey(id) {
  let key = null;
  try { key = localStorage.getItem('profile_owner'); } catch { /* storage is switched off */ }
  if (!HEX_32.test(key ?? '')) return null;
  const response = await fetch(`/api/profile?owner=${key}`).catch(() => null);
  if (!response?.ok) return null;
  const { profiles = [] } = await response.json();
  return profiles.some(profile => profile.id === id) ? key : null;
}

$('guess-stage').addEventListener('submit', async event => {
  event.preventDefault();
  if (phase !== 'guessing') return;
  if (!isName(field.value)) {
    setNote(nameHint(field.value, false));
    tag.classList.remove('nudge');
    void tag.offsetWidth;
    tag.classList.add('nudge');
    if (!touch.matches) field.focus({ preventScroll: true });
    return;
  }

  phase = 'sending';
  field.readOnly = true;
  setNote();
  syncControls();
  nextWords.textContent = 'Checking…';
  const response = await fetch('/api/guess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person: personId, player: player(), guess: field.value })
  }).catch(() => null);
  const result = response?.ok ? await response.json().catch(() => null) : null;
  field.readOnly = false;

  if (!result) {
    phase = 'guessing';
    nextWords.textContent = 'Guess';
    setNote("That didn't send. Press Enter to retry.");
    syncControls();
    if (!touch.matches) field.focus({ preventScroll: true });
    return;
  }
  phase = 'revealing';
  shownAt = performance.now();
  field.blur();
  news.textContent = showResult(result);
  $('guess-row').hidden = true;
  $('guess-ctas').hidden = false;
  fit();
  $('play-daily-cta').focus({ preventScroll: true });
});

const fit = () => $('guess-wrap').hidden ? fitResult() : fitText(field);

field.addEventListener('input', () => {
  if (note.textContent) setNote();
  tag.classList.remove('nudge');
  syncControls();
  fit();
});
// Links take the place of Guess once the answer shows. A second press that was meant for Guess must not follow them.
$('guess-ctas').addEventListener('click', event => { if (performance.now() - shownAt < 500) event.preventDefault(); });
document.addEventListener('keydown', event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); });
next.addEventListener('mousedown', event => event.preventDefault());   // leaves an on-screen keyboard open
typeInto(field, () => phase === 'guessing');

/* Reporting a photo that somebody sent in */

function closeReport() {
  reportPanel.hidden = true;
  reportToggle.setAttribute('aria-expanded', 'false');
  reportError.hidden = true;
}

reportToggle.addEventListener('click', () => {
  const open = reportPanel.hidden;
  reportPanel.hidden = !open;
  reportToggle.setAttribute('aria-expanded', String(open));
  reportError.hidden = true;
  if (open) reportReason.focus();
});
reportCancel.addEventListener('click', () => {
  closeReport();
  reportToggle.focus();
});
reportPanel.addEventListener('keydown', event => { if (event.key === 'Escape' && !reportCancel.disabled) reportCancel.click(); });
reportSubmit.addEventListener('click', async () => {
  const problem = words => {
    reportError.textContent = words;
    reportError.hidden = false;
  };
  if (!reportReason.value) {
    problem('Choose a reason first.');
    reportReason.focus();
    return;
  }
  reportError.hidden = true;
  reportSubmit.disabled = reportCancel.disabled = true;
  reportSubmit.textContent = 'Sending…';
  const response = await fetch('/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: personId, player: player(), reason: reportReason.value })
  }).catch(() => null);
  reportSubmit.disabled = reportCancel.disabled = false;
  reportSubmit.textContent = 'Send report';
  if (!response?.ok) return problem("The report didn't send. Check your connection and try again.");

  closeReport();
  if (waiting) {                                           // a photo that nobody has approved is hidden at once
    phase = 'missing';
    news.textContent = 'Report received. This photo is hidden until we have checked it.';
    return showMissing('Photo reported', 'Report received. This photo is hidden until we have checked it.');
  }
  reportToggle.hidden = true;
  reportDone.textContent = news.textContent = "Report received. We'll check this photo.";
  reportDone.hidden = false;
});

async function init() {
  followScreen(fit);
  askName();
  personId = idFromAddress();
  const response = personId ? await fetch(`/api/person/${encodeURIComponent(personId)}`).catch(() => null) : undefined;
  if (response === null) return showMissing("The photo didn't load", 'Check your connection and try again.');
  if (response?.status === 410) return showMissing('Portrait removed', 'Its owner removed this photo, so nobody can guess it anymore.');
  if (!response?.ok) return showPanel('missing');

  const { person, status } = await response.json();
  waiting = status === 'review';
  const key = await ownKey(personId);
  if (key) {
    const share = $('owner-copy-share'), address = `${location.origin}/guess/${personId}`;
    $('owner-results-link').href = `/results/${personId}#key=${key}`;
    share.addEventListener('click', async () => {
      share.textContent = await copyText(address) ? '✓ Link copied' : address;
      setTimeout(() => { share.textContent = 'Copy link for friends'; }, 2500);
    });
    return showPanel('owner');
  }

  Object.assign(photo, { src: person.face, alt: person.alt, width: person.width, height: person.height });
  reportBox.hidden = !person.community;                    // the portraits of the game itself have their own page for that
  phase = 'guessing';
  syncControls();
  showPanel('stage');
  if (!touch.matches) field.focus({ preventScroll: true });
}

init();
