// End-to-end browser tests covering the full game loop across desktop keyboard/mouse and touch devices.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { selectDailyDeck, utcToday } from '../src/daily.js';
import { estimateGuess } from '../src/estimate.js';
import { madeUp } from '../src/people.js';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';

const everybody = selectDailyDeck({ people: madeUp.people, date: utcToday(), mode: 'daily', size: 8 }), [first, second, third] = everybody;
const WRONG = 'Osmira';                                    // nobody in the game has this name
const COMPUTER = { width: 1280, height: 800 }, PHONE = { width: 402, height: 714, touch: true };

/** What the screen shows for a face of the deck that nobody has guessed yet: the scores that were saved for it. */
function scored(person, guess) {
  const { score, top } = estimateGuess({ person, guess }), shown = score < 1 ? '<1%' : `${score}%`;
  return {
    score,
    shown,
    pill: `Your score: ${shown}`,
    items: top.map(({ name, percent }, index) => `${index + 1}. ${name} ${percent}%`),
    said: top.map(({ name, percent }, index) => `${index + 1}. ${name} ${percent}%`).join(', ')
  };
}
const TOP_NAMES = 'Top 5 names for this photo';
const mean = scores => (share => (share < 1 ? '<1%' : `${share}%`))(Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length));

let chrome;
before(async () => { chrome = await openChrome(); });
after(() => chrome.close());

