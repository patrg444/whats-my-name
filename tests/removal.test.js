// Removing a photo really deletes it, and a monthly pass outlives its photos until it is cancelled. Everything runs on the local storage and on the live server's code.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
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
import { AGREED, MENS_NAMES, REVIEW_KEY, backends, eventually, madeUpModel, openSite, photo as pictureOf } from './sites.js';

const OWNER = 'a'.repeat(32), SOMEBODY_ELSE = 'e'.repeat(32), CURATED = madeUp.people[0].id;
const player = number => number.toString(16).padStart(32, '0');
const MARK = 'only-this-photo-says-this';

const photo = (mark = MARK) => pictureOf(mark);

const both = (name, run) => {
  for (const backend of backends) test(`${name} (${backend})`, () => run(backend));
};

async function submit(site, { name = 'Zebulon', ownerToken = OWNER, mark, aiConsent, mlConsent } = {}) {
  const { status, body } = await site.call('/api/profile/draft', {
    ownerToken, name, alsoRight: 'Zeb', imageBase64: photo(mark), ...AGREED, aiConsent,
    ...(mlConsent !== undefined ? { mlConsent } : {})
  });
  assert.equal(status, 201, JSON.stringify(body));
  return body.id;
}
/** Approved, so players see it. With a `customer` it is one from when sending a photo cost money, and was paid for. */
async function goLive(site, id, subscription = null, customer = null) {
  if (customer) await site.paid(id, subscription, customer);
  assert.equal((await site.approve(id)).status, 200);
}
const remove = (site, id, ownerToken = OWNER) => site.call('/api/profile/remove', { id, ownerToken });
const guess = (site, person, number, typed = 'Osmira') => site.call('/api/guess', { person, player: player(number), guess: typed });
const dashboard = async site => (await site.call(`/api/profile?owner=${OWNER}`)).body;
const inPlay = async (site, id) => (await site.call('/api/people')).body.people.some(one => one.id === id);

