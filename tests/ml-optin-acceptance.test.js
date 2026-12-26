// Black-box acceptance tests for the integrated ML calibration opt-in lifecycle (SPEC.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CONSENT } from '../public/consent.js';
import { ML_CONSENT_VERSION, sha256Hex } from '../src/evaluation.js';
import { startServer } from '../src/server.js';
import { openVotes } from '../src/votes.js';
import { openDurableVotes } from '../src/worker.js';
import { exportConsentedSnapshot } from '../tools/export-consented-calibration.js';
import { openChrome } from './chrome.js';
import { AGREED, REVIEW_KEY, backends, openSite, photo } from './sites.js';

const ROOT = new URL('..', import.meta.url);
const SAMPLE_FACE_PATH = new URL('../public/faces/c01.jpg', import.meta.url).pathname;

const hexToken = fill => fill.repeat(32);
const OWNER_A = hexToken('a');
const OWNER_B = hexToken('b');
const OWNER_C = hexToken('c');
const STRANGER_1 = hexToken('1');
const STRANGER_2 = hexToken('2');
const STRANGER_3 = hexToken('3');

const both = (name, run) => {
  for (const backend of backends) test(`${name} (${backend})`, () => run(backend));
};

function makeDurableStorage(db) {
  return {
    sql: {
      exec(query, ...values) {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(query) || /^\s*PRAGMA(?!\s+table_info)/i.test(query)) {
          throw new Error(`Durable Object disallowed SQL: ${query}`);
        }
        const rows = db.prepare(query).all(...values).map(row =>
          Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? v.slice().buffer : v]))
        );
        return { toArray: () => rows };
      }
    },
    transactionSync(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = work();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  };
}

async function submitDraft(site, {
  ownerToken = OWNER_A,
  name = 'Zebulon',
  alsoRight = 'Zeb',
  plan = 'free',
  mark = 'portrait-marker-secret',
  consent = AGREED.consent,
  consentVersion = AGREED.consentVersion,
  aiConsent = false,
  mlConsent
} = {}) {
  return site.call('/api/profile/draft', {
    ownerToken,
    name,
    alsoRight,
    plan,
    imageBase64: photo(mark),
    consent,
    consentVersion,
    aiConsent,
    ...(mlConsent !== undefined ? { mlConsent } : {})
  });
}

