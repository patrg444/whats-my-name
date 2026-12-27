// End-to-end tests for Daily Challenge UTC determinism, era separation, player-paced reveal, zoom modal, #end stats/streaks/sharing, and Worker Game DO parity.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { buildShareText } from '../public/daily-ui.js';
import { selectDailyDeck, utcToday } from '../src/daily.js';
import { madeUp } from '../src/people.js';
import { startServer } from '../src/server.js';
import workerDefault, { Game } from '../src/worker.js';
import { openChrome } from './chrome.js';

const COMPUTER = { width: 1280, height: 800 };
const today = utcToday();
const dailyDeck = selectDailyDeck({ people: madeUp.people, date: today, mode: 'daily', size: 8 });

let chrome;
before(async () => { chrome = await openChrome(); });
after(() => chrome.close());

const started = page => page.until(() => document.querySelector('#photo img')?.complete || document.getElementById('trouble')?.checkVisibility());
const revealed = (page, mode = 'reveal') => page.until(expected => document.getElementById('tag').dataset.mode === expected, mode);
const currentFace = page => page.run(() => document.querySelector('#photo img')?.getAttribute('src'));

async function write(page, name) {
  await page.run(() => { document.getElementById('guess').focus(); document.getElementById('guess').select(); document.execCommand('delete'); });
  if (name) await page.type(name);
}

function makeDoCtx() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: {
      exec(query, ...params) {
        const trimmed = query.trim();
        if (/^(CREATE|ALTER|INSERT|UPDATE|DELETE)\b/i.test(trimmed)) {
          db.prepare(trimmed).run(...params);
          return { toArray: () => [] };
        }
        const rows = db.prepare(trimmed).all(...params);
        return { toArray: () => rows };
      }
    },
    transactionSync(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  };
  return { ctx: { storage }, close: () => db.close() };
}

test('the daily round leaves the oldest photos for the rounds after it', async () => {
  const oldest = madeUp.people.filter(({ daily }) => !daily).map(({ id }) => id);
  assert.deepEqual(oldest, ['c37', 'c38', 'c39', 'c40', 'c41', 'c43', 'c44', 'c46']);
  assert.deepEqual(selectDailyDeck({ people: madeUp.people, date: '2026-12-26' }).map(({ id }) => id), ['c30', 'c19', 'c32', 'c23', 'c31', 'c24', 'c28', 'c11'], 'a day that was already played keeps its faces');
  for (let day = 1; day <= 366; day++) {
    const date = new Date(Date.UTC(2027, 0, day)).toISOString().slice(0, 10), faces = selectDailyDeck({ people: madeUp.people, date });
    assert.equal(new Set(faces).size, 8, date);
    assert.ok(faces.every(({ id }) => !oldest.includes(id)), date);
  }
  const server = await startServer();
  try {
    const { people } = await (await fetch(`${server.url}/api/people`)).json();
    assert.ok(oldest.every(id => people.some(person => person.id === id)), 'the other rounds have them');
    assert.ok(people.every(person => !('daily' in person)));
  } finally {
    await server.close();
  }
});

