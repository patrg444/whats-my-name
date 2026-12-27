// Players see no submitted photo before somebody has approved it. The rules run on the local storage and on the live server's code, and the pages in a browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';
import { colours } from './measure.js';
import { AGREED, PORTAL, REVIEW_KEY, backends, bearer, openSite, photo } from './sites.js';

const OWNER = 'a'.repeat(32), SOMEBODY_ELSE = 'e'.repeat(32), PICTURE = photo('a picture ');
const player = number => number.toString(16).padStart(32, '0');
const both = (name, run) => {
  for (const backend of backends) test(`${name} (${backend})`, () => run(backend));
};

const draft = (site, more) => site.call('/api/profile/draft', { ownerToken: OWNER, name: 'Zebulon', alsoRight: 'Zeb', plan: 'free', imageBase64: PICTURE, ...AGREED, ...more });
const swap = (site, more) => site.call('/api/profile/swap', { ownerToken: OWNER, name: 'Zebulon', imageBase64: PICTURE, ...AGREED, ...more });
const remove = (site, id, ownerToken = OWNER) => site.call('/api/profile/remove', { id, ownerToken });
const guess = (site, person, number = 1, typed = 'Osmira') => site.call('/api/guess', { person, player: player(number), guess: typed });
const dashboard = async (site, owner = OWNER) => (await site.call(`/api/profile?owner=${owner}`)).body;
async function sent(site, more) {
  const { status, body } = await draft(site, more);
  assert.equal(status, 201, JSON.stringify(body));
  return body.id;
}
/** Every way a player could come across a photo. */
async function seen(site, id) {
  const decks = await Promise.all(['', '?mode=daily'].map(mode => site.call(`/api/people${mode}`)));
  return {
    decks: decks.map(({ body }) => body.people.some(one => one.id === id)),
    link: (await site.call(`/api/person/${id}`)).status, guess: (await guess(site, id)).status, photo: (await site.call(`/api/photo/${id}.jpg`)).status
  };
}
const HIDDEN = { decks: [false, false], link: 404, guess: 404, photo: 404 };
const UNLISTED = { decks: [false, false], link: 200, guess: 200, photo: 200 };
const SHOWN = { decks: [true, true], link: 200, guess: 200, photo: 200 };

both('unlisted friend links work while in review, while public decks strictly require human approval', async backend => {
  const site = openSite(backend);
  try {
    const free = await sent(site), paid = await sent(site, { plan: 'single' }), first = await sent(site, { plan: 'monthly' });
    assert.deepEqual((await site.toCheck()).waiting.map(one => one.id), [free], 'the others are not paid for yet');
    for (const id of [paid, first]) assert.deepEqual(await seen(site, id), HIDDEN, 'pending photos stay completely hidden');
    await site.pay(paid);
    await site.pay(first, 'sub_1');
    assert.deepEqual((await dashboard(site)).profiles.map(one => one.status), ['review', 'review', 'review']);
    for (const id of [free, paid, first]) {
      assert.deepEqual(await seen(site, id), UNLISTED);
      const personRes = await site.call(`/api/person/${id}`);
      assert.equal(personRes.headers.get('X-Robots-Tag'), 'noindex');
      assert.equal(personRes.headers.get('Cache-Control'), 'no-store');
      assert.equal(personRes.body.unlisted, true);
      const photoRes = await site.call(`/api/photo/${id}.jpg`);
      assert.equal(photoRes.headers.get('X-Robots-Tag'), 'noindex');
      assert.equal(photoRes.headers.get('Cache-Control'), 'no-store');
      assert.equal((await site.approve(id)).status, 200);
      assert.deepEqual(await seen(site, id), SHOWN);
      assert.equal((await site.approve(id)).status, 404, 'it is no longer waiting');
    }

    const { body: { id: second } } = await swap(site);
    assert.deepEqual([await seen(site, second), await seen(site, first)], [UNLISTED, SHOWN], 'the photo that is live stays live until the next one is approved');
    const again = await swap(site);
    assert.deepEqual([again.status, /still waiting/.test(again.body.error)], [409, true]);
    await site.approve(second);
    assert.deepEqual([(await seen(site, second)).link, (await seen(site, first)).link], [200, 404]);

    const { body: { id: third } } = await swap(site);
    await site.endSubscription('sub_1');
    assert.deepEqual(await seen(site, third), HIDDEN, 'a cancelled pass pauses its waiting photo too');
    assert.equal((await site.approve(third)).status, 404, 'a cancelled pass puts nothing new live');
    assert.deepEqual(site.rows('SELECT person FROM guesses WHERE person = ?', third), []);
  } finally {
    site.close();
  }
});

