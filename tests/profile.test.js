// End-to-end tests for Stripe-paid photo profile drafts, HMAC webhook payment, approval, live rotation, photo swaps, and self-serve removal.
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

test('draft -> signed Stripe webhook payment -> approval -> priority live rotation -> evaluation report -> monthly swap -> removal', async () => {
  const server = await startServer({
    env: {
      MIN_VOTES: '20',
      STRIPE_SINGLE_LINK: 'https://buy.stripe.com/test_single',
      STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly',
      STRIPE_PORTAL_LINK: 'https://billing.stripe.com/p/login/test_portal',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      REVIEW_KEY
    }
  });

  try {
    // 1. Create a pending monthly profile draft
    const draftRes = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'patrick',
        alsoRight: 'Pat, Paddy',
        plan: 'monthly',
        imageBase64: SAMPLE_BASE64,
        ...AGREED
      })
    });
    assert.equal(draftRes.status, 201);
    const draft = JSON.parse(draftRes.text);
    assert.match(draft.id, /^u_[0-9a-f]{16}$/);
    assert.equal(draft.status, 'pending');
    assert.equal(draft.checkoutUrl, `https://buy.stripe.com/test_monthly?client_reference_id=${draft.id}`);

    // Pending draft is NOT yet in public /api/people rotation
    const beforePay = JSON.parse((await ask(server, '/api/people')).text);
    assert.equal(beforePay.people.some(p => p.id === draft.id), false);

    // Pending checkout card on /evaluate.html uses neutral 'agree' chip, never red 'wrong' pill
    if (process.env.CHROME) {
      const chrome = await openChrome();
      try {
        const page = await chrome.open(`${server.url}/evaluate.html#key=${OWNER}`);
        try {
          await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);
          const pendingUi = await page.run(() => ({
            wrongChips: document.querySelectorAll('#eval-list .status-chip.wrong').length,
            agreeText: [...document.querySelectorAll('#eval-list .status-chip.agree')].map(el => el.textContent)
          }));
          assert.equal(pendingUi.wrongChips, 0);
          assert.deepEqual(pendingUi.agreeText, ['Awaiting Stripe checkout']);
          assert.deepEqual(page.errors, []);
        } finally {
          await page.close();
        }
      } finally {
        await chrome.close();
      }
    }

    // 2. Forged Stripe webhook signature is rejected
    const eventPayload = JSON.stringify({
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_live_123',
          client_reference_id: draft.id,
          payment_status: 'paid',
          customer: 'cus_123',
          subscription: 'sub_123'
        }
      }
    });
    const forged = await ask(server, '/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${Math.floor(Date.now() / 1000)},v1=deadbeef` },
      body: eventPayload
    });
    assert.equal(forged.status, 400);

    // 3. Authentic HMAC-SHA256 Stripe webhook puts the profile up for approval
    const nowSec = Math.floor(Date.now() / 1000);
    const hmac = await computeStripeHmacHex(WEBHOOK_SECRET, nowSec, eventPayload);
    const validHook = await ask(server, '/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${nowSec},v1=${hmac}` },
      body: eventPayload
    });
    assert.equal(validHook.status, 200);
    assert.equal(JSON.parse((await ask(server, '/api/people')).text).people.some(p => p.id === draft.id), false);
    await approve(server, draft.id);

    // 4. Portrait is now FIRST in priority live rotation without leaking the owner's name
    const afterPay = JSON.parse((await ask(server, '/api/people')).text);
    assert.equal(afterPay.people[0].id, draft.id);
    assert.deepEqual(Object.keys(afterPay.people[0]), ['id', 'face', 'alt', 'width', 'height']);
    assert.equal(JSON.stringify(afterPay.people[0]).toLowerCase().includes('patrick'), false);

    // Binary JPEG photo serves cleanly bit-for-bit
    const photoRes = await ask(server, `/api/photo/${draft.id}.jpg`);
    assert.equal(photoRes.status, 200);
    assert.equal(photoRes.headers['content-type'], 'image/jpeg');
    assert.deepEqual(photoRes.buffer, SAMPLE_JPEG);

    // 5. Without Workers AI bound locally (ai = null), guesses get the usual names for the owner's answer, marked as an estimate, while preserving votes
    for (const [idx, [player, typed, expectRight]] of [[STRANGER_1, 'Daniel', false], [STRANGER_2, 'Daniel', false], [STRANGER_3, 'Pat', true]].entries()) {
      const g = await ask(server, '/api/guess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: draft.id, player, guess: typed })
      });
      assert.equal(g.status, 200);
      const body = JSON.parse(g.text);
      assert.equal(body.right, expectRight, typed);
      assert.equal(body.source, 'estimate', typed);
      assert.ok(Number.isInteger(body.score) && body.score >= 0 && body.score <= 99, typed);
      assert.deepEqual([body.topGuessesSource, body.topGuesses.length, body.topGuesses.every(({ count }) => count === null)], ['estimate', 5, true], typed);
      assert.equal(body.voters, idx, typed);
      assert.equal(body.same, null, typed);
    }

    // 6. Owner fetches their live Name-Evaluation Dashboard
    const evalRes = await ask(server, `/api/profile?owner=${OWNER}`);
    assert.equal(evalRes.status, 200);
    const report = JSON.parse(evalRes.text).profiles[0];
    assert.equal(report.status, 'active');
    assert.equal(report.voters, 3);
    assert.equal(report.rightCount, 1);
    assert.equal(report.rightPercent, 33);
    assert.ok(report.headline.includes('a Daniel (67%)'));
    assert.deepEqual(report.breakdown.map(b => [b.name, b.count, b.isRight]), [['Daniel', 2, false], ['Pat', 1, true]]);

    // 7. Active monthly subscriber can swap to a new photo without paying again, and it goes live once approved
    const swapRes = await ask(server, '/api/profile/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Patrick',
        alsoRight: 'Pat',
        imageBase64: SAMPLE_BASE64,
        ...AGREED
      })
    });
    assert.equal(swapRes.status, 200);
    const swapped = JSON.parse(swapRes.text);
    assert.equal(swapped.status, 'review');
    assert.notEqual(swapped.id, draft.id);
    await approve(server, swapped.id);
    const afterSwap = JSON.parse((await ask(server, '/api/people')).text).people.map(p => p.id);
    assert.deepEqual([afterSwap[0], afterSwap.includes(draft.id)], [swapped.id, false]);

    // 8. Owner can remove their portrait at any time
    const remRes = await ask(server, '/api/profile/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: swapped.id, ownerToken: OWNER })
    });
    assert.equal(remRes.status, 200);
    const afterRemove = JSON.parse((await ask(server, '/api/people')).text);
    assert.equal(afterRemove.people.some(p => p.id === swapped.id), false);
    assert.equal((await ask(server, `/api/photo/${swapped.id}.jpg`)).status, 404);
  } finally {
    await server.close();
  }
});