both('unbundled ML opt-in requires base consent, enforces human review gate, blocks self-votes, and exports pre-reveal first-exposure player guesses only', async backend => {
  const site = openSite(backend);
  try {
    // 1. Base consent + consentVersion from consent.js are required regardless of mlConsent
    const missingConsent = await submitDraft(site, { consent: false, mlConsent: true });
    assert.equal(missingConsent.status, 400);

    const staleVersion = await submitDraft(site, { consentVersion: '1999-01-01', mlConsent: true });
    assert.equal(staleVersion.status, 400);

    // 2. Non-boolean mlConsent is rejected
    const badMl = await submitDraft(site, { mlConsent: 'yes' });
    assert.equal(badMl.status, 400);

    // 3. Omitting mlConsent succeeds with mlConsent: false (unbundled)
    const unbundled = await submitDraft(site, { name: 'Quillon', mlConsent: undefined });
    assert.equal(unbundled.status, 201);
    assert.equal(unbundled.body.mlConsent, false);
    assert.equal(unbundled.body.mlConsentVersion, null);

    // 4. Opted-in portrait is blocked by human review gate until approved
    const optedIn = await submitDraft(site, { ownerToken: OWNER_B, name: 'Osmira', mlConsent: true });
    assert.equal(optedIn.status, 201);
    assert.equal(optedIn.body.status, 'review');
    assert.equal(optedIn.body.mlConsent, true);
    assert.equal(optedIn.body.mlConsentVersion, ML_CONSENT_VERSION);

    // Pending paid draft is also excluded before payment + approval
    const pendingPaid = await submitDraft(site, { ownerToken: OWNER_C, name: 'Branwen', plan: 'single', mlConsent: true });
    assert.equal(pendingPaid.status, 201);
    assert.equal(pendingPaid.body.status, 'pending');

    {
      const reader = openVotes(site.file);
      try {
        assert.equal(reader.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0);
      } finally {
        reader.close();
      }
    }

    // Approve both free portraits (unbundled stays excluded because mlConsent: false)
    assert.equal((await site.approve(unbundled.body.id)).status, 200);
    assert.equal((await site.approve(optedIn.body.id)).status, 200);

    // Owner self-vote must be excluded from calibration export & vote count
    const selfGuess = await site.call('/api/guess', { person: optedIn.body.id, player: OWNER_B, guess: 'Osmira' });
    assert.equal(selfGuess.status, 200);

    // Stranger 1 first-exposure guess enters dataset; second guess (post-reveal) is excluded
    const g1First = await site.call('/api/guess', { person: optedIn.body.id, player: STRANGER_1, guess: 'Clara' });
    assert.equal(g1First.status, 200);
    const g1Repeat = await site.call('/api/guess', { person: optedIn.body.id, player: STRANGER_1, guess: 'Osmira' });
    assert.equal(g1Repeat.status, 200);

    // Stranger 2 first-exposure guess enters dataset
    const g2First = await site.call('/api/guess', { person: optedIn.body.id, player: STRANGER_2, guess: 'Miriam' });
    assert.equal(g2First.status, 200);

    const reader = openVotes(site.file);
    try {
      const ds = reader.consentedCalibrationDataset({ minVotes: 2 });
      assert.equal(ds.consentVersion, ML_CONSENT_VERSION);
      assert.equal(ds.totalConsentedPortraits, 1);
      assert.equal(ds.eligiblePortraitsAtMinVotes, 1);
      assert.equal(ds.portraits[0].id, optedIn.body.id);
      assert.equal(ds.portraits[0].firstExposureGuessCount, 2);
      assert.deepEqual(
        ds.portraits[0].guesses.map(g => ({ player: g.player, typed: g.typed })),
        [
          { player: STRANGER_1, typed: 'Clara' },
          { player: STRANGER_2, typed: 'Miriam' }
        ]
      );
    } finally {
      reader.close();
    }
  } finally {
    site.close();
  }
});

test('non-player guesses (GUESSES_BY=owner) never enter consentedCalibrationDataset (local + DO parity)', () => {
  const runParity = (votes, cleanup) => {
    try {
      votes.saveConsent({ id: 'u_1000000000000001', version: CONSENT.version, ai: false });
      votes.createProfileDraft({
        id: 'u_1000000000000001',
        ownerToken: OWNER_A,
        name: 'Elena',
        alsoRight: [],
        plan: 'free',
        imageBytes: Uint8Array.from(Buffer.from(photo('parity-mark'), 'base64')),
        status: 'review',
        mlConsent: true
      });
      assert.equal(votes.approvePhoto('u_1000000000000001'), true);
      const [person] = votes.activeProfiles();

      // Owner-mode guess (guessed_by='owner', vote=0) and owner self-guess must both be excluded
      votes.take({ person, player: STRANGER_1, by: 'owner', typed: 'Elena', groupAccents: true, minVotes: 1 });
      votes.take({ person, player: OWNER_A, by: 'player', typed: 'Elena', groupAccents: true, minVotes: 1 });
      // Genuine first-exposure player guess counts; repeat guess is post-reveal
      votes.take({ person, player: STRANGER_2, by: 'player', typed: 'Sora', groupAccents: true, minVotes: 1 });
      votes.take({ person, player: STRANGER_2, by: 'player', typed: 'Elena', groupAccents: true, minVotes: 1 });

      const ds = votes.consentedCalibrationDataset({ minVotes: 1 });
      assert.equal(ds.totalConsentedPortraits, 1);
      assert.deepEqual(ds.portraits[0].guesses.map(g => g.typed), ['Sora']);
    } finally {
      cleanup();
    }
  };

  const localVotes = openVotes(':memory:');
  runParity(localVotes, () => localVotes.close());

  const doDb = new DatabaseSync(':memory:');
  const doVotes = openDurableVotes(makeDurableStorage(doDb));
  runParity(doVotes, () => doDb.close());
});

