// End-to-end tests for Stripe-paid photo profile drafts, HMAC webhook activation, live rotation, photo swaps, and self-serve removal.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import { computeStripeHmacHex } from '../src/stripe.js';
import { openChrome } from './chrome.js';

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

test('draft -> signed Stripe webhook activation -> priority live rotation -> evaluation report -> monthly swap -> removal', async () => {
  const server = await startServer({
    env: {
      STRIPE_SINGLE_LINK: 'https://buy.stripe.com/test_single',
      STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly',
      STRIPE_PORTAL_LINK: 'https://billing.stripe.com/p/login/test_portal',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET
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
        imageBase64: SAMPLE_BASE64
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

    // 3. Authentic HMAC-SHA256 Stripe webhook activates the profile
    const nowSec = Math.floor(Date.now() / 1000);
    const hmac = await computeStripeHmacHex(WEBHOOK_SECRET, nowSec, eventPayload);
    const validHook = await ask(server, '/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${nowSec},v1=${hmac}` },
      body: eventPayload
    });
    assert.equal(validHook.status, 200);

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

    // 7. Active monthly subscriber can swap to a new photo immediately without paying again
    const swapRes = await ask(server, '/api/profile/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerToken: OWNER,
        name: 'Patrick',
        alsoRight: 'Pat',
        imageBase64: SAMPLE_BASE64
      })
    });
    assert.equal(swapRes.status, 200);
    const swapped = JSON.parse(swapRes.text);
    assert.equal(swapped.status, 'active');
    assert.notEqual(swapped.id, draft.id);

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