both('pending and quarantined photos stay restricted to owner and reviewer, while unlisted review photos serve with no-store', async backend => {
  const site = openSite(backend);
  const open = async (id, key) => (await site.call(`/api/photo/${id}.jpg`, undefined, key && bearer(key))).status;
  try {
    const unpaid = await sent(site, { plan: 'single' }), waiting = await sent(site);
    assert.deepEqual([await open(unpaid), await open(unpaid, SOMEBODY_ELSE), await open(unpaid, 'x'), await open(unpaid, OWNER), await open(unpaid, REVIEW_KEY)], [404, 404, 404, 200, 200]);
    assert.deepEqual([await open(waiting), await open(waiting, SOMEBODY_ELSE), await open(waiting, OWNER), await open(waiting, REVIEW_KEY)], [200, 200, 200, 200]);
    const own = await site.call(`/api/photo/${waiting}.jpg`, undefined, bearer(OWNER));
    assert.equal(own.headers.get('Cache-Control'), 'no-store');
    assert.equal(own.headers.get('X-Robots-Tag'), 'noindex');
    assert.deepEqual(Buffer.from(own.body).toString('base64'), PICTURE);
    await site.call('/api/report', { id: waiting, player: player(88), reason: 'unclear' });
    assert.deepEqual([await open(waiting), await open(waiting, SOMEBODY_ELSE), await open(waiting, OWNER), await open(waiting, REVIEW_KEY)], [404, 404, 200, 200]);
    assert.equal(await open('u_0000000000000000', REVIEW_KEY), 404);
  } finally {
    site.close();
  }
});

both('a photo that is not approved is deleted with its guesses, and its sender is told why', async backend => {
  const site = openSite(backend);
  try {
    const waiting = await sent(site), live = await sent(site, { name: 'Quillon' });
    assert.equal((await draft(site)).status, 429, 'photos that are waiting count towards the two free ones');
    await site.approve(live);
    await guess(site, live);

    for (const reason of ['', 'because', 'constructor', undefined, 7]) assert.equal((await site.reject(waiting, reason ?? null)).status, 400);
    assert.equal((await site.reject(waiting, 'not-you')).status, 200);
    assert.equal((await site.reject(live, 'unsuitable')).status, 200, 'one that was approved by mistake can be taken down');
    assert.deepEqual([site.rows('SELECT id FROM profiles'), site.rows('SELECT person FROM guesses')], [[], []]);
    assert.equal(/zeb|quillon/i.test(JSON.stringify(site.rows('SELECT * FROM photo_records'))), false);
    assert.equal((await site.reject(waiting)).status, 404);
    assert.equal((await site.call(`/api/person/${live}`)).status, 404, 'only its owner is told');

    const { notices } = await dashboard(site);
    assert.deepEqual(notices.map(({ id, reason, wasLive, replacement }) => ({ id, reason, wasLive, replacement })).sort((a, b) => a.wasLive - b.wasLive), [
      { id: waiting, reason: 'it may not be a photo of you', wasLive: false, replacement: false },
      { id: live, reason: "the photo or the name isn't suitable for this game", wasLive: true, replacement: false }
    ]);
    assert.deepEqual((await dashboard(site, SOMEBODY_ELSE)).notices, []);

    assert.equal((await remove(site, waiting, SOMEBODY_ELSE)).status, 404);
    assert.equal((await remove(site, waiting)).status, 200, 'the message can be dismissed');
    assert.deepEqual((await dashboard(site)).notices.map(one => one.id), [live]);
    assert.deepEqual(site.rows('SELECT owner_token FROM photo_records WHERE id = ?', waiting), [{ owner_token: null }], 'and nothing says whose it was any more');
    await sent(site);
    await sent(site);
  } finally {
    site.close();
  }
});

