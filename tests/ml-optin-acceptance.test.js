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
import { openVotes } from '../src/votes.js';
import { openDurableVotes } from '../src/worker.js';
import { exportConsentedSnapshot } from '../tools/export-consented-calibration.js';
import { MODEL_GUESSES, estimateGuess } from '../src/estimate.js';
import { madeUp } from '../src/people.js';
import { AGREED, MODEL_ANSWER, backends, eventually, guessed, madeUpModel, openSite, photo } from './sites.js';

const ROOT = new URL('..', import.meta.url);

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
  plan = 'single',
  mark = 'portrait-marker-secret',
  consent = AGREED.consent,
  consentVersion = AGREED.consentVersion,
  gender = AGREED.gender,
  aiConsent = false,
  mlConsent
} = {}) {
  return site.call('/api/profile/draft', {
    ownerToken,
    name,
    alsoRight,
    gender,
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
    assert.equal(unbundled.body.status, 'pending');
    assert.equal(unbundled.body.mlConsent, false);
    assert.equal(unbundled.body.mlConsentVersion, null);
    assert.equal((await site.pay(unbundled.body.id)).status, 200);

    // 4. Opted-in portrait is blocked by human review gate until approved
    const optedIn = await submitDraft(site, { ownerToken: OWNER_B, name: 'Osmira', mlConsent: true });
    assert.equal(optedIn.status, 201);
    assert.equal(optedIn.body.status, 'pending');
    assert.equal((await site.pay(optedIn.body.id)).status, 200);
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

    // Approve both paid portraits (unbundled stays excluded because mlConsent: false)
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
    // 1. Cluster A: first portrait with mlConsent=true, paid with Stripe customer + subscription
    const first = await submitDraft(site, {
      ownerToken: OWNER_A,
      name: 'Zebulon',
      plan: 'single',
      mark: 'cluster-a-secret-jpeg-bytes',
      mlConsent: true
    });
    assert.equal(first.status, 201);
    assert.equal((await site.pay(first.body.id, 'sub_cluster_a')).status, 200);
    assert.equal((await site.approve(first.body.id)).status, 200);
    assert.equal((await site.call('/api/guess', { person: first.body.id, player: STRANGER_1, guess: 'Wrenlock' })).status, 200);

    // Second portrait paid under the same Stripe customer (simulating cluster sibling before deletion)
    const siblingSameOwner = await submitDraft(site, {
      ownerToken: OWNER_A,
      name: 'Quillon',
      plan: 'single',
      mark: 'cluster-a-sibling',
      mlConsent: true
    });
    assert.equal(siblingSameOwner.status, 201);
    assert.equal((await site.pay(siblingSameOwner.body.id, 'sub_cluster_a')).status, 200);
    assert.equal((await site.approve(siblingSameOwner.body.id)).status, 200);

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

    // Sibling portrait in Cluster A is blocked from calibration dataset even though it is active and mlConsent=1
    // AND a new portrait uploaded by OWNER_C sharing cus_test is also blocked!
    const siblingCustomer = await submitDraft(site, { ownerToken: OWNER_C, name: 'Alden', plan: 'single', mlConsent: true });
    assert.equal((await site.pay(siblingCustomer.body.id)).status, 200);
    assert.equal((await site.approve(siblingCustomer.body.id)).status, 200);

    // 2. Cluster B: never-consented portrait deleted, consented sibling remains eligible
    const neverConsented = await submitDraft(site, {
      ownerToken: OWNER_B,
      name: 'Caleb',
      plan: 'single',
      mlConsent: false
    });
    const consentedSibling = await submitDraft(site, {
      ownerToken: OWNER_B,
      name: 'Dorian',
      plan: 'single',
      mlConsent: true
    });
    assert.equal((await site.pay(neverConsented.body.id, null, 'cus_cluster_b')).status, 200);
    assert.equal((await site.pay(consentedSibling.body.id, null, 'cus_cluster_b')).status, 200);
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
    assert.equal((await site.pay(res.body.id)).status, 200);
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

both('a face that the name model has scored shows its scores with the real guesses added in, however many have guessed, and an approved photo goes to the name model once', async backend => {
  const model = madeUpModel();
  const site = openSite(backend, { env: { MIN_VOTES: '20' }, ai: model });
  try {
    // 1. A face of the deck that nobody has guessed yet: the scores that were saved for it ahead of time, and no name has a count
    const likely = estimateGuess({ person: madeUp.people.find(({ id }) => id === 'c01'), guess: 'Jonathan' });
    const curated0 = await site.call('/api/guess', { person: 'c01', player: hexToken('4'), guess: 'Jonathan' });
    assert.equal(curated0.status, 200);
    assert.deepEqual(curated0.body, {
      guess: 'Jonathan',
      name: curated0.body.name,
      right: curated0.body.right,
      score: likely.score,
      source: 'estimate',
      voters: 0,
      minVotes: 20,
      same: 0,
      topGuesses: likely.top,
      topGuessesSource: 'estimate',
      ...(curated0.body.credit ? { credit: curated0.body.credit } : {})
    });
    assert.equal('calibrated' in curated0.body, false);
    assert.equal(model.asked.length, 0, 'a face of the deck never goes to the model');

    // 2. A submitted photo: nothing goes to the model when it is sent, one request once it is approved, and the unbundled ML choice changes nothing about that
    const draft = await submitDraft(site, { ownerToken: OWNER_A, name: 'Rowan', aiConsent: true, mlConsent: true });
    assert.equal(draft.status, 201);
    assert.equal((await site.pay(draft.body.id)).status, 200);
    assert.equal(site.rows('SELECT ai_ok FROM photo_records WHERE id = ?', draft.body.id)[0].ai_ok, 1, 'the agreement covers the name estimate');
    assert.equal(model.asked.length, 0);
    assert.equal((await site.approve(draft.body.id)).status, 200);
    assert.equal(await eventually(() => (site.rows('SELECT ai_priors FROM profiles WHERE id = ?', draft.body.id)[0].ai_priors ?? '').includes('Daniel')), true);
    assert.equal(model.asked.length, 1);
    for (const secret of ['Rowan', 'Zeb', draft.body.id, OWNER_A]) assert.equal(model.asked[0].text.includes(secret), false, `the model must not get ${secret}`);

    // 19 players guess: each sees the model's names of the owner's gender, with the guesses before theirs added in
    const upload = { id: draft.body.id, community: true, name: 'Rowan', alsoRight: [], gender: 'm', aiPriors: { top: MODEL_ANSWER.top } };
    const seededNames = [
      'Clara', 'Clara', 'Clara', 'Clara', 'Clara',
      'Liam', 'Liam', 'Liam', 'Liam',
      'Miriam', 'Miriam', 'Miriam',
      'Noah', 'Noah', 'Noah',
      'Lucas', 'Lucas',
      'Sora',
      'Zara'
    ];
    const before = {};
    for (let i = 0; i < seededNames.length; i++) {
      const pToken = (i + 10).toString(16).padStart(32, '0'), typed = seededNames[i], same = before[typed] ?? 0;
      const g = await site.call('/api/guess', { person: draft.body.id, player: pToken, guess: typed });
      assert.equal(g.status, 200);
      assert.deepEqual([g.body.source, g.body.topGuessesSource, g.body.voters, g.body.minVotes], ['estimate', 'estimate', i, 20]);
      assert.deepEqual([g.body.same, g.body.score], [same, Math.floor(100 * same / (MODEL_GUESSES + i))], `${typed} is none of the model's names for this photo, so its score is what the players before made of it`);
      assert.deepEqual(g.body.topGuesses, estimateGuess({ person: upload, guess: typed, real: guessed(before) }).top);
      assert.equal('calibrated' in g.body, false);
      before[typed] = same + 1;
    }
    assert.equal(model.asked.length, 1, 'the model is asked once');

    // The 20th and the 21st player: nothing switches at MIN_VOTES. With 20 real guesses the players weigh as much as the model.
    const g20 = await site.call('/api/guess', { person: draft.body.id, player: hexToken('5'), guess: 'Sora' });
    assert.deepEqual([g20.status, g20.body.source, g20.body.voters, g20.body.same, g20.body.score], [200, 'estimate', 19, 1, 2]);

    const g21 = await site.call('/api/guess', { person: draft.body.id, player: hexToken('6'), guess: 'Clara' });
    assert.deepEqual([g21.status, g21.body.source, g21.body.topGuessesSource, g21.body.voters, g21.body.same, g21.body.score], [200, 'estimate', 'estimate', 20, 5, 12], 'five of 20 real guesses and nothing from the model: 500 / 40');
    assert.deepEqual(g21.body.topGuesses, estimateGuess({ person: upload, guess: 'Clara', real: guessed({ ...before, Sora: 2 }) }).top);
    assert.deepEqual(g21.body.topGuesses.find(({ name }) => name === 'Daniel'), { name: 'Daniel', percent: 10, count: 0 }, "the model's 20 for Daniel counts half by now");
    assert.deepEqual(site.rows('SELECT score, score_source FROM guesses WHERE person = ? ORDER BY number DESC LIMIT 2', draft.body.id), [{ score: 12, score_source: 'estimate' }, { score: 2, score_source: 'estimate' }], 'the scores that were shown are the scores that are kept');
    assert.equal(model.asked.length, 1);
  } finally {
    site.close();
  }
});
