// The private page where submitted photos are approved or turned down. The review key stays in this browser tab and is only ever sent in a header.
import { dayOf, showPhoto } from './photo.js';
import { followScreen } from './screen.js';

// What a photo's sender answered to woman or man. It decides whose names the photo is scored with.
const WHO = { f: "Women's names", m: "Men's names" };   // what the sender chose, in the words of what it decides

const $ = id => document.getElementById(id);
const keySection = $('key-section'), keyForm = $('key-form'), keyInput = $('review-key'), keyError = $('key-error');
const queue = $('queue'), news = $('news'), refreshBtn = $('refresh'), lockBtn = $('lock');
const PLANS = { free: 'Free', single: 'Paid for this photo', monthly: 'Monthly pass' };

let key = '', reasons = [];
try { key = sessionStorage.getItem('review_key') ?? ''; } catch { /* the key is asked for again after a reload */ }

function make(tag, className = '', ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}
function button(className, text, press) {
  const el = make('button', className, text);
  el.type = 'button';
  el.addEventListener('click', press);
  return el;
}

/** Without a decision it asks for the lists. Gives null when the site could not be reached. */
const ask = decision => fetch('/api/review', {
  method: decision ? 'POST' : 'GET',
  headers: { Authorization: `Bearer ${key}`, ...(decision && { 'Content-Type': 'application/json' }) },
  ...(decision && { body: JSON.stringify(decision) })
}).catch(() => null);

function lock(problem = '') {
  key = '';
  try { sessionStorage.removeItem('review_key'); } catch { /* nothing was kept */ }
  queue.hidden = refreshBtn.hidden = lockBtn.hidden = true;
  $('waiting-list').replaceChildren();
  $('live-list').replaceChildren();
  keyError.textContent = problem;
  keyError.hidden = !problem;
  keySection.hidden = false;
  keyInput.value = '';
  keyInput.focus();
}

function say(message = '') {
  news.textContent = message;
  news.hidden = !message;
}

