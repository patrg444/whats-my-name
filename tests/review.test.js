// Players see no submitted photo before somebody has approved it. The rules run on the local storage and on the live server's code, and the pages in a browser.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';
import { colours } from './measure.js';
import { DatabaseSync } from 'node:sqlite';
import { MODEL_GUESSES, estimateGuess } from '../src/estimate.js';
import { AGREED, MENS_NAMES, MODEL_ANSWER, REVIEW_KEY, backends, bearer, eventually, guessed, madeUpModel, openSite, photo } from './sites.js';

const OWNER = 'a'.repeat(32), SOMEBODY_ELSE = 'e'.repeat(32), PICTURE = photo('a picture ');
const player = number => number.toString(16).padStart(32, '0');
const both = (name, run) => {
  for (const backend of backends) test(`${name} (${backend})`, () => run(backend));
};

const draft = (site, more) => site.call('/api/profile/draft', { ownerToken: OWNER, name: 'Zebulon', alsoRight: 'Zeb', imageBase64: PICTURE, ...AGREED, ...more });
const remove = (site, id, ownerToken = OWNER) => site.call('/api/profile/remove', { id, ownerToken });
const guess = (site, person, number = 1, typed = 'Osmira') => site.call('/api/guess', { person, player: player(number), guess: typed });
const dashboard = async (site, owner = OWNER) => (await site.call(`/api/profile?owner=${owner}`)).body;
async function sent(site, more) {
  const { status, body } = await draft(site, more);
  assert.equal(status, 201, JSON.stringify(body));
  assert.equal(body.status, 'review', 'it waits for approval right away, with nothing to pay');
  return body.id;
}
/** One from when sending a photo cost money, whose owner left the payment page. */
async function neverPaid(site, more) {
  const id = await sent(site, more);
  site.unpaid(id);
  return id;
}
/** Every way a player could come across a photo. */
async function seen(site, id) {
  const decks = await Promise.all(['', '?mode=daily'].map(mode => site.call(`/api/people${mode}`)));
  return {
    decks: decks.map(({ body }) => body.people.some(one => one.id === id)),
    link: (await site.call(`/api/person/${id}`)).status, guess: (await guess(site, id)).status, photo: (await site.call(`/api/photo/${id}.jpg`)).status
  };
}
const HIDDEN = { decks: [false, false], link: 404, guess: 404, photo: 404 };
const SHOWN = { decks: [true, true], link: 200, guess: 200, photo: 200 };

both('pending and review photos stay completely hidden from public decks, /api/person/:id, /api/photo/:id.jpg, and /api/guess until human approval', async backend => {
  const site = openSite(backend);
  try {
    const unpaid = await neverPaid(site), waiting = await sent(site);
    assert.deepEqual((await site.toCheck()).waiting.map(one => one.id), [waiting], 'unpaid photos are not in review');
    assert.deepEqual(await seen(site, unpaid), HIDDEN, 'pending photos stay completely hidden');
    assert.deepEqual(await seen(site, waiting), HIDDEN, 'unapproved review photos stay completely hidden (no friend links)');
    assert.deepEqual((await dashboard(site)).profiles.map(one => one.status), ['review', 'pending']);

    assert.equal((await site.approve(waiting)).status, 200);
    assert.deepEqual(await seen(site, waiting), SHOWN);
    assert.equal((await site.approve(waiting)).status, 404, 'it is no longer waiting');
    assert.equal((await site.approve(unpaid)).status, 404, 'pending unpaid photos cannot be approved');
  } finally {
    site.close();
  }
});

both('pending, review, and quarantined photos stay restricted to owner and reviewer with no-store and noindex', async backend => {
  const site = openSite(backend);
  const open = async (id, key) => (await site.call(`/api/photo/${id}.jpg`, undefined, key && bearer(key))).status;
  try {
    const unpaid = await neverPaid(site), waiting = await sent(site);
    assert.deepEqual([await open(unpaid), await open(unpaid, SOMEBODY_ELSE), await open(unpaid, 'x'), await open(unpaid, OWNER), await open(unpaid, REVIEW_KEY)], [404, 404, 404, 200, 200]);
    assert.deepEqual([await open(waiting), await open(waiting, SOMEBODY_ELSE), await open(waiting, 'x'), await open(waiting, OWNER), await open(waiting, REVIEW_KEY)], [404, 404, 404, 200, 200]);
    const own = await site.call(`/api/photo/${waiting}.jpg`, undefined, bearer(OWNER));
    assert.equal(own.headers.get('Cache-Control'), 'no-store');
    assert.equal(own.headers.get('X-Robots-Tag'), 'noindex');
    assert.deepEqual(Buffer.from(own.body).toString('base64'), PICTURE);
    site.reported(waiting);
    assert.deepEqual([await open(waiting), await open(waiting, SOMEBODY_ELSE), await open(waiting, OWNER), await open(waiting, REVIEW_KEY)], [404, 404, 200, 200]);
    assert.equal(await open('u_0000000000000000', REVIEW_KEY), 404);
  } finally {
    site.close();
  }
});

both('a photo that is not approved is deleted with its guesses, and its sender is told why', async backend => {
  const site = openSite(backend);
  try {
    const waiting = await sent(site), live = await sent(site, { name: 'Quillon' });
    await site.approve(live);
    await guess(site, live);

    for (const reason of ['', 'because', 'constructor', undefined, 7]) assert.equal((await site.reject(waiting, reason ?? null)).status, 400);
    assert.equal((await site.reject(waiting, 'not-you')).status, 200);
    assert.equal((await site.reject(live, 'unsuitable')).status, 200, 'one that was approved by mistake can be taken down');
    assert.deepEqual([site.rows('SELECT id FROM profiles'), site.rows('SELECT person FROM guesses')], [[], []]);
    assert.equal(/zeb|quillon/i.test(JSON.stringify(site.rows('SELECT * FROM photo_records'))), false);
    assert.equal((await site.reject(waiting)).status, 404);
    assert.equal((await site.call(`/api/person/${live}`)).status, 404, 'only its owner is told');

    const { notices } = await dashboard(site);
    assert.deepEqual(notices.map(({ id, reason, wasLive }) => ({ id, reason, wasLive })).sort((a, b) => a.wasLive - b.wasLive), [
      { id: waiting, reason: 'it may not be a photo of you', wasLive: false },
      { id: live, reason: "the photo or the name isn't suitable for this game", wasLive: true }
    ]);
    assert.deepEqual((await dashboard(site, SOMEBODY_ELSE)).notices, []);

    assert.equal((await remove(site, waiting, SOMEBODY_ELSE)).status, 404);
    assert.equal((await remove(site, waiting)).status, 200, 'its owner has read it');
    assert.deepEqual((await dashboard(site)).notices.map(one => one.id), [live]);
    assert.equal(site.rows('SELECT owner_token FROM photo_records WHERE id = ?', waiting)[0].owner_token, null, 'and then nothing says any more whose photo it was');
  } finally {
    site.close();
  }
});