describe('the game', { concurrency: 6 }, () => {

function game(title, look, play, options) {
  test(title, { timeout: 90_000 }, async () => {
    const server = await startServer(options);
    let page;
    try {
      page = await chrome.open(server.url, look);
      await started(page);
      await play(page, server);
      assert.deepEqual(page.errors, []);
    } finally {
      await page?.close();
      await server.close();
    }
  });
}

const started = page => page.until(() => document.querySelector('#photo img')?.complete || document.getElementById('trouble')?.checkVisibility());
const upNow = (page, person) => page.until(face => document.querySelector('#photo img')?.getAttribute('src') === face && document.getElementById('tag').dataset.mode === 'guess', person.face);
const revealed = (page, mode = 'reveal') => page.until(expected => document.getElementById('tag').dataset.mode === expected, mode);
const sent = page => page.sent.filter(({ path }) => path === '/api/guess').map(({ body }) => JSON.parse(body).guess);

async function assertNoSlop(page) {
  const text = await page.run(() => document.body.innerText);
  assert.equal(/Missed|Spot on|\+100 pts/i.test(text), false, `Unexpected grading slop on screen: ${text}`);
}

/** Snapshot of the live play screen. */
const now = page => page.run(() => {
  const picture = place => document.querySelector(`${place} img`)?.getAttribute('src') ?? null;
  return {
    mode: document.getElementById('tag').dataset.mode,
    face: picture('#photo'),
    typed: document.getElementById('guess').value,
    step: document.getElementById('step').textContent,
    tally: document.getElementById('tally').textContent,
    tallyHidden: document.getElementById('tally').hidden,
    revealGuessText: document.querySelector('.reveal-guess')?.textContent.trim(),
    revealName: document.getElementById('reveal-name').textContent,
    revealSub: document.getElementById('reveal-sub').textContent,
    revealTopHidden: document.getElementById('reveal-top').hidden,
    revealTopTitle: document.getElementById('reveal-top-title').textContent.trim(),
    revealTopListHidden: document.getElementById('reveal-top-list').hidden,
    revealTopItems: [...document.querySelectorAll('#reveal-top-list .top-item')].map(el => ({
      text: el.textContent.trim(),
      ariaLabel: el.getAttribute('aria-label')
    })),
    verdictPill: document.getElementById('verdict-pill').textContent,
    verdictExtra: document.getElementById('verdict-extra').textContent,
    hasLastEl: Boolean(document.getElementById('last'))
  };
});

async function write(page, name) {
  await page.run(() => { document.getElementById('guess').focus(); document.getElementById('guess').select(); document.execCommand('delete'); });
  if (name) await page.type(name);
}

const WAYS = [
  ['Enter', COMPUTER, page => page.enter()],
  ['a click on Guess', COMPUTER, page => page.click('#next')],
  ['a tap on Guess', PHONE, page => page.tap('#next')],
  ["a phone's Return key", PHONE, page => page.enter()]
];

for (const [way, look, act] of WAYS) {
  game(`${way} reveals the real name, the score and the top names in place on the nametag, and advances cleanly when requested`, look, async (page, server) => {
    await write(page, WRONG);
    await act(page);
    await revealed(page, 'reveal');

    const firstReveal = await now(page), firstLikely = scored(first, WRONG);
    assert.equal(firstReveal.face, first.face, 'portrait stays on screen while revealing');
    assert.equal(firstReveal.verdictPill, firstLikely.pill, 'the first player already gets a score');
    assert.equal(firstReveal.verdictExtra, '');
    assert.equal(firstReveal.revealGuessText, `Your guess: ${WRONG}`);
    assert.equal(firstReveal.revealName, WRONG);
    assert.equal(firstReveal.revealSub, `Real name: ${first.name}`);
    assert.equal(firstReveal.revealTopHidden, false);
    assert.equal(firstReveal.revealTopTitle, TOP_NAMES);
    assert.equal(firstReveal.revealTopListHidden, false);
    assert.deepEqual(firstReveal.revealTopItems.map(({ text }) => text), firstLikely.items);
    assert.equal(/AI est\.|AI model top 5 probabilities/i.test(await page.run(() => document.body.innerText)), false);
    await assertNoSlop(page);

    // Player-paced reveal stays put until the player chooses Next / Enter
    await page.wait(180);
    assert.equal((await now(page)).mode, 'reveal');
    await act(page);
    await upNow(page, second);
    const onSecond = await now(page);
    assert.equal(onSecond.typed, '');
    assert.equal(onSecond.step, `2 / ${everybody.length}`);
    assert.equal(onSecond.tallyHidden, false, 'the average so far');
    assert.equal(await page.run(() => document.getElementById('tally').textContent), `${mean([firstLikely.score])} avg`);
    assert.equal(onSecond.hasLastEl, false, 'no #last recap strip under next portrait');
    await assertNoSlop(page);
    if (look === COMPUTER) assert.equal(await page.focused(), 'guess');

    // The second person's real name: a match, and a score like any other name
    await write(page, second.name);
    await act(page);
    await revealed(page, 'reveal');
    const secondReveal = await now(page), secondLikely = scored(second, second.name);
    assert.equal(await page.run(() => document.getElementById('reveal-match').checkVisibility()), true);
    assert.equal(secondReveal.verdictPill, secondLikely.pill);
    assert.equal(secondReveal.verdictExtra, '');
    assert.equal(secondReveal.revealGuessText, `Your guess: ${second.name}`);
    assert.equal(secondReveal.revealName, second.name);
    assert.equal(secondReveal.revealSub, `Real name: ${second.name}`);
    assert.equal(secondReveal.revealTopTitle, TOP_NAMES);
    assert.deepEqual(secondReveal.revealTopItems.map(({ text }) => text), secondLikely.items);
    assert.equal(await page.run(() => document.getElementById('tally').textContent), `${mean([firstLikely.score, secondLikely.score])} avg`);
    assert.equal(/AI est\.|AI model top 5 probabilities/i.test(await page.run(() => document.body.innerText)), false);
    await assertNoSlop(page);

    await page.wait(160);
    await act(page);
    await upNow(page, third);

    assert.deepEqual(sent(page), [WRONG, second.name]);
    assert.deepEqual(server.votes.all().map(({ person, typed, vote }) => [person, typed, vote]), [[first.id, WRONG, 1], [second.id, second.name, 1]]);
  });

  game(`${way} without a valid name sends nothing and shows a helpful inline hint`, look, async page => {
    for (const [typed, expectedHint] of [
      ['', 'Type a first name, or press Skip.'],
      ['   ', 'Type a first name, or press Skip.'],
      ['.-!', 'Use letters for a first name.'],
      ['42', 'Use letters for a first name.']
    ]) {
      await write(page, typed);
      await act(page);
      await page.until(() => !document.getElementById('note').hidden);
      assert.equal(await page.run(() => document.getElementById('note').textContent), expectedHint);
      assert.equal((await now(page)).face, first.face);
    }
    assert.deepEqual(sent(page), []);
  });
}

game('double-pressing Enter rapidly sends one guess and does not accidentally skip the reveal', COMPUTER, async page => {
  await write(page, WRONG);
  // The second press comes the moment the answer shows, however slow the computer is.
  await page.run(() => {
    const tag = document.getElementById('tag');
    window.again = new Promise(done => new MutationObserver((changes, watch) => {
      if (tag.dataset.mode !== 'reveal') return;
      watch.disconnect();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      done();
    }).observe(tag, { attributes: true }));
  });
  await page.enter();
  await page.run(() => window.again);
  assert.deepEqual([(await now(page)).face, (await now(page)).mode], [first.face, 'reveal'], 'bounce guard keeps reveal visible');
  assert.equal(sent(page).length, 1);

  await page.wait(160);
  await page.enter();
  await upNow(page, second);
  assert.equal(sent(page).length, 1);
});

game('a double click on Guess sends one guess and leaves the answer up', COMPUTER, async page => {
  await write(page, WRONG);
  await page.click('#next', { times: 2, apart: 200 });
  await revealed(page, 'reveal');
  assert.deepEqual([(await now(page)).face, (await now(page)).mode], [first.face, 'reveal']);
  assert.equal(sent(page).length, 1);
  await page.click('#next');
  await upNow(page, second);
});

game("on the page behind a friend's link a second press stays on the answer too", COMPUTER, async (page, server) => {
  await page.go(`${server.url}/guess/${first.id}`);
  await page.until(() => document.getElementById('guess-stage').checkVisibility());
  await write(page, WRONG);
  await page.run(() => {
    const links = document.getElementById('guess-ctas');
    window.again = new Promise(done => new MutationObserver((changes, watch) => {
      if (links.hidden) return;
      watch.disconnect();
      document.activeElement.click();
      setTimeout(() => done(document.activeElement.id), 100);
    }).observe(links, { attributes: true }));
  });
  await page.enter();
  assert.equal(await page.run(() => window.again), 'play-daily-cta');
  assert.equal(await page.run(() => location.pathname), `/guess/${first.id}`);
  await page.wait(550);
  await page.enter();
  await page.until(() => location.pathname === '/');
});

game('it opens with clear title, progress, placeholder, controls and privacy/upload links', COMPUTER, async page => {
  assert.equal(await page.run(() => document.querySelector('.brand').textContent), "What's My Name?");
  assert.equal(await page.run(() => document.getElementById('step').textContent), '1 / 8');
  assert.equal(await page.run(() => document.getElementById('tally').hidden), true);
  assert.equal(await page.run(() => document.getElementById('tally').textContent), '');
  assert.equal(await page.run(() => document.querySelectorAll('#pips .pip').length), 8);
  assert.equal(await page.run(() => document.getElementById('guess').placeholder), 'Type a first name…');
  assert.equal(await page.focused(), 'guess');
  assert.equal(await page.run(() => document.getElementById('last')), null);
  assert.equal(await page.run(() => document.querySelector('#topbar a[href="/evaluate.html"]').textContent.trim()), 'Upload your photo');
  assert.equal(await page.run(() => document.querySelector('#topbar a[href="/evaluate.html"]').checkVisibility()), true);
  assert.equal(await page.run(() => document.querySelector('#topbar a[href="/privacy.html"]').checkVisibility()), true);
  assert.equal(await page.run(() => document.querySelector('#topbar a[href="/privacy.html"]').textContent.trim()), 'Privacy & photo removal');
  assert.equal(await page.run(() => document.querySelectorAll('#bottom a').length), 0, 'the two links are at the top, not repeated under the buttons');
});

game('privacy page links cleanly back to the game without raw bracket placeholders', COMPUTER, async (page, server) => {
  await page.click('a[href="/privacy.html"]');
  await page.until(() => location.pathname === '/privacy.html');
  const text = await page.run(() => document.body.innerText);
  assert.equal(text.includes('[contact]'), false);
  assert.ok(text.includes('Privacy and photo removal'));
  await page.click('a[href="/"]');
  await started(page);
  assert.equal(await page.screen(), 'play');
});

game('on a touch screen the arrow icon shows and no keyboard opens automatically on load', PHONE, async page => {
  assert.equal(await page.run(() => document.querySelector('.arrow svg').checkVisibility()), true);
  assert.equal(await page.run(() => document.querySelector('.keycap').checkVisibility()), false);
  assert.equal(await page.focused(), 'BODY');
});

game('screen readers hear every landmark, control, answer reveal and next portrait description', COMPUTER, async (page, server) => {
  const spoken = await page.spoken();
  for (const expected of ["heading | What's My Name?", `image | ${first.alt}`, `textbox | First name | ${first.alt}`, 'button | Skip']) {
    assert.ok(spoken.includes(expected), `missing ${expected} in ${JSON.stringify(spoken)}`);
  }
  await write(page, WRONG);
  await page.enter();
  await revealed(page, 'reveal');
  const announcement = await page.run(() => document.getElementById('news').textContent);
  const likely = scored(first, WRONG);
  assert.equal(announcement, `Your guess: ${WRONG}. Your score: ${likely.shown}. Real name: ${first.name}. ${TOP_NAMES}: ${likely.said}.`);
  assert.equal(/AI est\.|AI model top 5|Uncalibrated/i.test(announcement), false);
  await assertNoSlop(page);
  await page.click('#next');
  await upNow(page, second);
  assert.equal(await page.run(() => document.getElementById('news').textContent), second.alt);
});

game('holding Enter down counts as one press', COMPUTER, async page => {
  await write(page, WRONG);
  await page.enter({ held: 12 });
  await revealed(page, 'reveal');
  assert.equal((await now(page)).face, first.face);
  assert.deepEqual(sent(page), [WRONG]);
});

game('Enter works even when focus moved off the input field', COMPUTER, async page => {
  await write(page, WRONG);
  await page.click('#photo');
  assert.equal(await page.focused(), 'BODY');
  assert.equal(await page.run(() => document.getElementById('zoom-modal').hidden), true, 'clicking photo does not open zoom modal');
  await page.enter();
  await revealed(page, 'reveal');
  await page.wait(160);
  await page.enter();
  await upNow(page, second);
  assert.equal(await page.focused(), 'guess');
});

game('the IME Enter that finishes a Japanese or Chinese word does not submit early', COMPUTER, async page => {
  await write(page, '伟');
  const stopped = await page.run(() => [{ isComposing: true }, { keyCode: 229 }].map(more => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more });
    document.getElementById('guess').dispatchEvent(event);
    return event.defaultPrevented;
  }));
  assert.deepEqual(stopped, [true, true]);
  assert.deepEqual(sent(page), []);
  await page.enter();
  await revealed(page, 'reveal');
  assert.equal((await now(page)).revealName, '伟');
  assert.equal((await now(page)).revealSub, `Real name: ${first.name}`);
});

