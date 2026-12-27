// Every page is a screen of the app: at every size it fills the window, only its panels scroll, and all of it can be read and pressed.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';
import { colours, misfits } from './measure.js';

const OWNER = 'a'.repeat(32), LIVE = 'u_00000000000000a1', WAITING = 'u_00000000000000a2';
const SCREENS = [
  ...[[402, 714], [402, 404], [390, 664], [390, 374], [440, 796], [375, 553], [320, 500], [320, 454], [360, 640]].map(([width, height]) => ({ width, height, touch: true })),
  ...[[750, 296], [844, 340], [568, 232]].map(([width, height]) => ({ width, height, touch: true })),
  ...[[768, 1024], [1024, 768], [768, 600]].map(([width, height]) => ({ width, height, touch: true })),
  ...[[1280, 800], [1920, 1080], [1280, 480], [1024, 660], [900, 600], [400, 300]].map(([width, height]) => ({ width, height, touch: false }))
];

let chrome;
before(async () => { chrome = await openChrome(); });
after(() => chrome.close());

/** A drawn shape as the photo: one photo in the game, with scores and guesses, and one that waits for approval while friends guess it. */
async function filledSite() {
  const server = await startServer({ env: { MIN_VOTES: '3', REVIEW_KEY: 'only-for-this-test-of-the-pages', STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly', STRIPE_PORTAL_LINK: 'https://billing.stripe.com/p/login/test_portal' } });
  const page = await chrome.open(`${server.url}/icon.svg`);
  await page.go(`${server.url}/privacy.html`);
  const shape = await page.run(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 1000 }), draw = canvas.getContext('2d');
    draw.fillStyle = '#7dd3fc'; draw.fillRect(0, 0, 800, 1000);
    draw.fillStyle = '#1e3a8a'; draw.beginPath(); draw.arc(400, 430, 220, 0, 7); draw.fill();
    return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
  });
  await page.close();
  for (const [id, name, alsoRight] of [[LIVE, 'Jean-Christopha', ['Christopha', 'Jeanie']], [WAITING, 'Maximiliana-Wilhelmina', []]]) {
    server.votes.createProfileDraft({ id, ownerToken: OWNER, name, alsoRight, gender: 'f', plan: 'free', status: 'review', imageBytes: Buffer.from(shape, 'base64') });
  }
  server.votes.approvePhoto(LIVE);
  server.votes.setProfileAiPriors(LIVE, { top: [['Claire', 24], ['Laura', 14], ['Hannah', 11], ['Sarah', 9], ['Emma', 7]].map(([name, score]) => ({ name, score })), tries: 1 });
  for (const [i, guess] of ['Claire', 'Claire', 'Claire', 'Jean-Christopha', 'Jean-Christopha', 'Sarah', 'Sarah', 'Emma', 'Maximiliana-Wilhelmina'].entries()) {
    const sent = await fetch(`${server.url}/api/guess`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ person: LIVE, player: (i + 1).toString(16).padStart(32, '0'), guess }) });
    assert.equal(sent.status, 200);
  }
  for (const [i, guess] of ['Claire', 'Laura', 'Claire'].entries()) {
    const sent = await fetch(`${server.url}/api/guess`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ person: WAITING, player: (i + 1).toString(16).padStart(32, 'b'), guess }) });
    assert.equal(sent.status, 200);
  }
  return { server, shape };
}