both('whoever paid for a photo that was never shown can send another one, once', async backend => {
  const site = openSite(backend);
  const pick = async () => { const { replacementDue, notices } = await dashboard(site); return [replacementDue, notices.map(one => one.replacement)]; };
  try {
    const first = await sent(site, { plan: 'single' });
    await site.pay(first);
    await site.reject(first, 'unclear');
    assert.deepEqual(await pick(), [true, [true]]);
    assert.equal((await remove(site, first)).status, 404, 'the message stays while it is still good for a photo');

    const { body: second } = await draft(site, { plan: 'single' });
    assert.deepEqual([second.status, second.checkoutUrl], ['review', null]);
    assert.deepEqual(await pick(), [false, []]);
    assert.equal((await draft(site, { plan: 'single' })).body.status, 'pending', 'the next one has to be paid for again');

    await remove(site, second.id);
    assert.deepEqual(await pick(), [true, []], 'its owner took it back before anybody saw it');
    const { body: third } = await draft(site, { plan: 'single' });
    await site.approve(third.id);
    await remove(site, third.id);
    assert.deepEqual(await pick(), [false, []], 'this one was live');

    await site.reject(await sent(site));
    assert.deepEqual(await pick(), [false, [false]], 'a free one is not owed anything');
  } finally {
    site.close();
  }
});

both('no photo is taken without agreeing to the wording on the page, and what was agreed is kept', async backend => {
  const site = openSite(backend);
  try {
    for (const wrong of [{ consent: undefined }, { consent: false }, { consent: 'yes' }, { consentVersion: undefined }, { consentVersion: '2020-01-01' }]) {
      for (const plan of ['free', 'single', 'monthly']) assert.equal((await draft(site, { plan, ...wrong })).status, 400);
      assert.equal((await swap(site, wrong)).status, 400);
    }
    assert.deepEqual([site.rows('SELECT id FROM profiles'), site.rows('SELECT id FROM photo_records')], [[], []]);

    const plain = await sent(site), withAi = await sent(site, { aiConsent: true });
    const kept = id => site.rows('SELECT consent_version, consented_at, ai_ok, approved_at FROM photo_records WHERE id = ?', id)[0];
    assert.deepEqual([kept(plain).consent_version, kept(plain).ai_ok, kept(withAi).ai_ok], [AGREED.consentVersion, 0, 0]);
    assert.ok(Math.abs(Date.parse(kept(plain).consented_at) - Date.now()) < 60_000);
    await site.approve(plain);
    assert.ok(Date.parse(kept(plain).approved_at) >= Date.parse(kept(plain).consented_at));
    assert.deepEqual((await site.toCheck()).waiting.map(({ id, ai }) => [id, ai]), [[withAi, false]]);
  } finally {
    site.close();
  }
});

both('submitted photos never call Workers AI on approval or guess even if aiConsent is sent', async backend => {
  let asked = 0;
  const ai = { run: async () => { asked += 1; return { response: JSON.stringify({ cohort: 'neutral', top: [{ name: 'Osmira', score: 21 }] }) }; } };
  const site = openSite(backend, { ai });
  try {
    const no = await sent(site), yes = await sent(site, { aiConsent: true }), paid = await sent(site, { plan: 'single', aiConsent: true });
    await site.pay(paid);
    assert.equal(asked, 0, 'nothing is sent while they wait');
    await site.approve(no);
    assert.deepEqual([(await guess(site, no)).body.source, asked], ['unavailable', 0]);
    await site.approve(yes);
    assert.equal(asked, 0, 'Workers AI is never called on approval');
    const { body } = await guess(site, yes);
    assert.deepEqual([body.source, body.score, asked], ['unavailable', null, 0], 'community-only results below minVotes');
    await site.reject(paid);
    assert.equal(asked, 0);
  } finally {
    site.close();
  }
});