both('real deletion scrubs DB/WAL, writes zero-PII ml_revoked_tombstones blocking cluster siblings, while deleting never-consented portrait does not block consented sibling', async backend => {
  const site = openSite(backend);
  try {
    // 1. Cluster A: monthly portrait with mlConsent=true, paid with Stripe customer + subscription
    const first = await submitDraft(site, {
      ownerToken: OWNER_A,
      name: 'Zebulon',
      plan: 'monthly',
      mark: 'cluster-a-secret-jpeg-bytes',
      mlConsent: true
    });
    assert.equal(first.status, 201);
    assert.equal((await site.pay(first.body.id, 'sub_cluster_a')).status, 200);
    assert.equal((await site.approve(first.body.id)).status, 200);
    assert.equal((await site.call('/api/guess', { person: first.body.id, player: STRANGER_1, guess: 'Wrenlock' })).status, 200);

    // Swap in a second monthly portrait in the same cluster (receives same stripe_customer_id + stripe_subscription_id)
    const swapped = await site.call('/api/profile/swap', {
      ownerToken: OWNER_A,
      name: 'Quillon',
      alsoRight: '',
      imageBase64: photo('cluster-a-swapped'),
      ...AGREED,
      mlConsent: true
    });
    assert.equal(swapped.status, 200);
    assert.equal((await site.approve(swapped.body.id)).status, 200);

    // Delete ONLY the first portrait -> records tombstones for owner_token, stripe_customer_id, stripe_subscription_id
    const delFirst = await site.call('/api/profile/remove', { id: first.body.id, ownerToken: OWNER_A });
    assert.equal(delFirst.status, 200);

    // Physical deletion + local WAL scrub checks
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM profiles WHERE id = ?', first.body.id)[0].n, 0);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM guesses WHERE person = ?', first.body.id)[0].n, 0);
    if (backend === 'local') {
      const files = [site.file, `${site.file}-wal`];
      for (const secret of ['cluster-a-secret-jpeg-bytes', 'Zebulon', 'Wrenlock']) {
        assert.equal(files.some(f => existsSync(f) && readFileSync(f).includes(secret)), false, `scrubbed ${secret} from disk/WAL`);
      }
    }

    // ml_revoked_tombstones must have 3 hashed entries with zero raw tokens
    const tombstones = site.rows('SELECT key_hash, namespace, revoked_at FROM ml_revoked_tombstones ORDER BY namespace');
    assert.deepEqual(tombstones.map(t => t.namespace), ['owner_token', 'stripe_customer_id', 'stripe_subscription_id']);
    const tombJson = JSON.stringify(tombstones);
    for (const rawSecret of [OWNER_A, 'cus_test', 'sub_cluster_a', first.body.id, 'Zebulon']) {
      assert.equal(tombJson.includes(rawSecret), false, `tombstones must not leak ${rawSecret}`);
    }
    for (const t of tombstones) {
      assert.match(t.key_hash, /^[0-9a-f]{64}$/);
    }

    // Sibling swapped portrait in Cluster A is blocked from calibration dataset even though it is active and mlConsent=1
    // AND a new free portrait uploaded by OWNER_A (or another owner sharing cus_test) is also blocked!
    const siblingFree = await submitDraft(site, { ownerToken: OWNER_A, name: 'Alden', plan: 'free', mlConsent: true });
    assert.equal((await site.approve(siblingFree.body.id)).status, 200);

    // 2. Cluster B: never-consented portrait deleted, consented sibling remains eligible
    const neverConsented = await submitDraft(site, {
      ownerToken: OWNER_B,
      name: 'Caleb',
      plan: 'free',
      mlConsent: false
    });
    const consentedSibling = await submitDraft(site, {
      ownerToken: OWNER_B,
      name: 'Dorian',
      plan: 'free',
      mlConsent: true
    });
    assert.equal((await site.approve(neverConsented.body.id)).status, 200);
    assert.equal((await site.approve(consentedSibling.body.id)).status, 200);

    // Delete the never-consented portrait
    assert.equal((await site.call('/api/profile/remove', { id: neverConsented.body.id, ownerToken: OWNER_B })).status, 200);

    // Tombstone count stays 3 (none added for never-consented deletion)
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM ml_revoked_tombstones')[0].n, 3);

    // Verify Cluster A siblings are excluded and Cluster B consented sibling survives
    const reader = openVotes(site.file);
    try {
      const ds = reader.consentedCalibrationDataset({ minVotes: 0 });
      assert.equal(ds.revokedTombstoneCount, 3);
      assert.deepEqual(ds.portraits.map(p => p.id), [consentedSibling.body.id]);
    } finally {
      reader.close();
    }
  } finally {
    site.close();
  }
});

