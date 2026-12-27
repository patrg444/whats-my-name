// End-to-end tests for /evaluate.html (the empty frame, free tier with approval, cap of 2, 4:5 cropper), /guess/:id (also before approval, and Report photo), /results/:id, and multi-viewport WCAG AA contrast/layout.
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
  const resultsUrl = await page.run(() => document.querySelector('#eval-list .eval-card a.action-link-btn').href);
  const id = resultsUrl.match(/\/results\/(u_[0-9a-f]{16})#key=[0-9a-f]{32}$/)[1];
  assert.equal(server.votes.approvePhoto(id), true);
  return { id, guessPath: `/guess/${id}`, resultsUrl };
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

test('/evaluate.html empty frame (no made-up example, no explanations), 3-tier selector, free cropper submission, cap of 2, and 2-click removal', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY, STRIPE_MONTHLY_LINK: 'https://buy.stripe.com/test_monthly', STRIPE_PORTAL_LINK: 'https://billing.stripe.com/p/login/test_portal' } });
  const page = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  try {
    await page.until(() => document.getElementById('drop-button').checkVisibility());

    // The first screen: an empty frame, one line about the photo and one button. No made-up result and no explanation. The form comes after the photo.
    const first = await page.run(() => ({
      form: document.getElementById('eval-form').checkVisibility(),
      choose: document.getElementById('choose-photo').checkVisibility(),
      rules: document.getElementById('photo-guidelines').innerText,
      madeUp: Boolean(document.getElementById('sample-preview') ?? document.getElementById('uploader-key-strip')),
      slop: document.body.innerText.match(/Report Telemetry|Sample preview|Browser Sync|Example|\d+ strangers guessed|No account needed/i)?.[0] ?? null
    }));
    assert.deepEqual(first, { form: false, choose: true, rules: 'Center your head and shoulders in even light without harsh backlighting, and keep your face clear of hats or sunglasses. Must be a solo photo of you, 18 or older.', madeUp: false, slop: null });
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

    // 3-tier selector defaults to free, and there is one box to tick
    await attachSamplePhoto(page);
    await page.until(() => document.getElementById('monthly-plan').checkVisibility());
    assert.equal(await page.run(() => document.querySelector('input[name="plan"]:checked')?.value), 'free');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Send for approval');
    assert.equal(await page.run(() => document.querySelectorAll('#eval-form input[type="checkbox"]').length), 1);

    await clickVisible(page, 'label.plan-card[data-plan="single"]');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Continue to payment');
    await clickVisible(page, 'label.plan-card[data-plan="monthly"]');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Continue to payment');
    await clickVisible(page, 'label.plan-card[data-plan="free"]');
    assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Send for approval');

    // Submit 1st free cropped portrait
    await fillAndSubmitFree(page, { name: 'Claire', alsoRight: 'Clare' });
    await page.until(() => !document.getElementById('free-success').hidden && document.querySelectorAll('#eval-list .eval-card').length === 1 && !document.getElementById('submit-btn').disabled);
    assert.deepEqual(await page.run(() => [document.getElementById('my-evaluations').checkVisibility(), document.getElementById('builder-section').checkVisibility(), document.getElementById('show-photos').textContent]), [true, false, 'Your photos (1)'], 'the sent photo is on the screen');
    assert.ok((await page.run(() => document.querySelector('#eval-list .eval-card').innerText)).includes('Friends can guess, waiting for approval'));
    assert.match(await page.run(() => document.getElementById('free-guess-url').textContent), /^http:\/\/[^/]+\/guess\/u_[0-9a-f]{16}$/, 'the link for friends is on the screen right after sending');
    assert.equal(await page.run(() => document.getElementById('copy-free-guess').checkVisibility()), true);
    await approveNewest(server, page);
    await clickVisible(page, '#refresh-evals');
    await page.until(() => document.querySelector('#eval-list .eval-card').innerText.includes('In the game'));

    // Submit 2nd free cropped portrait
    await another(page);
    await fillAndSubmitFree(page, { name: 'Hannah' });
    await page.until(() => document.querySelectorAll('#eval-list .eval-card').length === 2 && !document.getElementById('submit-btn').disabled);
    await approveNewest(server, page);
    await clickVisible(page, '#refresh-evals');
    await page.until(() => document.querySelectorAll('#eval-list .status-chip.right').length === 2);
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 2);
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .status-chip.right').length), 2);

    // 3rd free submission hits the cap of 2 (429)
    await another(page);
    await fillAndSubmitFree(page, { name: 'Sarah' });
    await page.until(() => !document.getElementById('form-error').hidden);
    assert.ok((await page.run(() => document.getElementById('form-error').textContent)).includes('You already have 2 free photos live or waiting for approval'));
    assert.equal(await page.run(() => document.querySelectorAll('#eval-list .eval-card').length), 2);
    page.errors.length = 0;

    // Owner dashboard links & 2-click removal on the newest card
    await page.click('#show-photos');
    const cardLinks = await page.run(() => ({
      hasCopyGuess: Boolean(document.querySelector('#eval-list .eval-card button[aria-label*="Copy the link to send to friends"]')),
      resultsHref: document.querySelector('#eval-list .eval-card a.action-link-btn')?.getAttribute('href')
    }));
    assert.equal(cardLinks.hasCopyGuess, true);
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