both('an estimate made before anybody was asked is not used', async backend => {
  const site = openSite(backend, { prepare: db => {
    db.exec(`CREATE TABLE profiles (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, owner_token TEXT NOT NULL, name TEXT NOT NULL, also_right TEXT NOT NULL DEFAULT '[]',
      plan TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', image_jpeg BLOB NOT NULL, stripe_session_id TEXT, stripe_customer_id TEXT, stripe_subscription_id TEXT, ai_priors TEXT)`);
    db.prepare(`INSERT INTO profiles (id, created_at, updated_at, owner_token, name, plan, status, image_jpeg, ai_priors) VALUES ('u_0000000000000001', '2026-12-01', '2026-12-01', ?, 'Zebulon', 'single', 'pending', ?, ?)`)
      .run(OWNER, Buffer.from(PICTURE, 'base64'), JSON.stringify({ cohort: 'neutral', top: [{ name: 'Osmira', score: 21 }] }));
  } });
  try {
    await site.pay('u_0000000000000001');
    const [{ agreedAt, ai }] = (await site.toCheck()).waiting;
    assert.deepEqual([agreedAt, ai], [null, false]);
    await site.approve('u_0000000000000001');
    assert.equal((await guess(site, 'u_0000000000000001')).body.source, 'unavailable');
  } finally {
    site.close();
  }
});

both('without a review key that is hard to guess, no photos are taken and nobody can approve any', async backend => {
  for (const key of ['', 'nineteen-characters']) {
    const site = openSite(backend, { env: { REVIEW_KEY: key } });
    try {
      assert.equal((await dashboard(site)).open, false);
      for (const reply of [await draft(site), await draft(site, { plan: 'single' }), await swap(site)]) assert.deepEqual([reply.status, /not taking new photos/.test(reply.body.error)], [503, true]);
      assert.deepEqual(site.rows('SELECT id FROM profiles'), []);
      for (const given of [undefined, '', key]) assert.equal((await site.call('/api/review', undefined, given === undefined ? {} : bearer(given))).status, 503);
      assert.equal((await site.call('/api/people')).status, 200, 'the game goes on');
    } finally {
      site.close();
    }
  }
  const site = openSite(backend);
  try {
    const id = await sent(site);
    for (const headers of [{}, bearer(''), bearer('wrong'), bearer(OWNER), bearer(`${REVIEW_KEY}x`), { Authorization: `Basic ${REVIEW_KEY}` }]) {
      assert.equal((await site.call('/api/review', undefined, headers)).status, 401);
      assert.equal((await site.call('/api/review', { id, decision: 'approve' }, headers)).status, 401);
    }
    assert.deepEqual(await seen(site, id), UNLISTED);
    assert.equal((await site.call('/api/review', { id: 'c01', decision: 'approve' }, bearer(REVIEW_KEY))).status, 400);
    assert.equal((await site.call('/api/review', 'not json', bearer(REVIEW_KEY))).status, 400);
  } finally {
    site.close();
  }
});