game('while a guess is in flight, the input locks and duplicate submissions are ignored', COMPUTER, async page => {
  // The guess stays on its way until everything has been pressed.
  await page.run(() => {
    const send = window.fetch;
    window.held = [];
    window.fetch = async (address, ...more) => {
      if (address === '/api/guess') await new Promise(go => window.held.push(go));
      return send(address, ...more);
    };
  });
  await write(page, WRONG);
  await page.enter();
  await page.until(() => document.getElementById('guess').readOnly === true);
  for (const act of [() => page.enter(), () => page.click('#next'), () => page.click('#skip')]) await act();
  assert.equal(await page.run(() => window.held.length), 1);
  await page.run(() => window.held.forEach(go => go()));
  await revealed(page, 'reveal');
  assert.deepEqual(sent(page), [WRONG]);
});

for (const [look, press] of [[COMPUTER, 'click'], [PHONE, 'tap']]) {
  game(`every ${press} on Skip advances immediately without a vote and keeps #last removed`, look, async (page, server) => {
    await write(page, first.name);
    await page.enter();
    await revealed(page, 'reveal');
    await page[press]('#next');
    await upNow(page, second);
    assert.equal((await now(page)).hasLastEl, false);

    await write(page, 'Half');
    await page[press]('#skip');
    await upNow(page, third);
    const afterSkip = await now(page);
    assert.equal(afterSkip.typed, '');
    assert.equal(afterSkip.hasLastEl, false);
    assert.equal(sent(page).length, 1);
    assert.equal(server.votes.all().length, 1);
  });
}

