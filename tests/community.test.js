// End-to-end tests for /evaluate.html ($2 single submission, replacement credit, ?paid=1 polling, 4:5 cropper, 2-click removal), /results/:id, pre-approval lockdown, and multi-viewport WCAG AA contrast/layout.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';
import { colours } from './measure.js';
import { MODEL_ANSWER, REVIEW_KEY } from './sites.js';

const SAMPLE_FACE_PATH = fileURLToPath(new URL('../public/faces/c01.jpg', import.meta.url));
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'mobile', width: 390, height: 844, touch: true }
];

let chrome;
before(async () => { chrome = await openChrome(); });
after(() => chrome.close());

async function attachSamplePhoto(page) {
  await page.ask('DOM.enable');
  const { root } = await page.ask('DOM.getDocument');
  const { nodeId } = await page.ask('DOM.querySelector', { nodeId: root.nodeId, selector: '#photo-input' });
  await page.ask('DOM.setFileInputFiles', { nodeId, files: [SAMPLE_FACE_PATH] });
  await page.until(() => document.getElementById('zoom-wrap').checkVisibility() && document.getElementById('eval-form').checkVisibility());
}

async function clickVisible(page, selector) {
  await page.run(css => new Promise(resolve => {
    document.querySelector(css).scrollIntoView({ block: 'center', behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }), selector);
  await page.click(selector);
}

async function fillAndSubmit(page, { name, alsoRight = '', gender = 'f' }) {
  await attachSamplePhoto(page);
  await page.run((n, a, g) => {
    const nameEl = document.getElementById('real-name');
    nameEl.value = n;
    nameEl.dispatchEvent(new Event('input', { bubbles: true }));
    const aliasEl = document.getElementById('also-right');
    aliasEl.value = a;
    aliasEl.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector(`input[name="gender"][value="${g}"]`).click();
    const consent = document.getElementById('consent-box');
    if (!consent.checked) consent.click();
  }, name, alsoRight, gender);
  await clickVisible(page, '#submit-btn');
}

function grantReplacementCredit(server, ownerToken) {
  const id = `u_${Math.random().toString(16).slice(2).padEnd(16, '0').slice(0, 16)}`;
  server.votes.createProfileDraft({
    id,
    ownerToken,
    name: 'Prior',
    alsoRight: [],
    gender: 'f',
    plan: 'single',
    status: 'review',
    imageBytes: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(128, 7)])
  });
  assert.equal(server.votes.removeProfile({ id, ownerToken }), true);
}

/** Approves the photo that was sent last, and gives its results address. */
async function approveNewest(server, page) {
  const resultsUrl = await page.run(() => document.querySelector('#eval-list .eval-card a.action-link-btn').href);
  const id = resultsUrl.match(/\/results\/(u_[0-9a-f]{16})#key=[0-9a-f]{32}$/)[1];
  assert.equal(server.votes.approvePhoto(id), true);
  return { id, resultsUrl };
}

async function auditPage(page, label) {
  const layout = await page.run(() => {
    const sideways = document.documentElement.scrollWidth > innerWidth + 1;
    const smallTargets = [];
    for (const el of document.querySelectorAll('button, .btn, .tabs a, .dock a, summary')) {
      if (!el.checkVisibility() || el.closest('.unseen')) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 43.5 || box.height < 43.5) {
        smallTargets.push(`${el.id || el.className || el.tagName}:${Math.round(box.width)}x${Math.round(box.height)}`);
      }
    }
    return { sideways, smallTargets };
  });
  assert.equal(layout.sideways, false, `${label}: horizontal overflow`);
  assert.deepEqual(layout.smallTargets, [], `${label}: touch targets < 44x44`);

  const { contrast } = await page.run(colours);
  for (const [what, ratio] of Object.entries(contrast)) {
    assert.ok(ratio >= 4.5, `${label}: "${what}" contrast is ${ratio}:1`);
  }
}