both('sending a photo is free whatever a page asks for, and everybody can have two at a time', async backend => {
  const site = openSite(backend);
  const states = async owner => (await dashboard(site, owner)).profiles.map(one => one.status);
  try {
    // A page that was opened before may still ask for one of the old ways to pay.
    const { body: first } = await draft(site, { plan: 'single' });
    assert.deepEqual(Object.keys(first).sort(), ['id', 'mlConsent', 'mlConsentVersion', 'resultsUrl', 'status'], 'there is no way to pay in the answer');
    assert.deepEqual([first.status, (await dashboard(site)).enough], ['review', false]);
    const second = await sent(site, { plan: 'monthly' });
    assert.deepEqual(site.rows('SELECT DISTINCT plan FROM profiles').map(row => row.plan), ['free']);

    assert.equal((await dashboard(site)).enough, true);
    const third = await draft(site);
    assert.deepEqual([third.status, third.body.error], [429, 'You already have 2 photos in the game or waiting for approval. Remove one to send another.']);
    assert.equal(site.rows('SELECT COUNT(*) AS n FROM photo_records')[0].n, 2, 'nothing is kept of a photo that was not taken');
    assert.equal((await draft(site, { ownerToken: SOMEBODY_ELSE })).status, 201, 'others can go on sending theirs');

    await site.approve(first.id);
    assert.equal((await draft(site)).status, 429, 'one that is in the game counts too');
    await site.reject(second, 'unclear');
    const next = await sent(site);
    assert.deepEqual(await states(), ['review', 'active'], 'one that was not approved makes room');
    await remove(site, first.id);
    await sent(site);
    assert.deepEqual([(await states()).length, (await dashboard(site)).profiles.some(one => one.id === next)], [2, true], 'and so does one that was removed');
  } finally {
    site.close();
  }
});

both('a photo that was never paid for can be sent for free by its owner, once', async backend => {
  const site = openSite(backend);
  const send = (id, ownerToken = OWNER) => site.call('/api/profile/send', { id, ownerToken });
  try {
    const id = await neverPaid(site);
    assert.deepEqual((await site.toCheck()).waiting, []);
    for (const wrong of [{ id: 'c01', ownerToken: OWNER }, { id, ownerToken: 'x' }, { id }, 'not json']) assert.equal((await site.call('/api/profile/send', wrong)).status, 400);
    assert.equal((await send(id, SOMEBODY_ELSE)).status, 404, 'only its owner can');
    assert.deepEqual((await send(id)).body, { id, status: 'review' });
    assert.equal((await send(id)).status, 404, 'it is on its way');
    assert.deepEqual((await site.toCheck()).waiting.map(one => [one.id, one.plan]), [[id, 'free']]);
    assert.equal((await site.approve(id)).status, 200);
    assert.equal((await send(id)).status, 404, 'and never goes back to waiting');
    assert.deepEqual(await seen(site, id), SHOWN);

    const late = await neverPaid(site);
    await sent(site);
    assert.equal((await send(late)).status, 429, 'it counts like any other');
    assert.deepEqual((await dashboard(site)).profiles.find(one => one.id === late).status, 'pending');
    assert.equal((await remove(site, late)).status, 200);
  } finally {
    site.close();
  }
});

both('a payment that was under way when sending became free still puts its photo up for approval, once', async backend => {
  const site = openSite(backend);
  try {
    const id = await neverPaid(site);
    assert.equal((await site.pay(id)).status, 200);
    assert.deepEqual((await site.toCheck()).waiting.map(one => one.id), [id]);
    await site.approve(id);
    await site.pay(id);
    assert.deepEqual((await site.toCheck()).live.map(one => one.id), [id], 'Stripe can send its notice twice');
    assert.equal((await dashboard(site)).enough, false);
  } finally {
    site.close();
  }
});

both("nobody's key is kept any longer because they were owed another photo", async backend => {
  const site = openSite(backend);
  try {
    const removed = await sent(site), refused = await sent(site);
    await remove(site, removed);
    await site.reject(refused, 'unclear');
    // The way it was left while sending a photo cost money: both owners could send another one for what they had paid.
    site.write('UPDATE photo_records SET replacement_due = 1, owner_token = ?', OWNER);
    site.restart();
    await dashboard(site);
    const kept = id => { const { owner_token: key, replacement_due: due } = site.rows('SELECT owner_token, replacement_due FROM photo_records WHERE id = ?', id)[0]; return [key, due]; };
    assert.deepEqual([kept(removed), kept(refused)], [[null, 0], [OWNER, 0]], 'only a message that has not been read yet still needs it');
    assert.deepEqual((await dashboard(site)).notices.map(one => one.id), [refused]);
    assert.equal((await remove(site, refused)).status, 200);
    assert.deepEqual(kept(refused), [null, 0]);
  } finally {
    site.close();
  }
});

both('no photo is taken without agreeing to the wording on the page, and what was agreed is kept', async backend => {
  const site = openSite(backend);
  try {
    for (const wrong of [{ consent: undefined }, { consent: false }, { consent: 'yes' }, { consentVersion: undefined }, { consentVersion: '2020-01-01' }]) {
      assert.equal((await draft(site, wrong)).status, 400);
    }
    assert.deepEqual([site.rows('SELECT id FROM profiles'), site.rows('SELECT id FROM photo_records')], [[], []]);

    const plain = await sent(site), withAi = await sent(site, { aiConsent: true });
    const kept = id => site.rows('SELECT consent_version, consented_at, ai_ok, approved_at FROM photo_records WHERE id = ?', id)[0];
    assert.deepEqual([kept(plain).consent_version, kept(plain).ai_ok, kept(withAi).ai_ok], [AGREED.consentVersion, 1, 1], 'the wording covers the name estimate, whatever else is sent along');
    assert.ok(Math.abs(Date.parse(kept(plain).consented_at) - Date.now()) < 60_000);
    await site.approve(plain);
    assert.ok(Date.parse(kept(plain).approved_at) >= Date.parse(kept(plain).consented_at));
    assert.deepEqual((await site.toCheck()).waiting.map(({ id, ai }) => [id, ai]), [[withAi, true]]);
  } finally {
    site.close();
  }
});