game('a finished round shows its average score, every face with its name, one button to upload, and Enter starts a shuffled round', COMPUTER, async (page, server) => {
  for (const [turn, person] of everybody.entries()) {
    if (turn === 1 || turn === 4) {
      await page.click('#skip');
      continue;
    }
    const guess = turn === 0 || turn === 2 ? (person.alsoRight[0] || person.name) : WRONG;
    await write(page, guess);
    await page.enter();
    await revealed(page, 'reveal');
    await page.click('#next');
    if (turn < everybody.length - 1) await upNow(page, everybody[turn + 1]);
  }
  await page.until(() => document.getElementById('end').checkVisibility());

  const played = everybody.flatMap((person, turn) => turn === 1 || turn === 4 ? [] : [scored(person, turn === 0 || turn === 2 ? (person.alsoRight[0] || person.name) : WRONG)]);
  assert.equal(await page.run(() => document.getElementById('count').textContent), `Your average score: ${mean(played.map(({ score }) => score))}`);
  assert.equal(await page.run(() => document.getElementById('subcount').checkVisibility()), false);
  assert.equal(await page.run(() => document.querySelectorAll('#list .card').length), 8, 'all 8 portraits accounted for');
  assert.equal(await page.run(() => document.querySelectorAll('#list .card.is-skip').length), 2);
  assert.equal(await page.run(() => document.querySelectorAll('#list .card .status-chip.right').length), 2);
  assert.equal(await page.run(() => [...document.querySelectorAll('#list .card .status-chip.agree')].every(el => /^(<1|\d+)%$/.test(el.textContent))), true);
  assert.equal(await page.run(() => [...document.querySelectorAll('#list .card:not(.is-skip) .card-name')].every(el => el.textContent.startsWith('Real name: '))), true);
  assert.equal(await page.run(() => [...document.querySelectorAll('#list .card:not(.is-skip) .card-detail')].every(el => el.textContent.startsWith('Your guess: '))), true);
  assert.equal(await page.run(() => [...document.querySelectorAll('#list .card:not(.is-skip) .credit-link')].every(el => el.textContent === 'Photo origin ↗')), true);
  const endText = await page.run(() => document.getElementById('end').innerText);
  assert.equal(/AI est\.|uncalibrated|Wikimedia Commons|cropped/i.test(endText), false, `Unexpected clutter on Round complete: ${endText}`);
  assert.equal(/you guessed|name match(es)? ·|skipped ·|round summary|no account|players today|score distribution/i.test(endText), false, `Round complete counts or explains too much: ${endText}`);
  assert.equal(await page.run(() => document.getElementById('end-promo-card').innerText.trim()), 'Upload your photo');
  assert.equal(await page.run(() => document.querySelector('.end-foot a[href="/privacy.html"]')?.textContent.trim()), 'Privacy & photo removal');
  assert.equal(await page.run(() => document.querySelector('.end-foot a[href="/attribution.html"]')?.textContent.trim()), 'Photo attribution & licenses');
  await assertNoSlop(page);

  const completeReq = page.sent.find(({ path }) => path === '/api/daily/complete');
  assert.ok(completeReq, 'POST /api/daily/complete should be sent on daily completion');
  assert.deepEqual(JSON.parse(completeReq.body).ids, everybody.map(p => p.id));

  // Seamless Enter key on Round complete starts a clean shuffled round
  await page.wait(160);
  await page.enter();
  await page.until(() => document.getElementById('play').checkVisibility() && document.getElementById('skip').disabled === false);
  assert.equal((await now(page)).hasLastEl, false);
  assert.equal((await now(page)).tallyHidden, true);
  assert.equal((await now(page)).step, '1 / 8');

  const votes = server.votes.all().filter(({ vote }) => vote).map(({ person }) => person);
  assert.equal(new Set(votes).size, votes.length, 'nobody votes twice about the same person');
});

