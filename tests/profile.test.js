// End-to-end tests for sending a photo, approval, live rotation, guesses and self-serve removal, and for payments from when sending one cost money.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ML_CONSENT_VERSION, sha256Hex } from '../src/evaluation.js';
import { startServer } from '../src/server.js';
import { computeStripeHmacHex } from '../src/stripe.js';
import { openVotes } from '../src/votes.js';
import { openDurableVotes } from '../src/worker.js';
import { exportConsentedSnapshot } from '../tools/export-consented-calibration.js';
import { openChrome } from './chrome.js';
import { AGREED, REVIEW_KEY, bearer } from './sites.js';

const SAMPLE_JPEG = readFileSync(new URL('../public/faces/c01.jpg', import.meta.url));
const SAMPLE_BASE64 = `data:image/jpeg;base64,${SAMPLE_JPEG.toString('base64')}`;
const OWNER = 'a'.repeat(32);
const STRANGER_1 = 'b'.repeat(32);
const STRANGER_2 = 'c'.repeat(32);
const STRANGER_3 = 'd'.repeat(32);
const WEBHOOK_SECRET = 'whsec_test_secret_key_for_hmac_verification';

const ask = ({ url }, path, { method = 'GET', headers = {}, body } = {}) => new Promise((yes, no) => {
  const { hostname, port } = new URL(url);
  request({ hostname, port, path, method, headers, agent: false }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk)).on('end', () => {
      const buffer = Buffer.concat(chunks);
      yes({ status: response.statusCode, headers: response.headers, buffer, text: buffer.toString('utf8') });
    });
  }).on('error', no).end(body);
});

const approve = async (server, id) => {
  const { status } = await ask(server, '/api/review', { method: 'POST', headers: { 'Content-Type': 'application/json', ...bearer(REVIEW_KEY) }, body: JSON.stringify({ id, decision: 'approve' }) });
  assert.equal(status, 200);
};

