// End-to-end tests for Stripe-paid photo profile drafts, HMAC webhook payment, approval, live rotation, photo swaps, and self-serve removal.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import { computeStripeHmacHex } from '../src/stripe.js';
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

    // 5. Without Workers AI bound locally (ai = null), guesses honestly report source: 'unavailable' (never hash/cohort faked) while preserving votes
    for (const [idx, [player, typed, expectRight]] of [[STRANGER_1, 'Daniel', false], [STRANGER_2, 'Daniel', false], [STRANGER_3, 'Pat', true]].entries()) {
      const g = await ask(server, '/api/guess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: draft.id, player, guess: typed })
      });
      assert.equal(g.status, 200);
      const body = JSON.parse(g.text);
      assert.equal(body.right, expectRight, typed);
      assert.equal(body.source, 'unavailable', typed);
      assert.equal(body.score, null, typed);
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
        plan: 'free',
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(noConsent.status, 400);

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

    assert.equal((await ask(server, `/api/person/${f1.id}`)).status, 404);
    await approve(server, f1.id);

    // Visible via /api/person/:id and /api/people?mode=community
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

    const communityMode = JSON.parse((await ask(server, '/api/people?mode=community')).text);
    assert.deepEqual(communityMode.people.map(p => p.id), [paidDraft.id, f2.id, f1.id]);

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