game('a round of all skips states clearly that all portraits were skipped', COMPUTER, async page => {
  for (const _ of everybody) await page.click('#skip');
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await page.run(() => document.getElementById('count').textContent), `You skipped all ${everybody.length} portraits.`);
});

/** People whose faces have no scores of their own: like a photo that friends guess before it is approved, they go by real guesses only. */
const withoutScores = (id, name, { face, alt }) => ({ id: `syn-no-model-${id}`, cleared: true, name, alsoRight: [], face, alt, width: 800, height: 1000 });
const noModelPeople = [withoutScores('a', 'Brelka', first), withoutScores('b', 'Varnik', second)];
const inOrder = people => selectDailyDeck({ people, date: utcToday(), mode: 'daily', size: 8 });
const [, noModelSecond] = inOrder(noModelPeople);

const others = ['Norma', 'Edgar', 'Edgar', 'Osmira'], threePeople = [...noModelPeople, withoutScores('c', 'Tolvan', third)];
game('a face without scores of its own shows the share of real votes, how many there are, and how often each name was guessed', COMPUTER, async (page, server) => {
  const [one, two, three] = inOrder(threePeople);
  for (const person of threePeople) {
    others.forEach((typed, i) => server.votes.take({ ...server.settings, person, player: String(i).padStart(32, 'a'), by: 'player', typed }));
  }
  await upNow(page, one);
  await write(page, 'edgar');
  await page.enter();
  await revealed(page, 'reveal');
  const firstRev = await now(page);
  assert.equal(firstRev.verdictPill, '50% guessed Edgar');
  assert.equal(firstRev.verdictExtra, '2/4 votes');
  assert.equal(firstRev.revealName, 'Edgar');
  assert.equal(firstRev.revealSub, `Real name: ${one.name}`);
  assert.equal(firstRev.revealTopTitle, 'Top 5 community guesses (4 votes)');
  assert.deepEqual(firstRev.revealTopItems.map(({ text }) => text), ['1. Edgar 50% (2)', '2. Norma 25% (1)'], 'a word that no list knows counts, but it is not listed');
  assert.equal(firstRev.revealTopItems[0].ariaLabel, '1. Edgar, 50%, 2 guesses');
  assert.equal(firstRev.tally, '50% avg');
  await assertNoSlop(page);
  await page.click('#next');

  await upNow(page, two);
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  assert.equal((await now(page)).verdictPill, '25% guessed Osmira');
  assert.equal((await now(page)).verdictExtra, '1/4 votes');
  assert.equal((await now(page)).revealName, 'Osmira');
  assert.equal((await now(page)).revealSub, `Real name: ${two.name}`);
  assert.equal((await now(page)).tally, '38% avg');
  await assertNoSlop(page);
  await page.click('#next');

  await upNow(page, three);
  await write(page, 'Nemfa');
  await page.enter();
  await revealed(page, 'reveal');
  assert.equal((await now(page)).verdictPill, '0% guessed Nemfa');
  assert.equal((await now(page)).verdictExtra, '0/4 votes');
  await assertNoSlop(page);
}, { env: { MIN_VOTES: String(others.length) }, deck: { sample: true, people: threePeople } });

