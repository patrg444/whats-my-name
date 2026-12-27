// Removing a photo really deletes it, and a monthly pass outlives its photos until it is cancelled. Everything runs on the local storage and on the live server's code.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { madeUp } from '../src/people.js';
import { startServer } from '../src/server.js';
import { openVotes } from '../src/votes.js';
import { openDurableVotes } from '../src/worker.js';
import { openChrome } from './chrome.js';
import { colours } from './measure.js';
import { AGREED, MENS_NAMES, PORTAL, REVIEW_KEY, backends, eventually, madeUpModel, openSite, photo as pictureOf } from './sites.js';

const OWNER = 'a'.repeat(32), SOMEBODY_ELSE = 'e'.repeat(32), CURATED = madeUp.people[0].id;
const player = number => number.toString(16).padStart(32, '0');
const MARK = 'only-this-photo-says-this';

const photo = (mark = MARK) => pictureOf(mark);

const both = (name, run) => {
  for (const backend of backends) test(`${name} (${backend})`, () => run(backend));
};

async function submit(site, { plan = 'single', name = 'Zebulon', ownerToken = OWNER, mark, aiConsent, mlConsent } = {}) {
  const { status, body } = await site.call('/api/profile/draft', {
    ownerToken, name, alsoRight: 'Zeb', plan, imageBase64: photo(mark), ...AGREED, aiConsent,
    ...(mlConsent !== undefined ? { mlConsent } : {})
  });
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

both('removing a photo leaves nothing behind, also not the names that the model estimated for it', async backend => {
  const model = madeUpModel();
  const site = openSite(backend, { ai: model });
  const estimated = () => site.rows('SELECT ai_priors FROM profiles')[0]?.ai_priors ?? '';
  try {
    const id = await submit(site);
    assert.deepEqual([site.rows('SELECT ai_ok FROM photo_records WHERE id = ?', id)[0].ai_ok, model.asked.length], [1, 0], 'agreed to, but nothing goes while the photo waits');
    await goLive(site, id);
    assert.equal(await eventually(() => estimated().includes('Daniel')), true);
    const g = await guess(site, id, 1);
    assert.equal(g.status, 200);
    assert.deepEqual([g.body.source, g.body.same, g.body.topGuessesSource], ['estimate', null, 'estimate']);
    assert.deepEqual(g.body.topGuesses, MENS_NAMES);
    assert.equal('calibrated' in g.body, false);
    assert.equal(model.asked.length, 1);

    await remove(site, id);
    assert.deepEqual([site.rows('SELECT * FROM guesses'), site.rows('SELECT id FROM profiles')], [[], []]);
    for (const { name } of site.rows("SELECT name FROM sqlite_master WHERE type = 'table'")) {
      assert.equal(JSON.stringify(site.rows(`SELECT * FROM "${name}"`)).includes('Daniel'), false, `${name} still holds the estimate`);
    }
  } finally {
    site.close();
  }
});

both('the model answering after a photo was removed changes nothing', async backend => {
  let answer;
  const asked = [], waiting = new Promise(resolve => { answer = resolve; });
  const model = { run: async (id, input) => { asked.push(input); return waiting; } };
  const site = openSite(backend, { ai: model });
  try {
    const id = await submit(site);
    await goLive(site, id);
    assert.equal(await eventually(() => asked.length === 1), true);
    await remove(site, id);
    answer({ response: { age: 30, top: [{ name: 'Daniel', score: 20 }] } });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(site.rows('SELECT id FROM profiles'), []);
    for (const { name } of site.rows("SELECT name FROM sqlite_master WHERE type = 'table'")) {
      assert.equal(JSON.stringify(site.rows(`SELECT * FROM "${name}"`)).includes('Daniel'), false, `${name} holds an estimate for a photo that is gone`);
    }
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
  const hasCard = () => document.querySelector('#eval-list .eval-card') !== null, sellsMonthly = () => !document.getElementById('monthly-plan').hidden;
  const shown = page => page.run(() => {
    const text = id => document.getElementById(id).checkVisibility() ? document.getElementById(id).textContent.trim() : null;
    return {
      monthly: !document.getElementById('monthly-plan').hidden && !document.getElementById('plan-fieldset').hidden,
      panel: document.getElementById('pass-panel').checkVisibility(),
      links: [...document.querySelectorAll('a[data-manage-pass]')].filter(link => link.checkVisibility()).map(link => link.href),
      cards: document.querySelectorAll('#eval-list .eval-card').length,
      title: document.getElementById('builder-title').textContent.trim(), button: document.getElementById('submit-label').textContent, banner: text('payment-banner'), copy: text('copy-key') !== null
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
  const NEW = { title: 'What do strangers think your name is?', button: 'Send for approval' };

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
        const live = { monthly: false, panel: true, links: [PORTAL], cards: 1, title: 'Swap your active Unlimited Pass photo', button: 'Send this swap (included)', banner: null, copy: true };
        assert.deepEqual(await shown(page), live);

        await page.cut('*/api/profile/remove');
        await press(page);
        assert.equal(await buttonSays(page), 'Click again to delete photo and results');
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
          monthly: false, panel: true, links: [PORTAL], cards: 0, title: 'Add a photo to your Unlimited Pass', button: 'Send for approval (included)',
          banner: 'Photo and results deleted. Your Unlimited Pass is still active, and you can cancel it below.', copy: true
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

both('deleting or rejecting an ML-consented photo scrubs disk, records salted tombstones, and excludes the cluster including swapped stripe_customer_id', async backend => {
  const site = openSite(backend);
  try {
    // 1. Submit two ML-consented portraits under the same monthly subscription (swap copies stripe_customer_id)
    const first = await submit(site, { plan: 'monthly', name: 'Zebulon', mlConsent: true });
    await goLive(site, first, 'sub_ml_1');
    const { status: swapStatus, body: swapped } = await swap(site, { mlConsent: true });
    assert.equal(swapStatus, 200);
    assert.equal(swapped.status, 'review');

    // Swapped photo in review copies stripe_customer_id from first before first is deleted
    assert.equal(site.rows('SELECT stripe_customer_id FROM profiles WHERE id = ?', swapped.id)[0].stripe_customer_id, 'cus_test');

    // Approve swapped photo (pausing first), then remove first -> tombstones for OWNER, cus_test, sub_ml_1
    assert.equal((await site.approve(swapped.id)).status, 200);
    assert.equal((await remove(site, first)).status, 200);

    const tombstones = site.rows('SELECT key_hash, namespace FROM ml_revoked_tombstones');
    assert.deepEqual(tombstones.map(t => t.namespace).sort(), ['owner_token', 'stripe_customer_id', 'stripe_subscription_id']);
    const tombJson = JSON.stringify(tombstones);
    for (const secret of [OWNER, 'cus_test', 'sub_ml_1', 'Zebulon']) {
      assert.equal(tombJson.includes(secret), false, `tombstones must never store raw ${secret}`);
    }

    // Even a new portrait under a different owner_token sharing the same stripe_customer_id is excluded via tombstone
    const thirdOwner = 'f'.repeat(32);
    const otherBrowserSameCustomer = await submit(site, { plan: 'single', name: 'Quillon', ownerToken: thirdOwner, mlConsent: true });
    await goLive(site, otherBrowserSameCustomer);
    // Open a read handle via openVotes on the same DB file to check consentedCalibrationDataset
    const checker = openVotes(site.file);
    try {
      const ds = checker.consentedCalibrationDataset({ minVotes: 0 });
      assert.equal(ds.totalConsentedPortraits, 0, 'cluster-wide tombstone excludes swapped photo and sibling customer');
      assert.equal(ds.revokedTombstoneCount, 3);
    } finally {
      checker.close();
    }

    // Rejecting a free ML-consented portrait also records tombstones and leaves 0 rows in profiles/guesses
    const rejectedId = await submit(site, { plan: 'free', name: 'Wren', ownerToken: SOMEBODY_ELSE, mlConsent: true });
    assert.equal((await site.reject(rejectedId, 'unclear')).status, 200);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM profiles WHERE id = ?', rejectedId)[0].n, 0);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM ml_revoked_tombstones WHERE namespace = ?', 'owner_token')[0].n, 2);
  } finally {
    site.close();
  }
});

test('removing an ML-consented photo scrubs WAL bytes on disk while preserving salted tombstones', async () => {
  const site = openSite('local');
  const onDisk = text => [site.file, `${site.file}-wal`].some(file => existsSync(file) && readFileSync(file).includes(text));
  try {
    const id = await submit(site, { name: 'Zebulon', mlConsent: true });
    await goLive(site, id);
    await guess(site, id, 1, 'Wrenlock');
    for (const text of [MARK, 'Zebulon', 'Wrenlock', OWNER]) assert.equal(onDisk(text), true);
    await remove(site, id);
    for (const text of [MARK, 'Zebulon', 'Wrenlock', OWNER]) assert.equal(onDisk(text), false, `${text} must not remain on disk`);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM ml_revoked_tombstones').length, 1);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM ml_revoked_tombstones')[0].n, 2);
  } finally {
    site.close();
  }
});

both('cancelled-before-review monthly photo stays excluded from consentedCalibrationDataset even after becoming paused', async backend => {
  const site = openSite(backend);
  try {
    const first = await submit(site, { plan: 'monthly', name: 'Zebulon', mlConsent: false });
    await goLive(site, first, 'sub_cancel_review');
    const { body: swapped } = await swap(site, { mlConsent: true });
    assert.equal(swapped.status, 'review');

    // Cancel subscription BEFORE swapped photo is approved: swapped transitions review -> paused with approved_at IS NULL
    await site.endSubscription('sub_cancel_review');
    assert.equal(site.rows('SELECT status FROM profiles WHERE id = ?', swapped.id)[0].status, 'paused');
    assert.equal(site.rows('SELECT approved_at FROM photo_records WHERE id = ?', swapped.id)[0]?.approved_at ?? null, null);

    const checker = openVotes(site.file);
    try {
      assert.equal(checker.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0);
    } finally {
      checker.close();
    }
  } finally {
    site.close();
  }
});

test('erase fails closed when ml_tombstone_salt is missing from tombstone_meta (local and DO)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'missing-salt-'));
  const file = join(dir, 'guesses.db');
  try {
    const votes = openVotes(file);
    votes.saveConsent({ id: 'u_aaaaaaaaaaaaaaa1', version: AGREED.consentVersion, ai: false });
    votes.createProfileDraft({
      id: 'u_aaaaaaaaaaaaaaa1',
      ownerToken: OWNER,
      name: 'Zebulon',
      alsoRight: [],
      plan: 'free',
      imageBytes: Buffer.from(photo(), 'base64'),
      status: 'review',
      mlConsent: true
    });
    votes.close();

    // Corrupt tombstone_meta by removing ml_tombstone_salt
    const raw = new DatabaseSync(file);
    raw.exec("DELETE FROM tombstone_meta WHERE key = 'ml_tombstone_salt'");
    raw.close();

    // Re-open raw DB with a minimal check: simulate missing salt after open by deleting salt while open
    const db2 = new DatabaseSync(file);
    db2.exec("DELETE FROM tombstone_meta WHERE key = 'ml_tombstone_salt'");
    const votesLive = openVotes(file);
    // openVotes re-seeds missing salt on open; delete it directly via second handle to test runtime fail-closed guard
    const mutator = new DatabaseSync(file);
    mutator.exec("DELETE FROM tombstone_meta WHERE key = 'ml_tombstone_salt'");
    mutator.close();
    assert.throws(() => votesLive.removeProfile({ id: 'u_aaaaaaaaaaaaaaa1', ownerToken: OWNER }), /ml_tombstone_salt is missing/);
    assert.equal(votesLive.profileStatus('u_aaaaaaaaaaaaaaa1'), 'review', 'failed erase must roll back without deleting profile');
    votesLive.close();
    db2.close();

    // Durable Object fail-closed guard
    const doDb = new DatabaseSync(':memory:');
    const doStorage = {
      sql: {
        exec(query, ...values) {
          const rows = doDb.prepare(query).all(...values);
          return { toArray: () => rows };
        }
      },
      transactionSync(work) {
        doDb.exec('BEGIN IMMEDIATE');
        try { const r = work(); doDb.exec('COMMIT'); return r; } catch (e) { doDb.exec('ROLLBACK'); throw e; }
      }
    };
    const doVotes = openDurableVotes(doStorage);
    doVotes.saveConsent({ id: 'u_bbbbbbbbbbbbbbb1', version: AGREED.consentVersion, ai: false });
    doVotes.createProfileDraft({
      id: 'u_bbbbbbbbbbbbbbb1',
      ownerToken: OWNER,
      name: 'Zebulon',
      alsoRight: [],
      plan: 'free',
      imageBytes: new Uint8Array(Buffer.from(photo(), 'base64')),
      status: 'review',
      mlConsent: true
    });
    doDb.exec("DELETE FROM tombstone_meta WHERE key = 'ml_tombstone_salt'");
    assert.throws(() => doVotes.removeProfile({ id: 'u_bbbbbbbbbbbbbbb1', ownerToken: OWNER }), /ml_tombstone_salt is missing/);
    assert.equal(doVotes.profileStatus('u_bbbbbbbbbbbbbbb1'), 'review');
    doDb.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

both('opening a legacy database backfills ml_revoked_tombstones for removed ML-consented rows before PASS_SETUP deletes them', async backend => {
  const site = openSite(backend, {
    prepare(db) {
      db.exec(`
        CREATE TABLE guesses (number INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, person TEXT NOT NULL, player TEXT NOT NULL, guessed_by TEXT NOT NULL,
          typed TEXT NOT NULL, exact TEXT NOT NULL, loose TEXT NOT NULL, vote INTEGER NOT NULL, is_right INTEGER NOT NULL, score REAL);
        CREATE UNIQUE INDEX one_vote_each ON guesses (person, player) WHERE vote = 1;
        CREATE TABLE profiles (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, owner_token TEXT NOT NULL, name TEXT NOT NULL, also_right TEXT NOT NULL DEFAULT '[]',
          plan TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', image_jpeg BLOB NOT NULL, stripe_session_id TEXT, stripe_customer_id TEXT, stripe_subscription_id TEXT, ai_priors TEXT,
          ml_consent INTEGER NOT NULL DEFAULT 0, ml_consent_version TEXT, ml_consented_at TEXT, ml_consent_revoked_at TEXT);
      `);
      db.prepare(`INSERT INTO profiles
        (id, created_at, updated_at, owner_token, name, plan, status, image_jpeg, stripe_customer_id, stripe_subscription_id, ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at)
        VALUES ('u_9999999999999991', '2026-12-01', '2026-12-02', ?, 'Zebulon', 'monthly', 'removed', ?, 'cus_legacy', 'sub_legacy', 0, 'wmn-ml-optin-v1', '2026-12-01', '2026-12-02')`)
        .run(OWNER, Buffer.from(photo(), 'base64'));
    }
  });
  try {
    assert.deepEqual(site.rows('SELECT id FROM profiles'), [], 'PASS_SETUP deleted legacy removed row');
    assert.deepEqual(
      site.rows('SELECT namespace FROM ml_revoked_tombstones ORDER BY namespace').map(r => r.namespace),
      ['owner_token', 'stripe_customer_id', 'stripe_subscription_id'],
      'tombstones were backfilled before PASS_SETUP deleted the row'
    );

    // A newly uploaded approved ML-consented portrait by OWNER stays excluded by the backfilled tombstone
    const newId = await submit(site, { plan: 'free', name: 'Quillon', mlConsent: true });
    assert.equal((await site.approve(newId)).status, 200);
    const checker = openVotes(site.file);
    try {
      assert.equal(checker.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0);
    } finally {
      checker.close();
    }
  } finally {
    site.close();
  }
});