/** Removing a photo is always one press away. */
async function assertPrivacyTab(page, label) {
  const link = await page.run(() => {
    const el = document.querySelector('.tabs a[href="/privacy.html"]');
    return el ? { visible: el.checkVisibility(), text: el.textContent.trim() } : null;
  });
  assert.deepEqual(link, { visible: true, text: 'Privacy & photo removal' }, label);
}

/** Goes from the photos that were sent to sending another one. */
async function another(page) {
  await page.click('#show-new');
  await page.until(() => document.getElementById('choose-photo').checkVisibility());
}

test('/evaluate.html empty frame, single $2 submission, ?paid=1 polling, replacement credit, and 2-click removal', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY, STRIPE_SINGLE_LINK: 'https://buy.stripe.com/test_single' } });
  const page = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  try {
    await page.until(() => !document.body.classList.contains('loading') && document.getElementById('drop-button').checkVisibility());

    // The first screen: an empty frame, one line about the photo and one button. Zero tier picker, zero friend link, zero slop.
    const first = await page.run(() => ({
      form: document.getElementById('eval-form').checkVisibility(),
      choose: document.getElementById('choose-photo').checkVisibility(),
      rules: document.getElementById('photo-guidelines').innerText,
      madeUp: Boolean(document.getElementById('sample-preview') ?? document.getElementById('uploader-key-strip')),
      hasTierPicker: Boolean(document.getElementById('plan-fieldset') ?? document.getElementById('monthly-plan') ?? document.querySelector('[data-manage-pass]')),
      friendCopy: /friend link/i.test(document.body.innerText),
      slop: document.body.innerText.match(/Report Telemetry|Sample preview|Browser Sync|Example|\d+ strangers guessed|No account needed/i)?.[0] ?? null
    }));
    assert.deepEqual(first, {
      form: false,
      choose: true,
      rules: 'Center your head and shoulders in even light without harsh backlighting, and keep your face clear of hats or sunglasses. Must be a solo photo of you, 18 or older.',
      madeUp: false,
      hasTierPicker: false,
      friendCopy: false,
      slop: null
    });
    const asked = await page.run(() => {
      let times = 0;
      document.getElementById('photo-input').click = () => { times++; };
      for (const id of ['drop-button', 'choose-photo']) document.getElementById(id).click();
      delete document.getElementById('photo-input').click;
      return times;
    });
    assert.equal(asked, 2, 'the frame and the button both ask for a photo');

    // The private link stays one press away
    assert.equal(await page.run(() => document.getElementById('restore-key-panel').hidden), true);
    await clickVisible(page, '#restore-key-toggle');
    assert.equal(await page.run(() => document.getElementById('restore-key-panel').hidden), false);
    await clickVisible(page, '#restore-key-toggle');
    assert.equal(await page.run(() => document.getElementById('restore-key-panel').hidden), true);

    // After attaching a photo: single $2 price copy, zero tier picker, one consent checkbox
    await attachSamplePhoto(page);
    const detailsUi = await page.run(() => ({
      hasPlanRadios: document.querySelectorAll('input[name="plan"]').length > 0,
      checkboxes: document.querySelectorAll('#eval-form input[type="checkbox"]').length,
      priceNote: document.getElementById('price-note').textContent.trim(),
      priceVisible: document.getElementById('price-note').checkVisibility(),
      replacementVisible: document.getElementById('replacement-note').checkVisibility(),
      submitLabel: document.getElementById('submit-label').textContent,
      consentText: document.getElementById('consent-text').textContent
    }));
    assert.deepEqual(detailsUi, {
      hasPlanRadios: false,
      checkboxes: 1,
      priceNote: '$2 one-time to join the game once approved. Free re-upload if not approved.',
      priceVisible: true,
      replacementVisible: false,
      submitLabel: 'Pay $2 & send for approval',
      consentText: detailsUi.consentText
    });
    assert.equal(/friend link|\bAI\b|\bML\b/i.test(detailsUi.consentText), false);

    // Submit creates a pending $2 draft & invokes checkoutUrl (captured without leaving origin), then ?paid=1 polling confirms payment & preserves #key= and pathname
    const ownerKey = await page.run(() => localStorage.getItem('profile_owner'));
    await page.run(() => {
      const origFetch = window.fetch;
      window.__capturedCheckout = null;
      window.fetch = async (url, init) => {
        const res = await origFetch(url, init);
        if (url === '/api/profile/draft') {
          const clone = res.clone();
          const data = await clone.json();
          window.__capturedCheckout = data.checkoutUrl;
          // Return same payload with checkoutUrl cleared so page stays on origin for inspection, simulating pre-redirect state
          return new Response(JSON.stringify({ ...data, checkoutUrl: null }), { status: res.status, headers: res.headers });
        }
        return res;
      };
    });
    await page.run(() => {
      const nameEl = document.getElementById('real-name');
      nameEl.value = 'Claire';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      const aliasEl = document.getElementById('also-right');
      aliasEl.value = 'Clare';
      aliasEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('input[name="gender"][value="f"]').click();
      document.getElementById('consent-box').click();
    });
    await clickVisible(page, '#submit-btn');
    await page.until(() => window.__capturedCheckout !== null && !document.getElementById('submit-btn').disabled);
    const checkoutUrl = await page.run(() => window.__capturedCheckout);
    assert.match(checkoutUrl, /^https:\/\/buy\.stripe\.com\/test_single\?client_reference_id=u_[0-9a-f]{16}$/);
    const paidDraftId = checkoutUrl.match(/client_reference_id=(u_[0-9a-f]{16})/)[1];

    // Simulate Stripe returning to /evaluate.html?paid=1&session_id=cs_test#key=... with pending_checkout_id in sessionStorage
    assert.equal(server.votes.markPaid({ id: paidDraftId, sessionId: 'cs_test' }), true);
    await page.run(id => sessionStorage.setItem('pending_checkout_id', id), paidDraftId);
    await page.go(`${server.url}/evaluate.html?paid=1&session_id=cs_test#key=${ownerKey}`);
    await page.until(() => document.getElementById('payment-banner').textContent.startsWith('Payment confirmed'));
    assert.deepEqual(await page.run(() => ({
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      pendingId: sessionStorage.getItem('pending_checkout_id'),
      photosVisible: document.getElementById('my-evaluations').checkVisibility(),
      cardText: document.querySelector('#eval-list .eval-card').innerText
    })), {
      pathname: '/evaluate.html',
      search: '',
      hash: `#key=${ownerKey}`,
      pendingId: null,
      photosVisible: true,
      cardText: (await page.run(() => document.querySelector('#eval-list .eval-card').innerText))
    });
    const firstCardText = await page.run(() => document.querySelector('#eval-list .eval-card').innerText);
    assert.ok(firstCardText.includes('Waiting for approval'));
    assert.equal(/friend link/i.test(firstCardText), false);

    // Approve first photo
    await approveNewest(server, page);
    await clickVisible(page, '#refresh-evals');
    await page.until(() => document.querySelector('#eval-list .eval-card').innerText.includes('In the game'));

    // Submit a 2nd photo via replacement credit -> goes straight to 'review' without paying again
    grantReplacementCredit(server, ownerKey);
    await clickVisible(page, '#refresh-evals');
    await page.until(() => !document.getElementById('replacement-note').hidden);
    await another(page);
    await fillAndSubmit(page, { name: 'Hannah' });
    await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 2 && !document.getElementById('submit-btn').disabled);
    assert.equal(await page.run(() => document.getElementById('payment-banner').textContent), 'Photo sent for approval. A person checks every photo before it joins the game.');
    assert.deepEqual(await page.run(() => [document.getElementById('my-evaluations').checkVisibility(), document.getElementById('builder-section').checkVisibility(), document.getElementById('show-photos').textContent]), [true, false, 'Your photos (2)']);

    // Owner dashboard links & 2-click removal on the newest card (zero friend-link button)
    const cardLinks = await page.run(() => ({
      hasCopyGuess: Boolean(document.querySelector('#eval-list .eval-card button[aria-label*="friends"]')),
      resultsHref: document.querySelector('#eval-list .eval-card a.action-link-btn')?.getAttribute('href')
    }));
    assert.equal(cardLinks.hasCopyGuess, false);
    assert.match(cardLinks.resultsHref, /^\/results\/u_[0-9a-f]{16}#key=[0-9a-f]{32}$/);

    await clickVisible(page, '#eval-list .eval-card .danger-btn');
    assert.equal(await page.run(() => document.querySelector('#eval-list .eval-card .danger-btn').textContent), 'Click again to delete photo and results');
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 2);

    await clickVisible(page, '#eval-list .eval-card .danger-btn');
    await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);

    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('/results/:id key lookup + live breakdown + 2-click withdrawal, 410 after removal, and /guess* returns 404', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '2', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    await ownerPage.until(() => !document.body.classList.contains('loading') && Boolean(document.getElementById('crop-canvas')));
    const ownerKey = await ownerPage.run(() => localStorage.getItem('profile_owner'));
    grantReplacementCredit(server, ownerKey);
    await ownerPage.go(`${server.url}/evaluate.html#key=${ownerKey}`);
    await ownerPage.until(() => !document.body.classList.contains('loading'));
    await fillAndSubmit(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);

    const { id: personId } = await approveNewest(server, ownerPage);

    // /guess/:id and /guess.html return 404
    for (const removedPath of ['/guess', '/guess.html', `/guess/${personId}`]) {
      assert.equal((await fetch(`${server.url}${removedPath}`)).status, 404);
    }

    // Seed 2 crowd votes + 1 unknown word via /api/guess
    for (const [i, g] of ['Clara', 'Clara', 'Maren'].entries()) {
      const res = await fetch(`${server.url}/api/guess`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: personId, player: String(i + 1).padStart(32, 'c'), guess: g })
      });
      assert.equal(res.status, 200);
    }

    // /results/:id without key prompts for key, preserves #key= on reload, shows live breakdown & withdraws on 2nd click
    await resultsPage.go(`${server.url}/results/${personId}`);
    await resultsPage.until(() => !document.getElementById('token-section').hidden);
    await resultsPage.run(k => {
      document.getElementById('owner-key-input').value = k;
    }, ownerKey);
    await resultsPage.click('#token-submit');
    await resultsPage.until(() => !document.getElementById('results-panel').hidden);
    assert.equal(await resultsPage.run(() => location.hash), `#key=${ownerKey}`);

    const resultsText = await resultsPage.run(() => document.getElementById('results-panel').innerText);
    assert.ok(resultsText.includes('3 strangers guessed'), resultsText);
    assert.ok(resultsText.includes('Clara') && !resultsText.includes('Maren'), 'a word that no list knows is not listed');
    assert.ok(resultsText.includes("1 more guess isn't listed: unknown words or names that don't fit."), resultsText);
    assert.equal(/friend link/i.test(resultsText), false);
    assert.deepEqual(await resultsPage.run(() => [...document.querySelectorAll('#results-panel .res-list-title')].map(el => el.textContent)), ['Guesses so far'], 'a photo without scores of its own lists what was guessed');
    assert.deepEqual(await resultsPage.run(() => [...document.querySelectorAll('#results-panel .top-item')].map(el => el.textContent.trim().replace(/\s+/g, ' '))), ['1. Clara 67% (2)']);
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .res-name').textContent), 'Real name: Claire');
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .dock .go').textContent), 'Copy private link');
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .sticker, #results-panel .sticker-name')), null);

    await clickVisible(resultsPage, '#results-panel .danger-btn');
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .danger-btn').textContent), 'Click again to confirm removal');
    await clickVisible(resultsPage, '#results-panel .danger-btn');
    await resultsPage.until(() => !document.getElementById('results-not-found').hidden);
    assert.equal(await resultsPage.run(() => document.getElementById('not-found-title').textContent), 'Portrait removed');
    assert.equal(await resultsPage.run(() => document.getElementById('try-different-key').checkVisibility()), false, 'nothing left to look for after removing it yourself');

    // /api/person/:id returns 410 after withdrawal
    assert.equal((await fetch(`${server.url}/api/person/${personId}`)).status, 410);

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(resultsPage.errors, []);
  } finally {
    await ownerPage.close();
    await resultsPage.close();
    await server.close();
  }
});