test('free tier goes live once approved, needs consent, enforces max-2 cap, ranks after paid priority, and returns 410 after removal', async () => {
  const server = await startServer({
    env: {
      STRIPE_SINGLE_LINK: 'https://buy.stripe.com/test_single',
      STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      REVIEW_KEY
    }
  });

  try {
    // 1. Free plan requires consent
    const noConsent = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Alice',
        gender: 'f',
        plan: 'free',
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(noConsent.status, 400);
    assert.match(JSON.parse(noConsent.text).error, /tick the box to agree/);

    // 2. First free portrait waits for approval
    const f1Res = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Alice',
        alsoRight: 'Ali',
        plan: 'free',
        ...AGREED,
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(f1Res.status, 201);
    const f1 = JSON.parse(f1Res.text);
    assert.equal(f1.status, 'review');
    assert.equal(f1.plan, 'free');
    assert.equal(f1.checkoutUrl, null);
    assert.equal(f1.guessUrl, `/guess/${f1.id}`);
    assert.equal(f1.resultsUrl, `/results/${f1.id}`);

    const reviewRes = await ask(server, `/api/person/${f1.id}`);
    assert.equal(reviewRes.status, 200);
    assert.match(reviewRes.headers['x-robots-tag'], /\bnoindex\b/);
    assert.match(reviewRes.headers['cache-control'], /\bno-store\b/);
    const reviewBody = JSON.parse(reviewRes.text);
    assert.equal(reviewBody.status, 'review');
    assert.equal(reviewBody.unlisted, true);
    assert.equal(JSON.stringify(reviewBody).toLowerCase().includes('alice'), false);
    assert.equal(JSON.parse((await ask(server, '/api/people')).text).people.some(p => p.id === f1.id), false);
    assert.equal(JSON.parse((await ask(server, '/api/people?mode=daily')).text).people.some(p => p.id === f1.id), false);
    await approve(server, f1.id);

    // Visible via /api/person/:id and /api/people
    const p1 = JSON.parse((await ask(server, `/api/person/${f1.id}`)).text);
    assert.equal(p1.status, 'active');
    assert.equal(p1.person.community, true);
    assert.equal(JSON.stringify(p1).toLowerCase().includes('alice'), false);

    // 3. Second free portrait succeeds
    const f2Res = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Claire',
        plan: 'free',
        ...AGREED,
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(f2Res.status, 201);
    const f2 = JSON.parse(f2Res.text);

    // 4. Third free portrait hits max-2 cap (429), because one that is waiting counts too
    const f3Res = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Sophie',
        plan: 'free',
        ...AGREED,
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(f3Res.status, 429);
    await approve(server, f2.id);

    // 5. Paid single profile ranks ahead of free profiles even when free profiles have 0 votes and paid has votes
    await ask(server, '/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: f1.id, player: STRANGER_1, guess: 'Alice' })
    });
    const paidDraft = JSON.parse((await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: STRANGER_2,
        name: 'Lucas',
        plan: 'single',
        imageBase64: SAMPLE_BASE64,
        ...AGREED
      })
    })).text);
    // Pending paid draft is 404 on /api/person/:id before activation
    assert.equal((await ask(server, `/api/person/${paidDraft.id}`)).status, 404);

    const payload = JSON.stringify({
      id: 'evt_paid_1',
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_1', client_reference_id: paidDraft.id, payment_status: 'paid' } }
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const hmac = await computeStripeHmacHex(WEBHOOK_SECRET, nowSec, payload);
    await ask(server, '/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${nowSec},v1=${hmac}` },
      body: payload
    });
    await approve(server, paidDraft.id);
    // Give paid profile 2 votes (more than f2's 0 votes)
    await ask(server, '/api/guess', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: paidDraft.id, player: STRANGER_1, guess: 'Lucas' })
    });
    await ask(server, '/api/guess', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: paidDraft.id, player: STRANGER_3, guess: 'Luke' })
    });

    const allPool = JSON.parse((await ask(server, '/api/people')).text);
    assert.deepEqual(allPool.people.filter(p => p.id.startsWith('u_')).map(p => p.id), [paidDraft.id, f2.id, f1.id]);

    // 6. Owner profile evaluation includes guessUrl and resultsUrl
    const evalList = JSON.parse((await ask(server, `/api/profile?owner=${OWNER}`)).text).profiles;
    assert.equal(evalList.length, 2);
    assert.equal(evalList[0].guessUrl, `/guess/${evalList[0].id}`);
    assert.equal(evalList[0].resultsUrl, `/results/${evalList[0].id}`);

    // 7. Removing a free profile returns 410 on /api/person/:id and frees a slot for a new free profile
    const rm = await ask(server, '/api/profile/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: f1.id, ownerToken: OWNER })
    });
    assert.equal(rm.status, 200);
    assert.equal((await ask(server, `/api/person/${f1.id}`)).status, 410);

    const f3Retry = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Sophie',
        plan: 'free',
        ...AGREED,
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(f3Retry.status, 201);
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
    // Non-boolean mlConsent is rejected cleanly on draft & swap
    const badMl = await ask(server, '/api/profile/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OPTED_IN_OWNER,
        name: 'Mateo',
        plan: 'free',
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
        plan: 'free',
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
        plan: 'free',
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