both('no photo is taken without the answer to woman or man, and only its reviewer gets to see the answer', async backend => {
  const site = openSite(backend);
  try {
    for (const wrong of [undefined, null, '', 'x', 'F', 'woman', 1, true, ['f']]) {
      const reply = await draft(site, { gender: wrong });
      assert.deepEqual([reply.status, /woman or man/.test(reply.body.error)], [400, true], JSON.stringify(wrong));
    }
    assert.deepEqual([site.rows('SELECT id FROM profiles'), site.rows('SELECT id FROM photo_records')], [[], []]);

    const hers = await sent(site, { gender: 'f' }), his = await sent(site, { gender: 'm' });
    assert.deepEqual(site.rows('SELECT gender FROM profiles ORDER BY created_at, rowid').map(({ gender }) => gender), ['f', 'm']);
    assert.deepEqual((await site.toCheck()).waiting.map(({ id, gender }) => [id, gender]), [[hers, 'f'], [his, 'm']], 'the reviewer sees it before the photo goes live');
    await site.approve(hers);
    for (const path of ['/api/people', `/api/person/${hers}`, `/api/profile?owner=${player(5)}`]) {
      assert.equal(JSON.stringify((await site.call(path)).body).includes('gender'), false, `${path} gives the answer away`);
    }
    assert.equal(JSON.stringify((await guess(site, hers)).body).includes('gender'), false);
    await remove(site, hers);
    assert.deepEqual(site.rows('SELECT id, gender FROM profiles'), [{ id: his, gender: 'm' }], 'the answer goes with the photo');
  } finally {
    site.close();
  }
});

