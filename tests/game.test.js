// End-to-end browser tests covering the full game loop across desktop keyboard/mouse and touch devices.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { looseKey } from '../public/names.js';
import { selectDailyDeck, utcToday } from '../src/daily.js';
import { estimateGuess } from '../src/estimate.js';
import { madeUp } from '../src/people.js';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';

const everybody = selectDailyDeck({ people: madeUp.people, date: utcToday(), mode: 'daily', size: 8 }), [first, second, third] = everybody;
const WRONG = 'Osmira';                                    // nobody in the game has this name

/** What the screen shows for a face of the deck that nobody has guessed yet: the scores that were saved for it. */
function scored(person, guess) {
  const { score, top } = estimateGuess({ person, guess }), shown = score < 1 ? '<1%' : `${score}%`;
  return {
    score,
    shown,
    pill: `${shown} your score`,
    items: top.map(({ name, percent }, index) => {
      const yours = looseKey(name) === looseKey(guess), theirs = looseKey(name) === looseKey(person.name);
      const who = yours && theirs ? 'You got it ' : yours ? 'You ' : theirs ? 'Real name ' : '';
      return { text: `${index + 1}. ${name} ${who}${percent}%`, ariaLabel: `${index + 1}. ${name}, ${percent}%` };
    }),
    said: top.map(({ name, percent }, index) => `${index + 1}. ${name} ${percent}%`).join(', ')
  };
}
const TOP_NAMES = 'Top 5 names for this photo';
const mean = scores => (share => (share < 1 ? '<1%' : `${share}%`))(Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length));
const COMPUTER = { width: 1280, height: 800 }, PHONE = { width: 402, height: 714, touch: true };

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
    revealMatchHidden: document.getElementById('reveal-match').hidden,
    revealTopHidden: document.getElementById('reveal-top').hidden,
    revealTopTitle: document.getElementById('reveal-top-title').textContent.trim(),
    revealTopListHidden: document.getElementById('reveal-top-list').hidden,
    revealTopItems: [...document.querySelectorAll('#reveal-top-list .top-item')].map(el => ({
      text: el.textContent.trim().replace(/\s+/g, ' '),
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
  game(`${way} shows the score, the real name and the top names of the photo, and moves on when the player wants to`, look, async (page, server) => {
    await write(page, WRONG);
    await act(page);
    await revealed(page, 'reveal');

    const firstReveal = await now(page), firstLikely = scored(first, WRONG);
    assert.equal(firstReveal.face, first.face, 'portrait stays on screen while revealing');
    assert.equal(firstReveal.verdictPill, firstLikely.pill);
    assert.equal(firstLikely.pill, '<1% your score');
    assert.equal(firstReveal.verdictExtra, '');
    assert.equal(firstReveal.revealMatchHidden, true);
    assert.equal(firstReveal.revealGuessText, `Your guess: ${WRONG}`);
    assert.equal(firstReveal.revealName, WRONG);
    assert.equal(firstReveal.revealSub, `Real name: ${first.name}`);
    assert.equal(firstReveal.revealTopHidden, false);
    assert.equal(firstReveal.revealTopTitle, TOP_NAMES);
    assert.equal(firstReveal.revealTopListHidden, false);
    assert.deepEqual(firstReveal.revealTopItems, firstLikely.items);
    assert.equal(firstReveal.revealTopItems.length, 5);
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
    assert.deepEqual([onSecond.tally, onSecond.tallyHidden], [`${firstLikely.shown} avg`, false], 'the bar names the average so far');
    assert.equal(onSecond.hasLastEl, false, 'no #last recap strip under next portrait');
    await assertNoSlop(page);
    if (look === COMPUTER) assert.equal(await page.focused(), 'guess');

    // Guessing the second person's real name says so.
    await write(page, second.name);
    await act(page);
    await revealed(page, 'reveal');
    const secondReveal = await now(page), secondLikely = scored(second, second.name);
    assert.equal(secondReveal.revealMatchHidden, false);
    assert.equal(secondReveal.verdictPill, secondLikely.pill);
    assert.equal(secondReveal.revealGuessText, `Your guess: ${second.name}`);
    assert.equal(secondReveal.revealName, second.name);
    assert.equal(secondReveal.revealSub, `Real name: ${second.name}`);
    assert.equal(secondReveal.revealTopTitle, TOP_NAMES);
    assert.deepEqual(secondReveal.revealTopItems, secondLikely.items);
    assert.deepEqual([secondReveal.tally, secondReveal.tallyHidden], [`${mean([firstLikely.score, secondLikely.score])} avg`, false]);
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

game('it opens with clear title, progress, placeholder, controls and privacy/upload links', COMPUTER, async page => {
  assert.equal(await page.run(() => document.querySelector('.brand').textContent), "What's My Name?");
  assert.equal(await page.run(() => document.getElementById('step').textContent), '1 / 8');
  assert.equal(await page.run(() => document.getElementById('tally').hidden), true);
  assert.equal(await page.run(() => document.getElementById('tally').textContent), '');
  assert.equal(await page.run(() => document.querySelectorAll('#pips .pip').length), 8);
  assert.equal(await page.run(() => document.getElementById('guess').placeholder), 'Type a first name…');
  assert.equal(await page.focused(), 'guess');
  assert.equal(await page.run(() => document.getElementById('last')), null);
  const tabs = await page.run(() => [...document.querySelectorAll('.tabs a')].map(link => [link.getAttribute('href'), link.textContent.trim(), link.checkVisibility(), link.getAttribute('aria-current')]));
  assert.deepEqual(tabs, [['/', 'Play', true, 'page'], ['/evaluate.html', 'Upload your photo', true, null], ['/privacy.html', 'Privacy & photo removal', true, null]]);
  assert.deepEqual(await page.run(() => [document.documentElement, document.body].map(part => part.scrollHeight > innerHeight + 1)), [false, false], 'the screen itself never scrolls');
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

game('a finished round shows the score and every face with its name, one button to send a photo, and Enter starts another round', COMPUTER, async (page, server) => {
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
  assert.deepEqual(await page.run(() => ['count', 'subcount'].map(id => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim())),
    [`${mean(played.map(({ score }) => score))} your average score`, '']);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#list .card-score')].map(el => el.textContent)), played.map(({ shown }) => shown));
  assert.equal(await page.run(() => document.querySelectorAll('#list .card').length), 8, 'all 8 portraits accounted for');
  assert.equal(await page.run(() => document.querySelectorAll('#list .card.is-skip').length), 2);
  assert.equal(await page.run(() => document.querySelectorAll('#list .card .status-chip.right').length), 2);
  assert.equal(await page.run(() => [...document.querySelectorAll('#list .card:not(.is-skip) .card-name')].every(el => el.textContent.startsWith('Real name: '))), true);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#list .card:not(.is-skip) .card-body')].filter(body => !/Your guess: ./.test(body.innerText)).map(body => body.querySelector('.status-chip')?.textContent)),
    [0, 2].filter(turn => !everybody[turn].alsoRight[0]).map(() => 'Name match'), 'the guess is only left out where it is the name itself');
  const covered = await page.run(() => [...document.querySelectorAll('#list .card')].filter(card => card.querySelector('.card-body').getBoundingClientRect().top < card.querySelector('img').getBoundingClientRect().bottom - 0.5).length);
  assert.equal(covered, 0, 'no words on a face');
  assert.equal(await page.run(() => [...document.querySelectorAll('#list .card:not(.is-skip) .credit-link')].every(el => el.textContent === 'Photo origin ↗')), true);
  const endText = await page.run(() => document.getElementById('end').innerText);
  assert.equal(/AI est\.|uncalibrated|Wikimedia Commons|cropped/i.test(endText), false, `Unexpected clutter on Round complete: ${endText}`);
  assert.equal(/You guessed \d|\d name match|No name match|portraits\./.test(endText), false, `Round complete counts the faces up again: ${endText}`);
  assert.equal(/needs no account|which name strangers|Your turn|finished today|score distribution/i.test(endText), false, `Round complete explains too much: ${endText}`);
  assert.equal(await page.run(() => document.getElementById('end-promo-card').innerText.trim()), 'Upload your photo');
  assert.equal(await page.run(() => document.querySelector('#end-promo-card a[href="/evaluate.html"]').checkVisibility()), true);
  assert.equal(await page.run(() => document.getElementById('support').checkVisibility()), false, 'no button for a page that does not exist');
  assert.equal(await page.run(() => document.querySelector('.tabs a[href="/privacy.html"]').checkVisibility()), true, 'photo removal stays one click away');
  assert.equal(await page.run(() => document.querySelector('#end a[href="/attribution.html"]')?.textContent.trim()), 'Photo attribution & licenses');
  await assertNoSlop(page);

  const completeReq = page.sent.find(({ path }) => path === '/api/daily/complete');
  assert.ok(completeReq, 'POST /api/daily/complete should be sent on daily completion');
  assert.deepEqual(JSON.parse(completeReq.body).ids, everybody.map(({ id }) => id));

  // The heading has the focus: no ring around a button that nobody chose, and Enter still plays again.
  assert.deepEqual(await page.run(() => [document.activeElement.id, getComputedStyle(document.activeElement).outlineStyle, document.querySelectorAll('.dock :focus-visible').length]), ['over', 'none', 0]);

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

for (const look of [COMPUTER, PHONE]) game(`the support button waits at the end of a round, next to sending a photo (${look === PHONE ? 'phone' : 'computer'})`, look, async page => {
  const button = () => page.run(() => { const link = document.getElementById('support'); return [link.checkVisibility(), link.textContent, link.href, link.target, link.rel]; });
  assert.equal((await button())[0], false, 'nobody is asked for money while they play');
  for (const _ of everybody) await page.click('#skip');
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.deepEqual(await button(), [true, 'Buy me a coffee', 'https://buymeacoffee.com/a-test-page', '_blank', 'noopener noreferrer']);
  assert.equal(await page.run(() => document.getElementById('end-promo-card').innerText.replace(/\s+/g, ' ').trim()), 'Upload your photo Buy me a coffee', 'two buttons and no pitch');
  await page.wait(160);
  await page.enter();
  await page.until(() => document.getElementById('play').checkVisibility());
  assert.equal((await button())[0], false);
}, { env: { SUPPORT_LINK: 'https://buymeacoffee.com/a-test-page' } });

game('a round of all skips states clearly that all portraits were skipped', COMPUTER, async page => {
  for (const _ of everybody) await page.click('#skip');
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await page.run(() => document.getElementById('count').textContent), `You skipped all ${everybody.length} portraits.`);
});

/** People whose faces have no scores of their own: like a photo that friends guess before it is approved, they go by real guesses only. */
const withoutScores = (id, name, { face, alt }) => ({ id: `syn-no-scores-${id}`, cleared: true, name, alsoRight: [], face, alt, width: 800, height: 1000 });
const twoWithout = [withoutScores('a', 'Brelka', first), withoutScores('b', 'Varnik', second)], threeWithout = [...twoWithout, withoutScores('c', 'Tolvan', third)];
const inOrder = people => selectDailyDeck({ people, date: utcToday(), mode: 'daily', size: 8 });

const others = ['Norma', 'Edgar', 'Edgar', 'Osmira'];
game('a face without scores of its own shows the share of real guesses, how many there are, and how often each name was guessed', COMPUTER, async (page, server) => {
  const [one, two, three] = inOrder(threeWithout);
  for (const person of threeWithout) {
    others.forEach((typed, i) => server.votes.take({ ...server.settings, person, player: String(i).padStart(32, 'a'), by: 'player', typed }));
  }
  await upNow(page, one);
  await write(page, 'edgar');
  await page.enter();
  await revealed(page, 'reveal');
  const firstRev = await now(page);
  assert.equal(firstRev.verdictPill, '50% guessed Edgar');
  assert.equal(firstRev.verdictExtra, '2 of 4 guesses');
  assert.equal(firstRev.revealName, 'Edgar');
  assert.equal(firstRev.revealSub, `Real name: ${one.name}`);
  assert.equal(firstRev.revealTopTitle, 'What people guessed');
  assert.deepEqual(firstRev.revealTopItems.map(({ text }) => text), ['1. Edgar You 50% (2)', '2. Norma 25% (1)'], 'a word that no list knows counts, but it is not listed');
  assert.equal(firstRev.revealTopItems[0].ariaLabel, '1. Edgar, 50%, 2 guesses');
  assert.equal(firstRev.tally, '50% avg');
  await assertNoSlop(page);
  await page.click('#next');

  await upNow(page, two);
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  const secondRev = await now(page);
  assert.deepEqual([secondRev.verdictPill, secondRev.verdictExtra], ['25% guessed Osmira', '1 of 4 guesses']);
  assert.deepEqual([secondRev.revealName, secondRev.revealSub], ['Osmira', `Real name: ${two.name}`]);
  assert.equal(secondRev.tally, '38% avg');
  await assertNoSlop(page);
  await page.click('#next');

  await upNow(page, three);
  await write(page, 'Nemfa');
  await page.enter();
  await revealed(page, 'reveal');
  assert.deepEqual([(await now(page)).verdictPill, (await now(page)).verdictExtra], ['0% guessed Nemfa', '0 of 4 guesses']);
  await assertNoSlop(page);
}, { env: { MIN_VOTES: String(others.length) }, deck: { sample: true, people: threeWithout } });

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
  assert.deepEqual([shown.verdictPill, shown.verdictExtra], [`${reply.score}% your score`, '']);
  assert.equal(shown.revealTopTitle, TOP_NAMES);
  const mark = name => (looseKey(name) === looseKey(fitting) ? 'You ' : looseKey(name) === looseKey(first.name) ? 'Real name ' : '');
  assert.deepEqual(shown.revealTopItems.map(({ text }) => text), reply.topGuesses.map(({ name, percent, count }, index) => `${index + 1}. ${name} ${mark(name)}${percent}%${count ? ` (${count})` : ''}`));
  assert.ok(shown.revealTopItems.some(({ text }) => new RegExp(`^\\d\\. ${fitting} You \\d+% \\(3\\)$`).test(text)), 'a name that was guessed often enough joins the list');
  assert.equal(shown.revealTopItems.some(({ text }) => text.includes(other) || text.includes(WRONG)), false, 'no name of the other gender and no unknown word is listed');
  assert.ok(shown.revealTopItems.some(({ text }) => text.includes(`${next} `) && text.endsWith('(1)')));
  assert.ok(shown.revealTopItems.some(({ text }) => text.includes(`${likeliest} `) && text.endsWith('%')), 'a name that nobody guessed has no brackets');
  assert.match(shown.revealTopItems.find(({ text }) => text.includes(fitting)).ariaLabel, new RegExp(`^\\d\\. ${fitting}, \\d+%, 3 guesses$`));
  assert.equal(shown.tally, `${reply.score}% avg`);
  await assertNoSlop(page);
});

/** Without any score the end of a round says nothing in its place: no count of guesses, and no 0 of N name matches. */
const nothingAbove = page => page.run(() => !['end-score', 'count', 'subcount'].some(id => document.getElementById(id).checkVisibility()) && !/you guessed|of \d+ name match/i.test(document.getElementById('end').innerText));

game('while too few people have guessed a face without scores it says how many guesses are missing, and invents nothing', COMPUTER, async (page, server) => {
  const [, later] = inOrder(twoWithout);
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  const rev0 = await now(page);
  assert.equal(rev0.verdictPill, '');
  assert.equal(await page.run(() => document.getElementById('verdict-band').checkVisibility()), false);
  assert.equal(rev0.revealTopTitle, "You're the first to guess this photo. The top names show up here after 5 more guesses.");
  assert.deepEqual([rev0.revealTopHidden, rev0.revealTopListHidden, rev0.revealTopItems.length, rev0.tallyHidden], [false, true, 0, true]);
  await page.click('#next');
  await upNow(page, later);

  for (let i = 0; i < 2; i++) {
    server.votes.take({ ...server.settings, person: later, player: String(i + 1).padStart(32, 'd'), by: 'player', typed: 'Clara' });
  }
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  const rev2 = await now(page);
  assert.deepEqual([rev2.verdictPill, rev2.revealTopTitle], ['', 'The top names show up here after 3 more guesses.']);
  assert.deepEqual([rev2.revealTopHidden, rev2.revealTopListHidden, rev2.revealTopItems.length, rev2.tallyHidden], [false, true, 0, true]);
  await page.click('#next');
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await nothingAbove(page), true);
  assert.equal(await page.run(() => document.querySelectorAll('#list .card-score, #list .card .status-chip').length), 0);

  await page.go(server.url);                                 // and nothing on coming back
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await nothingAbove(page), true);
}, { env: { MIN_VOTES: '5' }, deck: { sample: true, people: twoWithout } });

game('one guess is enough: the second player sees it, and coming back shows the same average', COMPUTER, async (page, server) => {
  const [one, two] = inOrder(twoWithout);
  server.votes.take({ ...server.settings, person: one, player: 'f'.repeat(32), by: 'player', typed: 'Edgar' });
  await write(page, 'Edgar');
  await page.enter();
  await revealed(page, 'reveal');
  const shown = await now(page);
  assert.deepEqual([shown.verdictPill, shown.verdictExtra, shown.revealTopTitle], ['100% guessed Edgar', '1 of 1 guess', 'What people guessed']);
  assert.equal(await page.run(() => document.getElementById('news').textContent), `Your guess: Edgar. 100% guessed it, 1 of 1. Real name: ${one.name}. What people guessed: 1. Edgar 100% (1).`);
  await page.click('#next');
  await upNow(page, two);
  await write(page, 'Osmira');
  await page.enter();
  await revealed(page, 'reveal');
  assert.equal((await now(page)).revealTopTitle, "You're the first to guess this photo. The top names show up here after 1 more guess.");
  await page.click('#next');
  await page.until(() => document.getElementById('end').checkVisibility());

  const count = () => page.run(() => document.getElementById('count').textContent);
  assert.equal(await count(), '100% your average score');
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#list .card')].map(card => card.querySelector('.card-score')?.textContent ?? null)), ['100%', null]);
  assert.deepEqual(JSON.parse(page.sent.find(({ path }) => path === '/api/daily/complete').body).ids, [one.id, two.id]);

  await page.go(server.url);
  await page.until(() => document.getElementById('end').checkVisibility());
  assert.equal(await count(), '100% your average score');
}, { deck: { sample: true, people: twoWithout } });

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