function card(photo, live) {
  const image = make('img', 'review-photo');
  image.alt = `Photo sent in as ${photo.name}`;
  image.width = 800;
  image.height = 1000;
  if (live) {
    image.loading = 'lazy';
    image.src = photo.face;
  } else showPhoto(image, photo.face, key);

  const error = make('p', 'form-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;

  const choice = make('select', 'text-input', new Option('Choose a reason…', ''), ...reasons.map(({ code, text }) => new Option(text[0].toUpperCase() + text.slice(1), code)));
  choice.id = `reason-${photo.id}`;
  const label = make('label', '', 'Why? The sender sees this.');
  label.htmlFor = choice.id;
  const drop = button('secondary small-btn danger-btn', 'Delete photo', () => {
    if (choice.value) decide({ decision: 'reject', reason: choice.value }, `${photo.name}'s photo was deleted.`);
    else fail('Choose a reason first.');
  });
  const panel = make('div', 'review-reasons', label, choice,
    ...(photo.plan === 'single' ? [make('p', 'muted-copy', 'They paid for this photo, so they can send another one without paying again.')] : []),
    make('div', 'eval-actions', drop, button('secondary small-btn', 'Cancel', () => { panel.hidden = true; error.hidden = true; refuse.focus(); })));
  panel.hidden = true;

  const refuse = button('secondary small-btn', live ? 'Take down' : "Don't approve", () => { panel.hidden = false; choice.focus(); });
  const approve = button('primary small-btn', 'Approve', () => decide({ decision: 'approve' }, `${photo.name}'s photo is live.`));

  function fail(problem) {
    error.textContent = problem;
    error.hidden = false;
  }
  async function decide(decision, done) {
    const buttons = el.querySelectorAll('button');
    error.hidden = true;
    for (const one of buttons) one.disabled = true;
    const response = await ask({ id: photo.id, ...decision });
    if (response?.ok || response?.status === 404 || response?.status === 401) {
      await load(response.ok ? done : `${photo.name}'s photo was already gone.`);
      return;
    }
    for (const one of buttons) one.disabled = false;
    fail("That didn't go through. Check your connection and try again.");
  }

  // What players reported about it. A photo that was reported before anybody approved it is hidden from its friend link until it is checked here.
  const reports = Array.isArray(photo.reports) ? photo.reports : [], reported = Boolean(photo.quarantined) || reports.length > 0;
  const count = reports.reduce((sum, report) => sum + (Number(report.count) || 0), 0);
  const chips = [
    ...(reported ? [make('span', 'status-chip reported', 'Reported')] : []),
    ...(photo.quarantined ? [make('span', 'status-chip skip', 'Paused from friend link')] : []),
    make('span', 'status-chip skip', PLANS[photo.plan] ?? photo.plan),
    ...(WHO[photo.gender] ? [make('span', 'status-chip skip', WHO[photo.gender])] : [])
  ];
  const reportBox = reported ? [make('div', 'review-report-box',
    make('p', 'review-report-title', count ? `Reported ${count === 1 ? 'once' : `${count} times`}` : 'Reported'),
    make('p', '', reports.length ? reports.map(report => `${report.text} (${report.count})`).join(', ') : 'No reason was given.'))] : [];

  const el = make('article', 'prose-card review-card', image, make('div', 'review-facts',
    make('div', 'eval-chips', ...chips.flatMap(chip => [chip, ' '])),
    ...reportBox,
    make('h3', '', photo.name),
    ...(photo.alsoRight.length ? [make('p', 'muted-copy', `Also accepted: ${photo.alsoRight.join(', ')}`)] : []),
    make('p', 'muted-copy', photo.agreedAt ? `Sent ${dayOf(photo.sentAt)}. They confirmed it's their own photo and that they're 18 or older.` : `Sent ${dayOf(photo.sentAt)}, before confirmations were saved.`),
    make('div', 'eval-actions', ...(live ? [] : [approve]), refuse),
    panel, error));
  return el;
}

/** Shows both lists afresh, with a message about what just happened. */
async function load(message = '') {
  const response = await ask();
  if (response?.status === 401) return lock("That key isn't right.");
  const answer = await response?.json().catch(() => null);
  if (!response?.ok || !answer) {
    const problem = answer?.error ?? "The site can't be reached. Check your connection and try again.";
    if (queue.hidden) lock(problem); else say(problem);
    return;
  }
  try { sessionStorage.setItem('review_key', key); } catch { /* the key is asked for again after a reload */ }
  const { waiting, live } = answer;
  reasons = answer.reasons;
  $('waiting-title').textContent = `Waiting for approval (${waiting.length})`;
  $('waiting-list').replaceChildren(...(waiting.length ? waiting.map(photo => card(photo, false)) : [make('p', 'muted-copy', 'No photos are waiting.')]));
  $('live-title').textContent = `Live now (${live.length})`;
  $('live-list').replaceChildren(...(live.length ? live.map(photo => card(photo, true)) : [make('p', 'muted-copy', 'No submitted photos are live.')]));
  keySection.hidden = true;
  queue.hidden = refreshBtn.hidden = lockBtn.hidden = false;
  say(message);
  if (message) {
    $('waiting-title').focus({ preventScroll: true });
    $('queue-scroll').scrollTo({ top: 0 });
  }
}

keyForm.addEventListener('submit', event => {
  event.preventDefault();
  const typed = keyInput.value.trim();
  if (!/^[\x21-\x7e]+$/.test(typed)) return lock(typed ? "That key isn't right." : 'Enter the review key.');
  key = typed;
  load();
});
refreshBtn.addEventListener('click', () => load());
lockBtn.addEventListener('click', () => lock());

if (key) load(); else lock();

// The page stays inside the visible part of the window, also while a phone's keyboard is open.
followScreen();