test('daily UTC determinism across independent contexts, zero mode tabs/checklists, and Play again replay rounds', { timeout: 90_000 }, async () => {
  const server = await startServer();
  const pageA = await chrome.open(server.url, COMPUTER);
  const pageB = await chrome.open(server.url, COMPUTER);
  try {
    await started(pageA);
    await started(pageB);

    // Confirm unrequested mode switcher, empty state, and checklist do not exist in DOM
    assert.deepEqual(
      await pageA.run(() => [
        document.getElementById('mode-bar'),
        document.getElementById('community-empty'),
        document.getElementById('mode-checklist')
      ]),
      [null, null, null]
    );

    const facesA = [];
    const facesB = [];
    for (let i = 0; i < 8; i++) {
      facesA.push(await currentFace(pageA));
      facesB.push(await currentFace(pageB));
      if (i < 7) {
        await pageA.click('#skip');
        await pageB.click('#skip');
        await pageA.until((step) => document.getElementById('step').textContent === step, `${i + 2} / 8`);
        await pageB.until((step) => document.getElementById('step').textContent === step, `${i + 2} / 8`);
      }
    }

    assert.deepEqual(facesA, dailyDeck.map(p => p.face));
    assert.deepEqual(facesA, facesB, 'two independent browser contexts see identical daily order');

    // Finish 8th turn and verify Play again deals a fresh replay round with no mode pills
    await pageA.click('#skip');
    await pageA.until(() => document.getElementById('end').checkVisibility());
    assert.equal(await pageA.run(() => document.getElementById('again-words').textContent), 'Play again');
    await pageA.click('#again');
    await pageA.until(() => document.getElementById('play').checkVisibility() && document.getElementById('skip').disabled === false && document.querySelector('#photo img')?.complete);
    assert.equal(await pageA.run(() => document.getElementById('step').textContent), '1 / 8');

    for (let i = 0; i < 8; i++) {
      await pageA.click('#skip');
      if (i < 7) await pageA.until(step => document.getElementById('step').textContent === step, `${i + 2} / 8`);
    }
    await pageA.until(() => document.getElementById('end').checkVisibility());
    assert.equal(await pageA.run(() => document.getElementById('over').textContent), 'Round complete');
    assert.equal(await pageA.run(() => document.getElementById('again-words').textContent), 'Play again');

    assert.deepEqual(pageA.errors, []);
    assert.deepEqual(pageB.errors, []);
  } finally {
    await pageA.close();
    await pageB.close();
    await server.close();
  }
});