test("an uploader sees the scores of their photo, only names of the gender they chose, and below them every real guess", { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });
  const card = () => ownerPage.run(() => document.querySelector('#eval-list .eval-card').innerText);
  const rows = (page, within) => page.run(css => [...document.querySelectorAll(`${css} .top-item`)].map(el => el.textContent.trim().replace(/\s+/g, ' ')), within);
  const guess = (id, number, typed) => fetch(`${server.url}/api/guess`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person: id, player: String(number).padStart(32, 'b'), guess: typed })
  });

  try {
    await ownerPage.until(() => !document.body.classList.contains('loading') && Boolean(document.getElementById('crop-canvas')));
    const ownerKey = await ownerPage.run(() => localStorage.getItem('profile_owner'));
    grantReplacementCredit(server, ownerKey);
    await ownerPage.go(`${server.url}/evaluate.html#key=${ownerKey}`);
    await ownerPage.until(() => !document.body.classList.contains('loading'));
    await fillAndSubmit(ownerPage, { name: 'Rowan', gender: 'm' });
    await ownerPage.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);
    assert.equal((await card()).includes('Your top name'), false, 'a photo that waits for approval has no scores');
    assert.deepEqual(await rows(ownerPage, '#eval-list'), []);

    // What the name model stored for the photo: men's names, a woman's, one that both carry and one that nobody has
    const { id, resultsUrl } = await approveNewest(server, ownerPage);
    assert.equal(server.votes.setProfileAiPriors(id, { top: MODEL_ANSWER.top, tries: 1 }), true);
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .eval-card')?.innerText.includes('Your top name'));
    assert.ok((await card()).includes('Your top name is Daniel (20%), followed by Michael (15%).'), await card());
    assert.ok((await card()).includes('No guesses yet.'), await card());
    assert.deepEqual(await rows(ownerPage, '#eval-list'), ['1. Daniel 20%', '2. Michael 15%', '3. James 8%', '4. Robert 7%', '5. William 6%']);

    await resultsPage.go(resultsUrl);
    await resultsPage.until(() => document.querySelector('.res-list-title'));
    const shown = () => resultsPage.run(() => ({
      lists: [...document.querySelectorAll('.res-list-title')].map(title => [
        title.textContent,
        ...[...(title.nextElementSibling?.matches('ol') ? title.nextElementSibling.querySelectorAll('.top-item') : [])].map(el => el.textContent.trim().replace(/\s+/g, ' '))
      ]),
      note: [...document.querySelectorAll('.res-note')].map(el => el.textContent).find(words => words.startsWith('Score for')) ?? null,
      headline: document.querySelector('.res-headline').textContent,
      text: document.querySelector('main').innerText
    }));
    const before = await shown();
    assert.equal(before.headline, 'Your top name is Daniel (20%), followed by Michael (15%).');
    assert.deepEqual(before.lists, [['Top 5 names for your photo', '1. Daniel 20%', '2. Michael 15%', '3. James 8%', '4. Robert 7%', '5. William 6%']]);
    assert.match(before.note, /^Score for Rowan: (<1|1)%$/, 'a rare name that the model did not list scores low');
    assert.equal(/Claire|Ashley|Osmira/.test(before.text), false, "a woman's name, one that both carry or one that nobody has is shown to a man");

    // Real guesses move the scores, and stand below them as they were made
    for (const [number, typed] of [[1, 'Daniel'], [2, 'Daniel'], [3, 'Rowan']]) assert.equal((await guess(id, number, typed)).status, 200);
    await resultsPage.click('#refresh-results');
    await resultsPage.until(() => document.querySelector('main').innerText.includes('strangers guessed'));
    const after = await shown();
    assert.deepEqual(after.lists.map(([title]) => title), ['Top 5 names for your photo', 'Guesses so far']);
    const share = Number(after.lists[0][1].match(/^1\. Daniel (\d+)% \(2\)$/)?.[1]);
    assert.ok(share > 20 && share < 67, `two of three guesses raise the score, but they are not the score: ${after.lists[0][1]}`);
    assert.deepEqual(after.lists[1].slice(1), ['1. Daniel 67% (2)', '2. Rowan Real name 33% (1)']);
    const rowan = after.note?.match(/^Score for Rowan: (\d+)%$/) ?? after.lists[0].join(' ').match(/Rowan Real name (\d+)% \(1\)/);
    assert.ok(Number(rowan?.[1]) > 1, 'one real guess of the own name lifts it, in the list or right below it');
    assert.equal(/estimat|\bAI\b/i.test(before.text + after.text), false);
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .eval-card')?.innerText.includes('3 strangers guessed'));
    assert.equal((await rows(ownerPage, '#eval-list'))[0], after.lists[0][1], 'the card and the results page show the same scores');

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(resultsPage.errors, []);
  } finally {
    await ownerPage.close();
    await resultsPage.close();
    await server.close();
  }
});

