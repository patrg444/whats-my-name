// Removing a photo really deletes it, and a monthly pass outlives its photos until it is cancelled. Everything runs on the local storage and on the live server's code.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { madeUp } from '../src/people.js';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';
import { colours } from './measure.js';
import { AGREED, PORTAL, REVIEW_KEY, backends, openSite, photo as pictureOf } from './sites.js';

const OWNER = 'a'.repeat(32), SOMEBODY_ELSE = 'e'.repeat(32), CURATED = madeUp.people[0].id;
const player = number => number.toString(16).padStart(32, '0');
const MARK = 'only-this-photo-says-this';

const photo = (mark = MARK) => pictureOf(mark);

const both = (name, run) => {
  for (const backend of backends) test(`${name} (${backend})`, () => run(backend));
};

async function submit(site, { plan = 'single', name = 'Zebulon', ownerToken = OWNER, mark, aiConsent } = {}) {
  const { status, body } = await site.call('/api/profile/draft', { ownerToken, name, alsoRight: 'Zeb', plan, imageBase64: photo(mark), ...AGREED, aiConsent });
  assert.equal(status, 201, JSON.stringify(body));
  return body.id;
}
/** Paid for and approved, so players see it. */
async function goLive(site, id, subscription) {
  await site.pay(id, subscription);
  assert.equal((await site.approve(id)).status, 200);
}
const swap = (site, more) => site.call('/api/profile/swap', { ownerToken: OWNER, name: 'Zebulon', alsoRight: '', imageBase64: photo(), ...AGREED, ...more });
const remove = (site, id, ownerToken = OWNER) => site.call('/api/profile/remove', { id, ownerToken });
const guess = (site, person, number, typed = 'Osmira') => site.call('/api/guess', { person, player: player(number), guess: typed });
const dashboard = async site => (await site.call(`/api/profile?owner=${OWNER}`)).body;
const inPlay = async (site, id) => (await site.call('/api/people')).body.people.some(one => one.id === id);

both('removing a photo deletes the photo, the name and every guess about it, and nothing else', async backend => {
  const site = openSite(backend);
  try {
    const id = await submit(site), kept = await submit(site, { name: 'Quillon', ownerToken: SOMEBODY_ELSE });
    await goLive(site, id);
    await goLive(site, kept);
    for (const [person, number] of [[id, 1], [id, 2], [kept, 1], [CURATED, 1]]) assert.equal((await guess(site, person, number)).status, 200);
    const shown = await site.call(`/api/photo/${id}.jpg`);
    assert.equal(shown.status, 200);
    assert.equal(shown.headers.get('Cache-Control'), 'private, max-age=300');

    assert.equal((await remove(site, id, SOMEBODY_ELSE)).status, 404, 'only its owner can remove it');
    assert.equal(await inPlay(site, id), true);

    assert.deepEqual((await remove(site, id)).body, { removed: true, id });
    assert.deepEqual(site.rows('SELECT id FROM profiles').map(row => row.id), [kept]);
    assert.deepEqual(site.rows('SELECT person FROM guesses ORDER BY number').map(row => row.person), [kept, CURATED]);
    const [record] = site.rows('SELECT * FROM photo_records WHERE id = ?', id);
    assert.deepEqual([record.ended_as, record.reason, record.owner_token, record.replacement_due], ['removed', null, null, 0], 'the record that stays does not say whose it was');
    assert.equal(JSON.stringify(record).includes('Zeb'), false);
    assert.equal((await site.call(`/api/photo/${id}.jpg`)).status, 404);
    assert.equal((await site.call(`/api/person/${id}`)).status, 410, 'a shared link says that it was removed');
    assert.equal(await inPlay(site, id), false);
    assert.equal((await guess(site, id, 3)).status, 404);
    assert.deepEqual((await dashboard(site)).profiles, []);
    assert.equal((await remove(site, id)).status, 404, 'there is nothing left to remove');

    await site.pay(id);
    assert.equal(await inPlay(site, id), false, 'a payment notice that comes late or twice brings nothing back');
  } finally {
    site.close();
  }
});

test('nothing of a removed photo stays readable in the local database files', async () => {
  const site = openSite('local');
  const onDisk = text => [site.file, `${site.file}-wal`].some(file => existsSync(file) && readFileSync(file).includes(text));
  try {
    const id = await submit(site, { name: 'Zebulon' });
    await goLive(site, id);
    await guess(site, id, 1, 'Wrenlock');
    for (const text of [MARK, 'Zebulon', 'Wrenlock']) assert.equal(onDisk(text), true, `${text} is there before`);
    await remove(site, id);
    for (const text of [MARK, 'Zebulon', 'Wrenlock']) assert.equal(onDisk(text), false, `${text} is gone after`);
  } finally {
    site.close();
  }
});