game('real guesses are part of the scores, and stand in brackets behind the names that were guessed', COMPUTER, async (page, server) => {
  const [likeliest, next] = estimateGuess({ person: first, guess: WRONG }).top.map(({ name }) => name);
  const [fitting, other] = first.gender === 'm' ? ['Edgar', 'Norma'] : ['Norma', 'Edgar'];
  for (const [i, typed] of [fitting, fitting, fitting, next, other, other, WRONG, WRONG].entries()) {
    server.votes.take({ ...server.settings, person: first, player: String(i).padStart(32, 'a'), by: 'player', typed });
  }
  // What the server answers is what the page has to show, number for number.
  await page.run(() => {
    const send = window.fetch;
    window.fetch = async (...asked) => {
      const reply = await send(...asked);
      if (String(asked[0]).includes('/api/guess')) window.lastReply = await reply.clone().json();
      return reply;
    };
  });
  await write(page, fitting);
  await page.enter();
  await revealed(page, 'reveal');
  const shown = await now(page), reply = await page.run(() => window.lastReply);
  assert.deepEqual([reply.source, reply.voters, reply.same], ['estimate', 8, 3]);
  assert.ok(reply.score > 0 && reply.score < 37, `three of eight real guesses move the score, but they are not the score: ${reply.score}`);
  assert.equal(shown.verdictPill, `Your score: ${reply.score}%`);
  assert.equal(shown.verdictExtra, '');
  assert.equal(shown.revealTopTitle, TOP_NAMES);
  assert.deepEqual(shown.revealTopItems.map(({ text }) => text), reply.topGuesses.map(({ name, percent, count }, index) => `${index + 1}. ${name} ${percent}%${count ? ` (${count})` : ''}`));
  assert.ok(shown.revealTopItems.some(({ text }) => new RegExp(`^\\d\\. ${fitting} \\d+% \\(3\\)$`).test(text)), 'a name that was guessed often enough joins the list');
  assert.equal(shown.revealTopItems.some(({ text }) => text.includes(other) || text.includes(WRONG)), false, 'no name of the other gender and no unknown word is listed');
  assert.ok(shown.revealTopItems.some(({ text }) => text.includes(`${next} `) && text.endsWith('(1)')));
  assert.ok(shown.revealTopItems.some(({ text }) => text.includes(`${likeliest} `) && text.endsWith('%')), 'a name that nobody guessed has no brackets');
  assert.match(shown.revealTopItems.find(({ text }) => text.includes(fitting)).ariaLabel, new RegExp(`^\\d\\. ${fitting}, \\d+%, 3 guesses$`));
  assert.equal(shown.tally, `${reply.score}% avg`);
  await assertNoSlop(page);
});

game('below minVotes, the UI surfaces honest vote-collection progress for 0 and partial votes without fake scores or fabricated top-5', COMPUTER, async (page, server) => {
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  const rev0 = await now(page);
  assert.equal(rev0.verdictPill, 'Real name revealed');
  assert.equal(rev0.verdictExtra, '0/5 community votes');
  assert.equal(rev0.revealTopHidden, false);
  assert.equal(rev0.revealTopTitle, 'No community votes yet. Scores appear once 5 votes are collected.');
  assert.equal(rev0.revealTopListHidden, true);
  assert.equal(rev0.revealTopItems.length, 0);
  assert.equal(rev0.tallyHidden, true);
  await page.click('#next');
  await upNow(page, noModelSecond);

  for (let i = 0; i < 2; i++) {
    server.votes.take({ ...server.settings, person: noModelSecond, player: String(i + 1).padStart(32, 'd'), by: 'player', typed: 'Clara' });
  }
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  const rev2 = await now(page);
  assert.equal(rev2.verdictPill, 'Real name revealed');
  assert.equal(rev2.verdictExtra, '2/5 community votes');
  assert.equal(rev2.revealTopHidden, false);
  assert.equal(rev2.revealTopTitle, 'Community guesses are still being collected (2/5 community votes).');
  assert.equal(rev2.revealTopListHidden, true);
  assert.equal(rev2.revealTopItems.length, 0);
  assert.equal(rev2.tallyHidden, true);
  await page.click('#next');
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.deepEqual(await page.run(() => ['count', 'subcount'].map(id => document.getElementById(id).checkVisibility())), [false, false], 'without a score nothing stands in for it');
  assert.equal(await page.run(() => document.querySelectorAll('#list .card .status-chip').length), 0);
}, {
  env: { MIN_VOTES: '5' },
  deck: {
    sample: true,
    people: noModelPeople
  }
});