/** The pages in a browser, with a drawn shape as the photo. `use` gets the site and a way to open pages on it. */
async function onPages(env, use) {
  const chrome = await openChrome();
  const server = await startServer({ env: { REVIEW_KEY, STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly', STRIPE_PORTAL_LINK: PORTAL, ...env } });
  const opened = [];
  const open = async path => {
    const page = await chrome.open(`${server.url}${path}`);
    opened.push(page);
    return page;
  };
  try {
    const blank = await open('/privacy.html');
    const shape = await blank.run(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 1000 }), draw = canvas.getContext('2d');
      draw.fillStyle = '#7dd3fc'; draw.fillRect(0, 0, 800, 1000);
      draw.fillStyle = '#1e3a8a'; draw.beginPath(); draw.arc(400, 430, 220, 0, 7); draw.fill();
      return canvas.toDataURL('image/jpeg', 0.8);
    });
    let count = 0;
    /** A photo that is waiting for approval. */
    const waiting = ({ plan = 'free', name = 'Zebulon', alsoRight = [], ai = false, ownerToken = OWNER, subscriptionId = null } = {}) => {
      const id = `u_${(++count).toString(16).padStart(16, '0')}`;
      server.votes.saveConsent({ id, version: AGREED.consentVersion, ai });
      server.votes.createProfileDraft({ id, ownerToken, name, alsoRight, plan, imageBytes: Buffer.from(shape.split(',')[1], 'base64') });
      server.votes.markPaid({ id, sessionId: 'cs_test', subscriptionId });
      return id;
    };
    await use({ server, open, waiting, shape });
    for (const page of opened) assert.deepEqual(page.errors, []);
  } finally {
    await chrome.close();
    await server.close();
  }
}
/** Nothing sticks out sideways, every button is big enough to press and every word can be read, on phones and desktops, light and dark. */
async function legible(page, state) {
  const wrong = [];
  for (const dark of [false, true]) for (const width of [320, 390, 768, 1280]) {
    await page.look({ width, height: 844, touch: width < 768, dark });
    await page.until(wide => innerWidth === wide, width);
    const where = `${state}, ${width} px${dark ? ' dark' : ''}`;
    if (await page.run(() => document.documentElement.scrollWidth > innerWidth + 1)) wrong.push(`${where}: it scrolls sideways`);
    const small = await page.run(() => [...document.querySelectorAll('button, select, .nav-pill, .action-link-btn')].filter(one => one.checkVisibility())
      .filter(one => { const { width: w, height: h } = one.getBoundingClientRect(); return w < 43.5 || h < 43.5; }).map(one => one.textContent.trim().slice(0, 30)));
    if (small.length) wrong.push(`${where}: too small to press: ${small}`);
    for (const [what, ratio] of Object.entries((await page.run(colours)).contrast)) if (ratio < 4.5) wrong.push(`${where}: "${what}" contrast is ${ratio}:1`);
  }
  assert.deepEqual(wrong, []);
  await page.look({ width: 1280, height: 800, touch: false, dark: false });
  await page.until(() => innerWidth === 1280);
}
const press = async (page, selector) => {
  await page.run(css => document.querySelector(css).scrollIntoView({ block: 'center', behavior: 'instant' }), selector);
  await page.click(selector);
};
const says = (page, selector) => page.run(css => { const one = document.querySelector(css); return one?.checkVisibility() ? one.textContent.trim() : null; }, selector);
const inBrowser = { skip: !process.env.CHROME, timeout: 60_000 };