/** Looks at one state of a page at every size, and at its colours on a phone and a computer, light and dark. */
async function inspect(page, state) {
  const wrong = [];
  /** Without animations, because only what stays is measured. Waits until the page has taken its new size. */
  const resize = async look => {
    await page.look({ dark: false, calm: true, ...look });
    await page.until((width, height) => innerWidth === width && Math.abs(document.body.getBoundingClientRect().height - height) < 1.5, look.width, look.height);
    await page.run(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  for (const screen of SCREENS) {
    await resize(screen);
    for (const fault of await page.run(misfits)) wrong.push(`${state}, ${screen.width}x${screen.height}: ${fault}`);
  }
  for (const look of [{ width: 1280, height: 800, touch: false }, { width: 390, height: 664, touch: true }]) for (const dark of [false, true]) {
    await resize({ ...look, dark });
    for (const [what, ratio] of Object.entries((await page.run(colours)).contrast)) if (ratio < 4.5) wrong.push(`${state}${dark ? ', dark' : ''}: "${what}" has a contrast of only ${ratio}:1`);
  }
  await resize({ width: 1280, height: 800, touch: false });
  return wrong;
}

const press = async (page, selector) => {
  await page.run(css => document.querySelector(css).scrollIntoView({ block: 'center', behavior: 'instant' }), selector);
  await page.click(selector);
};

// The tests don't depend on each other, so they run next to each other.
describe('the pages', { concurrency: 4 }, () => {

test('sending a photo: the first screen, the details, an error and the photos that were sent', { timeout: 90_000 }, async () => {
  const { server, shape } = await filledSite();
  const page = await chrome.open(`${server.url}/evaluate.html#key=${'c'.repeat(32)}`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.getElementById('monthly-plan').hidden === false && document.getElementById('drop-button').checkVisibility());
    const wrong = await inspect(page, 'first screen');
    await press(page, '#restore-key-toggle');
    await page.until(() => document.getElementById('restore-key-input').checkVisibility());
    await page.run(() => { document.getElementById('restore-key-input').value = 'not a link'; });
    await press(page, '#restore-key-submit');
    await page.until(() => document.getElementById('restore-key-error').checkVisibility());
    wrong.push(...await inspect(page, 'with a wrong private link'));

    await page.run(async picture => {
      const files = new DataTransfer(), input = document.getElementById('photo-input');
      files.items.add(new File([Uint8Array.from(atob(picture), letter => letter.charCodeAt(0))], 'shape.jpg', { type: 'image/jpeg' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
      document.getElementById('real-name').value = 'Maximiliana-Wilhelmina';
    }, shape);
    await page.until(() => document.getElementById('eval-form').checkVisibility());
    wrong.push(...await inspect(page, 'details'));
    await page.click('#submit-btn');
    await page.until(() => document.getElementById('form-error').checkVisibility());
    wrong.push(...await inspect(page, 'details with an error'));
    await press(page, '[name="gender"][value="f"]');
    await press(page, '#consent-box');
    await page.click('#submit-btn');
    await page.until(() => document.getElementById('free-success').checkVisibility() && document.querySelector('.eval-card img')?.naturalWidth);
    wrong.push(...await inspect(page, 'right after sending it'));

    await page.go(`${server.url}/evaluate.html?mine#key=${OWNER}`);
    await page.until(() => document.querySelectorAll('.eval-card img').length === 2 && [...document.querySelectorAll('.eval-card img')].every(image => image.naturalWidth));
    wrong.push(...await inspect(page, 'your photos'));
    assert.deepEqual(wrong, []);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('the page behind a link for friends: guessing, the answer, your own photo and one that is gone', { timeout: 90_000 }, async () => {
  const { server } = await filledSite();
  const page = await chrome.open(`${server.url}/guess/${LIVE}`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.getElementById('guess-stage').checkVisibility() && document.getElementById('guess-img').complete);
    const wrong = await inspect(page, 'guessing');
    await page.run(() => document.getElementById('guess').focus());
    await page.type('Maximiliana-Wilhelmina');
    await page.enter();
    await page.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    wrong.push(...await inspect(page, 'the answer'));
    await press(page, '#report-toggle');
    await page.until(() => document.getElementById('report-panel').checkVisibility());
    wrong.push(...await inspect(page, 'why it is reported'));
    await page.run(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.deepEqual(await page.run(() => [document.getElementById('report-panel').checkVisibility(), document.activeElement.id]), [false, 'report-toggle'], 'Escape closes the question');

    await page.go(`${server.url}/guess/${WAITING}`);
    await page.until(() => document.getElementById('guess-stage').checkVisibility() && document.getElementById('guess-img').complete);
    await press(page, '#report-toggle');
    await page.run(() => { const reason = document.getElementById('report-reason'); reason.value = [...reason.options].find(option => option.value).value; reason.dispatchEvent(new Event('change', { bubbles: true })); });
    await press(page, '#report-submit');
    await page.until(() => document.getElementById('guess-missing').checkVisibility());
    assert.equal(await page.run(() => document.getElementById('missing-title').textContent), 'Photo reported');
    wrong.push(...await inspect(page, 'reported while it waited'));

    await page.run(owner => localStorage.setItem('profile_owner', owner), OWNER);
    await page.go(`${server.url}/guess/${LIVE}?mine`);
    await page.until(() => document.getElementById('owner-notice').checkVisibility());
    wrong.push(...await inspect(page, 'your own photo'));
    assert.deepEqual(page.errors, []);

    await page.go(`${server.url}/guess/u_00000000000000ff`);
    await page.until(() => document.getElementById('guess-missing').checkVisibility());
    wrong.push(...await inspect(page, 'a photo that is gone'));
    assert.deepEqual(wrong, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('your private results: asking for the link, a wrong one, the guesses, a photo that waits and one that is gone', { timeout: 90_000 }, async () => {
  const { server } = await filledSite();
  const page = await chrome.open(`${server.url}/results/${LIVE}`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.getElementById('token-section').checkVisibility());
    const wrong = await inspect(page, 'asking for the link');
    await page.run(() => { document.getElementById('owner-key-input').value = 'not a link'; });
    await press(page, '#token-submit');
    await page.until(() => document.getElementById('token-error').checkVisibility());
    wrong.push(...await inspect(page, 'with a wrong link'));

    // A private link that belongs to somebody else, then the right one: that one also opens after a reload.
    await page.go(`${server.url}/results/${LIVE}?other#key=${'b'.repeat(32)}`);
    await page.until(() => document.getElementById('results-not-found').checkVisibility());
    await press(page, '#try-different-key');
    await page.run(key => { document.getElementById('owner-key-input').value = `https://namemyface.com/results/u_00000000000000a1#key=${key}`; }, OWNER);
    await press(page, '#token-submit');
    await page.until(() => document.getElementById('results-panel').checkVisibility());
    await page.go(await page.run(() => `${location.pathname}?reloaded${location.hash}`).then(path => server.url + path));
    await page.until(() => ['results-panel', 'results-not-found'].some(id => document.getElementById(id).checkVisibility()));
    assert.equal(await page.run(() => document.getElementById('results-panel').checkVisibility()), true);

    await page.go(`${server.url}/results/${LIVE}?mine#key=${OWNER}`);
    await page.until(() => document.querySelector('#results-panel img')?.naturalWidth && document.querySelectorAll('#results-panel .reveal-top-list').length === 2);
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('#results-panel .res-list-title')].map(title => title.textContent)), ['Top 5 names for your photo', 'Guesses so far']);
    wrong.push(...await inspect(page, 'the guesses'));
    await page.run(() => { const wait = window.setTimeout; window.setTimeout = (run, time, ...more) => time === 3500 ? 0 : wait(run, time, ...more); });   // the question stays while it is measured
    await press(page, '#results-panel .danger-btn');
    await page.until(() => /again/.test(document.querySelector('#results-panel .danger-btn').textContent));
    wrong.push(...await inspect(page, 'asking whether to remove it'));

    await page.go(`${server.url}/results/${WAITING}?mine#key=${OWNER}`);
    await page.until(() => document.querySelector('#results-panel img')?.naturalWidth);
    wrong.push(...await inspect(page, 'a photo that waits'));
    await page.go(`${server.url}/results/u_00000000000000ff?mine#key=${OWNER}`);
    await page.until(() => document.getElementById('results-not-found').checkVisibility());
    wrong.push(...await inspect(page, 'results of a photo that is gone'));
    assert.deepEqual(wrong, []);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('photo review: the key, a wrong one, both lists and turning a photo down', { timeout: 90_000 }, async () => {
  const { server } = await filledSite();
  const page = await chrome.open(`${server.url}/review.html`, { width: 1280, height: 800 });
  const open = async key => { await page.run(typed => { document.getElementById('review-key').value = typed; }, key); await press(page, '#key-form [type="submit"]'); };
  try {
    await page.until(() => document.getElementById('key-section').checkVisibility());
    const wrong = await inspect(page, 'asking for the key');
    await open('wrong');
    await page.until(() => document.getElementById('key-error').checkVisibility());
    wrong.push(...await inspect(page, 'with a wrong key'));
    await open('only-for-this-test-of-the-pages');
    await page.until(() => document.querySelector('#waiting-list img')?.naturalWidth && document.querySelector('#live-list article'));
    wrong.push(...await inspect(page, 'both lists'));
    await page.run(() => [...document.querySelectorAll('#waiting-list button')].find(button => button.textContent === "Don't approve").click());
    await page.until(() => document.querySelector('#waiting-list select').checkVisibility());
    await page.run(() => [...document.querySelectorAll('#waiting-list button')].find(button => button.textContent === 'Delete photo').click());
    wrong.push(...await inspect(page, 'turning a photo down'));
    assert.deepEqual(wrong, []);
    assert.deepEqual(page.errors.filter(error => !/401/.test(error)), []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('privacy and photo credits, also with everything opened', { timeout: 90_000 }, async () => {
  const server = await startServer();
  const page = await chrome.open(`${server.url}/privacy.html`, { width: 1280, height: 800 });
  try {
    const wrong = await inspect(page, 'privacy');
    await page.run(() => { for (const part of document.querySelectorAll('details')) part.open = true; });
    wrong.push(...await inspect(page, 'privacy, opened'));
    await page.go(`${server.url}/attribution.html`);
    wrong.push(...await inspect(page, 'credits'));
    assert.deepEqual(wrong, []);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

});