both('a monthly pass outlives its photo, takes a new one, and ends when Stripe says it was cancelled', async backend => {
  const site = openSite(backend);
  try {
    assert.deepEqual((await dashboard(site)).pass, { active: false, manageUrl: PORTAL });
    assert.equal((await swap(site)).status, 403, 'no pass yet');

    const first = await submit(site, { plan: 'monthly' });
    assert.equal((await dashboard(site)).pass.active, false, 'not paid yet');
    await site.pay(first, 'sub_1');
    assert.equal((await dashboard(site)).pass.active, true);

    await remove(site, first);
    assert.deepEqual(site.rows('SELECT id FROM profiles'), []);
    assert.deepEqual(await dashboard(site), {
      open: true, plans: { singleConfigured: true, monthlyConfigured: true }, pass: { active: true, manageUrl: PORTAL }, replacementDue: false, notices: [], profiles: []
    });

    const { status, body: { id: second } } = await swap(site);
    assert.equal(status, 200);
    await site.approve(second);
    assert.equal(await inPlay(site, second), true);
    const { body: { id: third } } = await swap(site);
    await site.approve(third);
    assert.deepEqual([await inPlay(site, second), await inPlay(site, third)], [false, true], 'one photo is live at a time');
    assert.equal((await swap(site, { ownerToken: SOMEBODY_ELSE })).status, 403, 'a pass is only good for its owner');

    await site.endSubscription('sub_1');
    const after = await dashboard(site);
    assert.equal(after.pass.active, false);
    assert.deepEqual(after.profiles.map(({ id, status: now }) => [id, now]).sort(), [[second, 'paused'], [third, 'paused']].sort());
    assert.equal(await inPlay(site, third), false);
    assert.equal((await swap(site)).status, 403);
    site.restart();
    assert.equal((await dashboard(site)).pass.active, false, 'a restart does not bring a cancelled pass back');
  } finally {
    site.close();
  }
});

both('a payment notice that Stripe repeats brings back neither a swapped-out photo nor a cancelled pass', async backend => {
  const site = openSite(backend);
  try {
    const first = await submit(site, { plan: 'monthly' });
    await goLive(site, first, 'sub_1');
    const { body: { id: second } } = await swap(site);
    await site.approve(second);
    await site.pay(first, 'sub_1');
    assert.deepEqual([await inPlay(site, first), await inPlay(site, second)], [false, true]);

    await site.endSubscription('sub_1');
    await site.pay(first, 'sub_1');
    assert.equal(await inPlay(site, first), false);
    assert.equal((await dashboard(site)).pass.active, false);

    await site.pay(first, 'sub_2');
    assert.equal((await dashboard(site)).pass.active, true, 'a second subscription for the same photo is a pass of its own');
  } finally {
    site.close();
  }
});

/** The tables as they were before passes, with what that version left in them. */
function asBefore(db) {
  db.exec(`
    CREATE TABLE guesses (number INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, person TEXT NOT NULL, player TEXT NOT NULL, guessed_by TEXT NOT NULL,
      typed TEXT NOT NULL, exact TEXT NOT NULL, loose TEXT NOT NULL, vote INTEGER NOT NULL, is_right INTEGER NOT NULL, score REAL);
    CREATE UNIQUE INDEX one_vote_each ON guesses (person, player) WHERE vote = 1;
    CREATE TABLE profiles (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, owner_token TEXT NOT NULL, name TEXT NOT NULL, also_right TEXT NOT NULL DEFAULT '[]',
      plan TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', image_jpeg BLOB NOT NULL, stripe_session_id TEXT, stripe_customer_id TEXT, stripe_subscription_id TEXT, ai_priors TEXT);
  `);
  const add = db.prepare(`INSERT INTO profiles (id, created_at, updated_at, owner_token, name, plan, status, image_jpeg, stripe_subscription_id) VALUES (?, ?, ?, ?, 'Zebulon', ?, ?, ?, ?)`);
  const vote = db.prepare(`INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right) VALUES ('2026-12-01', ?, ?, 'player', 'Osmira', 'osmira', 'osmira', 1, 0)`);
  for (const [id, day, owner, plan, status, subscription] of [
    ['u_0000000000000001', '01', 1, 'monthly', 'removed', 'sub_removed_photo'],
    ['u_0000000000000002', '02', 2, 'monthly', 'paused', 'sub_swapped'],
    ['u_0000000000000003', '03', 2, 'monthly', 'active', 'sub_swapped'],
    ['u_0000000000000004', '04', 3, 'monthly', 'active', 'sub_cancelled'],
    ['u_0000000000000005', '05', 3, 'monthly', 'paused', 'sub_cancelled'],
    ['u_0000000000000006', '06', 4, 'single', 'active', null],
    ['u_0000000000000007', '07', 5, 'single', 'removed', null]
  ]) {
    add.run(id, `2026-12-${day}`, `2026-12-${day}`, player(owner), plan, status, Buffer.from(photo(), 'base64'), subscription);
    vote.run(id, player(90));
  }
  vote.run(CURATED, player(90));
}

