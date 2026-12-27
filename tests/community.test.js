// End-to-end tests for /evaluate.html (sample preview, guidelines, free tier with approval, cap of 2, 4:5 cropper), /guess/:id, /results/:id, and multi-viewport WCAG AA contrast/layout.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { estimateGuess } from '../src/estimate.js';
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
  await page.until(() => !document.getElementById('zoom-wrap').hidden && document.getElementById('crop-empty').hidden);
}

async function clickVisible(page, selector) {
  await page.run(css => new Promise(resolve => {
    window.scrollTo({ top: window.scrollY, behavior: 'instant' });
    document.querySelector(css).scrollIntoView({ block: 'center', behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }), selector);
  await page.click(selector);
}

async function fillAndSubmitFree(page, { name, alsoRight = '', gender = 'f' }) {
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

/** Approves the photo that was sent last, and gives its two addresses. */
async function approveNewest(server, page) {
  const resultsUrl = await page.run(() => document.getElementById('free-results-url').textContent);
  const id = resultsUrl.match(/\/results\/(u_[0-9a-f]{16})#key=[0-9a-f]{32}$/)[1];
  assert.equal(server.votes.approvePhoto(id), true);
  return { id, guessPath: `/guess/${id}`, resultsUrl };
}

async function auditPage(page, label) {
  const layout = await page.run(() => {
    const sideways = document.documentElement.scrollWidth > innerWidth + 1;
    const smallTargets = [];
    for (const el of document.querySelectorAll('button, .nav-pill, .action-link-btn, .file-btn, .foot-link, .promo-cta')) {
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

async function assertPrivacyFooter(page, label) {
  const link = await page.run(() => {
    const el = document.querySelector('footer a.foot-link[href="/privacy.html"]');
    return el ? { visible: el.checkVisibility(), text: el.textContent.trim() } : null;
  });
  assert.ok(link?.visible, `${label}: visible privacy footer link`);
  assert.ok(link.text.includes('Privacy & photo removal'), `${label}: privacy footer link text`);
}

test('/evaluate.html sample preview, guidelines, 3-tier selector, free cropper submission, cap of 2, and 2-click removal', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY, STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly', STRIPE_PORTAL_LINK: 'https://billing.stripe.com/p/login/test_portal' } });
  const page = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.querySelector('#sample-preview img')?.complete);

    // Studio workspace sits above the fold ahead of the sample telemetry widget
    const previewInfo = await page.run(() => {
      const sample = document.getElementById('sample-preview');
      const builder = document.getElementById('builder-section');
      const img = sample.querySelector('img');
      return {
        studioFirst: Boolean(builder.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING),
        badge: sample.querySelector('.sample-eyebrow')?.textContent.trim(),
        rankCount: sample.querySelectorAll('.rank-row').length,
        topCount: sample.querySelectorAll('.rank-row.is-top').length,
        imgSrc: img.getAttribute('src'),
        imgLoaded: img.complete && img.naturalWidth > 0,
        text: sample.innerText,
        guidelinesCount: document.querySelectorAll('#photo-guidelines .guidelines-list li').length
      };
    });
    assert.equal(previewInfo.studioFirst, true);
    assert.equal(previewInfo.badge, 'Sample preview');
    assert.equal(previewInfo.rankCount, 3);
    assert.equal(previewInfo.topCount, 1);
    assert.equal(previewInfo.imgSrc, '/preview-portrait.svg');
    assert.equal(previewInfo.imgLoaded, true);
    assert.ok(previewInfo.text.includes('142 strangers guessed'));
    assert.equal(previewInfo.guidelinesCount, 4);

    // Private uploader key strip + restore existing key toggle
    const keyStripText = await page.run(() => document.getElementById('uploader-key-strip')?.innerText ?? '');
    assert.ok(keyStripText.includes('No account needed'));
    assert.equal(await page.run(() => document.getElementById('restore-key-panel').hidden), true);
    await clickVisible(page, '#restore-key-toggle');
    assert.equal(await page.run(() => document.getElementById('restore-key-panel').hidden), false);
    await clickVisible(page, '#restore-key-toggle');
    assert.equal(await page.run(() => document.getElementById('restore-key-panel').hidden), true);

    // 3-tier selector defaults to free, and there is one box to tick
    await page.until(() => document.getElementById('monthly-plan').checkVisibility());
    assert.equal(await page.run(() => document.querySelector('input[name="plan"]:checked')?.value), 'free');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Send free photo for approval →');
    assert.equal(await page.run(() => document.querySelectorAll('#eval-form input[type="checkbox"]').length), 1);

    await clickVisible(page, 'label.plan-card[data-plan="single"]');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Continue to Stripe Checkout →');
    await clickVisible(page, 'label.plan-card[data-plan="monthly"]');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Continue to Stripe Checkout →');
    await clickVisible(page, 'label.plan-card[data-plan="free"]');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Send free photo for approval →');

    // Submit 1st free cropped portrait
    await fillAndSubmitFree(page, { name: 'Claire', alsoRight: 'Clare' });
    await page.until(() => !document.getElementById('free-success').hidden && document.querySelectorAll('#eval-list .eval-card').length === 1 && !document.getElementById('submit-btn').disabled);
    await page.until(() => window.scrollY <= 1);
    const freeSuccessState = await page.run(() => ({
      guessUrl: document.getElementById('free-guess-url').textContent,
      resultsUrl: document.getElementById('free-results-url').textContent,
      copyText: document.getElementById('free-success-copy').textContent,
      hasCopyGuess: document.getElementById('copy-free-guess').checkVisibility(),
      cardText: document.querySelector('#eval-list .eval-card').innerText,
      cardHasCopyGuess: Boolean(document.querySelector('#eval-list .eval-card button[aria-label*="Copy the link to send to friends"]'))
    }));
    assert.match(freeSuccessState.guessUrl, /\/guess\/u_[0-9a-f]{16}$/);
    assert.match(freeSuccessState.resultsUrl, /\/results\/u_[0-9a-f]{16}#key=[0-9a-f]{32}$/);
    assert.equal(freeSuccessState.copyText, 'Your link for friends works right now. A person will also review your photo before it joins the public game.');
    assert.equal(freeSuccessState.hasCopyGuess, true);
    assert.ok(freeSuccessState.cardText.includes('Friend link live · Public review'));
    assert.equal(freeSuccessState.cardHasCopyGuess, true);
    await approveNewest(server, page);
    await clickVisible(page, '#refresh-evals');
    await page.until(() => document.querySelector('#eval-list .eval-card').innerText.includes('Live in rotation'));

    // Submit 2nd free cropped portrait
    await fillAndSubmitFree(page, { name: 'Hannah' });
    await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 2 && !document.getElementById('submit-btn').disabled);
    await page.until(() => window.scrollY <= 1);
    await approveNewest(server, page);
    await clickVisible(page, '#refresh-evals');
    await page.until(() => document.querySelectorAll('#eval-list .status-chip.right').length === 2);
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 2);
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .status-chip.right').length), 2);

    // 3rd free submission hits the cap of 2 (429)
    await fillAndSubmitFree(page, { name: 'Sarah' });
    await page.until(() => !document.getElementById('form-error').hidden);
    assert.ok((await page.run(() => document.getElementById('form-error').textContent)).includes('You already have 2 free photos live or waiting for approval'));
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 2);
    page.errors.length = 0;

    // Owner dashboard links & 2-click removal on the newest card
    const cardLinks = await page.run(() => ({
      hasCopyGuess: Boolean(document.querySelector('#eval-list .eval-card button[aria-label*="Copy the link to send to friends"]')),
      resultsHref: document.querySelector('#eval-list .eval-card a.action-link-btn')?.getAttribute('href')
    }));
    assert.equal(cardLinks.hasCopyGuess, true);
    assert.match(cardLinks.resultsHref, /^\/results\/u_[0-9a-f]{16}#key=[0-9a-f]{32}$/);

    await clickVisible(page, '#eval-list .eval-card .danger-btn');
    assert.equal(await page.run(() => document.querySelector('#eval-list .eval-card .danger-btn').textContent), 'Click again to delete photo and report');
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 2);

    await clickVisible(page, '#eval-list .eval-card .danger-btn');
    await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);

    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('/guess/:id friend guessing, owner self-view guard, /results/:id key lookup + live breakdown + 2-click withdrawal, and 410 after removal', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '2', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friendPage = await chrome.open(server.url, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    // Owner sends a free portrait, and it is approved
    await ownerPage.until(() => document.querySelector('#sample-preview img')?.complete);
    await fillAndSubmitFree(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);

    const { id: personId, guessPath, resultsUrl } = await approveNewest(server, ownerPage);
    const ownerKey = resultsUrl.match(/#key=([0-9a-f]{32})/)[1];

    // Seed 2 crowd votes so friend gets Top 3 crowd guesses
    for (const [i, g] of ['Clara', 'Clara'].entries()) {
      const res = await fetch(`${server.url}/api/guess`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: personId, player: String(i + 1).padStart(32, 'c'), guess: g })
      });
      assert.equal(res.status, 200);
    }

    // Friend opens /guess/:id and guesses
    await friendPage.go(`${server.url}${guessPath}`);
    await friendPage.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await friendPage.run(() => document.getElementById('guess').focus());
    await friendPage.type('Maren');
    await friendPage.enter();
    await friendPage.until(() => document.getElementById('tag').dataset.mode === 'reveal');

    // Player-paced reveal stays visible > 2.0s without AI est. label
    await friendPage.wait(2200);
    assert.equal(await friendPage.run(() => document.getElementById('tag').dataset.mode), 'reveal');
    assert.equal(await friendPage.run(() => document.getElementById('tag').innerText).then(t => t.includes('AI est.')), false);
    assert.equal(await friendPage.run(() => document.getElementById('reveal-sub').textContent), 'Real name: Claire');
    assert.equal(await friendPage.run(() => document.getElementById('reveal-top-title').textContent), 'Top 5 community guesses (2 votes)');
    assert.equal(await friendPage.run(() => document.getElementById('reveal-top-list').textContent.replace(/\s+/g, ' ').trim()), '1. Clara (2)');
    assert.equal(await friendPage.run(() => document.getElementById('guess-ctas').hidden), false);

    // Owner self-view guard on /guess/:id
    await ownerPage.go(`${server.url}${guessPath}`);
    await ownerPage.until(() => !document.getElementById('owner-notice').hidden);
    assert.equal(await ownerPage.run(() => document.getElementById('guess-stage').hidden), true);
    assert.equal(await ownerPage.run(() => document.getElementById('owner-results-link').getAttribute('href')), `/results/${personId}#key=${ownerKey}`);

    // /results/:id without key prompts for key, then loads live breakdown & withdraws on 2nd click
    await resultsPage.go(`${server.url}/results/${personId}`);
    await resultsPage.until(() => !document.getElementById('token-section').hidden);
    await resultsPage.run(k => {
      document.getElementById('owner-key-input').value = k;
    }, ownerKey);
    await resultsPage.click('#token-submit');
    await resultsPage.until(() => !document.getElementById('results-panel').hidden);

    const resultsText = await resultsPage.run(() => document.getElementById('results-panel').innerText);
    assert.ok(resultsText.includes('3 strangers guessed'), resultsText);
    assert.ok(resultsText.includes('Clara') && resultsText.includes('Maren'), resultsText);
    assert.ok(await resultsPage.run(() => document.querySelectorAll('#results-panel .rank-row').length) >= 1);

    await clickVisible(resultsPage, '#results-panel .danger-btn');
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .danger-btn').textContent), 'Click again to confirm removal');
    await clickVisible(resultsPage, '#results-panel .danger-btn');
    await resultsPage.until(() => !document.getElementById('results-not-found').hidden);
    assert.equal(await resultsPage.run(() => document.getElementById('not-found-title').textContent), 'Portrait removed');

    // /guess/:id returns 410 Portrait removed after withdrawal
    const apiRes = await fetch(`${server.url}/api/person/${personId}`);
    assert.equal(apiRes.status, 410);
    await friendPage.go(`${server.url}${guessPath}`);
    await friendPage.until(() => !document.getElementById('guess-missing').hidden);
    assert.equal(await friendPage.run(() => document.getElementById('missing-title').textContent), 'Portrait removed');
    friendPage.errors.length = 0;

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(resultsPage.errors, []);
  } finally {
    await ownerPage.close();
    await friendPage.close();
    await resultsPage.close();
    await server.close();
  }
});

test('/guess/:id below minVotes shows an estimate with the likeliest names of the owner\'s gender, and calls it one', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '3', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friendA = await chrome.open(server.url, { width: 1280, height: 800 });
  const friendB = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    await ownerPage.until(() => document.querySelector('#sample-preview img')?.complete);
    await fillAndSubmitFree(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    const { guessPath } = await approveNewest(server, ownerPage);

    // voters === 0 (< MIN_VOTES = 3)
    await friendA.go(`${server.url}${guessPath}`);
    await friendA.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await friendA.run(() => document.getElementById('guess').focus());
    await friendA.type('Maren');
    await friendA.enter();
    await friendA.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    const rev0 = await friendA.run(() => ({
      verdictPill: document.getElementById('verdict-pill').textContent,
      verdictExtra: document.getElementById('verdict-extra').textContent,
      topTitle: document.getElementById('reveal-top-title').textContent,
      topListHidden: document.getElementById('reveal-top-list').hidden,
      topItems: document.querySelectorAll('#reveal-top-list .top-item').length,
      bodyText: document.body.innerText,
      newsText: document.getElementById('news').textContent
    }));
    // Claire answered Woman on the form, and no model runs here: the estimate is what is usual for women's names
    const owner = { id: 'none', community: true, gender: 'f', name: 'Claire', alsoRight: [] };
    const shown = guess => (({ score }) => score < 1 ? '<1%' : `${score}%`)(estimateGuess({ person: owner, guess }));
    assert.deepEqual([rev0.verdictPill, rev0.verdictExtra], [`${shown('Maren')} would guess Maren`, 'Estimate'], 'the estimate is no count of votes');
    assert.equal(rev0.topTitle, 'Most likely guesses, estimated until 3 players have guessed');
    assert.equal(rev0.topListHidden, false);
    assert.equal(rev0.topItems, 5);
    assert.ok(rev0.newsText.includes(`An estimated ${shown('Maren')} would guess it.`), rev0.newsText);
    assert.equal(/AI est\.|AI model top 5 probabilities/i.test(rev0.bodyText + ' ' + rev0.newsText), false);

    // 0 < voters < MIN_VOTES (1 prior vote recorded from friendA)
    await friendB.go(`${server.url}${guessPath}`);
    await friendB.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await friendB.run(() => document.getElementById('guess').focus());
    await friendB.type('Claire');
    await friendB.enter();
    await friendB.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    const rev1 = await friendB.run(() => ({
      verdictPill: document.getElementById('verdict-pill').textContent,
      verdictExtra: document.getElementById('verdict-extra').textContent,
      topTitle: document.getElementById('reveal-top-title').textContent,
      topListHidden: document.getElementById('reveal-top-list').hidden,
      topItems: document.querySelectorAll('#reveal-top-list .top-item').length,
      bodyText: document.body.innerText,
      newsText: document.getElementById('news').textContent
    }));
    assert.deepEqual([rev1.verdictPill, rev1.verdictExtra], [`${shown('Claire')} would guess Claire`, 'Estimate'], 'one real vote is not yet a score');
    assert.equal(await friendB.run(() => document.getElementById('reveal-match').checkVisibility()), true);
    assert.equal(rev1.topTitle, 'Most likely guesses, estimated until 3 players have guessed');
    assert.equal(rev1.topListHidden, false);
    assert.equal(rev1.topItems, 5);
    assert.equal(/AI est\.|AI model top 5 probabilities/i.test(rev1.bodyText + ' ' + rev1.newsText), false);

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(friendA.errors, []);
    assert.deepEqual(friendB.errors, []);
  } finally {
    await ownerPage.close();
    await friendA.close();
    await friendB.close();
    await server.close();
  }
});

test("an uploader sees the names estimated for their photo, only names of the gender they chose, until enough players have guessed", { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '3', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });
  const card = () => ownerPage.run(() => document.querySelector('#eval-list .eval-card').innerText);
  const guess = (id, number, typed) => fetch(`${server.url}/api/guess`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ person: id, player: String(number).padStart(32, 'b'), guess: typed })
  });

  try {
    await ownerPage.until(() => document.querySelector('#sample-preview img')?.complete);
    await fillAndSubmitFree(ownerPage, { name: 'Rowan', gender: 'm' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    assert.equal((await card()).includes('Estimated'), false, 'nothing is estimated for a photo that waits for approval');

    // What the name model stored for the photo: men's names, a woman's, one that both carry and one that nobody has
    const { id, resultsUrl } = await approveNewest(server, ownerPage);
    assert.equal(server.votes.setProfileAiPriors(id, { top: MODEL_ANSWER.top, tries: 1 }), true);
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .eval-card')?.innerText.includes('Estimated'));
    assert.ok((await card()).includes('Estimated until 3 players have guessed: Daniel 20%, Michael 15%, James 8%'), await card());

    await resultsPage.go(resultsUrl);
    await resultsPage.until(() => document.querySelector('.eval-list-title'));
    const shown = () => resultsPage.run(() => ({
      title: document.querySelector('.eval-list-title')?.textContent ?? null,
      names: [...document.querySelectorAll('.rank-list[aria-label^="Estimated"] .rank-top')].map(el => el.textContent.trim().replace(/\s+/g, ' ')),
      note: [...document.querySelectorAll('.eval-estimate .muted-copy')].map(el => el.textContent)[0] ?? null,
      text: document.querySelector('main').innerText
    }));
    const before = await shown();
    assert.equal(before.title, 'Most likely guesses, estimated until 3 players have guessed');
    assert.deepEqual(before.names, ['01Daniel20%', '02Michael15%', '03James8%', '04Robert7%', '05William6%']);
    assert.match(before.note, /^An estimated (<1|1)% would guess Rowan\.$/, 'a rare name that the model did not list stays a rare guess');
    assert.equal(/Claire|Ashley|Osmira/.test(before.text), false, "a woman's name, one that both carry or one that nobody has is shown to a man");

    // Once enough players have guessed, their guesses take the place of the estimate
    for (const [number, typed] of [[1, 'Daniel'], [2, 'Daniel'], [3, 'Rowan']]) assert.equal((await guess(id, number, typed)).status, 200);
    await resultsPage.go(resultsUrl.replace('#', '?again#'));
    await resultsPage.until(() => document.querySelector('main').innerText.includes('3 strangers guessed'));
    const after = await shown();
    assert.deepEqual([after.title, after.names, after.note], [null, [], null], 'the estimate makes way for the real guesses');
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .eval-card')?.innerText.includes('3 strangers guessed'));
    assert.equal((await card()).includes('Estimated'), false);

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(resultsPage.errors, []);
  } finally {
    await ownerPage.close();
    await resultsPage.close();
    await server.close();
  }
});