both('a submitted photo goes to the name model once, after it is approved, and never with its name', async backend => {
  const model = madeUpModel();
  const site = openSite(backend, { ai: model });
  const stored = id => JSON.parse(site.rows('SELECT ai_priors FROM profiles WHERE id = ?', id)[0]?.ai_priors ?? 'null');
  try {
    const his = await sent(site), refused = await sent(site), unpaid = await neverPaid(site, { ownerToken: SOMEBODY_ELSE });
    assert.equal(model.asked.length, 0, 'nothing is sent while photos wait');
    await site.reject(refused);
    assert.equal(model.asked.length, 0, 'a photo that is turned down never goes');

    assert.equal((await site.approve(his)).status, 200);
    assert.equal(await eventually(() => stored(his)?.top?.length > 0), true, 'the names are stored with the photo');
    assert.equal(model.asked.length, 1);
    const [{ id, input, text }] = model.asked;
    assert.equal(id, '@cf/mistralai/mistral-small-3.1-24b-instruct');
    assert.deepEqual(input.messages[0].content.map(part => part.type), ['image_url', 'text']);
    assert.equal(input.messages[0].content[0].image_url.url, `data:image/jpeg;base64,${PICTURE}`, 'it gets the cropped photo');
    assert.match(input.messages[0].content[1].text, /^This is a portrait of a man\. .* Choose only men's names, and ones that were common/, 'and what its owner answered');
    assert.match(input.messages[0].content[1].text, /Each score is the percentage of strangers you expect to guess that name/);
    for (const secret of ['Zebulon', 'Zeb', his, OWNER, REVIEW_KEY]) assert.equal(text.includes(secret), false, `the model must not get ${secret}`);

    // What players see: the men's names of the answer with their scores, never the woman's name in it, and the guesses before theirs added in.
    const scores = (typed, counts) => estimateGuess({ person: { id: his, community: true, name: 'Zebulon', alsoRight: ['Zeb'], gender: 'm', aiPriors: { top: MODEL_ANSWER.top } }, guess: typed, real: guessed(counts) });
    const opening = (await guess(site, his, 1)).body;
    assert.deepEqual([opening.source, opening.topGuessesSource, opening.voters, opening.same, opening.score], ['estimate', 'estimate', 0, 0, 0]);
    assert.deepEqual(opening.topGuesses, MENS_NAMES, "the first player sees the model's scores as they are");
    for (let turn = 2; turn <= 3; turn++) {
      const { body } = await guess(site, his, turn), before = turn - 1;
      assert.deepEqual([body.source, body.topGuessesSource, body.voters, body.same, body.score], ['estimate', 'estimate', before, before, Math.floor(100 * before / (MODEL_GUESSES + before))]);
      assert.deepEqual(body.topGuesses, scores('Osmira', { Osmira: before }).top);
      assert.equal(body.topGuesses[0].name, 'Daniel');
    }
    assert.equal((await guess(site, his, 4, 'Michael')).body.score, 13, "a name in the list: the model's 15 of 100, after three players who said something else");
    assert.equal((await guess(site, his, 5, 'Claire')).body.score, 0, "a woman's name gets nothing for a man, whatever the model said");
    assert.equal(model.asked.length, 1, 'guesses never ask the model again once it has answered');
    assert.equal(stored(unpaid), null, 'a photo that is not in the game has no estimate');

    // The same answer for a woman's photo: the men's names in it are dropped, and no name is added that the model didn't give for this photo.
    const hers = await sent(site, { gender: 'f' });
    await site.approve(hers);
    assert.equal(await eventually(() => stored(hers)?.top?.length > 0), true);
    assert.match(model.asked[1].input.messages[0].content[1].text, /^This is a portrait of a woman\. .* Choose only women's names, and ones that were common/);
    assert.deepEqual((await guess(site, hers)).body.topGuesses, [{ name: 'Claire', percent: 14, count: 0 }], "no man's name for a woman");

    // Its owner's results show the same scores, with every real guess in them, however many players have guessed.
    const { profiles } = await dashboard(site);
    const mine = profiles.find(({ id: one }) => one === his), all = scores('Zebulon', { Osmira: 3, Michael: 1, Claire: 1 });
    assert.deepEqual([mine.voters, mine.estimate], [5, { percent: all.score, topGuesses: all.top }]);
    assert.deepEqual([mine.estimate.percent, mine.estimate.topGuesses[0]], [0, { name: 'Michael', percent: 16, count: 1 }], "Michael: the model's 15 of 100 and one real guess, of 20 + 5");
    assert.deepEqual((await dashboard(site, SOMEBODY_ELSE)).profiles.map(({ id: one, estimate }) => [one, estimate]), [[unpaid, null]]);

    // Removing the photo deletes the names that were estimated for it.
    await remove(site, his);
    assert.equal(site.rows('SELECT id FROM profiles WHERE id = ?', his).length, 0);
    assert.equal(JSON.stringify(site.rows('SELECT * FROM photo_records WHERE id = ?', his)).includes('Daniel'), false);
  } finally {
    site.close();
  }
});

both('without an answer the model is asked once more and then never again, and the game goes on', async backend => {
  const model = madeUpModel();
  model.answer = null;
  const site = openSite(backend, { ai: model });
  const tries = id => JSON.parse(site.rows('SELECT ai_priors FROM profiles WHERE id = ?', id)[0]?.ai_priors ?? 'null')?.tries;
  try {
    const id = await sent(site);
    assert.equal((await site.approve(id)).status, 200, 'approving never fails because of the model');
    assert.equal(await eventually(() => model.asked.length === 1 && tries(id) === 1), true);
    const first = (await guess(site, id, 1)).body;
    assert.deepEqual([first.source, first.score, first.topGuesses], ['unavailable', null, []], 'no scores without an answer of the model, and no names that are only usual for men');
    assert.equal(await eventually(() => model.asked.length === 2 && tries(id) === 2), true, 'one more try with the next guess');
    for (let turn = 2; turn <= 4; turn++) assert.equal((await guess(site, id, turn)).body.source, 'votes', 'real guesses count, as for every photo without scores');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(model.asked.length, 2, 'and then never again');
    assert.equal((await dashboard(site)).profiles[0].estimate, null, "its owner's results don't show names that the model never gave");
  } finally {
    site.close();
  }
});

both('a photo sent under the earlier wording never goes to the name model', async backend => {
  const model = madeUpModel();
  const site = openSite(backend, { ai: model });
  try {
    const id = await sent(site);
    const earlier = new DatabaseSync(site.file);
    earlier.prepare('UPDATE photo_records SET consent_version = ? WHERE id = ?').run('2026-12-26', id);
    earlier.close();
    await site.approve(id);
    const sources = [];
    for (let turn = 1; turn <= 3; turn++) sources.push((await guess(site, id, turn)).body.source);
    assert.deepEqual(sources, ['unavailable', 'votes', 'votes'], 'only real guesses count for it, without the model');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(model.asked.length, 0);
    assert.equal(site.rows('SELECT ai_priors FROM profiles WHERE id = ?', id)[0].ai_priors, null);
  } finally {
    site.close();
  }
});

both('a photo that waits for approval stays locked down and never reaches the name model', async backend => {
  const model = madeUpModel();
  const site = openSite(backend, { ai: model });
  const stored = id => site.rows('SELECT ai_priors FROM profiles WHERE id = ?', id)[0]?.ai_priors ?? null;
  try {
    const id = await sent(site);
    assert.equal((await dashboard(site)).profiles[0].status, 'review');
    assert.deepEqual(await seen(site, id), HIDDEN, 'review photos cannot be viewed or guessed before approval');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual([model.asked.length, stored(id)], [0, null], 'a photo waiting for approval never goes to the model');

    // A photo that is reported while it waits is quarantined: still nothing goes
    const paused = await sent(site, { ownerToken: SOMEBODY_ELSE });
    site.reported(paused);
    assert.equal((await guess(site, paused, 2)).status, 404);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual([model.asked.length, stored(paused)], [0, null]);

    // Once it is approved it goes, once
    assert.equal((await site.approve(id)).status, 200);
    assert.equal(await eventually(() => (stored(id) ?? '').includes('Daniel')), true);
    assert.equal(model.asked.length, 1);
    const next = (await guess(site, id, 1, 'Daniel')).body;
    assert.deepEqual([next.source, next.voters, next.same, next.score], ['estimate', 0, 0, 20]);
    assert.equal(model.asked.length, 1);
  } finally {
    site.close();
  }
});

both('an estimate made before anybody was asked is not used', async backend => {
  const site = openSite(backend, { prepare: db => {
    db.exec(`CREATE TABLE profiles (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, owner_token TEXT NOT NULL, name TEXT NOT NULL, also_right TEXT NOT NULL DEFAULT '[]',
      plan TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', image_jpeg BLOB NOT NULL, stripe_session_id TEXT, stripe_customer_id TEXT, stripe_subscription_id TEXT, ai_priors TEXT)`);
    db.prepare(`INSERT INTO profiles (id, created_at, updated_at, owner_token, name, plan, status, image_jpeg, ai_priors) VALUES ('u_0000000000000001', '2026-12-01', '2026-12-01', ?, 'Zebulon', 'single', 'pending', ?, ?)`)
      .run(OWNER, Buffer.from(PICTURE, 'base64'), JSON.stringify({ cohort: 'neutral', top: [{ name: 'Osmira', score: 21 }] }));
  } });
  try {
    await site.pay('u_0000000000000001');
    const [{ agreedAt, ai }] = (await site.toCheck()).waiting;
    assert.deepEqual([agreedAt, ai], [null, false]);
    await site.approve('u_0000000000000001');
    assert.equal((await guess(site, 'u_0000000000000001')).body.source, 'unavailable');
  } finally {
    site.close();
  }
});

both('without a review key that is hard to guess, no photos are taken and nobody can approve any', async backend => {
  for (const key of ['', 'nineteen-characters']) {
    const site = openSite(backend, { env: { REVIEW_KEY: key } });
    try {
      assert.equal((await dashboard(site)).open, false);
      const reply = await draft(site);
      assert.deepEqual([reply.status, /not taking new photos/.test(reply.body.error)], [503, true]);
      assert.deepEqual(site.rows('SELECT id FROM profiles'), []);
      for (const given of [undefined, '', key]) assert.equal((await site.call('/api/review', undefined, given === undefined ? {} : bearer(given))).status, 503);
      assert.equal((await site.call('/api/people')).status, 200, 'the game goes on');
    } finally {
      site.close();
    }
  }
  const site = openSite(backend);
  try {
    const id = await sent(site);
    for (const headers of [{}, bearer(''), bearer('wrong'), bearer(OWNER), bearer(`${REVIEW_KEY}x`), { Authorization: `Basic ${REVIEW_KEY}` }]) {
      assert.equal((await site.call('/api/review', undefined, headers)).status, 401);
      assert.equal((await site.call('/api/review', { id, decision: 'approve' }, headers)).status, 401);
    }
    assert.deepEqual(await seen(site, id), HIDDEN);
    assert.equal((await site.call('/api/review', { id: 'c01', decision: 'approve' }, bearer(REVIEW_KEY))).status, 400);
    assert.equal((await site.call('/api/review', 'not json', bearer(REVIEW_KEY))).status, 400);
  } finally {
    site.close();
  }
});

both('a private key costs nothing, so the list of photos that wait for approval has a ceiling', async backend => {
  const site = openSite(backend);
  const CLOSED = "We're not taking new photos right now. Please check back soon.", MOST = 100;
  const send = number => draft(site, { ownerToken: player(number) });
  const waiting = async () => (await site.toCheck()).waiting.length;
  const stored = () => site.rows('SELECT COUNT(*) AS count FROM profiles')[0].count;
  try {
    // Two from when sending a photo cost money, which don't wait for anybody yet, and two that do.
    const left = await neverPaid(site), paying = await neverPaid(site, { ownerToken: SOMEBODY_ELSE });
    const first = await sent(site, { ownerToken: player(1) }), second = await sent(site, { ownerToken: player(2) });
    // The rest of the list is written straight into the database, each photo under a key of its own, until one place is left.
    site.write(`INSERT INTO profiles (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, gender)
      SELECT printf('u_%016x', 4096 + more.value), one.created_at, one.updated_at, printf('%032x', 4096 + more.value), one.name, one.also_right, one.plan, one.status, one.image_jpeg, one.gender
      FROM profiles one, (WITH RECURSIVE up(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM up WHERE value < ?) SELECT value FROM up) more
      WHERE one.id = ?`, MOST - 3, first);
    assert.deepEqual([await waiting(), stored()], [MOST - 1, MOST + 1]);
    assert.equal((await dashboard(site, player(3))).open, true);

    // Several senders at the same moment can't share the last place.
    const atOnce = await Promise.all([3, 4, 5, 6, 7, 8].map(send));
    assert.deepEqual(atOnce.map(reply => reply.status).sort(), [201, 503, 503, 503, 503, 503]);
    assert.deepEqual([...new Set(atOnce.filter(reply => reply.status === 503).map(reply => reply.body.error))], [CLOSED]);
    assert.deepEqual([await waiting(), stored()], [MOST, MOST + 2]);

    const refused = await send(9);
    assert.deepEqual([refused.status, refused.body.error], [503, CLOSED]);
    assert.deepEqual([(await dashboard(site, player(9))).open, (await dashboard(site)).open], [false, false], 'the page says so before anybody fills in the form');
    const unsent = await site.call('/api/profile/send', { id: left, ownerToken: OWNER });
    assert.deepEqual([unsent.status, unsent.body.error], [503, CLOSED], 'nor does an older photo join the list');
    assert.deepEqual([await waiting(), stored()], [MOST, MOST + 2], 'nothing more was stored');
    assert.equal((await site.call('/api/people')).status, 200, 'the game goes on');

    assert.equal((await remove(site, second, player(2))).status, 200, 'a photo can still be removed');
    const ninth = await send(9);
    assert.equal(ninth.status, 201, 'which makes room for one');
    assert.equal((await send(10)).status, 503);
    assert.equal((await site.approve(first)).status, 200);
    assert.equal((await dashboard(site, player(10))).open, true, 'it opens again once a photo is approved');
    assert.equal((await send(10)).status, 201);
    assert.equal((await send(11)).status, 503);
    assert.equal((await site.reject(ninth.body.id)).status, 200);
    assert.equal((await site.call('/api/profile/send', { id: left, ownerToken: OWNER })).status, 200, 'or declined');
    assert.equal((await send(11)).status, 503);
    assert.equal(await waiting(), MOST);

    // A payment that was under way when sending became free still puts its photo up for approval.
    assert.equal((await site.pay(paying)).status, 200);
    assert.equal(await waiting(), MOST + 1);
    assert.equal((await send(11)).status, 503);
  } finally {
    site.close();
  }
});

/** The pages in a browser, with a drawn shape as the photo. `use` gets the site and a way to open pages on it. */
async function onPages(env, use) {
  const chrome = await openChrome();
  const folder = mkdtempSync(join(tmpdir(), 'pages-')), file = join(folder, 'guesses.db');
  const server = await startServer({ env: { REVIEW_KEY, GUESSES_FILE: file, ...env } });
  const opened = [];
  const open = async path => {
    const page = await chrome.open(`${server.url}${path}`);
    opened.push(page);
    return page;
  };
  try {
    const blank = await open('/privacy.html');
    const shape = await blank.run(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 1000 }), draw = canvas.getContext('2d');
      draw.fillStyle = '#7dd3fc'; draw.fillRect(0, 0, 800, 1000);
      draw.fillStyle = '#1e3a8a'; draw.beginPath(); draw.arc(400, 430, 220, 0, 7); draw.fill();
      return canvas.toDataURL('image/jpeg', 0.8);
    });
    let count = 0;
    /** A photo that is waiting for approval. */
    const waiting = ({ plan = 'free', status = 'review', name = 'Zebulon', alsoRight = [], gender = 'm', ai = false, ownerToken = OWNER } = {}) => {
      const id = `u_${(++count).toString(16).padStart(16, '0')}`;
      server.votes.saveConsent({ id, version: AGREED.consentVersion, ai });
      server.votes.createProfileDraft({ id, ownerToken, name, alsoRight, gender, plan, status, imageBytes: Buffer.from(shape.split(',')[1], 'base64') });
      return id;
    };
    /** Players could once report a photo. The reviewer still sees what they said. */
    const reported = (id, reason) => {
      const db = new DatabaseSync(file);
      db.prepare('INSERT INTO photo_reports (id, reporter, reason, created_at) VALUES (?, ?, ?, ?)').run(id, player(55), reason, new Date().toISOString());
      db.close();
    };
    await use({ server, open, waiting, reported, shape });
    for (const page of opened) assert.deepEqual(page.errors, []);
  } finally {
    await chrome.close();
    await server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
/** Nothing sticks out sideways, every button is big enough to press and every word can be read, on phones and desktops, light and dark. */
async function legible(page, state) {
  const wrong = [];
  for (const dark of [false, true]) for (const width of [320, 390, 768, 1280]) {
    await page.look({ width, height: 844, touch: width < 768, dark });
    await page.until(wide => innerWidth === wide, width);
    const where = `${state}, ${width} px${dark ? ' dark' : ''}`;
    if (await page.run(() => document.documentElement.scrollWidth > innerWidth + 1)) wrong.push(`${where}: it scrolls sideways`);
    const small = await page.run(() => [...document.querySelectorAll('button, select, .btn, .tabs a, .dock a')].filter(one => one.checkVisibility())
      .filter(one => { const { width: w, height: h } = one.getBoundingClientRect(); return w < 43.5 || h < 43.5; }).map(one => one.textContent.trim().slice(0, 30)));
    if (small.length) wrong.push(`${where}: too small to press: ${small}`);
    for (const [what, ratio] of Object.entries((await page.run(colours)).contrast)) if (ratio < 4.5) wrong.push(`${where}: "${what}" contrast is ${ratio}:1`);
  }
  assert.deepEqual(wrong, []);
  await page.look({ width: 1280, height: 800, touch: false, dark: false });
  await page.until(() => innerWidth === 1280);
}
const press = async (page, selector) => {
  await page.run(css => document.querySelector(css).scrollIntoView({ block: 'center', behavior: 'instant' }), selector);
  await page.click(selector);
};
const says = (page, selector) => page.run(css => { const one = document.querySelector(css); return one?.checkVisibility() ? one.textContent.trim() : null; }, selector);
const inBrowser = { skip: !process.env.CHROME, timeout: 60_000 };

test('the review page opens with the key only, and approves, turns down and takes down photos', inBrowser, () => onPages({}, async ({ server, open, waiting }) => {
  const first = waiting({ name: 'Zebulon', alsoRight: ['Zeb'], ai: true }), second = waiting({ name: 'Quillon', plan: 'single', ownerToken: SOMEBODY_ELSE });
  const page = await open('/review.html');
  const status = id => server.votes.profileStatus(id);
  const enter = async key => { await page.run(value => { document.getElementById('review-key').value = value; }, key); await press(page, '#key-form button'); };
  await page.until(() => document.getElementById('key-section').checkVisibility());
  assert.equal(await page.focused(), 'review-key');
  await enter('not the key');
  await page.until(() => document.getElementById('key-error').checkVisibility());
  assert.equal(await says(page, '#key-error'), "That key isn't right.");
  assert.equal(await says(page, '#queue'), null);
  await enter('a-wrong-key-that-is-long-enough');
  await page.until(() => document.getElementById('review-key').value === '' && document.getElementById('key-error').checkVisibility());
  page.errors.length = 0;                                  // the browser notes that the wrong key was refused
  await legible(page, 'asking for the key');

  await enter(REVIEW_KEY);
  await page.until(() => document.querySelectorAll('#waiting-list .review-card').length === 2);
  await page.until(() => [...document.querySelectorAll('#waiting-list img')].every(image => image.naturalWidth === 800));
  assert.deepEqual([await says(page, '#waiting-title'), await says(page, '#live-title'), await says(page, '#live-list')], ['Waiting for approval (2)', 'Live now (0)', 'No submitted photos are live.']);
  const facts = await says(page, '#waiting-list .review-card');
  assert.equal(/free|paid|pass/i.test(facts), false, facts);
  for (const fact of ["Men's names", 'Zebulon', 'Also accepted: Zeb', "confirmed it's their own photo"]) assert.ok(facts.includes(fact), fact);
  assert.equal(facts.includes('Wants an AI estimate') || facts.includes('No AI estimate'), false);
  assert.deepEqual(await page.run(() => [location.search, location.hash, Object.keys(localStorage)]), ['', '', []], 'the key is neither in the address nor kept for good');
  await legible(page, 'two waiting');

  await press(page, '#waiting-list .review-card button.primary');
  await page.until(() => document.getElementById('news').checkVisibility());
  assert.equal(await says(page, '#news'), "Zebulon's photo is live.");
  assert.deepEqual([status(first), status(second), await page.focused()], ['active', 'review', 'waiting-title']);

  await press(page, '#waiting-list .eval-actions button.secondary');
  assert.equal(await page.focused(), `reason-${second}`);
  assert.ok((await says(page, '#waiting-list .review-reasons')).startsWith('Why? The sender sees this.'));
  await press(page, '#waiting-list .danger-btn');
  assert.equal(await says(page, '#waiting-list .form-error'), 'Choose a reason first.');
  assert.equal(status(second), 'review');
  await legible(page, 'choosing a reason');
  await page.run(() => { document.querySelector('#waiting-list select').value = 'unclear'; });
  await page.cut('*/api/review');
  await press(page, '#waiting-list .danger-btn');
  await page.until(() => document.querySelector('#waiting-list .form-error')?.textContent.startsWith("That didn't go through"));
  assert.equal(status(second), 'review', 'a decision that did not arrive says so and changes nothing');
  await page.cut();
  page.errors.length = 0;
  await press(page, '#waiting-list .danger-btn');
  await page.until(() => document.getElementById('news').textContent.startsWith('Quillon'));
  assert.deepEqual([status(second), await says(page, '#waiting-list')], [null, 'No photos are waiting.']);

  await press(page, '#live-list .eval-actions button.secondary');
  assert.equal(await page.run(() => document.querySelector('#live-list button.primary')), null, 'what is live needs no approval');
  await page.run(() => { document.querySelector('#live-list select').value = 'not-you'; });
  await press(page, '#live-list .danger-btn');
  await page.until(() => document.getElementById('live-title').textContent === 'Live now (0)');
  assert.equal(status(first), null);

  const later = waiting({ name: 'Osmira' });
  await press(page, '#refresh');
  await page.until(() => document.querySelectorAll('#waiting-list .review-card').length === 1);
  server.votes.removeProfile({ id: later, ownerToken: OWNER });
  await press(page, '#waiting-list button.primary');
  await page.until(() => document.getElementById('news').textContent === "Osmira's photo was already gone.");
  page.errors.length = 0;

  await press(page, '#lock');
  assert.deepEqual(await page.run(() => [document.getElementById('queue').checkVisibility(), sessionStorage.length]), [false, 0]);
}));

test('the review page says so when there is no key on the server yet', inBrowser, () => onPages({ REVIEW_KEY: '' }, async ({ open }) => {
  const page = await open('/review.html');
  await page.until(() => document.getElementById('key-section').checkVisibility());
  await page.run(() => { document.getElementById('review-key').value = 'anything'; });
  await press(page, '#key-form button');
  await page.until(() => document.getElementById('key-error').checkVisibility());
  assert.match(await says(page, '#key-error'), /not set up yet/);
  page.errors.length = 0;

  const closed = await open('/evaluate.html');
  await closed.until(() => document.getElementById('builder-lede').textContent.startsWith("We're not"));
  assert.equal(await closed.run(() => document.getElementById('choose-photo').checkVisibility()), false, 'there is no button to choose a photo');
  assert.equal(await says(closed, '#builder-lede'), "We're not taking new photos right now. Please check back soon.");
  assert.equal(await says(closed, '#photo-guidelines'), null);
}));

test("the owner's pages follow a photo from sending it to approval, or say why it is gone", inBrowser, () => onPages({}, async ({ server, open, waiting, shape }) => {
  const prior = waiting({ name: 'Earlier' });
  server.votes.rejectPhoto(prior, 'group');

  const page = await open(`/evaluate.html#key=${OWNER}`);
  const labels = () => page.run(() => [...document.querySelectorAll('#eval-list .eval-card')].map(card => [card.querySelector('.status-chip').textContent, card.querySelectorAll('button').length]));
  const again = async ready => { await press(page, '#refresh-evals'); await page.until(ready); };
  await page.until(() => document.querySelector('#notices .notice') !== null);
  assert.match(await says(page, '#notices .notice p'), /^Your photo wasn't approved because it shows more than one person\. We deleted it on .+\d{4}\.$/);
  await press(page, '#another-photo');
  await page.until(() => document.getElementById('choose-photo').checkVisibility());
  assert.equal(await page.run(() => document.getElementById('consent-box').checked), false, 'nothing is ticked for them');
  assert.equal(await page.run(() => document.getElementById('consent-text').textContent.length > 40), true);
  assert.equal(await page.run(() => document.getElementById('submit-label').textContent), 'Send for approval');
  assert.equal(await page.run(() => Boolean(document.getElementById('plan-fieldset') || document.getElementById('monthly-plan'))), false);
  await legible(page, 'after one that was not approved');

  await page.run(async picture => {
    const files = new DataTransfer(), input = document.getElementById('photo-input');
    const bytes = Uint8Array.from(atob(picture.split(',')[1]), letter => letter.charCodeAt(0));   // the page may not fetch a data address
    files.items.add(new File([bytes], 'shape.jpg', { type: 'image/jpeg' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
    document.getElementById('real-name').value = 'Zebulon';
  }, shape);
  await page.until(() => document.getElementById('eval-form').checkVisibility());
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('input[name="gender"]')].map(one => [one.value, one.checked, one.required])), [['f', false, true], ['m', false, true]], 'nothing is chosen for them');
  await press(page, '#submit-btn');
  assert.equal(await says(page, '#form-error'), 'Choose woman or man, so that the names fit you.');
  await press(page, 'input[name="gender"][value="m"]');
  await press(page, '#submit-btn');
  assert.equal(await says(page, '#form-error'), 'Please tick the box to agree before continuing.');
  await press(page, '#consent-box');
  await press(page, '#submit-btn');
  await page.until(() => document.getElementById('payment-banner').checkVisibility() && document.querySelector('#eval-list img')?.naturalWidth === 800);
  assert.equal(await says(page, '#payment-banner'), 'Photo sent for approval.');
  assert.equal(await page.run(() => document.body.innerText.toLowerCase().includes('friend link')), false);
  assert.deepEqual(await labels(), [['Waiting for approval', 1]]);
  assert.equal(await says(page, '#eval-list .eval-headline'), 'We check every photo before it goes live.', 'the label above it already says that it waits');
  const { waiting: [mine] } = { waiting: server.votes.photosToCheck('review') };
  assert.deepEqual([mine.name, mine.gender, mine.ai], ['Zebulon', 'm', true]);
  await legible(page, 'one waiting');

  const results = await open(`/results/${mine.id}#key=${OWNER}`);
  await results.until(() => document.querySelector('#results-panel img')?.naturalWidth === 800);
  assert.deepEqual(await results.run(() => [...document.querySelectorAll('#results-panel .status-chip')].map(chip => chip.textContent)), ['Waiting for approval']);
  assert.equal(await says(results, '#results-panel .dock .go'), 'Copy private link');
  assert.equal(await says(results, '#results-panel .res-headline'), 'We check every photo before it goes live.', 'the label above it already says that it waits');
  assert.equal(await results.run(() => document.querySelectorAll('#results-panel .res-note').length), 0, 'no duplicate nothingYet paragraph when voters === 0');
  await legible(results, 'results of one waiting');

  server.votes.approvePhoto(mine.id);
  await again(() => document.querySelector('#eval-list .status-chip').textContent === 'In the game');
  assert.deepEqual(await labels(), [['In the game', 1]]);

  server.votes.rejectPhoto(mine.id, 'not-you');
  await again(() => document.querySelectorAll('#notices .notice').length === 2);
  assert.match(await says(page, '#notices .notice p'), /^Your photo was taken down because it may not be a photo of you\. We deleted it on .+\d{4}\.$/);
  await results.go(`${server.url}/results/${mine.id}?again#key=${OWNER}`);
  await results.until(() => document.getElementById('results-not-found').checkVisibility());
  assert.match(await says(results, '#not-found-copy'), /may not be a photo of you/);
  await legible(page, 'one taken down');
  await press(page, '#notices .notice .btn');
  await page.until(() => document.querySelectorAll('#notices .notice').length === 1);
  assert.match(await says(page, '#notices .notice p'), /because it shows more than one person/, 'only the message that was read goes away');

  // From when sending a photo cost money: one whose owner left the payment page still goes off with one press, and coming back from that page does no harm.
  const never = waiting({ ownerToken: SOMEBODY_ELSE, plan: 'single', status: 'pending' });
  const theirs = await open(`/evaluate.html?paid=1&session_id=cs_test#key=${SOMEBODY_ELSE}`);
  await theirs.until(() => document.querySelector('#eval-list img')?.naturalWidth === 800);
  assert.deepEqual(await theirs.run(() => [document.querySelector('.status-chip').textContent, document.querySelector('.eval-headline').textContent, document.getElementById('payment-banner').hidden]),
    ['Not sent yet', "This photo hasn't been sent for approval yet.", true]);
  assert.deepEqual(await theirs.run(() => [...document.querySelectorAll('.eval-card .btn')].map(one => one.textContent)), ['Send for approval', 'Open results page', 'Remove photo']);
  await legible(theirs, 'one that was never paid for');
  await theirs.cut('*/api/profile/send');
  await press(theirs, '.eval-actions .btn');
  await theirs.until(() => document.querySelector('.eval-card .form-error').checkVisibility());
  assert.equal(await says(theirs, '.eval-card .form-error'), "This photo wasn't sent. Check your connection and try again.");
  assert.equal(server.votes.profileStatus(never), 'pending');
  await theirs.cut();
  theirs.errors.length = 0;
  await press(theirs, '.eval-actions .btn');
  await theirs.until(() => document.getElementById('payment-banner').checkVisibility());
  assert.equal(await says(theirs, '#payment-banner'), 'Photo sent for approval.');
  assert.equal(server.votes.profileStatus(never), 'review');
  assert.deepEqual(await theirs.run(() => [...document.querySelectorAll('.eval-card .status-chip, .eval-card .btn')].map(one => one.textContent)), ['Waiting for approval', 'Open results page', 'Remove photo']);

  // With two photos there is no form to fill in for nothing, only the way to make room.
  waiting({ ownerToken: SOMEBODY_ELSE, name: 'Quillon' });
  await press(theirs, '#refresh-evals');
  await theirs.until(() => document.querySelectorAll('#eval-list .eval-card').length === 2);
  for (const button of ['#another-photo', '#show-new']) {
    await press(theirs, '#show-photos');
    assert.equal(await theirs.run(() => document.getElementById('payment-banner').hidden), true);
    await press(theirs, button);
    assert.equal(await says(theirs, '#payment-banner'), 'You already have 2 photos in the game or waiting for approval. Remove one to send another.');
    assert.deepEqual(await theirs.run(() => ['my-evaluations', 'builder-section'].map(id => document.getElementById(id).checkVisibility())), [true, false], button);
  }
  await legible(theirs, 'two photos already');
  for (const _ of ['asks once more', 'removes it']) await press(theirs, '.eval-card .danger-btn');
  await theirs.until(() => document.querySelectorAll('#eval-list .eval-card').length === 1);
  await press(theirs, '#show-new');
  assert.equal(await theirs.run(() => document.getElementById('choose-photo').checkVisibility()), true, 'there is room again');
}));

test('reported and quarantined photos show a Reported chip and reason summary on /review.html and can be approved or rejected', inBrowser, () => onPages({}, async ({ server, open, waiting, reported }) => {
  const reportedReview = waiting({ name: 'Zebulon', plan: 'single', status: 'quarantined' });
  const reportedActive = waiting({ name: 'Quillon', ownerToken: SOMEBODY_ELSE });
  server.votes.approvePhoto(reportedActive);
  reported(reportedReview, 'unclear');
  reported(reportedActive, 'group');

  const page = await open('/review.html');
  await page.until(() => document.getElementById('key-section').checkVisibility());
  await page.run(value => { document.getElementById('review-key').value = value; }, REVIEW_KEY);
  await press(page, '#key-form button');
  await page.until(() => document.querySelectorAll('#waiting-list .review-card').length === 1 && document.querySelectorAll('#live-list .review-card').length === 1);

  const reviewCards = await page.run(() => ({
    waitingChips: [...document.querySelectorAll('#waiting-list .review-card .status-chip')].map(el => el.textContent.trim()),
    waitingReportText: document.querySelector('#waiting-list .review-card .review-report-box')?.innerText ?? '',
    liveChips: [...document.querySelectorAll('#live-list .review-card .status-chip')].map(el => el.textContent.trim()),
    liveReportText: document.querySelector('#live-list .review-card .review-report-box')?.innerText ?? ''
  }));
  assert.deepEqual(reviewCards.waitingChips, ['Reported', 'Hidden until checked', 'Paid for this photo', "Men's names"], 'with what its owner answered to woman or man');
  assert.ok(reviewCards.waitingReportText.includes("your face isn't clear enough to guess from (1)"), reviewCards.waitingReportText);
  assert.deepEqual(reviewCards.liveChips, ['Reported', "Men's names"]);
  assert.ok(reviewCards.liveReportText.includes('it shows more than one person (1)'), reviewCards.liveReportText);
  await legible(page, 'reported cards');

  // Moderator approves the quarantined portrait -> moves to Live now and clears reports
  await press(page, '#waiting-list .review-card button.primary');
  await page.until(() => document.querySelectorAll('#live-list .review-card').length === 2);
  assert.equal(server.votes.profileStatus(reportedReview), 'active');

  // Moderator rejects the reported live portrait (Quillon) -> removed cleanly
  const targetSelector = `#live-list .review-card:has(select#reason-${reportedActive})`;
  await press(page, `${targetSelector} .eval-actions button.secondary`);
  await page.run(sel => { document.querySelector(`${sel} select`).value = 'group'; }, targetSelector);
  await press(page, `${targetSelector} .danger-btn`);
  await page.until(() => document.querySelectorAll('#live-list .review-card').length === 1);
  assert.equal(server.votes.profileStatus(reportedActive), null);
}));