test('a photo is sent for free, waits hidden, is approved, collects guesses and is removed', async () => {
  const server = await startServer({ env: { MIN_VOTES: '20', REVIEW_KEY } });
  const post = (path, body, headers = {}) => ask(server, path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const dash = async () => JSON.parse((await ask(server, `/api/profile?owner=${OWNER}`)).text);
  const deck = async (mode = '') => JSON.parse((await ask(server, `/api/people${mode}`)).text).people;

  try {
    assert.equal((await post('/api/profile/swap', { ownerToken: OWNER, name: 'Patrick', imageBase64: SAMPLE_BASE64, ...AGREED })).status, 404);
    assert.deepEqual(await dash(), { open: true, enough: false, notices: [], profiles: [] });
    const noConsent = await post('/api/profile/draft', { ownerToken: OWNER, name: 'Alice', gender: 'f', imageBase64: SAMPLE_BASE64 });
    assert.equal(noConsent.status, 400);
    assert.match(JSON.parse(noConsent.text).error, /tick the box to agree/);

    // 1. Sent: it waits for approval at once, and there is nothing to pay
    const draftRes = await post('/api/profile/draft', { ownerToken: OWNER, name: 'patrick', alsoRight: 'Pat, Paddy', imageBase64: SAMPLE_BASE64, ...AGREED });
    assert.equal(draftRes.status, 201);
    const draft = JSON.parse(draftRes.text);
    assert.match(draft.id, /^u_[0-9a-f]{16}$/);
    assert.deepEqual(draft, { id: draft.id, status: 'review', resultsUrl: `/results/${draft.id}`, mlConsent: false, mlConsentVersion: null });

    // 2. While it waits, only its owner and the reviewer can see it
    assert.equal((await deck()).some(p => p.id === draft.id), false);
    assert.equal((await deck('?mode=daily')).some(p => p.id === draft.id), false);
    assert.equal((await ask(server, `/api/person/${draft.id}`)).status, 404);
    assert.equal((await ask(server, `/api/photo/${draft.id}.jpg`)).status, 404);
    assert.equal((await ask(server, `/api/photo/${draft.id}.jpg`, { headers: bearer(OWNER) })).status, 200);
    assert.equal((await ask(server, `/api/photo/${draft.id}.jpg`, { headers: bearer(REVIEW_KEY) })).status, 200);
    assert.equal((await post('/api/guess', { person: draft.id, player: STRANGER_1, guess: 'Patrick' })).status, 404);

    // 3. Approved: players get it first, without the owner's name
    await approve(server, draft.id);
    const [first] = await deck();
    assert.equal(first.id, draft.id);
    assert.deepEqual(Object.keys(first), ['id', 'face', 'alt', 'width', 'height']);
    assert.equal(JSON.stringify(first).toLowerCase().includes('patrick'), false);
    assert.equal((await ask(server, `/api/person/${draft.id}`)).status, 200);
    const photoRes = await ask(server, `/api/photo/${draft.id}.jpg`);
    assert.deepEqual([photoRes.status, photoRes.headers['content-type']], [200, 'image/jpeg']);
    assert.deepEqual(photoRes.buffer, SAMPLE_JPEG);

    // 4. Without scores of its own, and with fewer than MIN_VOTES guesses (20 here), a guess gets no score, and every guess is kept
    for (const [idx, [player, typed, expectRight]] of [[STRANGER_1, 'Daniel', false], [STRANGER_2, 'Daniel', false], [STRANGER_3, 'Pat', true]].entries()) {
      const g = await post('/api/guess', { person: draft.id, player, guess: typed });
      assert.equal(g.status, 200);
      const body = JSON.parse(g.text);
      assert.equal(body.right, expectRight, typed);
      assert.deepEqual([body.source, body.topGuessesSource, body.score, body.same, body.topGuesses], ['unavailable', 'unavailable', null, null, []], typed);
      assert.equal(body.voters, idx, typed);
    }
    const [report] = (await dash()).profiles;
    assert.deepEqual([report.status, report.resultsUrl, report.voters, report.rightCount, report.rightPercent], ['active', `/results/${draft.id}`, 3, 1, 33]);
    assert.equal('guessUrl' in report, false);
    assert.ok(report.headline.includes('a Daniel (67%)'));
    assert.deepEqual(report.breakdown.map(b => [b.name, b.count, b.isRight]), [['Daniel', 2, false], ['Pat', 1, true]]);

    // 5. Its owner can remove it at any time
    assert.equal((await post('/api/profile/remove', { id: draft.id, ownerToken: OWNER })).status, 200);
    assert.equal((await deck()).some(p => p.id === draft.id), false);
    assert.equal((await ask(server, `/api/photo/${draft.id}.jpg`)).status, 404);
    assert.equal((await ask(server, `/api/person/${draft.id}`)).status, 410);
    assert.deepEqual(await dash(), { open: true, enough: false, notices: [], profiles: [] });
  } finally {
    await server.close();
  }
});

test('a payment notice counts only with the signature of Stripe', async () => {
  const server = await startServer({ env: { STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, REVIEW_KEY } });
  const id = 'u_00000000000000d1';
  const status = () => server.votes.profileStatus(id);
  const tell = (body, signature) => ask(server, '/api/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature }, body });
  try {
    // From when sending a photo cost money: one that still waits for its payment.
    server.votes.createProfileDraft({ id, ownerToken: OWNER, name: 'Patrick', alsoRight: [], gender: 'm', plan: 'single', status: 'pending', imageBytes: SAMPLE_JPEG });
    const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', client_reference_id: id, payment_status: 'paid', customer: 'cus_1' } } });
    const time = Math.floor(Date.now() / 1000);
    assert.equal((await tell(body, `t=${time},v1=deadbeef`)).status, 400);
    assert.equal(status(), 'pending');
    assert.equal((await tell(body, `t=${time},v1=${await computeStripeHmacHex(WEBHOOK_SECRET, time, body)}`)).status, 200);
    assert.equal(status(), 'review');
  } finally {
    await server.close();
  }
});

test('Worker-safe pure-JS sha256Hex, zero node:* imports in Worker modules, and zero em dashes in src/evaluation.js', () => {
  for (const sample of ['', 'abc', 'hello world', 'Joséphine — café 2026', 'x'.repeat(200)]) {
    const expected = createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.equal(sha256Hex(sample), expected, `sha256Hex mismatch for ${sample.slice(0, 20)}`);
  }
  for (const rel of ['../src/evaluation.js', '../src/review.js', '../src/app.js', '../src/worker.js']) {
    const source = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.equal(/['"]node:[^'"]+['"]/.test(source), false, `${rel} must not import node:* modules`);
  }
  const evalSource = readFileSync(new URL('../src/evaluation.js', import.meta.url), 'utf8');
  assert.equal(evalSource.includes('\u2014'), false, 'src/evaluation.js must not contain U+2014 em dashes');
});

test('unbundled ML calibration opt-in, approval gate, live withdrawal/re-opt-in, self-vote guard, pre-reveal export, DO parity, and CLI salt handling', async () => {
  const server = await startServer({ env: { MIN_VOTES: '2', REVIEW_KEY } });
  const OPTED_OUT_OWNER = '1'.repeat(32);
  const OPTED_IN_OWNER = '2'.repeat(32);

  try {
    // Non-boolean mlConsent is rejected cleanly on draft
    const badMl = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OPTED_IN_OWNER,
        name: 'Mateo',
        ...AGREED,
        mlConsent: 'yes',
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(badMl.status, 400);

    // 1. Publishing without mlConsent works identically (unbundled) and stays out of ML dataset
    const optedOutDraft = JSON.parse((await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OPTED_OUT_OWNER,
        name: 'Claire',
        ...AGREED,
        imageBase64: SAMPLE_BASE64
      })
    })).text);
    assert.equal(optedOutDraft.status, 'review');
    assert.equal(optedOutDraft.mlConsent, false);
    assert.equal(optedOutDraft.mlConsentVersion, null);
    await approve(server, optedOutDraft.id);

    // 2. Explicit mlConsent: true records versioned consent, but stays excluded while awaiting human approval
    const optedInDraft = JSON.parse((await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OPTED_IN_OWNER,
        name: 'Mateo',
        alsoRight: 'Matt',
        ...AGREED,
        mlConsent: true,
        imageBase64: SAMPLE_BASE64
      })
    })).text);
    assert.equal(optedInDraft.status, 'review');
    assert.equal(optedInDraft.mlConsent, true);
    assert.equal(optedInDraft.mlConsentVersion, ML_CONSENT_VERSION);
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0, 'unapproved portrait must stay excluded');

    await approve(server, optedInDraft.id);
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 1);

    // 3. Collect guesses:
    // - Owner self-guess (player === OPTED_IN_OWNER) must NOT count as a vote or enter ML dataset
    await ask(server, '/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: optedInDraft.id, player: OPTED_IN_OWNER, guess: 'Mateo' })
    });
    // - First-exposure pre-reveal human guesses from STRANGER_1 and STRANGER_2 count
    await ask(server, '/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: optedInDraft.id, player: STRANGER_1, guess: 'Julian' })
    });
    // Post-reveal repeat guess by STRANGER_1 must NOT count
    await ask(server, '/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: optedInDraft.id, player: STRANGER_1, guess: 'Mateo' })
    });
    await ask(server, '/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: optedInDraft.id, player: STRANGER_2, guess: 'Matt' })
    });
    // Non-player guess followed by player guess from STRANGER_3: STRANGER_3 had prior exposure row, excluded from strict pre-reveal export
    server.votes.take({
      ...server.settings,
      person: { id: optedInDraft.id, name: 'Mateo', alsoRight: ['Matt'], ownerToken: OPTED_IN_OWNER },
      player: STRANGER_3,
      by: 'test',
      typed: 'PreSawIt'
    });
    await ask(server, '/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: optedInDraft.id, player: STRANGER_3, guess: 'Mateo' })
    });

    // Verify exported consented snapshot hashes secret keys, includes owner_player_hash, and includes only STRANGER_1 & STRANGER_2
    const snap = exportConsentedSnapshot(server.votes, { minVotes: 2, hashSalt: 'fixed-test-salt' });
    assert.equal(snap.total_consented_portraits, 1);
    assert.equal(snap.eligible_portraits_at_min_votes, 1);
    assert.equal(snap.portraits[0].portrait_id, optedInDraft.id);
    assert.match(snap.portraits[0].owner_key_hash, /^own_[0-9a-f]{24}$/);
    assert.match(snap.portraits[0].owner_player_hash, /^plr_[0-9a-f]{24}$/);
    assert.equal(JSON.stringify(snap).includes(OPTED_IN_OWNER), false, 'raw owner token must be hashed');
    assert.equal(JSON.stringify(snap).includes(STRANGER_1), false, 'raw player token must be hashed');
    assert.deepEqual(snap.portraits[0].guesses.map(g => g.typed), ['Julian', 'Matt']);

    // 4. Wrong owner cannot toggle consent (404); invalid payload returns 400; real owner can withdraw live without removing portrait
    const wrongOwnerToggle = await ask(server, '/api/profile/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: optedInDraft.id, ownerToken: OPTED_OUT_OWNER, mlConsent: false })
    });
    assert.equal(wrongOwnerToggle.status, 404);
    assert.equal((await ask(server, '/api/profile/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: optedInDraft.id, ownerToken: OPTED_IN_OWNER, mlConsent: 'no' })
    })).status, 400);

    const withdrawRes = await ask(server, '/api/profile/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: optedInDraft.id, ownerToken: OPTED_IN_OWNER, mlConsent: false })
    });
    assert.equal(withdrawRes.status, 200);
    assert.equal(JSON.parse(withdrawRes.text).mlConsent, false);

    // Owner dashboard report exposes mlConsent fields
    const evalAfterWithdraw = JSON.parse((await ask(server, `/api/profile?owner=${OPTED_IN_OWNER}`)).text).profiles[0];
    assert.equal(evalAfterWithdraw.mlConsent, false);
    assert.equal(evalAfterWithdraw.mlConsentVersion, null);
    assert.ok(evalAfterWithdraw.mlConsentRevokedAt);

    // Portrait stays active for friend guessing, while consented ML dataset drops to 0 immediately
    assert.equal((await ask(server, `/api/person/${optedInDraft.id}`)).status, 200);
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 1 }).totalConsentedPortraits, 0);

    // Re-opting in restores eligibility
    const reOptRes = await ask(server, '/api/profile/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: optedInDraft.id, ownerToken: OPTED_IN_OWNER, mlConsent: true })
    });
    assert.equal(reOptRes.status, 200);
    assert.equal(server.votes.consentedCalibrationDataset({ minVotes: 1 }).totalConsentedPortraits, 1);

    // 5. Removing portrait physically deletes profiles/guesses rows, records tombstone, and drops ML dataset to 0
    const rmRes = await ask(server, '/api/profile/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: optedInDraft.id, ownerToken: OPTED_IN_OWNER })
    });
    assert.equal(rmRes.status, 200);
    assert.equal(server.votes.photoBytes(optedInDraft.id), null);
    const datasetAfterDelete = server.votes.consentedCalibrationDataset({ minVotes: 1 });
    assert.equal(datasetAfterDelete.totalConsentedPortraits, 0);
    assert.equal(datasetAfterDelete.revokedTombstoneCount, 1);

    // 6. Cloudflare Durable Object SQLite parity for approval gate, self-vote blocking, real deletion + tombstone
    const rawDoDb = new DatabaseSync(':memory:');
    const doStorage = {
      sql: {
        exec(query, ...params) {
          const trimmed = query.trim();
          if (/^(CREATE|ALTER|INSERT|UPDATE|DELETE)\b/i.test(trimmed)) {
            rawDoDb.prepare(trimmed).run(...params);
            return { toArray: () => [] };
          }
          return { toArray: () => rawDoDb.prepare(trimmed).all(...params) };
        }
      },
      transactionSync(fn) {
        rawDoDb.exec('BEGIN IMMEDIATE');
        try { const r = fn(); rawDoDb.exec('COMMIT'); return r; } catch (e) { rawDoDb.exec('ROLLBACK'); throw e; }
      }
    };
    try {
      const doVotes = openDurableVotes(doStorage);
      doVotes.saveConsent({ id: 'u_1111111111111111', version: AGREED.consentVersion, ai: false });
      doVotes.createProfileDraft({
        id: 'u_1111111111111111',
        ownerToken: OPTED_IN_OWNER,
        name: 'Mateo',
        alsoRight: [],
        plan: 'free',
        imageBytes: new Uint8Array(SAMPLE_JPEG),
        status: 'review',
        mlConsent: true
      });
      assert.equal(doVotes.consentedCalibrationDataset({ minVotes: 0 }).totalConsentedPortraits, 0, 'DO enforces approval gate');
      assert.equal(doVotes.approvePhoto('u_1111111111111111'), true);
      const activeProf = doVotes.activeProfiles()[0];
      doVotes.take({ person: activeProf, player: OPTED_IN_OWNER, by: 'player', typed: 'Mateo', groupAccents: true, minVotes: 2 });
      doVotes.take({ person: activeProf, player: STRANGER_1, by: 'player', typed: 'Julian', groupAccents: true, minVotes: 2 });
      assert.equal(doVotes.consentedCalibrationDataset({ minVotes: 1 }).portraits[0].guesses.length, 1);

      assert.equal(doVotes.removeProfile({ id: 'u_1111111111111111', ownerToken: OPTED_IN_OWNER }), true);
      assert.equal(rawDoDb.prepare('SELECT COUNT(*) AS n FROM profiles WHERE id = ?').get('u_1111111111111111').n, 0, 'DO hard-deletes profile row');
      assert.equal(rawDoDb.prepare('SELECT COUNT(*) AS n FROM guesses WHERE person = ?').get('u_1111111111111111').n, 0, 'DO hard-deletes guess rows');
      assert.equal(rawDoDb.prepare('SELECT COUNT(*) AS n FROM ml_revoked_tombstones').get().n, 1, 'DO records salted SHA-256 tombstone');
      assert.equal(doVotes.consentedCalibrationDataset({ minVotes: 1 }).totalConsentedPortraits, 0);
    } finally {
      rawDoDb.close();
    }
  } finally {
    await server.close();
  }
});