both('live POST /api/profile/consent withdraws and re-opts-in without deleting portrait', async backend => {
  const site = openSite(backend);
  try {
    const res = await submitDraft(site, { ownerToken: OWNER_A, name: 'Helena', mlConsent: true });
    assert.equal(res.status, 201);
    assert.equal((await site.approve(res.body.id)).status, 200);
    assert.equal((await site.call('/api/guess', { person: res.body.id, player: STRANGER_1, guess: 'Nora' })).status, 200);

    // Withdraw ML consent live
    const withdraw = await site.call('/api/profile/consent', {
      id: res.body.id,
      ownerToken: OWNER_A,
      mlConsent: false
    });
    assert.equal(withdraw.status, 200);
    assert.equal(withdraw.body.mlConsent, false);
    assert.equal(withdraw.body.mlConsentVersion, null);

    // Portrait stays live for guessing & dashboard, zero tombstones written
    assert.equal((await site.call(`/api/person/${res.body.id}`)).status, 200);
    assert.equal((await site.call(`/api/photo/${res.body.id}.jpg`)).status, 200);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM ml_revoked_tombstones')[0].n, 0);
    const dashAfterWithdraw = await site.call(`/api/profile?owner=${OWNER_A}`);
    assert.equal(dashAfterWithdraw.body.profiles[0].mlConsent, false);
    assert.ok(dashAfterWithdraw.body.profiles[0].mlConsentRevokedAt);

    {
      const reader = openVotes(site.file);
      try {
        assert.equal(reader.consentedCalibrationDataset({ minVotes: 1 }).totalConsentedPortraits, 0);
      } finally {
        reader.close();
      }
    }

    // Re-opt-in restores eligibility without re-uploading
    const reopt = await site.call('/api/profile/consent', {
      id: res.body.id,
      ownerToken: OWNER_A,
      mlConsent: true
    });
    assert.equal(reopt.status, 200);
    assert.equal(reopt.body.mlConsent, true);
    assert.equal(reopt.body.mlConsentVersion, ML_CONSENT_VERSION);

    {
      const reader = openVotes(site.file);
      try {
        const ds = reader.consentedCalibrationDataset({ minVotes: 1 });
        assert.equal(ds.totalConsentedPortraits, 1);
        assert.equal(ds.portraits[0].id, res.body.id);
      } finally {
        reader.close();
      }
    }
  } finally {
    site.close();
  }
});