test('/evaluate.html, /results/:id, /privacy.html, and /attribution.html pass layout, touch target, WCAG AA contrast, and CSP checks across desktop and mobile in light & dark modes', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '1', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    // Send and approve a portrait so dashboard + /results/:id have populated data
    await ownerPage.until(() => !document.body.classList.contains('loading') && Boolean(document.getElementById('crop-canvas')));
    const ownerKey = await ownerPage.run(() => localStorage.getItem('profile_owner'));
    grantReplacementCredit(server, ownerKey);
    await ownerPage.go(`${server.url}/evaluate.html#key=${ownerKey}`);
    await ownerPage.until(() => !document.body.classList.contains('loading'));
    await fillAndSubmit(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);
    const { resultsUrl } = await approveNewest(server, ownerPage);
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .eval-card')?.innerText.includes('In the game'));
    await assertPrivacyTab(ownerPage, '/evaluate.html');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await ownerPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await ownerPage.until(w => innerWidth === w, vp.width);
        await auditPage(ownerPage, `/evaluate.html (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    await resultsPage.go(resultsUrl);
    await resultsPage.until(() => !document.getElementById('results-panel').hidden);
    await assertPrivacyTab(resultsPage, '/results/:id');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await resultsPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await resultsPage.until(w => innerWidth === w, vp.width);
        await auditPage(resultsPage, `/results/:id (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    await ownerPage.go(`${server.url}/privacy.html`);
    await ownerPage.until(() => Boolean(document.querySelector('.removal-callout')));
    assert.equal(await ownerPage.run(() => document.getElementById('ai-heading')), null, '#ai-heading must be absent from /privacy.html');
    assert.equal(await ownerPage.run(() => document.getElementById('cancel-heading')), null, '#cancel-heading must be absent from /privacy.html');
    assert.equal(await ownerPage.run(() => /friend link|Cancelling a monthly pass|Unlimited pass/i.test(document.body.innerText)), false);
    assert.equal(await ownerPage.run(() => document.querySelectorAll('.removal-path h3').length), 2);
    assert.deepEqual(
      await ownerPage.run(() => [...document.querySelectorAll('.data-col h3')].map(el => el.textContent.trim())),
      ['What is stored', 'What is never collected']
    );
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await ownerPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await ownerPage.until(w => innerWidth === w, vp.width);
        await auditPage(ownerPage, `/privacy.html (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    await ownerPage.go(`${server.url}/attribution.html`);
    await ownerPage.until(() => document.querySelectorAll('.attr-table tbody tr').length >= 3);
    assert.equal(await ownerPage.run(() => document.querySelectorAll('.attr-item, main img').length), 0, 'the credits page pairs no face or name with a credit');
    await assertPrivacyTab(ownerPage, '/attribution.html');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await ownerPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await ownerPage.until(w => innerWidth === w, vp.width);
        await auditPage(ownerPage, `/attribution.html (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(resultsPage.errors, []);
  } finally {
    await ownerPage.close();
    await resultsPage.close();
    await server.close();
  }
});

test('/evaluate.html mobile dashboard buttons do not shrink/clip text and restore-key validates invalid keys safely and restores valid dashboard URLs', { timeout: 60_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY } });
  const page = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const freshPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  try {
    await page.until(() => !document.body.classList.contains('loading') && Boolean(document.getElementById('crop-canvas')));
    const savedKey = await page.run(() => localStorage.getItem('profile_owner'));
    grantReplacementCredit(server, savedKey);
    await page.go(`${server.url}/evaluate.html#key=${savedKey}`);
    await page.until(() => !document.body.classList.contains('loading'));
    await fillAndSubmit(page, { name: 'Claire' });
    await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);
    await another(page);

    // Invalid/short restore key must show inline error without overwriting existing key or dashboard
    await clickVisible(page, '#restore-key-toggle');
    await page.until(() => !document.getElementById('restore-key-panel').hidden);
    await page.run(() => { document.getElementById('restore-key-input').value = 'short123'; });
    await clickVisible(page, '#restore-key-submit');
    await page.until(() => !document.getElementById('restore-key-error').hidden);
    assert.equal(await page.run(() => localStorage.getItem('profile_owner')), savedKey);
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 1);

    // Fresh browser context pastes valid #key=<32-hex> dashboard URL and restores owner key & portrait card
    await freshPage.until(() => !document.body.classList.contains('loading') && Boolean(document.getElementById('crop-canvas')));
    assert.notEqual(await freshPage.run(() => localStorage.getItem('profile_owner')), savedKey);
    assert.equal(await freshPage.run(() => document.querySelectorAll('#eval-list .eval-card').length), 0);
    await clickVisible(freshPage, '#restore-key-toggle');
    await freshPage.until(() => !document.getElementById('restore-key-panel').hidden);
    await freshPage.run(url => { document.getElementById('restore-key-input').value = url; }, `${server.url}/evaluate.html#key=${savedKey}`);
    // Without a connection the page says so, and doesn't claim that there are no photos.
    await freshPage.run(() => { window.realFetch = window.fetch; window.fetch = () => Promise.reject(new TypeError('Failed to fetch')); });
    await clickVisible(freshPage, '#restore-key-submit');
    await freshPage.until(() => document.getElementById('restore-key-error').checkVisibility());
    assert.equal(await freshPage.run(() => document.getElementById('restore-key-error').textContent), "Your photos didn't load. Check your connection and try again.");
    assert.equal(await freshPage.run(() => document.getElementById('payment-banner').hidden), true);
    await freshPage.run(() => { window.fetch = window.realFetch; });
    await clickVisible(freshPage, '#restore-key-submit');
    await freshPage.until(() => {
      const card = document.querySelector('#eval-list .eval-card');
      const img = card?.querySelector('img.eval-thumb');
      return Boolean(card && img?.complete && img.naturalWidth > 0 && !document.getElementById('payment-banner').hidden);
    });
    assert.equal(await freshPage.run(() => localStorage.getItem('profile_owner')), savedKey);
    assert.equal(await freshPage.run(() => document.querySelector('#eval-list .eval-card img.eval-thumb').getAttribute('alt')), 'Submitted portrait for Claire');
    assert.ok((await freshPage.run(() => document.querySelector('#eval-list .eval-card').innerText)).includes('Waiting for approval'));
    assert.ok((await freshPage.run(() => document.getElementById('payment-banner').textContent)).includes('for that private link'));
    assert.deepEqual(freshPage.errors, []);

    // Phones: no button cuts off its words, on either screen
    await page.click('#show-photos');
    for (const width of [390, 320]) {
      await page.look({ width, height: 844, touch: true, dark: false });
      await page.until(w => innerWidth === w, width);
      const clipped = await page.run(() => {
        const issues = [];
        for (const el of document.querySelectorAll('button, .btn')) {
          if (!el.checkVisibility() || el.closest('.unseen')) continue;
          const cs = getComputedStyle(el);
          const padL = parseFloat(cs.paddingLeft);
          const padR = parseFloat(cs.paddingRight);
          if (el.scrollWidth > el.clientWidth + 1) {
            issues.push(`${el.id || el.className}: scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`);
          }
          const range = document.createRange();
          range.selectNodeContents(el);
          const textRect = range.getBoundingClientRect();
          const btnRect = el.getBoundingClientRect();
          if (textRect.left - btnRect.left < padL - 2 || btnRect.right - textRect.right < padR - 2) {
            issues.push(`${el.id || el.className}: text encroaches horizontal padding`);
          }
        }
        return issues;
      });
      assert.deepEqual(clipped, [], `/evaluate.html @ ${width}px has squished/clipped controls`);
    }

    assert.deepEqual(page.errors, []);
  } finally {
    await freshPage.close();
    await page.close();
    await server.close();
  }
});