test('POST /api/profile/consent still lets owners withdraw ML consent when REVIEW_KEY is unset', async () => {
  const server = await startServer({ env: { REVIEW_KEY: '' } });
  try {
    server.votes.saveConsent({ id: 'u_2222222222222222', version: AGREED.consentVersion, ai: false });
    server.votes.createProfileDraft({
      id: 'u_2222222222222222',
      ownerToken: OWNER,
      name: 'Elena',
      alsoRight: [],
      plan: 'free',
      imageBytes: SAMPLE_JPEG,
      status: 'active',
      mlConsent: true
    });
    const res = await ask(server, '/api/profile/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'u_2222222222222222', ownerToken: OWNER, mlConsent: false })
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).mlConsent, false);
  } finally {
    await server.close();
  }
});

test('tools/export-consented-calibration.js CLI persists 0600 default .ml-export-salt and respects --salt and --salt-file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ml-export-cli-'));
  const dbPath = join(dir, 'guesses.db');
  const out1 = join(dir, 'snap1.json');
  const out2 = join(dir, 'snap2.json');
  const outSalt = join(dir, 'snap-explicit-salt.json');
  const outSaltFile = join(dir, 'snap-salt-file.json');
  const customSaltPath = join(dir, 'custom.salt');
  const scriptPath = new URL('../tools/export-consented-calibration.js', import.meta.url).pathname;

  try {
    const votes = openVotes(dbPath);
    votes.saveConsent({ id: 'u_3333333333333333', version: AGREED.consentVersion, ai: false });
    votes.createProfileDraft({
      id: 'u_3333333333333333',
      ownerToken: OWNER,
      name: 'Lucas',
      alsoRight: [],
      plan: 'free',
      imageBytes: SAMPLE_JPEG,
      status: 'review',
      mlConsent: true
    });
    votes.approvePhoto('u_3333333333333333');
    const [active] = votes.activeProfiles();
    votes.take({ person: active, player: STRANGER_1, by: 'player', typed: 'Lucas', groupAccents: true, minVotes: 1 });
    votes.close();

    // Default .ml-export-salt created with 0o600 and reused across runs
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '1', '--out', out1], { encoding: 'utf8' });
    const defaultSaltPath = join(dir, '.ml-export-salt');
    assert.equal(statSync(defaultSaltPath).mode & 0o777, 0o600);
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '1', '--out', out2], { encoding: 'utf8' });

    const s1 = JSON.parse(readFileSync(out1, 'utf8'));
    const s2 = JSON.parse(readFileSync(out2, 'utf8'));
    assert.equal(s1.portraits.length, 1);
    assert.equal(s1.portraits[0].owner_key_hash, s2.portraits[0].owner_key_hash);
    assert.equal(s1.portraits[0].owner_player_hash, s2.portraits[0].owner_player_hash);
    assert.equal(s1.portraits[0].guesses[0].player_hash, s2.portraits[0].guesses[0].player_hash);

    // Explicit --salt gives deterministic distinct hash
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '1', '--salt', 'custom-hex-salt', '--out', outSalt], { encoding: 'utf8' });
    const sExplicit = JSON.parse(readFileSync(outSalt, 'utf8'));
    assert.notEqual(sExplicit.portraits[0].owner_key_hash, s1.portraits[0].owner_key_hash);

    // Explicit --salt-file creates 0o600 salt file and reuses it
    execFileSync(process.execPath, [scriptPath, '--db', dbPath, '--min-votes', '1', '--salt-file', customSaltPath, '--out', outSaltFile], { encoding: 'utf8' });
    assert.equal(statSync(customSaltPath).mode & 0o777, 0o600);
    const sFile = JSON.parse(readFileSync(outSaltFile, 'utf8'));
    assert.match(sFile.portraits[0].owner_player_hash, /^plr_[0-9a-f]{24}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