game('default MIN_VOTES = 1 shows singular 1-vote reveal, #1 crowd badge, non-discouraging #end copy, and returning #end without 0 of N matches', COMPUTER, async (page, server) => {
  // Seed 1 prior vote on portrait #1 only; portrait #2 stays at 0 votes.
  server.votes.take({ ...server.settings, person: noModelPeople[0], player: 'f'.repeat(32), by: 'player', typed: 'Edgar' });

  // Portrait #1 (2nd voter at MIN_VOTES = 1): singular "vote" copy & #1 crowd call
  const shownFace = (await now(page)).face;
  const firstPerson = [noModelPeople[0], noModelPeople[1]].find(p => p.face === shownFace);
  const secondPerson = [noModelPeople[0], noModelPeople[1]].find(p => p.id !== firstPerson.id);

  await write(page, firstPerson.id === noModelPeople[0].id ? 'Edgar' : 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  const revA = await now(page);
  if (firstPerson.id === noModelPeople[0].id) {
    assert.equal(revA.verdictPill, '100% guessed Edgar');
    assert.equal(revA.verdictExtra, '1/1 vote');
    assert.equal(revA.revealTopTitle, 'Top 5 community guesses (1 vote)');
    assert.equal(
      await page.run(() => document.getElementById('news').textContent),
      `Your guess: Edgar. 100% of 1 community vote (1 of 1). Real name: ${firstPerson.name}. Top 5 community guesses (1 vote): 1. Edgar 100% (1).`
    );
  }
  await page.click('#next');
  await upNow(page, secondPerson);

  await write(page, secondPerson.id === noModelPeople[0].id ? 'Edgar' : 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  if (secondPerson.id === noModelPeople[0].id) {
    const revB = await now(page);
    assert.equal(revB.verdictPill, '100% guessed Edgar');
    assert.equal(revB.verdictExtra, '1/1 vote');
    assert.equal(revB.revealTopTitle, 'Top 5 community guesses (1 vote)');
    assert.equal(
      await page.run(() => document.getElementById('news').textContent),
      `Your guess: Edgar. 100% of 1 community vote (1 of 1). Real name: ${secondPerson.name}. Top 5 community guesses (1 vote): 1. Edgar 100% (1).`
    );
  }
  await page.click('#next');
  await page.until(() => document.getElementById('end').checkVisibility());

  assert.equal(await page.run(() => document.getElementById('count').textContent), 'Your average score: 100%');
  assert.equal(await page.run(() => document.getElementById('subcount').checkVisibility()), false);
  assert.equal(await page.run(() => document.querySelector('#list .status-chip.agree')?.textContent), '#1 crowd · 100% (1/1)');
  assert.equal(/0 of \d+ name match/i.test(await page.run(() => document.getElementById('end').innerText)), false);

  const completeReq = page.sent.find(({ path }) => path === '/api/daily/complete');
  assert.ok(completeReq);
  assert.deepEqual(JSON.parse(completeReq.body).ids, [firstPerson.id, secondPerson.id]);

  // Returning daily end also never shows 0 of N name matches
  await page.go(server.url);
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await page.run(() => document.getElementById('count').textContent), 'Your average score: 100%');
  assert.equal(await page.run(() => document.getElementById('subcount').checkVisibility()), false);
  assert.equal(/0 of \d+ name match/i.test(await page.run(() => document.getElementById('end').innerText)), false);
}, {
  deck: {
    sample: true,
    people: noModelPeople
  }
});

/** Without any score the end of a round says nothing in its place: no count of guesses, and no 0 of N name matches. */
const nothingAbove = page => page.run(() => !['count', 'subcount'].some(id => document.getElementById(id).checkVisibility()) && !/you guessed|of \d+ name match/i.test(document.getElementById('end').innerText));
game('a round without any score says nothing in its place', COMPUTER, async (page) => {
  for (let i = 0; i < 2; i++) {
    await write(page, 'Osmira');
    await page.enter();
    await revealed(page, 'reveal');
    await page.click('#next');
    if (i === 0) await page.until(() => document.getElementById('step').textContent === '2 / 2');
  }
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await nothingAbove(page), true);

  await page.go(await page.run(() => location.origin));
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await nothingAbove(page), true);
}, {
  deck: {
    sample: true,
    people: noModelPeople
  }
});

game('when a guess fails to send, the typed name stays intact and retries cleanly', COMPUTER, async (page, server) => {
  await write(page, WRONG);
  await page.cut('*/api/guess');
  await page.enter();
  await page.until(() => !document.getElementById('note').hidden);
  assert.ok((await page.run(() => document.getElementById('note').textContent)).includes("That didn't send"));
  assert.equal((await now(page)).typed, WRONG);

  await page.cut();
  page.errors.length = 0;
  await page.enter();
  await revealed(page, 'reveal');
  assert.equal(server.votes.all().length, 1);
});

game('with nobody cleared in the game it shows No portraits yet without Retry', COMPUTER, async page => {
  await page.until(() => document.getElementById('trouble').checkVisibility());
  assert.equal(await page.run(() => document.getElementById('why').textContent), 'No portraits yet.');
  assert.equal(await page.run(() => document.getElementById('retry').hidden), true);
}, { env: { PEOPLE: 'none' } });

for (const missing of ['*/api/people', '*/faces/*']) {
  game(`when ${missing} fails to load it explains why, and Try again recovers`, COMPUTER, async (page, server) => {
    await page.cut(missing);
    await page.go(server.url);
    await page.until(() => document.getElementById('trouble').checkVisibility());
    assert.equal(await page.run(() => document.getElementById('why').textContent), "The portraits didn't load.");
    assert.equal(await page.run(() => document.getElementById('retry').hidden), false);

    await page.cut();
    page.errors.length = 0;
    await page.click('#retry');
    await page.until(() => document.querySelector('#photo img')?.complete);
    assert.equal(await page.screen(), 'play');
  });
}