test('/guess/:id friend guessing, owner self-view guard, /results/:id key lookup + live breakdown + 2-click withdrawal, and 410 after removal', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '2', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friendPage = await chrome.open(server.url, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    // Owner sends a free portrait, and it is approved
    await ownerPage.until(() => Boolean(document.getElementById('crop-canvas')));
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
    assert.deepEqual(await friendPage.run(() => [document.getElementById('verdict-pill').textContent, document.getElementById('verdict-extra').textContent]), ['0% guessed Maren', '0 of 2 guesses']);
    assert.equal(await friendPage.run(() => document.getElementById('reveal-top-title').textContent), 'What people guessed');
    assert.equal(await friendPage.run(() => document.getElementById('reveal-top-list').textContent.replace(/\s+/g, ' ').trim()), '1. Clara 100% (2)');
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
    assert.ok(resultsText.includes('Clara') && !resultsText.includes('Maren'), 'a word that no list knows is not listed');
    assert.ok(resultsText.includes("1 more guess isn't listed: unknown words or names that don't fit."), resultsText);
    assert.deepEqual(await resultsPage.run(() => [...document.querySelectorAll('#results-panel .res-list-title')].map(el => el.textContent)), ['Guesses so far'], 'a photo without scores of its own lists what was guessed');
    assert.deepEqual(await resultsPage.run(() => [...document.querySelectorAll('#results-panel .top-item')].map(el => el.textContent.trim().replace(/\s+/g, ' '))), ['1. Clara 67% (2)']);
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .res-name').textContent), 'Real name: Claire');
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .sticker, #results-panel .sticker-name')), null);

    await clickVisible(resultsPage, '#results-panel .danger-btn');
    assert.equal(await resultsPage.run(() => document.querySelector('#results-panel .danger-btn').textContent), 'Click again to confirm removal');
    await clickVisible(resultsPage, '#results-panel .danger-btn');
    await resultsPage.until(() => !document.getElementById('results-not-found').hidden);
    assert.equal(await resultsPage.run(() => document.getElementById('not-found-title').textContent), 'Portrait removed');
    assert.equal(await resultsPage.run(() => document.getElementById('try-different-key').checkVisibility()), false, 'nothing left to look for after removing it yourself');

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

test("/guess/:id shows the scores of the photo, and the guesses of earlier friends in brackets", { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friends = [await chrome.open(server.url, { width: 1280, height: 800 }), await chrome.open(server.url, { width: 1280, height: 800 })];
  const guessAs = async (page, path, typed) => {
    await page.go(`${server.url}${path}`);
    await page.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await page.run(() => document.getElementById('guess').focus());
    await page.type(typed);
    await page.enter();
    await page.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    return page.run(() => ({
      verdict: [document.getElementById('verdict-pill').textContent, document.getElementById('verdict-extra').textContent],
      real: document.getElementById('reveal-sub').textContent,
      title: document.getElementById('reveal-top-title').textContent,
      names: [...document.querySelectorAll('#reveal-top-list .top-item')].map(el => el.textContent.trim().replace(/\s+/g, ' ')),
      news: document.getElementById('news').textContent,
      text: document.body.innerText
    }));
  };

  try {
    await ownerPage.until(() => Boolean(document.getElementById('crop-canvas')));
    await fillAndSubmitFree(ownerPage, { name: 'Rowan', gender: 'm' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    const { id, guessPath } = await approveNewest(server, ownerPage);
    assert.equal(server.votes.setProfileAiPriors(id, { top: MODEL_ANSWER.top, tries: 1 }), true);

    const first = await guessAs(friends[0], guessPath, 'Daniel');
    assert.deepEqual(first.verdict, ['20% your score', '']);
    assert.equal(first.real, 'Real name: Rowan');
    assert.equal(first.title, 'Top 5 names for this photo');
    assert.deepEqual(first.names, ['1. Daniel You 20%', '2. Michael 15%', '3. James 8%', '4. Robert 7%', '5. William 6%'], "only men's names, as its owner answered");
    assert.equal(first.news, 'Your guess: Daniel. Your score: 20%. Real name: Rowan. Top 5 names for this photo: 1. Daniel 20%, 2. Michael 15%, 3. James 8%, 4. Robert 7%, 5. William 6%.');

    const second = await guessAs(friends[1], guessPath, 'Daniel'), share = second.names[0].match(/^1\. Daniel You (\d+)% \(1\)$/)?.[1];
    assert.ok(Number(share) > 20, `the first friend's guess is part of the score now: ${second.names[0]}`);
    assert.deepEqual(second.verdict, [`${share}% your score`, '']);
    assert.equal(second.names.filter(name => name.includes('(')).length, 1);
    for (const { text, news } of [first, second]) assert.equal(/estimat|\bAI\b|players would|voted/i.test(`${text} ${news}`), false, text);

    for (const page of [ownerPage, ...friends]) assert.deepEqual(page.errors, []);
  } finally {
    for (const page of [ownerPage, ...friends]) await page.close();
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
    await ownerPage.until(() => Boolean(document.getElementById('crop-canvas')));
    await fillAndSubmitFree(ownerPage, { name: 'Rowan', gender: 'm' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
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

test('/evaluate.html, /guess/:id, /results/:id, /privacy.html, and /attribution.html pass layout, touch target, WCAG AA contrast, and CSP checks across desktop and mobile in light & dark modes', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '1', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friendPage = await chrome.open(server.url, { width: 1280, height: 800 });
  const resultsPage = await chrome.open(server.url, { width: 1280, height: 800 });

  try {
    // Send and approve a portrait so dashboard + /guess/:id + /results/:id all have populated data
    await ownerPage.until(() => Boolean(document.getElementById('crop-canvas')));
    await fillAndSubmitFree(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    const { guessPath, resultsUrl } = await approveNewest(server, ownerPage);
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

    await friendPage.go(`${server.url}${guessPath}`);
    await friendPage.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
    await assertPrivacyTab(friendPage, '/guess/:id');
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
    await page.until(() => Boolean(document.getElementById('crop-canvas')));
    await fillAndSubmitFree(page, { name: 'Claire' });
    await page.until(() => !document.getElementById('free-success').hidden && document.querySelectorAll('#eval-list .eval-card').length === 1);
    const savedKey = await page.run(() => localStorage.getItem('profile_owner'));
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
    await freshPage.until(() => Boolean(document.getElementById('crop-canvas')));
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

test('/guess/:id works as soon as a photo is sent: friends guess before approval, and Report photo hides a photo that nobody has checked', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '1', REVIEW_KEY } });
  const ownerPage = await chrome.open(`${server.url}/evaluate.html`, { width: 1280, height: 800 });
  const friends = [await chrome.open(server.url, { width: 1280, height: 800 }), await chrome.open(server.url, { width: 1280, height: 800 }), await chrome.open(server.url, { width: 1280, height: 800 })];
  const [friend1, friend2, friend3] = friends;
  const arrive = async (page, address) => {
    await page.go(address);
    await page.until(() => !document.getElementById('guess-stage').hidden && document.getElementById('guess-img').complete);
  };
  const guessAs = async (page, typed) => {
    await page.run(() => document.getElementById('guess').focus());
    await page.type(typed);
    await page.enter();
    await page.until(() => document.getElementById('tag').dataset.mode === 'reveal');
    return page.run(() => ({
      band: document.getElementById('verdict-band').checkVisibility(),
      verdict: [document.getElementById('verdict-pill').textContent, document.getElementById('verdict-extra').textContent],
      title: document.getElementById('reveal-top-title').textContent,
      names: [...document.querySelectorAll('#reveal-top-list .top-item')].map(el => el.textContent.trim().replace(/\s+/g, ' ')),
      news: document.getElementById('news').textContent
    }));
  };
  const everyLook = async (page, label) => {
    for (const vp of VIEWPORTS) {
      for (const dark of [false, true]) {
        await page.look({ width: vp.width, height: vp.height, touch: vp.touch, dark });
        await page.until(w => innerWidth === w, vp.width);
        await auditPage(page, `${label} (${vp.name}, ${dark ? 'dark' : 'light'})`);
      }
    }
    await page.look({ width: 1280, height: 800, touch: false, dark: false });
    await page.until(() => innerWidth === 1280);
  };

  try {
    // A portrait of the game itself has no Report photo: the privacy page says how to ask for its removal
    await arrive(friend1, `${server.url}/guess/c01`);
    assert.equal(await friend1.run(() => document.getElementById('report-box').checkVisibility()), false);

    // A photo that was just sent waits for approval, and its link works already
    await ownerPage.until(() => Boolean(document.getElementById('crop-canvas')));
    await fillAndSubmitFree(ownerPage, { name: 'Claire' });
    await ownerPage.until(() => !document.getElementById('free-success').hidden);
    const guessUrl = await ownerPage.run(() => document.getElementById('free-guess-url').textContent);
    const personId = guessUrl.match(/\/guess\/(u_[0-9a-f]{16})$/)[1];
    assert.equal(server.votes.profileStatus(personId), 'review');
    assert.equal(await ownerPage.run(() => document.getElementById('free-success').innerText.includes('Your friend link is ready')), true);
    await everyLook(ownerPage, '/evaluate.html right after sending');

    // The first friend: nothing to show yet
    await arrive(friend1, guessUrl);
    assert.equal(await friend1.run(() => document.getElementById('report-box').checkVisibility()), true);
    assert.equal(await friend1.run(() => document.getElementById('report-toggle').textContent), 'Report photo');
    const first = await guessAs(friend1, 'Clara');
    assert.deepEqual([first.band, first.names], [false, []]);
    assert.equal(first.title, "You're the first to guess this photo. The top names show up here after 1 more guess.");
    assert.equal(first.news, "Your guess: Clara. Real name: Claire. You're the first to guess this photo. The top names show up here after 1 more guess.");

    // The second and the third: what the friends before them guessed, counted
    await arrive(friend2, guessUrl);
    const second = await guessAs(friend2, 'Clara');
    assert.deepEqual([second.verdict, second.title, second.names], [['100% guessed Clara', '1 of 1 guess'], 'What people guessed', ['1. Clara You 100% (1)']]);
    await arrive(friend3, guessUrl);
    const third = await guessAs(friend3, 'Claire');
    assert.deepEqual([third.verdict, third.title, third.names], [['0% guessed Claire', '0 of 2 guesses'], 'What people guessed', ['1. Clara 100% (2)']]);
    assert.ok(third.news.startsWith('Name match! '), third.news);
    assert.equal(await friend3.run(() => document.getElementById('reveal-match').checkVisibility()), true);
    for (const { news } of [first, second, third]) assert.equal(/estimat|\bAI\b|vote/i.test(news), false, news);

    // Reporting it: a reason has to be chosen, and the panel can be closed again
    await clickVisible(friend3, '#report-toggle');
    await friend3.until(() => !document.getElementById('report-panel').hidden);
    assert.deepEqual(await friend3.run(() => [document.getElementById('report-toggle').getAttribute('aria-expanded'), document.activeElement.id]), ['true', 'report-reason']);
    assert.deepEqual(await friend3.run(() => [...document.getElementById('report-reason').options].map(option => option.value)), ['', 'not-you', 'unclear', 'group', 'under-18', 'unsuitable']);
    await everyLook(friend3, '/guess/:id with the report panel');
    await clickVisible(friend3, '#report-cancel');
    assert.deepEqual(await friend3.run(() => [document.getElementById('report-panel').hidden, document.getElementById('report-toggle').getAttribute('aria-expanded')]), [true, 'false']);
    await clickVisible(friend3, '#report-toggle');
    await clickVisible(friend3, '#report-submit');
    await friend3.until(() => !document.getElementById('report-error').hidden);
    assert.equal(await friend3.run(() => document.getElementById('report-error').textContent), 'Choose a reason first.');
    assert.equal(server.votes.profileStatus(personId), 'review');

    // A photo that nobody has checked is hidden at once, also for the next friend
    await friend3.run(() => { document.getElementById('report-reason').value = 'unclear'; });
    await clickVisible(friend3, '#report-submit');
    await friend3.until(() => document.getElementById('guess-stage').hidden && !document.getElementById('guess-missing').hidden);
    assert.deepEqual(await friend3.run(() => [document.getElementById('missing-title').textContent, document.getElementById('missing-copy').textContent]), ['Photo reported', 'Report received. This photo is hidden until we have checked it.']);
    assert.equal(server.votes.profileStatus(personId), 'quarantined');
    await everyLook(friend3, '/guess/:id after a report');
    assert.equal((await fetch(`${server.url}/api/person/${personId}`)).status, 404);
    await friend3.go(guessUrl);
    await friend3.until(() => !document.getElementById('guess-missing').hidden);
    assert.equal(await friend3.run(() => document.getElementById('missing-title').textContent), 'Photo not found');
    friend3.errors.length = 0;                             // the browser notes the 404

    // Its owner is told, and can't hand out the link meanwhile
    await clickVisible(ownerPage, '#refresh-evals');
    await ownerPage.until(() => document.querySelector('#eval-list .status-chip')?.textContent === 'Reported, hidden until we check it');
    assert.equal(await ownerPage.run(() => [...document.querySelectorAll('#eval-list .eval-card button')].some(button => /friends/.test(button.textContent))), false);

    // Once a person has approved it, a report no longer hides it
    assert.equal(server.votes.approvePhoto(personId), true);
    await arrive(friend3, guessUrl);
    await clickVisible(friend3, '#report-toggle');
    await friend3.run(() => { document.getElementById('report-reason').value = 'group'; });
    await clickVisible(friend3, '#report-submit');
    await friend3.until(() => !document.getElementById('report-done').hidden);
    assert.equal(await friend3.run(() => document.getElementById('report-done').textContent), "Report received. We'll check this photo.");
    assert.deepEqual(await friend3.run(() => [document.getElementById('guess-stage').hidden, document.getElementById('report-toggle').checkVisibility()]), [false, false]);
    assert.equal(server.votes.profileStatus(personId), 'active');
    await everyLook(friend3, '/guess/:id with a report sent');

    for (const page of [ownerPage, ...friends]) assert.deepEqual(page.errors, []);
  } finally {
    for (const page of [ownerPage, ...friends]) await page.close();
    await server.close();
  }
});