test('/evaluate.html, /guess/:id, /results/:id, /privacy.html, and /attribution.html pass layout, touch target, WCAG AA contrast, and CSP checks across desktop and mobile in light & dark modes', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '1', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friendPage = await chrome.open(server.url, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    // Send and approve a portrait so dashboard + /guess/:id + /results/:id all have populated data
    await ownerPage.until(() => document.querySelector('#sample-preview img')?.complete);
    await fillAndSubmitFree(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    const { guessPath, resultsUrl } = await approveNewest(server, ownerPage);
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .eval-card')?.innerText.includes('Live in rotation'));

    await clickVisible(ownerPage, '#restore-key-toggle');
    await assertPrivacyFooter(ownerPage, '/evaluate.html');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await ownerPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await ownerPage.until(w => innerWidth === w, vp.width);
        await auditPage(ownerPage, `/evaluate.html (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    await friendPage.go(`${server.url}${guessPath}`);
    await friendPage.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await assertPrivacyFooter(friendPage, '/guess/:id');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await friendPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await friendPage.until(w => innerWidth === w, vp.width);
        await auditPage(friendPage, `/guess/:id guess (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    await friendPage.run(() => document.getElementById('guess').focus());
    await friendPage.type('Claire');
    await friendPage.enter();
    await friendPage.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await friendPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await friendPage.until(w => innerWidth === w, vp.width);
        await auditPage(friendPage, `/guess/:id reveal (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    await resultsPage.go(resultsUrl);
    await resultsPage.until(() => !document.getElementById('results-panel').hidden);
    await assertPrivacyFooter(resultsPage, '/results/:id');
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
    await assertPrivacyFooter(ownerPage, '/attribution.html');
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await ownerPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await ownerPage.until(w => innerWidth === w, vp.width);
        await auditPage(ownerPage, `/attribution.html (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(friendPage.errors, []);
    assert.deepEqual(resultsPage.errors, []);
  } finally {
    await ownerPage.close();
    await friendPage.close();
    await resultsPage.close();
    await server.close();
  }
});

test('/evaluate.html mobile dashboard buttons do not shrink/clip text and restore-key validates invalid keys safely and restores valid dashboard URLs', { timeout: 60_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY } });
  const page = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const freshPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.querySelector('#sample-preview img')?.complete);
    await fillAndSubmitFree(page, { name: 'Claire' });
    await page.until(() => !document.getElementById('free-success').hidden && document.querySelectorAll('#eval-list .eval-card').length === 1);
    const savedKey = await page.run(() => localStorage.getItem('profile_owner'));

    // Invalid/short restore key must show inline error without overwriting existing key or dashboard
    await clickVisible(page, '#restore-key-toggle');
    await page.until(() => !document.getElementById('restore-key-panel').hidden);
    await page.run(() => { document.getElementById('restore-key-input').value = 'short123'; });
    await clickVisible(page, '#restore-key-submit');
    await page.until(() => !document.getElementById('restore-key-error').hidden);
    assert.equal(await page.run(() => localStorage.getItem('profile_owner')), savedKey);
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 1);

    // Fresh browser context pastes valid #key=<32-hex> dashboard URL and restores owner key & portrait card
    await freshPage.until(() => document.querySelector('#sample-preview img')?.complete);
    assert.notEqual(await freshPage.run(() => localStorage.getItem('profile_owner')), savedKey);
    assert.equal(await freshPage.run(() => document.querySelectorAll('#eval-list .eval-card').length), 0);
    await clickVisible(freshPage, '#restore-key-toggle');
    await freshPage.until(() => !document.getElementById('restore-key-panel').hidden);
    await freshPage.run(url => { document.getElementById('restore-key-input').value = url; }, `${server.url}/evaluate.html#key=${savedKey}`);
    await clickVisible(freshPage, '#restore-key-submit');
    await freshPage.until(() => {
      const card = document.querySelector('#eval-list .eval-card');
      const img = card?.querySelector('img.eval-thumb');
      return Boolean(card && img?.complete && img.naturalWidth > 0 && !document.getElementById('payment-banner').hidden);
    });
    assert.equal(await freshPage.run(() => localStorage.getItem('profile_owner')), savedKey);
    assert.equal(await freshPage.run(() => document.querySelector('#eval-list .eval-card img.eval-thumb').getAttribute('alt')), 'Submitted portrait for Claire');
    assert.ok((await freshPage.run(() => document.querySelector('#eval-list .eval-card').innerText)).includes('Friend link live · Public review'));
    assert.ok((await freshPage.run(() => document.getElementById('payment-banner').textContent)).includes('for that private link'));
    assert.deepEqual(freshPage.errors, []);

    // Mobile viewports: verify no button text clips or encroaches its horizontal padding (catches squished #refresh-evals in .section-head)
    for (const width of [390, 320]) {
      await page.look({ width, height: 844, touch: true, dark: false });
      await page.until(w => innerWidth === w, width);
      const clipped = await page.run(() => {
        const issues = [];
        for (const el of document.querySelectorAll('button, .nav-pill, .action-link-btn, .file-btn')) {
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

test('/guess/:id immediate friend sharing in review, MIN_VOTES=1 singular/plural grammar, Report photo visibility & quarantine, and touch/WCAG checks', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '1', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friend1 = await chrome.open(server.url, { width: 1280, height: 800 });
  const friend2 = await chrome.open(server.url, { width: 1280, height: 800 });
  const friend3 = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    // 1. Curated portrait /guess/c01 hides Report photo control
    await friend1.go(`${server.url}/guess/c01`);
    await friend1.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    assert.equal(await friend1.run(() => document.getElementById('report-box').hidden), true);

    // 2. Owner uploads portrait (stays in 'review' — NOT approved yet)
    await ownerPage.until(() => document.querySelector('#sample-preview img')?.complete);
    await fillAndSubmitFree(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    const guessUrl = await ownerPage.run(() => document.getElementById('free-guess-url').textContent);
    const personId = guessUrl.match(/\/guess\/(u_[0-9a-f]{16})$/)[1];
    assert.equal(server.votes.profileStatus(personId), 'review');

    // Audit #free-success touch targets & contrast across light & dark desktop/mobile
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await ownerPage.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await ownerPage.until(w => innerWidth === w, vp.width);
        await auditPage(ownerPage, `/evaluate.html #free-success (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    // 3. Friend 1 guesses while photo is still in 'review' -> MIN_VOTES = 1 first-vote copy
    await friend1.go(guessUrl);
    await friend1.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    assert.equal(await friend1.run(() => document.getElementById('report-box').hidden), false);
    await friend1.run(() => document.getElementById('guess').focus());
    await friend1.type('Maren');
    await friend1.enter();
    await friend1.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    const firstReveal = await friend1.run(() => ({
      verdictExtra: document.getElementById('verdict-extra').textContent,
      topTitle: document.getElementById('reveal-top-title').textContent,
      news: document.getElementById('news').textContent
    }));
    assert.equal(firstReveal.verdictExtra, 'First vote recorded');
    assert.equal(firstReveal.topTitle, 'Crowd shares start with the next vote.');
    assert.ok(firstReveal.news.includes('First vote recorded. Crowd shares start with the next vote.'), firstReveal.news);

    // 4. Friend 2 guesses -> singular "1 vote" / "1/1 vote"
    await friend2.go(guessUrl);
    await friend2.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await friend2.run(() => document.getElementById('guess').focus());
    await friend2.type('Maren');
    await friend2.enter();
    await friend2.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    const secondReveal = await friend2.run(() => ({
      verdictPill: document.getElementById('verdict-pill').textContent,
      verdictExtra: document.getElementById('verdict-extra').textContent,
      topTitle: document.getElementById('reveal-top-title').textContent,
      news: document.getElementById('news').textContent
    }));
    assert.equal(secondReveal.verdictPill, '100% guessed Maren');
    assert.equal(secondReveal.verdictExtra, '1/1 vote');
    assert.equal(secondReveal.topTitle, 'Top 5 community guesses (1 vote)');
    assert.ok(secondReveal.news.includes('100% of 1 community vote (1 of 1).'), secondReveal.news);

    // 5. Friend 3 guesses -> plural "2 votes" / "1/2 votes" + open Report photo UI and audit touch/WCAG across viewports
    await friend3.go(guessUrl);
    await friend3.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await friend3.run(() => document.getElementById('guess').focus());
    await friend3.type('Claire');
    await friend3.enter();
    await friend3.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    const thirdReveal = await friend3.run(() => ({
      verdictExtra: document.getElementById('verdict-extra').textContent,
      topTitle: document.getElementById('reveal-top-title').textContent,
      news: document.getElementById('news').textContent
    }));
    assert.equal(thirdReveal.verdictExtra, '0/2 votes');
    assert.equal(thirdReveal.topTitle, 'Top 5 community guesses (2 votes)');
    assert.ok(thirdReveal.news.includes('Name match! '), thirdReveal.news);

    await clickVisible(friend3, '#report-toggle');
    await friend3.until(() => !document.getElementById('report-panel').hidden);
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await friend3.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await friend3.until(w => innerWidth === w, vp.width);
        await auditPage(friend3, `/guess/:id report panel (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }

    // 6. Submitting report on 'review' portrait shows confirmation, hides #guess-stage, and quarantines it (404 on reload)
    await clickVisible(friend3, '#report-submit');
    await friend3.until(() => !document.getElementById('report-error').hidden);
    assert.equal(await friend3.run(() => document.getElementById('report-error').textContent), 'Choose a reason first.');
    await friend3.run(() => { document.getElementById('report-reason').value = 'unclear'; });
    await clickVisible(friend3, '#report-submit');
    await friend3.until(() => document.getElementById('guess-stage').hidden && !document.getElementById('guess-missing').hidden);
    assert.equal(await friend3.run(() => document.getElementById('missing-copy').textContent), 'Report received. This photo has been flagged for review.');
    assert.equal(server.votes.profileStatus(personId), 'quarantined');

    const reloadRes = await fetch(`${server.url}/api/person/${personId}`);
    assert.equal(reloadRes.status, 404);
    await friend3.go(guessUrl);
    await friend3.until(() => !document.getElementById('guess-missing').hidden);
    assert.equal(await friend3.run(() => document.getElementById('missing-title').textContent), 'Portrait not found');
    friend3.errors.length = 0;

    // 7. Reporting an already-approved ('active') portrait displays confirmation without hiding #guess-stage
    assert.equal(server.votes.approvePhoto(personId), true);
    await friend3.go(guessUrl);
    await friend3.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await clickVisible(friend3, '#report-toggle');
    await friend3.run(() => { document.getElementById('report-reason').value = 'group'; });
    await clickVisible(friend3, '#report-submit');
    await friend3.until(() => !document.getElementById('report-done').hidden);
    assert.equal(await friend3.run(() => document.getElementById('report-done').textContent), 'Report received. This photo has been flagged for review.');
    assert.equal(await friend3.run(() => document.getElementById('guess-stage').hidden), false);
    assert.equal(server.votes.profileStatus(personId), 'active');

    assert.deepEqual(ownerPage.errors, []);
    assert.deepEqual(friend1.errors, []);
    assert.deepEqual(friend2.errors, []);
    assert.deepEqual(friend3.errors, []);
  } finally {
    await ownerPage.close();
    await friend1.close();
    await friend2.close();
    await friend3.close();
    await server.close();
  }
});