test('the review page opens with the key only, and approves, turns down and takes down photos', inBrowser, () => onPages({}, async ({ server, open, waiting }) => {
  const first = waiting({ name: 'Zebulon', alsoRight: ['Zeb'], ai: true }), second = waiting({ name: 'Quillon', plan: 'single', ownerToken: SOMEBODY_ELSE });
  const page = await open('/review.html');
  const status = id => server.votes.profileStatus(id);
  const enter = async key => { await page.run(value => { document.getElementById('review-key').value = value; }, key); await press(page, '#key-form button'); };
  await page.until(() => document.getElementById('key-section').checkVisibility());
  assert.equal(await page.focused(), 'review-key');
  await enter('not the key');
  await page.until(() => document.getElementById('key-error').checkVisibility());
  assert.equal(await says(page, '#key-error'), "That key isn't right.");
  assert.equal(await says(page, '#queue'), null);
  await enter('a-wrong-key-that-is-long-enough');
  await page.until(() => document.getElementById('review-key').value === '' && document.getElementById('key-error').checkVisibility());
  page.errors.length = 0;                                  // the browser notes that the wrong key was refused
  await legible(page, 'asking for the key');

  await enter(REVIEW_KEY);
  await page.until(() => document.querySelectorAll('#waiting-list .review-card').length === 2);
  await page.until(() => [...document.querySelectorAll('#waiting-list img')].every(image => image.naturalWidth === 800));
  assert.deepEqual([await says(page, '#waiting-title'), await says(page, '#live-title'), await says(page, '#live-list')], ['Waiting for approval (2)', 'Live now (0)', 'No submitted photos are live.']);
  const facts = await says(page, '#waiting-list .review-card');
  for (const fact of ['Free', 'Zebulon', 'Also accepted: Zeb', "confirmed it's their own photo"]) assert.ok(facts.includes(fact), fact);
  assert.equal(facts.includes('Wants an AI estimate') || facts.includes('No AI estimate'), false);
  assert.deepEqual(await page.run(() => [location.search, location.hash, Object.keys(localStorage)]), ['', '', []], 'the key is neither in the address nor kept for good');
  await legible(page, 'two waiting');

  await press(page, '#waiting-list .review-card button.primary');
  await page.until(() => document.getElementById('news').checkVisibility());
  assert.equal(await says(page, '#news'), "Zebulon's photo is live.");
  assert.deepEqual([status(first), status(second), await page.focused()], ['active', 'review', 'waiting-title']);

  await press(page, '#waiting-list .eval-actions button.secondary');
  assert.equal(await page.focused(), `reason-${second}`);
  assert.ok((await says(page, '#waiting-list .review-reasons')).includes('without paying again'));
  await press(page, '#waiting-list .danger-btn');
  assert.equal(await says(page, '#waiting-list .form-error'), 'Choose a reason first.');
  assert.equal(status(second), 'review');
  await legible(page, 'choosing a reason');
  await page.run(() => { document.querySelector('#waiting-list select').value = 'unclear'; });
  await page.cut('*/api/review');
  await press(page, '#waiting-list .danger-btn');
  await page.until(() => document.querySelector('#waiting-list .form-error')?.textContent.startsWith("That didn't go through"));
  assert.equal(status(second), 'review', 'a decision that did not arrive says so and changes nothing');
  await page.cut();
  page.errors.length = 0;
  await press(page, '#waiting-list .danger-btn');
  await page.until(() => document.getElementById('news').textContent.startsWith('Quillon'));
  assert.deepEqual([status(second), await says(page, '#waiting-list')], [null, 'No photos are waiting.']);

  await press(page, '#live-list .eval-actions button.secondary');
  assert.equal(await page.run(() => document.querySelector('#live-list button.primary')), null, 'what is live needs no approval');
  await page.run(() => { document.querySelector('#live-list select').value = 'not-you'; });
  await press(page, '#live-list .danger-btn');
  await page.until(() => document.getElementById('live-title').textContent === 'Live now (0)');
  assert.equal(status(first), null);

  const later = waiting({ name: 'Osmira' });
  await press(page, '#refresh');
  await page.until(() => document.querySelectorAll('#waiting-list .review-card').length === 1);
  server.votes.removeProfile({ id: later, ownerToken: OWNER });
  await press(page, '#waiting-list button.primary');
  await page.until(() => document.getElementById('news').textContent === "Osmira's photo was already gone.");
  page.errors.length = 0;

  await press(page, '#lock');
  assert.deepEqual(await page.run(() => [document.getElementById('queue').checkVisibility(), sessionStorage.length]), [false, 0]);
}));