both('opening an older database deletes what was only marked as removed, and keeps every subscription usable', async backend => {
  const site = openSite(backend, { prepare: asBefore });
  const has = async owner => (await site.call(`/api/profile?owner=${player(owner)}`)).body.pass.active;
  try {
    for (let opened = 1; opened <= 2; opened++) {
      const left = ['u_0000000000000002', 'u_0000000000000003', 'u_0000000000000004', 'u_0000000000000005', 'u_0000000000000006'];
      assert.deepEqual(site.rows('SELECT id FROM profiles ORDER BY id').map(row => row.id), left);
      assert.deepEqual(site.rows('SELECT person FROM guesses ORDER BY number').map(row => row.person), [...left, CURATED]);
      assert.deepEqual([await has(1), await has(2), await has(3), await has(4), await has(5)], [true, true, false, false, false]);
      const waiting = opened === 1 ? ['u_0000000000000003', 'u_0000000000000004', 'u_0000000000000006'] : ['u_0000000000000003', 'u_0000000000000004'];
      assert.deepEqual((await site.toCheck()).waiting.map(one => one.id), waiting, 'what was live without anybody checking it waits for approval');
      assert.equal(await inPlay(site, 'u_0000000000000006'), opened === 2);
      if (opened === 1) await site.approve('u_0000000000000006');
      site.restart();
    }
    assert.equal((await swap(site, { ownerToken: player(1) })).status, 200, 'somebody who pays but had removed their photo can add one again');
  } finally {
    site.close();
  }
});

both('the monthly pass is not offered or sold while there is nowhere to cancel it', async backend => {
  for (const link of ['', 'billing.stripe.com/p/login/no-https']) {
    const site = openSite(backend, { env: { STRIPE_PORTAL_LINK: link } });
    try {
      const { plans, pass } = await dashboard(site);
      assert.deepEqual([plans, pass], [{ singleConfigured: true, monthlyConfigured: false }, { active: false, manageUrl: null }]);
      const refused = await site.call('/api/profile/draft', { ownerToken: OWNER, name: 'Zebulon', plan: 'monthly', imageBase64: photo(), ...AGREED });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /monthly pass isn't available/);
      assert.deepEqual(site.rows('SELECT id FROM profiles'), []);
      await submit(site);
    } finally {
      site.close();
    }
  }
});

both('a guess that was still waiting for the AI when the photo was removed leaves nothing behind', async backend => {
  let answer, asked;
  const wasAsked = new Promise(yes => { asked = yes; });
  const ai = { run: async () => { throw new Error('Not available.'); } };
  const site = openSite(backend, { ai });
  try {
    const id = await submit(site, { aiConsent: true });
    await goLive(site, id);
    ai.run = () => { asked(); return new Promise(yes => { answer = yes; }); };
    const late = guess(site, id, 1);
    await wasAsked;
    await remove(site, id);
    answer({ response: JSON.stringify({ cohort: 'any', top: [{ name: 'Osmira', score: 20 }] }) });
    assert.equal((await late).status, 404);
    assert.deepEqual([site.rows('SELECT * FROM guesses'), site.rows('SELECT id FROM profiles')], [[], []]);
  } finally {
    site.close();
  }
});