test('tools/export-consented-calibration.js produces deterministic salted hashes, valid schema, and zero raw tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ml-accept-export-'));
  const dbPath = join(dir, 'guesses.db');
  const outA = join(dir, 'snap-a.json');
  const outB = join(dir, 'snap-b.json');
  const outOtherSalt = join(dir, 'snap-other.json');
  const scriptPath = new URL('../tools/export-consented-calibration.js', import.meta.url).pathname;

  try {
    const votes = openVotes(dbPath);
    const pid = 'u_4444444444444444';
    votes.saveConsent({ id: pid, version: CONSENT.version, ai: false });
    votes.createProfileDraft({
      id: pid,
      ownerToken: OWNER_A,
      name: 'Linnea',
      alsoRight: ['Lina'],
      plan: 'monthly',
      imageBytes: Buffer.from(photo('export-test'), 'base64'),
      status: 'pending',
      mlConsent: true
    });
    votes.markPaid({
      id: pid,
      sessionId: 'cs_export_1',
      customerId: 'cus_secret_export_99',
      subscriptionId: 'sub_secret_export_99'
    });
    assert.equal(votes.approvePhoto(pid), true);
    const [active] = votes.activeProfiles();

    // Self-vote ignored + two stranger pre-reveal first-exposure guesses included
    votes.take({ person: active, player: OWNER_A, by: 'player', typed: 'Linnea', groupAccents: true, minVotes: 2 });
    votes.take({ person: active, player: STRANGER_1, by: 'player', typed: 'Linnea', groupAccents: true, minVotes: 2 });
    votes.take({ person: active, player: STRANGER_1, by: 'player', typed: 'Clara', groupAccents: true, minVotes: 2 });
    votes.take({ person: active, player: STRANGER_2, by: 'player', typed: 'Freya', groupAccents: true, minVotes: 2 });

    // Programmatic export determinism & schema check
    const prog1 = exportConsentedSnapshot(votes, { minVotes: 2, hashSalt: 'fixed-salt-01' });
    const prog2 = exportConsentedSnapshot(votes, { minVotes: 2, hashSalt: 'fixed-salt-01' });
    votes.close();

    assert.equal(prog1.consent_version, ML_CONSENT_VERSION);
    assert.equal(prog1.min_votes_threshold, 2);
    assert.equal(prog1.total_consented_portraits, 1);
    assert.equal(prog1.eligible_portraits_at_min_votes, 1);
    assert.equal(prog1.ready_for_held_out_calibration, false);

    const p = prog1.portraits[0];
    assert.equal(p.portrait_id, pid);
    assert.equal(p.owner_key_hash, prog2.portraits[0].owner_key_hash);
    assert.equal(p.owner_player_hash, prog2.portraits[0].owner_player_hash);
    assert.equal(p.stripe_customer_hash, prog2.portraits[0].stripe_customer_hash);
    assert.equal(p.stripe_subscription_hash, prog2.portraits[0].stripe_subscription_hash);
    assert.match(p.owner_key_hash, /^own_[0-9a-f]{24}$/);
    assert.match(p.owner_player_hash, /^plr_[0-9a-f]{24}$/);
    assert.match(p.stripe_customer_hash, /^cus_[0-9a-f]{24}$/);
    assert.match(p.stripe_subscription_hash, /^sub_[0-9a-f]{24}$/);
    assert.deepEqual(p.consent, {
      opted_in: true,
      consent_version: ML_CONSENT_VERSION,
      consented_at: p.consent.consented_at,
      adult_18_plus: true,
      own_photo_attested: true,
      offline_ml_scope: true
    });
    assert.ok(Date.parse(p.consent.consented_at) > 0);
    assert.equal(p.first_exposure_guess_count, 2);
    assert.equal(p.meets_min_votes, true);
    assert.deepEqual(p.guesses.map(g => g.typed), ['Linnea', 'Freya']);
    for (const g of p.guesses) {
      assert.match(g.player_hash, /^plr_[0-9a-f]{24}$/);
      assert.ok(Number.isInteger(g.number));
      assert.ok(Date.parse(g.guessed_at) > 0);
    }

    // Zero raw tokens anywhere in exported JSON
    const serialized = JSON.stringify(prog1);
    for (const raw of [OWNER_A, 'cus_secret_export_99', 'sub_secret_export_99', STRANGER_1, STRANGER_2]) {
      assert.equal(serialized.includes(raw), false, `snapshot must not contain raw token ${raw}`);
    }

    // CLI default salt file persistence (0o600) + --salt override
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '2', '--out', outA], { encoding: 'utf8' });
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '2', '--out', outB], { encoding: 'utf8' });
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '2', '--salt', 'different-salt', '--out', outOtherSalt], { encoding: 'utf8' });

    assert.equal(statSync(join(dir, '.ml-export-salt')).mode & 0o777, 0o600);
    const cliA = JSON.parse(readFileSync(outA, 'utf8'));
    const cliB = JSON.parse(readFileSync(outB, 'utf8'));
    const cliOther = JSON.parse(readFileSync(outOtherSalt, 'utf8'));

    assert.equal(cliA.portraits[0].owner_key_hash, cliB.portraits[0].owner_key_hash);
    assert.equal(cliA.portraits[0].owner_player_hash, cliB.portraits[0].owner_player_hash);
    assert.equal(cliA.portraits[0].stripe_customer_hash, cliB.portraits[0].stripe_customer_hash);
    assert.equal(cliA.portraits[0].stripe_subscription_hash, cliB.portraits[0].stripe_subscription_hash);
    assert.notEqual(cliOther.portraits[0].owner_key_hash, cliA.portraits[0].owner_key_hash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('zero U+2014 em dashes across SPEC-designated site files and pure-JS sha256Hex has zero node:* imports in Worker modules', () => {
  const noEmDashFiles = [
    'public/evaluate.html',
    'public/evaluate.js',
    'public/results.js',
    'public/privacy.html',
    'src/evaluation.js',
    'public/community.css'
  ];
  for (const rel of noEmDashFiles) {
    const content = readFileSync(new URL(rel, ROOT), 'utf8');
    assert.equal(content.includes('\u2014'), false, `${rel} must contain zero U+2014 em dashes`);
  }

  // All src/*.js files must contain zero U+2014 em dashes
  for (const file of readdirSync(new URL('src/', ROOT))) {
    if (!file.endsWith('.js')) continue;
    const content = readFileSync(new URL(`src/${file}`, ROOT), 'utf8');
    assert.equal(content.includes('\u2014'), false, `src/${file} must contain zero U+2014 em dashes`);
  }

  // Worker-imported modules must stay free of node:* built-ins (wrangler.jsonc has no nodejs_compat)
  for (const rel of ['src/worker.js', 'src/app.js', 'src/evaluation.js', 'src/review.js', 'src/score.js']) {
    const content = readFileSync(new URL(rel, ROOT), 'utf8');
    assert.equal(/['"]node:[^'"]+['"]/.test(content), false, `${rel} must not import node:* built-ins`);
  }

  // Verify sha256Hex matches standard test vector ("abc")
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

both('community-votes-only scoring below and at minVotes with zero Workers AI invocation on draft, approve, or guess', async backend => {
  let aiCalls = 0;
  const ai = {
    run: async () => {
      aiCalls += 1;
      return { response: JSON.stringify({ cohort: 'neutral', top: [{ name: 'Osmira', score: 35 }] }) };
    }
  };
  const site = openSite(backend, { env: { MIN_VOTES: '20' }, ai });
  try {
    // 1. Curated portrait with stored aiPriors returns source: unavailable below minVotes (0/20 and 1/20)
    const curated0 = await site.call('/api/guess', { person: 'c01', player: hexToken('4'), guess: 'Jonathan' });
    assert.equal(curated0.status, 200);
    assert.deepEqual(curated0.body, {
      guess: 'Jonathan',
      name: curated0.body.name,
      right: curated0.body.right,
      score: null,
      source: 'unavailable',
      voters: 0,
      minVotes: 20,
      same: null,
      topGuesses: [],
      topGuessesSource: 'unavailable',
      ...(curated0.body.credit ? { credit: curated0.body.credit } : {})
    });
    assert.equal('calibrated' in curated0.body, false);

    // 2. Submitted portrait with aiConsent: true still records ai_ok = 0, never invokes Workers AI on draft/approve/guess
    const draft = await submitDraft(site, { ownerToken: OWNER_A, name: 'Rowan', aiConsent: true, mlConsent: true });
    assert.equal(draft.status, 201);
    assert.equal(site.rows('SELECT ai_ok FROM photo_records WHERE id = ?', draft.body.id)[0].ai_ok, 0);
    assert.equal((await site.approve(draft.body.id)).status, 200);
    assert.equal(aiCalls, 0);

    // Collect 19 human guesses below minVotes=20: every response stays unavailable with empty topGuesses
    const seededNames = [
      'Clara', 'Clara', 'Clara', 'Clara', 'Clara',
      'Liam', 'Liam', 'Liam', 'Liam',
      'Miriam', 'Miriam', 'Miriam',
      'Noah', 'Noah', 'Noah',
      'Lucas', 'Lucas',
      'Sora',
      'Zara'
    ];
    for (let i = 0; i < seededNames.length; i++) {
      const pToken = (i + 10).toString(16).padStart(32, '0');
      const g = await site.call('/api/guess', { person: draft.body.id, player: pToken, guess: seededNames[i] });
      assert.equal(g.status, 200);
      assert.equal(g.body.source, 'unavailable');
      assert.equal(g.body.score, null);
      assert.equal(g.body.same, null);
      assert.equal(g.body.voters, i);
      assert.equal(g.body.minVotes, 20);
      assert.deepEqual(g.body.topGuesses, []);
      assert.equal(g.body.topGuessesSource, 'unavailable');
      assert.equal('calibrated' in g.body, false);
    }
    assert.equal(aiCalls, 0, 'Workers AI must never be invoked');

    // 20th distinct player vote (actually 21st request sees 20 prior votes -> minVotes=20 reached!)
    const g20 = await site.call('/api/guess', { person: draft.body.id, player: hexToken('5'), guess: 'Sora' });
    assert.equal(g20.status, 200);
    assert.equal(g20.body.source, 'unavailable', '20th voter saw 19 prior votes (< 20)');

    const g21 = await site.call('/api/guess', { person: draft.body.id, player: hexToken('6'), guess: 'Clara' });
    assert.equal(g21.status, 200);
    assert.equal(g21.body.source, 'votes');
    assert.equal(g21.body.voters, 20);
    assert.equal(g21.body.same, 5);
    assert.equal(g21.body.score, 25);
    assert.equal(g21.body.topGuessesSource, 'votes');
    assert.deepEqual(g21.body.topGuesses, [
      { name: 'Clara', percent: 25, count: 5 },
      { name: 'Liam', percent: 20, count: 4 },
      { name: 'Miriam', percent: 15, count: 3 },
      { name: 'Noah', percent: 15, count: 3 },
      { name: 'Lucas', percent: 10, count: 2 }
    ]);
    assert.equal(aiCalls, 0);
  } finally {
    site.close();
  }
});

test('browser E2E: /evaluate.html unbundled opt-in -> review gate -> /results/:id 1-click consent withdrawal & re-opt-in without deleting portrait', { timeout: 60_000 }, async t => {
  if (!process.env.CHROME) {
    t.skip('CHROME not set; run via npm test / tools/run.sh for headless Chrome checks');
    return;
  }
  const server = await startServer({ env: { REVIEW_KEY } });
  const chrome = await openChrome();
  const page = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.querySelector('#sample-preview img')?.complete);

    // Unchecked by default + aria-describedby points to fine print
    const initial = await page.run(() => ({
      checked: document.getElementById('ml-consent-box').checked,
      describedBy: document.getElementById('ml-consent-box').getAttribute('aria-describedby'),
      fineprintExists: Boolean(document.getElementById('ml-consent-fineprint'))
    }));
    assert.equal(initial.checked, false);
    assert.equal(initial.describedBy, 'ml-consent-fineprint');
    assert.equal(initial.fineprintExists, true);

    // Submit with ML opt-in checked
    await page.ask('DOM.enable');
    const { root } = await page.ask('DOM.getDocument');
    const { nodeId } = await page.ask('DOM.querySelector', { nodeId: root.nodeId, selector: '#photo-input' });
    await page.ask('DOM.setFileInputFiles', { nodeId, files: [SAMPLE_FACE_PATH] });
    await page.until(() => !document.getElementById('zoom-wrap').hidden);
    await page.run(() => {
      const nameEl = document.getElementById('real-name');
      nameEl.value = 'Sylvan';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('consent-box').click();
      document.getElementById('ml-consent-box').click();
    });
    await page.run(() => document.getElementById('submit-btn').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.click('#submit-btn');

    await page.until(() => !document.getElementById('free-success').hidden);
    const resultsUrl = await page.run(() => document.getElementById('free-results-url').textContent);
    const id = resultsUrl.match(/\/results\/(u_[0-9a-f]{16})#key=[0-9a-f]{32}$/)[1];

    // Checkbox resets after submission; review gate keeps export empty until approved
    assert.equal(await page.run(() => document.getElementById('ml-consent-box').checked), false);
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0);

    assert.equal(server.votes.approvePhoto(id), true);
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 1);

    // Navigate to /results/:id and withdraw ML consent in 1 click without deleting portrait
    await page.go(resultsUrl);
    await page.until(() => Boolean(document.querySelector('#results-panel .ml-consent-btn')));
    assert.equal(await page.run(() => document.querySelector('.ml-status-chip').textContent.trim()), 'ML training: Opted in');

    await page.run(() => document.querySelector('.ml-consent-btn').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.click('.ml-consent-btn');
    await page.until(() => document.querySelector('.ml-status-chip')?.textContent.trim() === 'ML training: Off');
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0);
    assert.equal(server.votes.profileStatus(id), 'active');

    // Re-opt-in in 1 click on /results/:id
    await page.run(() => document.querySelector('.ml-consent-btn').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.click('.ml-consent-btn');
    await page.until(() => document.querySelector('.ml-status-chip')?.textContent.trim() === 'ML training: Opted in');
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 1);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await chrome.close();
    await server.close();
  }
});