test('player-paced reveal stays > 2.0s, shows Name match + vote-collection status or Top 5 crowd guesses, and supports Space/zoom modal', { timeout: 90_000 }, async () => {
  const server = await startServer({ env: { MIN_VOTES: '3' } });
  const page = await chrome.open(server.url, COMPUTER);
  try {
    await started(page);

    // Real guesses on portrait #2, which are added to its scores
    const p1 = dailyDeck[0];
    const p2 = dailyDeck[1];
    const fitting = p2.gender === 'm' ? 'Edgar' : 'Norma';
    for (const [idx, typed] of [fitting, fitting, 'Chris', p2.gender === 'm' ? 'Norma' : 'Edgar'].entries()) {
      server.votes.take({ ...server.settings, person: p2, player: String(idx + 1).padStart(32, 'b'), by: 'player', typed });
    }

    // Guess portrait #1 exactly -> its scores + Name match + player-paced > 2.0s
    await write(page, p1.name);
    await page.enter();
    await revealed(page, 'reveal');

    await page.wait(2200);
    assert.equal(await page.run(() => document.getElementById('tag').dataset.mode), 'reveal', 'reveal does not auto-advance after 2.2s');
    assert.equal(await currentFace(page), p1.face);
    assert.equal(await page.run(() => document.getElementById('step').textContent), '1 / 8');
    assert.equal(await page.run(() => document.getElementById('reveal-sub').textContent), `Real name: ${p1.name}`);
    assert.equal(await page.run(() => document.getElementById('reveal-match').hidden), false);
    assert.equal(await page.run(() => document.getElementById('reveal-match').textContent), 'Name match');
    assert.equal(await page.run(() => document.getElementById('reveal-top-title').textContent), 'Top 5 names for this photo');
    assert.equal(await page.run(() => document.getElementById('reveal-top-list').hidden), false);
    assert.equal(await page.run(() => document.querySelectorAll('#reveal-top-list .top-item').length), 5);
    assert.equal(await page.run(() => /AI est\.|AI model top 5 probabilities/i.test(document.body.innerText)), false);

    // Zoom modal: clicking #photo does NOT open modal; #zoom-btn opens, Close/backdrop/Escape close & restore focus
    await page.click('#photo');
    assert.equal(await page.run(() => document.getElementById('zoom-modal').hidden), true);

    await page.click('#zoom-btn');
    await page.until(() => !document.getElementById('zoom-modal').hidden);
    assert.equal(await page.focused(), 'zoom-close');
    assert.ok((await page.run(() => document.getElementById('zoom-img').getAttribute('src'))) === p1.face);

    // Space while zoom modal is open must NOT advance the game (blur #zoom-close first so Space doesn't click Close)
    await page.run(() => document.activeElement.blur());
    await page.ask('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
    await page.ask('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    assert.equal(await page.run(() => document.getElementById('tag').dataset.mode), 'reveal');
    assert.equal(await page.run(() => document.getElementById('zoom-modal').hidden), false);

    await page.click('#zoom-close');
    await page.until(() => document.getElementById('zoom-modal').hidden);
    assert.equal(await page.focused(), 'zoom-btn');

    // Pressing Space while #zoom-btn is focused must NOT hijack Space to advance reveal
    await page.ask('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
    await page.ask('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await page.until(() => !document.getElementById('zoom-modal').hidden);

    // Close via backdrop click outside .zoom-card
    await page.ask('Input.dispatchMouseEvent', { type: 'mousePressed', x: 8, y: 8, button: 'left', buttons: 1, clickCount: 1 });
    await page.ask('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 8, button: 'left', buttons: 0, clickCount: 1 });
    await page.until(() => document.getElementById('zoom-modal').hidden);
    assert.equal(await page.focused(), 'zoom-btn');

    // Reopen and close via Escape
    await page.click('#zoom-btn');
    await page.until(() => !document.getElementById('zoom-modal').hidden);
    await page.ask('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.ask('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.until(() => document.getElementById('zoom-modal').hidden);
    assert.equal(await page.focused(), 'zoom-btn');

    // Blur focus off #zoom-btn onto body and press Space to advance reveal to portrait #2
    await page.click('#photo');
    assert.equal(await page.focused(), 'BODY');
    await page.ask('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
    await page.ask('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await page.until(face => document.querySelector('#photo img')?.getAttribute('src') === face && document.getElementById('tag').dataset.mode === 'guess', p2.face);

    // Guess portrait #2 wrongly -> its scores with the real guesses in brackets & hidden Name match
    await write(page, 'Osmira');
    await page.enter();
    await revealed(page, 'reveal');
    assert.equal(await page.run(() => document.getElementById('reveal-match').hidden), true);
    assert.equal(
      await page.run(() => document.getElementById('reveal-top-title').textContent),
      'Top 5 names for this photo'
    );
    const names = await page.run(() => [...document.querySelectorAll('#reveal-top-list .top-item')].map(el => el.textContent.trim()));
    assert.equal(names.length, 5);
    assert.ok(names.some(text => new RegExp(`^\\d\\. ${fitting} \\d+% \\(2\\)$`).test(text)), names.join(', '));

    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('Enter during reveal activates focused #zoom-btn without advancing, Escape restores focus, and Enter from body advances', { timeout: 90_000 }, async () => {
  const server = await startServer();
  const page = await chrome.open(server.url, COMPUTER);
  try {
    await started(page);
    await write(page, 'Osmira');
    await page.enter();
    await revealed(page, 'reveal');
    await page.wait(200); // > BOUNCE_GUARD_MS (140ms)

    await page.run(() => document.getElementById('zoom-btn').focus());
    assert.equal(await page.focused(), 'zoom-btn');
    await page.enter();
    await page.until(() => !document.getElementById('zoom-modal').hidden);
    assert.equal(await page.run(() => document.getElementById('tag').dataset.mode), 'reveal');
    assert.equal(await page.run(() => document.getElementById('step').textContent), '1 / 8');

    await page.ask('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.ask('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.until(() => document.getElementById('zoom-modal').hidden);
    assert.equal(await page.focused(), 'zoom-btn');

    await page.click('#photo');
    assert.equal(await page.focused(), 'BODY');
    await page.enter();
    await page.until(() => document.getElementById('step').textContent === '2 / 8' && document.getElementById('tag').dataset.mode === 'guess');
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('#end daily suite renders share/X, one line with the streak and the countdown, the upload button, and the returning view, and nothing else', { timeout: 90_000 }, async () => {
  const server = await startServer();
  const page = await chrome.open(server.url, COMPUTER);
  try {
    // Seed a first completed player with 0 matches so live player with 2 matches gets 100% percentile
    const otherPlayer = 'f'.repeat(32);
    server.votes.take({ ...server.settings, person: dailyDeck[0], player: otherPlayer, by: 'player', typed: 'Osmira' });
    server.votes.completeDailyRun({ date: today, mode: 'daily', player: otherPlayer, dailyIds: dailyDeck.map(p => p.id) });

    await started(page);
    for (let i = 0; i < dailyDeck.length; i++) {
      const person = dailyDeck[i];
      if (i === 3) {
        assert.deepEqual(await page.run(() => Object.keys(localStorage)), ['player'], 'mid-round localStorage only has player');
      }
      await write(page, i < 2 ? person.name : 'Osmira');
      await page.enter();
      await revealed(page, 'reveal');
      await page.click('#next');
      if (i < dailyDeck.length - 1) {
        await page.until(step => document.getElementById('step').textContent === step, `${i + 2} / 8`);
      }
    }

    await page.until(() => document.getElementById('end').checkVisibility());
    assert.equal(await page.run(() => document.getElementById('over').textContent), 'Daily round complete');
    assert.equal(await page.run(() => document.getElementById('again-words').textContent), 'Play again');

    // Share result + Share on X
    await page.click('#share-result');
    await page.until(() => !document.getElementById('share-toast').hidden);
    assert.equal(await page.run(() => document.getElementById('share-toast').textContent), 'Copied!');
    const xHref = await page.run(() => document.getElementById('share-x').getAttribute('href'));
    assert.ok(xHref.startsWith('https://x.com/intent/tweet?text='));
    const decodedShare = decodeURIComponent(xHref.split('text=')[1]);
    assert.ok(decodedShare.includes(`What's My Name? (${today})`));
    assert.match(decodedShare, /\n(<1|\d+)% average score( · best \d+%)? · 2 exact hits\n/);
    const average = await page.run(() => document.getElementById('count').textContent);
    assert.equal(average, `${decodedShare.match(/\n((?:<1|\d+)%) average score/)[1]} your average score`, 'the shared text and the page name the same number');
    assert.equal(/0\/8 name matches/i.test(decodedShare), false);

    // One line: the streak and the UTC countdown
    assert.match(
      await page.run(() => document.getElementById('streak-summary').textContent),
      /^1 day streak · New daily round in \d+h \d+m$/
    );

    // The day dots, the lines about who finished today, the score chart and the mode checklist are gone
    for (const gone of ['streak-dots', 'daily-stats', 'stats-headline', 'stats-sub', 'histogram-details', 'histogram-bars', 'promo-heading', 'mode-checklist']) {
      assert.equal(await page.run(id => document.getElementById(id), gone), null, `#${gone} is back on Round complete`);
    }

    // The way to send a photo is one button, with nothing to read around it
    assert.equal(await page.run(() => document.getElementById('end-promo-card').innerText.trim()), 'Upload your photo');
    assert.equal(await page.run(() => document.querySelector('#end-promo-card a[href="/evaluate.html"]').checkVisibility()), true);

    // Returning completed player lands straight on #end
    await page.go(server.url);
    await page.until(() => document.getElementById('end').checkVisibility());
    assert.equal(await page.run(() => document.getElementById('play').hidden), true);
    assert.equal(await page.run(() => document.getElementById('count').textContent), average, 'coming back shows the same number');
    assert.equal(await page.run(() => document.getElementById('again-words').textContent), 'Play again');
    assert.match(await page.run(() => document.getElementById('streak-summary').textContent), /^1 day streak · New daily round in /);

    // Clicking Play again starts a replay round
    await page.click('#again');
    await page.until(() => document.getElementById('play').checkVisibility() && document.querySelector('#photo img')?.complete);
    assert.equal(await page.run(() => document.getElementById('step').textContent), '1 / 8');

    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
});

test('src/worker.js Game DO SQLite parity matches Node server for topGuesses, completeDailyRun, dailyStats, and asset routing', async () => {
  const server = await startServer({ env: { MIN_VOTES: '2' } });
  const { ctx, close } = makeDoCtx();
  try {
    const gameDo = new Game(ctx, { MIN_VOTES: '2' });
    const askNode = (path, init) => fetch(`${server.url}${path}`, init);
    const askDo = (path, init) => gameDo.fetch(new Request(`https://namemyface.com${path}`, init));

    const p1 = dailyDeck[0];
    const p2 = dailyDeck[1];
    const voters = ['1', '2', '3'].map(c => c.repeat(32));
    const playerA = 'a'.repeat(32);

    // Seed identical guesses on both Node and Game DO
    const answers = [];
    for (const [fn] of [[askNode], [askDo]]) {
      for (const [i, v] of voters.entries()) {
        const res = await fn('/api/guess', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ person: p1.id, player: v, guess: i < 2 ? 'Mark' : 'Chris' })
        });
        assert.equal(res.status, 200);
      }
      const g1 = await (await fn('/api/guess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: p1.id, player: playerA, guess: 'Mark' })
      })).json();
      const g2 = await (await fn('/api/guess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person: p2.id, player: playerA, guess: p2.name })
      })).json();
      assert.deepEqual([g1.source, g1.voters, g1.same], ['estimate', 3, 2]);
      assert.deepEqual([g1.topGuesses.length, g1.topGuesses.find(({ name }) => name === 'Mark')?.count], [5, 2], 'the real guesses are in the scores');
      assert.equal(g2.right, true);
      answers.push([g1, g2]);
    }
    assert.deepEqual(answers[1], answers[0], 'both servers answer the same');

    const nodeComplete = await (await askNode('/api/daily/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: today, mode: 'daily', player: playerA })
    })).json();
    const doComplete = await (await askDo('/api/daily/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: today, mode: 'daily', player: playerA })
    })).json();
    assert.deepEqual(doComplete, nodeComplete);

    const nodeStats = await (await askNode(`/api/daily/stats?date=${today}&mode=daily&player=${playerA}`)).json();
    const doStats = await (await askDo(`/api/daily/stats?date=${today}&mode=daily&player=${playerA}`)).json();
    assert.deepEqual(doStats, nodeStats);

    // Worker top-level fetch parity for /post-a-photo, /results/:id, and removed /guess/:id
    const env = {
      GAME: { idFromName: name => name, get: () => gameDo },
      ASSETS: {
        fetch: req => {
          const p = new URL(req.url).pathname;
          if (/^\/guess(?:\.html|\/|$)/.test(p)) return new Response('Not found', { status: 404 });
          return new Response(`asset:${p}`, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
      }
    };
    const redir = await workerDefault.fetch(new Request('https://namemyface.com/post-a-photo'), env);
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get('location'), '/evaluate.html');

    const res = await workerDefault.fetch(new Request('https://namemyface.com/results/u_0123456789abcdef'), env);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'asset:/results.html');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-security-policy'));

    const guessRes = await workerDefault.fetch(new Request('https://namemyface.com/guess/u_0123456789abcdef'), env);
    assert.equal(guessRes.status, 404);
    assert.equal(guessRes.headers.get('x-robots-tag'), 'noindex');
  } finally {
    close();
    await server.close();
  }
});

test('buildShareText optimizes for crowd consensus, #1 calls, best %, zero spoilers, and never prints 0/N name matches', () => {
  // 1. Vote-scored turns with 0 exact hits -> never prints 0/N name matches; uses #1 crowd calls & best %
  const voteScoredText = buildShareText({
    date: '2026-12-27',
    history: [
      { skipped: false, result: { source: 'votes', score: 67, same: 2, voters: 3, right: false, guess: 'SecretGuessA', name: 'SecretRealA', topGuesses: [{ name: 'SecretGuessA', count: 2 }] } },
      { skipped: false, result: { source: 'votes', score: 25, same: 1, voters: 4, right: false, guess: 'SecretGuessB', name: 'SecretRealB', topGuesses: [{ name: 'LeaderName', count: 3 }] } },
      { skipped: false, result: { source: 'votes', score: 0, same: 0, voters: 2, right: false, guess: 'SecretGuessC', name: 'SecretRealC', topGuesses: [{ name: 'LeaderName', count: 2 }] } },
      { skipped: true },
      { skipped: false, result: { source: 'unavailable', right: false, guess: 'SecretGuessD', name: 'SecretRealD' } }
    ],
    stats: { roundSize: 5, aheadPercent: 75, metricPoolCount: 4, run: { guessedCount: 4, rightCount: 0, avgVoteShare: 31 } }
  });
  assert.deepEqual(voteScoredText.split('\n'), [
    "What's My Name? (2026-12-27)",
    '🟩🟨⬛⬜⬛',
    '31% avg crowd match · 1/3 #1 crowd call · best 67%',
    'Ahead of 75% of 4 players today',
    'https://namemyface.com'
  ]);
  for (const secret of ['SecretGuessA', 'SecretRealA', 'SecretGuessB', 'SecretRealB', 'SecretGuessC', 'SecretRealC', 'SecretGuessD', 'SecretRealD', 'LeaderName']) {
    assert.equal(voteScoredText.includes(secret), false, `share text leaked ${secret}`);
  }
  assert.equal(/name match/i.test(voteScoredText), false);

  // 2. Vote-scored turns with plural #1 crowd calls and 1 exact hit + custom origin
  const pluralLeaderText = buildShareText({
    date: '2026-12-27',
    origin: 'https://custom.example',
    history: [
      { skipped: false, result: { source: 'votes', score: 100, same: 2, voters: 2, right: true, topGuesses: [{ name: 'Alex', count: 2 }] } },
      { skipped: false, result: { source: 'votes', score: 50, same: 2, voters: 4, right: false, topGuesses: [{ name: 'Sam', count: 2 }] } }
    ],
    stats: { roundSize: 2, aheadPercent: 100, metricPoolCount: 1, run: { guessedCount: 2, rightCount: 1 } }
  });
  assert.deepEqual(pluralLeaderText.split('\n'), [
    "What's My Name? (2026-12-27)",
    '🟩🟩',
    '75% avg crowd match · 2/2 #1 crowd calls · best 100% · 1 exact hit',
    'https://custom.example'
  ]);

  // 3. Returning player view (no per-turn history, stats.run.avgVoteShare present, 0 exact matches)
  const returningScoredText = buildShareText({
    date: '2026-12-27',
    history: [],
    stats: { roundSize: 8, aheadPercent: 60, metricPoolCount: 5, run: { guessedCount: 7, rightCount: 0, avgVoteShare: 48 } }
  });
  assert.deepEqual(returningScoredText.split('\n'), [
    "What's My Name? (2026-12-27)",
    '48% average score · 7/8 guessed',
    'Ahead of 60% of 5 players today',
    'https://namemyface.com'
  ]);

  // 4. Cold-start / zero prior votes with 0 exact matches -> never prints 0/N name matches
  const coldStartText = buildShareText({
    date: '2026-12-27',
    history: [
      { skipped: false, result: { source: 'unavailable', right: false } },
      { skipped: true }
    ],
    stats: { roundSize: 8, run: { guessedCount: 1, rightCount: 0, avgVoteShare: null } }
  });
  assert.deepEqual(coldStartText.split('\n'), [
    "What's My Name? (2026-12-27)",
    '⬛⬜',
    '1/8 portraits guessed',
    'https://namemyface.com'
  ]);
});