test('the evaluation page offers, cancels and removes only what it really can', { skip: !process.env.CHROME, timeout: 60_000 }, async () => {
  const chrome = await openChrome();
  /** `use` gets a way to open the page afresh. `ready` has to be something that only shows once the dashboard has loaded. */
  const visit = async (env, use) => {
    const server = await startServer({ env: { STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly', REVIEW_KEY, ...env } });
    const open = async (ready, look) => {
      const page = await chrome.open(`${server.url}/evaluate.html#key=${OWNER}`);
      try {
        await page.until(ready);
        await look(page);
        assert.deepEqual(page.errors, []);
      } finally {
        await page.close();
      }
    };
    try { await use(open, server.votes); } finally { await server.close(); }
  };
  const addPhoto = (votes, plan, subscriptionId) => {
    const id = 'u_00000000000000aa';
    votes.createProfileDraft({ id, ownerToken: OWNER, name: 'Zebulon', alsoRight: [], plan, imageBytes: Buffer.from(photo(), 'base64') });
    votes.markPaid({ id, sessionId: 'cs_test', subscriptionId });
    votes.approvePhoto(id);
  };
  const hasCard = () => document.querySelector('#eval-list .eval-card') !== null, sellsMonthly = () => document.getElementById('monthly-plan').checkVisibility();
  const shown = page => page.run(() => {
    const text = id => document.getElementById(id).checkVisibility() ? document.getElementById(id).textContent.trim() : null;
    return {
      monthly: document.getElementById('monthly-plan').checkVisibility(),
      panel: document.getElementById('pass-panel').checkVisibility(),
      links: [...document.querySelectorAll('a[data-manage-pass]')].filter(link => link.checkVisibility()).map(link => link.href),
      cards: document.querySelectorAll('#eval-list .eval-card').length,
      title: text('builder-title'), button: text('submit-label'), banner: text('payment-banner'), copy: text('copy-key') !== null
    };
  });
  const legible = async (page, state) => {
    const wrong = [];
    for (const dark of [false, true]) for (const width of [320, 402, 768, 1280]) {
      await page.look({ width, height: 800, touch: width < 768, dark });
      await page.until(wide => innerWidth === wide, width);
      const where = `${state}, ${width} px${dark ? ' dark' : ''}`;
      if (await page.run(() => document.documentElement.scrollWidth > innerWidth + 1)) wrong.push(`${where}: it scrolls sideways`);
      const { contrast } = await page.run(colours);
      for (const [what, ratio] of Object.entries(contrast)) if (ratio < 4.5) wrong.push(`${where}: "${what}" contrast is ${ratio}:1`);
    }
    assert.deepEqual(wrong, []);
    await page.look({ width: 1280, height: 800, touch: false, dark: false });
    await page.until(() => innerWidth === 1280);
  };
  const press = async page => {
    await page.run(() => document.querySelector('.eval-actions .danger-btn').scrollIntoView({ block: 'center' }));
    await page.click('.eval-actions .danger-btn');
  };
  const buttonSays = page => page.run(() => document.querySelector('.eval-actions .danger-btn').textContent);
  const NEW = { title: 'What do strangers think your name is?', button: 'Send free photo for approval →' };

  try {
    await visit({}, async (open, votes) => {
      addPhoto(votes, 'single', null);
      await open(hasCard, async page => assert.deepEqual(await shown(page), { monthly: false, panel: false, links: [], cards: 1, ...NEW, banner: null, copy: true }));
    });

    await visit({ STRIPE_PORTAL_LINK: PORTAL }, async (open, votes) => {
      await open(sellsMonthly, async page => {
        assert.deepEqual(await shown(page), { monthly: true, panel: false, links: [PORTAL], cards: 0, ...NEW, banner: null, copy: false });
        await legible(page, 'before buying');
      });

      addPhoto(votes, 'monthly', 'sub_1');
      await open(hasCard, async page => {
        const live = { monthly: false, panel: true, links: [PORTAL, PORTAL], cards: 1, title: 'Swap your active Unlimited Pass photo', button: 'Send a swap for approval (Included) →', banner: null, copy: true };
        assert.deepEqual(await shown(page), live);

        await page.cut('*/api/profile/remove');
        await press(page);
        assert.equal(await buttonSays(page), 'Click again to delete photo and report');
        await press(page);
        await page.until(() => document.querySelector('.eval-card .form-error').checkVisibility());
        assert.equal(await page.run(() => document.querySelector('.eval-card .form-error').textContent), "This photo wasn't deleted. Check your connection and try again.");
        assert.equal(await buttonSays(page), 'Remove photo');
        assert.deepEqual([await shown(page), votes.ownerEvaluations(OWNER).length], [live, 1], 'a removal that failed says so and changes nothing');
        page.errors.length = 0;
        await legible(page, 'after a removal that failed');

        await page.cut();
        await press(page);
        await press(page);
        await page.until(() => document.getElementById('payment-banner').checkVisibility());
        assert.deepEqual(await shown(page), {
          monthly: false, panel: true, links: [PORTAL, PORTAL], cards: 0, title: 'Add a photo to your Unlimited Pass', button: 'Send photo for approval (Included) →',
          banner: 'Photo and report deleted. Your Unlimited Pass is still active, and you can cancel it below.', copy: true
        });
        assert.deepEqual(votes.ownerEvaluations(OWNER), []);
        await legible(page, 'after a removal');
      });

      votes.pauseSubscription('sub_1');
      await open(sellsMonthly, async page => assert.deepEqual(await shown(page), { monthly: true, panel: false, links: [PORTAL], cards: 0, ...NEW, banner: null, copy: false }));
    });
  } finally {
    await chrome.close();
  }
});