both('removing a photo deletes the photo, the name and every guess about it, and nothing else', async backend => {
  const site = openSite(backend);
  try {
    assert.deepEqual(await dashboard(site), { open: true, enough: false, notices: [], profiles: [] }, 'nothing in it is about paying');
    assert.equal((await site.call('/api/profile/swap', { ownerToken: OWNER, name: 'Zebulon', imageBase64: photo(), ...AGREED })).status, 404);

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

both('opening an older database deletes what was only marked as removed, and legacy subscription deletion still pauses legacy rows', async backend => {
  const site = openSite(backend, { prepare: asBefore });
  try {
    const left = ['u_0000000000000002', 'u_0000000000000003', 'u_0000000000000004', 'u_0000000000000005', 'u_0000000000000006'];
    assert.deepEqual(site.rows('SELECT id FROM profiles ORDER BY id').map(row => row.id), left);
    assert.deepEqual(site.rows('SELECT person FROM guesses ORDER BY number').map(row => row.person), [...left, CURATED]);
    assert.deepEqual((await site.toCheck()).waiting.map(one => one.id), ['u_0000000000000003', 'u_0000000000000004', 'u_0000000000000006'], 'what was live without anybody checking it waits for approval');

    // Historical customer.subscription.deleted webhook cleanly pauses legacy monthly rows without crashing
    assert.equal((await site.endSubscription('sub_swapped')).status, 200);
    assert.equal(site.rows('SELECT status FROM profiles WHERE id = ?', 'u_0000000000000003')[0].status, 'paused');
    assert.equal((await site.approve('u_0000000000000006')).status, 200);
    assert.equal(await inPlay(site, 'u_0000000000000006'), true);
  } finally {
    site.close();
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
    assert.deepEqual([g.body.source, g.body.same, g.body.score, g.body.topGuessesSource], ['estimate', 0, 0, 'estimate']);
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

test('the upload page asks for no money, and removing a photo takes two clicks', { skip: !process.env.CHROME, timeout: 60_000 }, async () => {
  const chrome = await openChrome();
  /** `use` gets a way to open the page afresh. `ready` has to be something that only shows once the dashboard has loaded. */
  const visit = async (env, use) => {
    const server = await startServer({ env: { REVIEW_KEY, ...env } });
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
  const addPhoto = (votes, { id = 'u_00000000000000aa', approve = true } = {}) => {
    votes.createProfileDraft({ id, ownerToken: OWNER, name: 'Zebulon', alsoRight: [], plan: 'free', status: 'review', imageBytes: Buffer.from(photo(), 'base64') });
    if (approve) votes.approvePhoto(id);
  };
  const hasCard = () => document.querySelector('#eval-list .eval-card') !== null;
  const loaded = () => !document.body.classList.contains('loading');
  const shown = page => page.run(() => {
    const text = id => document.getElementById(id)?.checkVisibility() ? document.getElementById(id).textContent.trim() : null;
    return {
      money: document.querySelector('main').textContent.match(/\$|\bpa(?:y|id|ying|yment)\b|price|plan|pass/i)?.[0] ?? null,
      cards: document.querySelectorAll('#eval-list .eval-card').length,
      title: document.getElementById('builder-title').textContent.trim(),
      button: document.getElementById('submit-label').textContent,
      banner: text('payment-banner'),
      copy: text('copy-key') !== null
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
  const NEW = {
    money: null,
    title: 'What do strangers think your name is?',
    button: 'Send for approval'
  };

  try {
    // 1. Fresh page without photos
    await visit({}, async (open, votes) => {
      await open(loaded, async page => {
        assert.deepEqual(await shown(page), { ...NEW, cards: 0, banner: null, copy: false });
        await legible(page, 'empty dashboard');
      });

      // 2. A photo in the game: a removal that failed keeps the card and says so
      addPhoto(votes, { id: 'u_00000000000000aa', approve: true });
      await open(hasCard, async page => {
        const live = { ...NEW, cards: 1, banner: null, copy: true };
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
          ...NEW,
          cards: 0,
          banner: 'Photo and results deleted.',
          copy: false
        });
        assert.deepEqual(votes.ownerEvaluations(OWNER), []);
        await legible(page, 'after an active removal');
      });

      // 3. A photo that is removed while it waits
      addPhoto(votes, { id: 'u_00000000000000ab', approve: false });
      await open(hasCard, async page => {
        await press(page);
        await press(page);
        await page.until(() => document.getElementById('payment-banner').checkVisibility());
        assert.deepEqual(await shown(page), {
          ...NEW,
          cards: 0,
          banner: 'Photo and results deleted.',
          copy: false
        });
        await legible(page, 'after taking back one that waited');
      });
    });
  } finally {
    await chrome.close();
  }
});

both('deleting or rejecting an ML-consented photo scrubs disk, records salted tombstones, and excludes the cluster including sibling stripe_customer_id', async backend => {
  const site = openSite(backend);
  try {
    // 1. Submit two ML-consented single portraits under the same owner & Stripe customer
    const first = await submit(site, { name: 'Zebulon', mlConsent: true });
    await goLive(site, first, 'sub_ml_1', 'cus_test');
    const second = await submit(site, { name: 'Zebulon', mlConsent: true });
    await goLive(site, second, null, 'cus_test');

    // Delete first -> tombstones for OWNER, cus_test, sub_ml_1
    assert.equal((await remove(site, first)).status, 200);

    const tombstones = site.rows('SELECT key_hash, namespace FROM ml_revoked_tombstones');
    assert.deepEqual(tombstones.map(t => t.namespace).sort(), ['owner_token', 'stripe_customer_id', 'stripe_subscription_id']);
    const tombJson = JSON.stringify(tombstones);
    for (const secret of [OWNER, 'cus_test', 'sub_ml_1', 'Zebulon']) {
      assert.equal(tombJson.includes(secret), false, `tombstones must never store raw ${secret}`);
    }

    // Even a new portrait under a different owner_token sharing the same stripe_customer_id is excluded via tombstone
    const thirdOwner = 'f'.repeat(32);
    const otherBrowserSameCustomer = await submit(site, { name: 'Quillon', ownerToken: thirdOwner, mlConsent: true });
    await goLive(site, otherBrowserSameCustomer, null, 'cus_test');
    // Open a read handle via openVotes on the same DB file to check consentedCalibrationDataset
    const checker = openVotes(site.file);
    try {
      const ds = checker.consentedCalibrationDataset({ minVotes: 0 });
      assert.equal(ds.totalConsentedPortraits, 0, 'cluster-wide tombstone excludes sibling customer');
      assert.equal(ds.revokedTombstoneCount, 3);
    } finally {
      checker.close();
    }

    // Rejecting a paid ML-consented portrait also records tombstones and leaves 0 rows in profiles/guesses
    const rejectedId = await submit(site, { name: 'Wren', ownerToken: SOMEBODY_ELSE, mlConsent: true });
    await site.paid(rejectedId, null, 'cus_other');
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
    await goLive(site, id, null, 'cus_test');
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

both('cancelled-before-review legacy monthly photo stays excluded from consentedCalibrationDataset even after becoming paused', async backend => {
  const site = openSite(backend);
  try {
    const first = await submit(site, { name: 'Zebulon', mlConsent: true });
    await site.paid(first, 'sub_cancel_review');

    // Cancel subscription BEFORE photo is approved: transitions review -> paused with approved_at IS NULL
    await site.endSubscription('sub_cancel_review');
    assert.equal(site.rows('SELECT status FROM profiles WHERE id = ?', first)[0].status, 'paused');
    assert.equal(site.rows('SELECT approved_at FROM photo_records WHERE id = ?', first)[0]?.approved_at ?? null, null);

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
    const newId = await submit(site, { name: 'Quillon', mlConsent: true });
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

both('nobody can report a photo any more, and what was reported before stays with the reviewer', async backend => {
  const site = openSite(backend);
  try {
    const waiting = await submit(site), live = await submit(site, { name: 'Quillon' });
    await goLive(site, live);
    assert.equal((await site.call('/api/report', { id: live, player: player(1), reason: 'unclear' })).status, 404);
    site.reported(waiting);
    site.reported(live, 'group');

    assert.equal(await inPlay(site, waiting), false);
    assert.deepEqual([(await site.call(`/api/person/${waiting}`)).status, (await site.call(`/api/photo/${waiting}.jpg`)).status, (await guess(site, waiting, 2)).status], [404, 404, 404]);
    assert.equal(await inPlay(site, live), true, 'one that was approved stays in the game');
    const queue = await site.toCheck();
    assert.deepEqual(queue.waiting.map(({ id, quarantined, reports }) => [id, quarantined, reports]), [[waiting, true, [{ reason: 'unclear', text: "your face isn't clear enough to guess from", count: 1 }]]]);
    assert.deepEqual(queue.live.map(({ id, reports }) => [id, reports]), [[live, [{ reason: 'group', text: 'it shows more than one person', count: 1 }]]]);

    assert.equal((await site.approve(waiting)).status, 200);
    assert.equal(await inPlay(site, waiting), true);
    assert.equal((await site.reject(live, 'group')).status, 200);
    assert.deepEqual(site.rows('SELECT id FROM photo_reports'), [], 'a decision settles what was reported');
  } finally {
    site.close();
  }
});

both('REVIEW_WEBHOOK_URL is told about each photo to check, without who sent it, and never holds anything up', async backend => {
  const received = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8').on('data', c => { raw += c; }).on('end', () => {
      received.push(JSON.parse(raw));
      res.writeHead(200).end('ok');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const webhookUrl = `http://127.0.0.1:${server.address().port}/hook`;
  const waitForHooks = async count => {
    for (let i = 0; i < 60 && received.length < count; i++) await new Promise(r => setTimeout(r, 20));
  };

  const site = openSite(backend, { env: { REVIEW_WEBHOOK_URL: webhookUrl } });
  try {
    const first = await submit(site, { name: 'SecretFirst' });
    await waitForHooks(1);
    await site.reject(first, 'unclear');

    // From when sending a photo cost money: one that is sent after all, and one whose payment was still under way. Stripe can say so twice.
    const never = await submit(site, { name: 'SecretNever' }), paid = await submit(site, { name: 'SecretPaid', ownerToken: SOMEBODY_ELSE });
    await waitForHooks(3);
    site.unpaid(never);
    assert.equal((await site.call('/api/profile/send', { id: never, ownerToken: OWNER })).status, 200);
    await waitForHooks(4);
    site.unpaid(paid);
    await site.pay(paid);
    await waitForHooks(5);
    await site.pay(paid);
    await new Promise(r => setTimeout(r, 40));

    assert.deepEqual(received.map(e => [e.event, e.id, e.waitingCount]), [
      ['photo_submitted', first, 1], ['photo_submitted', never, 1], ['photo_submitted', paid, 2], ['photo_submitted', never, 2], ['photo_paid', paid, 2]
    ]);
    const serialized = JSON.stringify(received);
    for (const pii of ['SecretFirst', 'SecretNever', 'SecretPaid', OWNER, SOMEBODY_ELSE, MARK]) {
      assert.equal(serialized.includes(pii), false, `webhook payload must not contain ${pii}`);
    }
    assert.ok(received.every(e => e.reviewUrl === '/review.html' && typeof e.waitingCount === 'number' && e.content && e.text));
  } finally {
    site.close();
    await new Promise(resolve => server.close(resolve));
  }

  // Unreachable / failing webhook never fails or blocks API responses
  const deadSite = openSite(backend, { env: { REVIEW_WEBHOOK_URL: 'http://127.0.0.1:1/unreachable' } });
  try {
    assert.match(await submit(deadSite), /^u_/);
  } finally {
    deadSite.close();
  }
});

both('the reviewer gets a valid email about each photo to check, without who sent it, and never holds anything up', async backend => {
  const sentEmails = [];
  const site = openSite(backend, {
    env: {
      REVIEW_EMAIL_FROM: 'alerts@namemyface.com',
      REVIEW_EMAIL_TO: 'moderator@example.test',
      MAKE_EMAIL_MESSAGE: (from, to, raw) => ({ from, to, raw }),
      REVIEW_EMAIL: {
        async send(message) {
          sentEmails.push(message);
        }
      }
    }
  });
  const waitForEmails = async count => {
    for (let i = 0; i < 60 && sentEmails.length < count; i++) await new Promise(r => setTimeout(r, 20));
  };

  try {
    const first = await submit(site, { name: 'PrivateAlice' });
    await waitForEmails(1);
    const second = await submit(site, { name: 'PrivateBob', ownerToken: SOMEBODY_ELSE });
    await waitForEmails(2);

    assert.deepEqual(sentEmails.map(({ raw }) => raw.match(/\r\nSubject: (.*)\r\n/)[1]), [`[What's My Name?] Photo ${first} awaiting review (1 waiting)`, `[What's My Name?] Photo ${second} awaiting review (2 waiting)`]);
    for (const msg of sentEmails) {
      assert.equal(msg.from, 'alerts@namemyface.com');
      assert.equal(msg.to, 'moderator@example.test');
      assert.match(msg.raw, /^From: "What's My Name\? Alerts" <alerts@namemyface\.com>\r\n/);
      assert.match(msg.raw, /\r\nTo: <moderator@example\.test>\r\n/);
      assert.match(msg.raw, /\r\nSubject: \[What's My Name\?\] Photo u_[0-9a-f]{16} /);
      assert.match(msg.raw, /\r\nMessage-ID: <[^@>\r\n]+@namemyface\.com>\r\n/);
      assert.match(msg.raw, /\r\nMIME-Version: 1\.0\r\nContent-Type: text\/plain; charset=utf-8\r\n/);
      assert.ok(msg.raw.includes('https://namemyface.com/review.html'));
      assert.equal(/[\u2014\u2013]/.test(msg.raw), false, 'email must contain zero em dashes or en dashes');
      for (const pii of ['PrivateAlice', 'PrivateBob', OWNER, SOMEBODY_ELSE, MARK]) {
        assert.equal(msg.raw.includes(pii), false, `email must not leak ${pii}`);
      }
    }
  } finally {
    site.close();
  }

  const throwingSite = openSite(backend, {
    env: {
      REVIEW_EMAIL_FROM: 'alerts@namemyface.com',
      REVIEW_EMAIL_TO: 'moderator@example.test',
      MAKE_EMAIL_MESSAGE: (from, to, raw) => ({ from, to, raw }),
      REVIEW_EMAIL: {
        async send() {
          throw new Error('SMTP rejected');
        }
      }
    }
  });
  try {
    assert.match(await submit(throwingSite), /^u_/);
  } finally {
    throwingSite.close();
  }
});