const daily8Order = selectDailyDeck({ people: everybody, date: utcToday(), mode: 'daily', size: 8 });
game('a portrait whose image fails to load is skipped automatically and total count adjusts', COMPUTER, async (page, server) => {
  await page.cut(`*${daily8Order[0].face}`, `*${daily8Order[2].face}`);
  await page.go(server.url);
  await upNow(page, daily8Order[1]);
  assert.equal((await now(page)).step, '1 / 6');
  await write(page, WRONG);
  await page.enter();
  await revealed(page, 'reveal');
  await page.click('#next');
  await upNow(page, daily8Order[3]);
  page.errors.length = 0;
}, { deck: { sample: false, people: everybody } });

const pairOrder = selectDailyDeck({ people: [first, second], date: utcToday(), mode: 'daily', size: 8 });
for (const [label, people] of [
  ['advances to the next person', pairOrder],
  ['shows trouble if none remain', [first]]
]) {
  test(`a portrait error during a failing in-flight guess removes the broken person (${label})`, { timeout: 90_000 }, async () => {
    const server = await startServer({ deck: { sample: true, people } });
    let holdGuess;
    const guessInFlight = new Promise(resolve => { holdGuess = resolve; });
    const proxy = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/guess') { holdGuess(res); return; }
      const upstream = request(server.url + req.url, { method: req.method, headers: req.headers }, up => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      });
      req.pipe(upstream);
    });
    await new Promise(ready => proxy.listen(0, '127.0.0.1', ready));
    let page;
    try {
      page = await chrome.open(`http://127.0.0.1:${proxy.address().port}`, COMPUTER);
      await started(page);
      await write(page, WRONG);
      await page.enter();
      const pending = await guessInFlight;
      await page.run(() => document.querySelector('#photo img').dispatchEvent(new Event('error')));
      assert.equal((await now(page)).face, people[0].face, 'stays put until in-flight guess resolves');
      pending.writeHead(500).end();
      if (people.length > 1) {
        await upNow(page, people[1]);
        assert.equal(await page.run(() => document.getElementById('note').hidden), true);
        assert.equal(await page.screen(), 'play');
      } else {
        await page.until(() => document.getElementById('trouble').checkVisibility());
        assert.equal(await page.run(() => document.getElementById('why').textContent), "The portraits didn't load.");
      }
      page.errors.length = 0;
    } finally {
      await page?.close();
      proxy.closeAllConnections();
      await new Promise(done => proxy.close(done));
      await server.close();
    }
  });
}

game('a browser keeps one persistent anonymous player id in localStorage only', COMPUTER, async (page, server) => {
  await write(page, WRONG);
  await page.enter();
  await revealed(page, 'reveal');
  await page.go(server.url);
  await started(page);
  await write(page, WRONG);
  await page.enter();
  await revealed(page, 'reveal');
  assert.equal(new Set(server.votes.all().map(({ player }) => player)).size, 1);
  assert.deepEqual(server.votes.all().map(({ vote }) => vote), [1, 0]);
  assert.deepEqual(await page.run(() => [Object.keys(localStorage), sessionStorage.length, document.cookie]), [['player'], 0, '']);
});

/** One key, as somebody presses it. The browser itself decides where its letter goes. */
async function press(page, letter, modifiers = 0) {
  await page.ask('Input.dispatchKeyEvent', { type: 'keyDown', key: letter, text: modifiers ? '' : letter, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers });
  await page.ask('Input.dispatchKeyEvent', { type: 'keyUp', key: letter, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers });
}

game('typing lands in the name box wherever the cursor is', COMPUTER, async (page, server) => {
  const typed = () => page.run(() => document.getElementById('guess').value);
  await page.click('#photo');
  assert.equal(await page.focused(), 'BODY');
  for (const letter of 'Osm') await press(page, letter);
  assert.deepEqual([await typed(), await page.focused()], ['Osm', 'guess'], 'the first letter counts too');

  await page.run(() => { document.getElementById('guess').setSelectionRange(0, 0); document.getElementById('skip').focus(); });
  for (const letter of 'ira') await press(page, letter);
  assert.equal(await typed(), 'Osmira', 'it goes on at the end, also from a button');

  await page.click('#photo');
  for (const modifier of [2, 4]) await press(page, 'k', modifier);   // Ctrl and Cmd belong to the browser
  assert.deepEqual([await typed(), await page.focused()], ['Osmira', 'BODY']);

  await page.click('#zoom-btn');
  await page.until(() => !document.getElementById('zoom-modal').hidden);
  await press(page, 'x');
  await page.click('#zoom-close');
  assert.equal(await typed(), 'Osmira', 'nothing is typed behind the large photo');

  await page.click('#photo');
  await page.enter();
  await revealed(page, 'reveal');
  await press(page, 'x');
  assert.deepEqual([(await now(page)).mode, server.votes.all().length], ['reveal', 1], 'after a guess there is nothing to type');
});
});