test('pre-approval lockdown: unapproved photos return 404 everywhere publicly and quarantine reports show on owner dashboard', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '1', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });

  try {
    await ownerPage.until(() => !document.body.classList.contains('loading') && Boolean(document.getElementById('crop-canvas')));
    const ownerKey = await ownerPage.run(() => localStorage.getItem('profile_owner'));
    grantReplacementCredit(server, ownerKey);
    await ownerPage.go(`${server.url}/evaluate.html#key=${ownerKey}`);
    await ownerPage.until(() => !document.body.classList.contains('loading'));
    await fillAndSubmit(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);

    const resultsUrl = await ownerPage.run(() => document.querySelector('#eval-list .eval-card a.action-link-btn').href);
    const personId = resultsUrl.match(/\/results\/(u_[0-9a-f]{16})#key=/)[1];
    assert.equal(server.votes.profileStatus(personId), 'review');

    // Unapproved review photo is locked down on /api/person/:id, /api/photo/:id.jpg (anon), /api/guess, /api/people
    assert.equal((await fetch(`${server.url}/api/person/${personId}`)).status, 404);
    assert.equal((await fetch(`${server.url}/api/photo/${personId}.jpg`)).status, 404);
    assert.equal((await fetch(`${server.url}/api/guess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ person: personId, player: '1'.repeat(32), guess: 'Clara' })
    })).status, 404);
    const deck = await (await fetch(`${server.url}/api/people`)).json();
    assert.equal(deck.people.some(p => p.id === personId), false);

    // Quarantined status shows on owner dashboard without any friend-link controls
    assert.equal((await fetch(`${server.url}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: personId, player: '2'.repeat(32), reason: 'unclear' })
    })).status, 200);
    assert.equal(server.votes.profileStatus(personId), 'quarantined');
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .status-chip')?.textContent === 'Hidden until we check it');
    assert.equal(await ownerPage.run(() => [...document.querySelectorAll('#eval-list .eval-card button')].some(button => /friends/.test(button.textContent))), false);

    assert.deepEqual(ownerPage.errors, []);
  } finally {
    await ownerPage.close();
    await server.close();
  }
});