test('the review page says so when there is no key on the server yet', inBrowser, () => onPages({ REVIEW_KEY: '' }, async ({ open }) => {
  const page = await open('/review.html');
  await page.until(() => document.getElementById('key-section').checkVisibility());
  await page.run(() => { document.getElementById('review-key').value = 'anything'; });
  await press(page, '#key-form button');
  await page.until(() => document.getElementById('key-error').checkVisibility());
  assert.match(await says(page, '#key-error'), /not set up yet/);
  page.errors.length = 0;

  const closed = await open('/evaluate.html');
  await closed.until(() => !document.getElementById('eval-form').checkVisibility());
  assert.equal(await says(closed, '#builder-lede'), "We're not taking new photos right now. Please check back soon.");
  assert.equal(await says(closed, '#photo-guidelines'), null);
}));

test("the owner's pages follow a photo from sending it to approval, or say why it is gone", inBrowser, () => onPages({}, async ({ server, open, waiting, shape }) => {
  const page = await open(`/evaluate.html#key=${OWNER}`);
  const labels = () => page.run(() => [...document.querySelectorAll('#eval-list .eval-card')].map(card => [card.querySelector('.status-chip').textContent, card.querySelectorAll('button').length]));
  const again = async ready => { await press(page, '#refresh-evals'); await page.until(ready); };
  await page.until(() => document.getElementById('monthly-plan').checkVisibility());
  assert.equal(await page.run(() => document.getElementById('consent-box').checked), false, 'nothing is ticked for them');
  assert.equal(await page.run(() => document.getElementById('consent-text').textContent.length > 40), true);

  await page.run(async picture => {
    const files = new DataTransfer(), input = document.getElementById('photo-input');
    const bytes = Uint8Array.from(atob(picture.split(',')[1]), letter => letter.charCodeAt(0));   // the page may not fetch a data address
    files.items.add(new File([bytes], 'shape.jpg', { type: 'image/jpeg' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
    document.getElementById('real-name').value = 'Zebulon';
  }, shape);
  await page.until(() => document.getElementById('crop-empty').hidden);
  await press(page, '#submit-btn');
  assert.equal(await says(page, '#form-error'), 'Please tick the first box to agree before continuing.');
  await press(page, '#consent-box');
  await press(page, '#submit-btn');
  await page.until(() => document.getElementById('free-success').checkVisibility() && document.querySelector('#eval-list img')?.naturalWidth === 800);
  assert.match(await says(page, '#free-success h2'), /friend link is ready/i);
  assert.match(await says(page, '#free-guess-url'), /\/guess\/u_[0-9a-f]{16}$/);
  assert.deepEqual(await labels(), [['Friend link live · Public review', 2]], 'friend link can be shared right away');
  const { waiting: [mine] } = { waiting: server.votes.photosToCheck('review') };
  assert.deepEqual([mine.name, mine.ai], ['Zebulon', false]);
  await legible(page, 'one waiting');

  const results = await open(`/results/${mine.id}#key=${OWNER}`);
  await results.until(() => document.querySelector('#results-panel img')?.naturalWidth === 800);
  assert.deepEqual(await results.run(() => [...document.querySelectorAll('#results-panel .status-chip')].map(chip => chip.textContent)), ['Friend link live · Public review', 'Free Community']);
  assert.equal(await results.run(() => Boolean(document.querySelector('#results-panel button.primary'))), true, 'friend share button is available while in review');
  await legible(results, 'results of one waiting');

  server.votes.approvePhoto(mine.id);
  await again(() => document.querySelector('#eval-list .status-chip').textContent.includes('Live'));
  assert.deepEqual(await labels(), [['● Live in rotation', 2]]);

  server.votes.rejectPhoto(mine.id, 'not-you');
  await again(() => document.querySelector('#notices .notice') !== null);
  assert.match(await says(page, '#notices .notice p'), /^Your photo was taken down because it may not be a photo of you\. We deleted it on .+\d{4}\.$/);
  await results.go(`${server.url}/results/${mine.id}?again#key=${OWNER}`);
  await results.until(() => document.getElementById('results-not-found').checkVisibility());
  assert.match(await says(results, '#not-found-copy'), /may not be a photo of you/);
  await legible(page, 'one taken down');
  await press(page, '#notices button');
  await page.until(() => !document.getElementById('notices').checkVisibility());

  const paid = waiting({ plan: 'single' });
  server.votes.rejectPhoto(paid, 'group');
  const back = await open(`/evaluate.html#key=${OWNER}`);
  await back.until(() => document.getElementById('replacement-note').checkVisibility());
  assert.match(await says(back, '#notices .notice'), /^Your photo wasn't approved because it shows more than one person\. .* You can send another one without paying again\.$/);
  assert.equal(await says(back, '#submit-label'), 'Send photo for approval (Already paid) →');
  await legible(back, 'one to replace');

  waiting({ plan: 'monthly', ownerToken: SOMEBODY_ELSE, subscriptionId: 'sub_1' });
  const holder = await open(`/evaluate.html?paid=1#key=${SOMEBODY_ELSE}`);
  await holder.until(() => document.getElementById('payment-banner').textContent.startsWith('Payment confirmed'));
  assert.equal(await says(holder, '#builder-title'), 'Your Unlimited Pass photo is waiting for approval');
  assert.equal(await says(holder, '#eval-form'), null, 'one photo of a pass is checked at a time');
  await legible(holder, 'a pass with a photo waiting');
}));

test('reported and quarantined photos show a Reported chip and reason summary on /review.html and can be approved or rejected', inBrowser, () => onPages({}, async ({ server, open, waiting }) => {
  const reportedReview = waiting({ name: 'Zebulon' });
  const reportedActive = waiting({ name: 'Quillon', ownerToken: SOMEBODY_ELSE });
  server.votes.approvePhoto(reportedActive);
  server.votes.reportPhoto({ id: reportedReview, reporter: player(55), reason: 'unclear' });
  server.votes.reportPhoto({ id: reportedActive, reporter: player(56), reason: 'group' });

  const page = await open('/review.html');
  await page.until(() => document.getElementById('key-section').checkVisibility());
  await page.run(value => { document.getElementById('review-key').value = value; }, REVIEW_KEY);
  await press(page, '#key-form button');
  await page.until(() => document.querySelectorAll('#waiting-list .review-card').length === 1 && document.querySelectorAll('#live-list .review-card').length === 1);

  const reviewCards = await page.run(() => ({
    waitingChips: [...document.querySelectorAll('#waiting-list .review-card .status-chip')].map(el => el.textContent.trim()),
    waitingReportText: document.querySelector('#waiting-list .review-card .review-report-box')?.innerText ?? '',
    liveChips: [...document.querySelectorAll('#live-list .review-card .status-chip')].map(el => el.textContent.trim()),
    liveReportText: document.querySelector('#live-list .review-card .review-report-box')?.innerText ?? ''
  }));
  assert.deepEqual(reviewCards.waitingChips, ['Reported', 'Paused from friend link', 'Free']);
  assert.ok(reviewCards.waitingReportText.includes("your face isn't clear enough to guess from (1)"), reviewCards.waitingReportText);
  assert.deepEqual(reviewCards.liveChips, ['Reported', 'Free']);
  assert.ok(reviewCards.liveReportText.includes('it shows more than one person (1)'), reviewCards.liveReportText);
  await legible(page, 'reported cards');

  // Moderator approves the quarantined portrait -> moves to Live now and clears reports
  await press(page, '#waiting-list .review-card button.primary');
  await page.until(() => document.querySelectorAll('#live-list .review-card').length === 2);
  assert.equal(server.votes.profileStatus(reportedReview), 'active');

  // Moderator rejects the reported live portrait (Quillon) -> removed cleanly
  const targetSelector = `#live-list .review-card:has(select#reason-${reportedActive})`;
  await press(page, `${targetSelector} .eval-actions button.secondary`);
  await page.run(sel => { document.querySelector(`${sel} select`).value = 'group'; }, targetSelector);
  await press(page, `${targetSelector} .danger-btn`);
  await page.until(() => document.querySelectorAll('#live-list .review-card').length === 1);
  assert.equal(server.votes.profileStatus(reportedActive), null);
}));
