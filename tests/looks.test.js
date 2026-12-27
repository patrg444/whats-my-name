// Measures the page across 24 viewports in light and dark modes: fit, non-overlap, layout stability, contrast and focus visibility.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { madeUp } from '../src/people.js';
import { startServer } from '../src/server.js';
import { openChrome } from './chrome.js';
import { colours, faults } from './measure.js';

const long = madeUp.people.reduce((a, b) => a.name.length >= b.name.length ? a : b), short = madeUp.people[0];
const SCREENS = [
  // Upright phones: full screen, with keyboard open, and compact handsets
  ...[[402, 714], [402, 404], [390, 664], [390, 374], [440, 796], [440, 486], [375, 553], [320, 454], [320, 290], [360, 640], [360, 300]].map(([width, height]) => ({ width, height, touch: true })),
  // Landscape phones: full screen and with keyboard open
  ...[[750, 296], [750, 63], [844, 340], [844, 160], [568, 232]].map(([width, height]) => ({ width, height, touch: true })),
  // Tablets
  ...[[768, 1024], [1024, 768], [768, 600]].map(([width, height]) => ({ width, height, touch: true })),
  // Desktops & small windows
  ...[[1280, 800], [1920, 1080], [1280, 480], [900, 600], [400, 300]].map(([width, height]) => ({ width, height }))
];

let chrome;
before(async () => { chrome = await openChrome(); });
after(() => chrome.close());

async function visit(people, env, use) {
  const server = await startServer({ env, deck: { sample: true, people } });
  const page = await chrome.open(server.url);
  try {
    await page.until(() => document.querySelector('#photo img')?.complete);
    await use(page, server);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
    await server.close();
  }
}

async function resize(page, look) {
  await page.look(look);
  await page.until(
    (width, height) => innerWidth === width && Math.abs(document.body.getBoundingClientRect().height - height) < 1,
    look.width,
    look.height
  );
  // Only what stays is measured, not a face on its way in.
  await page.run(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))).then(() => true));
}

/** Submits a guess and stops at the in-place reveal. */
async function answerToReveal(page, name) {
  await page.run(() => { document.getElementById('guess').focus(); document.getElementById('guess').select(); });
  await page.type(name);
  await page.enter();
  await page.until(() => document.getElementById('tag').dataset.mode !== 'guess');
}

/** Submits a guess and advances past the in-place reveal to the next portrait. */
async function answerAndAdvance(page, name) {
  await answerToReveal(page, name);
  await page.click('#next');
  await page.until(() => document.getElementById('tag').dataset.mode === 'guess' || document.getElementById('end').checkVisibility());
}

describe('the layout', { concurrency: 4 }, () => {

test('everything fits at every size without overlap across write-in, reveal, next-turn and error states', { timeout: 120_000 }, async () => {
  const wrong = [];
  const check = async (page, state) => {
    for (const screen of SCREENS) for (const dark of [false, true]) {
      await resize(page, { touch: false, ...screen, dark });
      for (const fault of await page.run(faults)) {
        wrong.push(`${screen.width}x${screen.height}${screen.touch ? ' touch' : ''}${dark ? ' dark' : ''}, ${state}: ${fault}`);
      }
    }
  };

  await visit([short, madeUp.people[1], madeUp.people[2]], {}, async page => {
    await check(page, 'at the start');
    await answerToReveal(page, 'Osmira');
    await check(page, 'during in-place reveal');
    await page.click('#next');
    await page.until(() => document.getElementById('tag').dataset.mode === 'guess');
    await check(page, 'on next turn without recap');
    await answerAndAdvance(page, madeUp.people[1].name);
    await page.run(() => { document.getElementById('guess').focus(); });
    await page.type('Maximiliana-Wilhelmina Von Osmira');
    await check(page, 'after guessing a real name, with a long name typed');
    await page.cut('*/api/guess');
    await page.enter();
    await page.until(() => !document.getElementById('note').hidden);
    page.errors.length = 0;
    await check(page, 'after a guess that did not get through');
  });

  await visit([long, short], { MIN_VOTES: '1' }, async (page, server) => {
    server.votes.take({ ...server.settings, person: long, player: 'x', by: 'player', typed: 'Jean-Christopha' });
    await answerToReveal(page, 'Jean-Christopha');
    await check(page, 'during reveal with the longest names');
    await page.click('#next');
    await page.until(() => document.getElementById('tag').dataset.mode === 'guess');
    await check(page, 'after an answer with the longest names');
  });

  assert.deepEqual(wrong, []);
});

test('the nametag and primary button stay anchored in place across turns', { timeout: 60_000 }, () =>
  visit(madeUp.people.slice(0, 3), {}, async page => {
    const spots = () => page.run(() => ['tag', 'next', 'skip'].map(id => {
      const { y, height } = document.getElementById(id).getBoundingClientRect();
      return [id, Math.round(y), Math.round(height)];
    }));
    const moved = [];
    for (const screen of SCREENS) {
      await page.go(await page.run(() => location.href));
      await page.until(() => document.querySelector('#photo img')?.complete);
      await resize(page, { touch: false, ...screen });
      const start = await spots();
      await answerAndAdvance(page, 'Osmira');
      const now = await spots();
      if (JSON.stringify(now) !== JSON.stringify(start)) moved.push(`${screen.width}x${screen.height}: ${JSON.stringify(start)} -> ${JSON.stringify(now)}`);
    }
    assert.deepEqual(moved, []);
  })
);

test('the end of a round fills the screen at every size, and only its panels scroll', { timeout: 60_000 }, () =>
  visit([long, short], { MIN_VOTES: '1', SUPPORT_LINK: 'https://buymeacoffee.com/a-test-page' }, async (page, server) => {
    server.votes.take({ ...server.settings, person: long, player: 'x', by: 'player', typed: 'Jean-Christopha' });
    await answerAndAdvance(page, 'Jean-Christopha');
    await page.click('#skip');
    await page.until(() => document.getElementById('end').checkVisibility());

    for (const { width, height, touch = false } of SCREENS) {
      await resize(page, { width, height, touch });
      const found = await page.run(() => {
        const cards = [...document.querySelectorAll('#list .card')];
        const inside = cards.every(card => {
          const box = card.getBoundingClientRect();
          return [...card.querySelectorAll('p')].every(line => line.getBoundingClientRect().right <= box.right + 1.5);
        });
        const broken = [...document.querySelectorAll('#list p, #end .dock .go')].filter(line => {
          const words = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          while (words.nextNode()) for (const { index, 0: word } of words.currentNode.textContent.matchAll(/[^\s-]+/g)) {
            const range = document.createRange();
            range.setStart(words.currentNode, index);
            range.setEnd(words.currentNode, index + word.length);
            if (range.getClientRects().length > 1 && word.length < 11) return true;
          }
          return false;
        }).map(line => line.textContent);
        const buttons = [...document.querySelectorAll('#end-promo-card .btn')].map(button => button.getBoundingClientRect());
        const pictures = [...document.querySelectorAll('#list img')].map(picture => ({ box: picture.getBoundingClientRect(), fit: getComputedStyle(picture).objectFit }));
        return {
          sideways: document.documentElement.scrollWidth > innerWidth + 1,
          count: cards.length,
          inside,
          broken,
          whole: pictures.every(({ box, fit }) => fit === 'cover' && box.width >= 80 && box.height >= Math.min(80, innerHeight - 60)),
          page: document.documentElement.scrollHeight > innerHeight + 1,
          buttons: buttons.length === 2 && buttons.every(({ left, right, height }) => left >= 0 && right <= innerWidth && height >= 40) && (buttons[0].bottom <= buttons[1].top || buttons[0].right <= buttons[1].left)
        };
      });
      assert.deepEqual(found, { sideways: false, count: 2, inside: true, broken: [], whole: true, page: false, buttons: true }, `${width}x${height}`);
    }
  })
);

for (const dark of [false, true]) for (const touch of [false, true]) {
  test(`every text and control meets WCAG AA contrast and distinct button affordance (${dark ? 'dark' : 'light'}, ${touch ? 'touch' : 'desktop'})`, { timeout: 60_000 }, () =>
    visit([short, madeUp.people[1]], { SUPPORT_LINK: 'https://buymeacoffee.com/a-test-page' }, async page => {
      await page.look({ width: touch ? 402 : 1280, height: touch ? 714 : 800, touch, dark });
      const checkContrast = async state => {
        const { contrast } = await page.run(colours);
        for (const [what, ratio] of Object.entries(contrast)) {
          assert.ok(ratio >= 4.5, `${state}: "${what}" contrast is ${ratio}:1`);
        }
      };
      const btnBg = () => page.run(() => getComputedStyle(document.getElementById('next')).backgroundColor);

      await checkContrast('at the start (disabled Guess)');
      const disabledBg = await btnBg();
      const pageBg = await page.run(() => getComputedStyle(document.documentElement).backgroundColor);
      assert.notEqual(disabledBg, pageBg, 'Guess button has a distinct surface, not camouflaged into page background');

      await page.run(() => document.getElementById('guess').focus());
      await page.type('Osmira');
      await page.until(prev => getComputedStyle(document.getElementById('next')).backgroundColor !== prev, disabledBg);
      await page.wait(140);
      const enabledBg = await btnBg();
      assert.notEqual(enabledBg, disabledBg, 'Guess button visibly activates as soon as a name is typed');
      await checkContrast('with valid name typed (enabled Guess)');

      const shownFace = await page.run(() => document.querySelector('#photo img')?.getAttribute('src'));
      const shownPerson = [short, madeUp.people[1]].find(p => p.face === shownFace);
      assert.ok(shownPerson, `expected shown portrait in test deck, got ${shownFace}`);

      await page.enter();
      await page.until(() => document.getElementById('tag').dataset.mode === 'reveal');
      await page.wait(150);
      await checkContrast('during in-place reveal');
      const revealText = await page.run(() => document.body.innerText);
      assert.equal(/Missed|Spot on|\+100 pts|AI est\./i.test(revealText), false);
      assert.ok(revealText.includes('Your guess:'));
      assert.ok(await page.run(name => document.getElementById('reveal-sub').checkVisibility() && document.getElementById('reveal-sub').textContent === `Real name: ${name}`, shownPerson.name));

      await page.click('#next');
      await page.until(() => document.getElementById('tag').dataset.mode === 'guess');
      await page.wait(150);
      await checkContrast('on next turn without recap');
      assert.equal(await page.run(() => document.getElementById('last')), null);

      await page.click('#skip');
      await page.until(() => document.getElementById('end').checkVisibility());
      await checkContrast('at Round complete');
      const endText = await page.run(() => document.body.innerText);
      assert.equal(/Missed|Spot on|\+100 pts|AI est\./i.test(endText), false);
    })
  );
}

test('keyboard focus rings and forced-colors outlines remain clearly visible', { timeout: 60_000 }, () =>
  visit([short, madeUp.people[1]], {}, async page => {
    assert.equal(await page.focused(), 'guess');
    await page.tab();
    assert.equal(await page.focused(), 'next');
    const nextOutline = await page.run(() => {
      const { outlineStyle, outlineWidth } = getComputedStyle(document.getElementById('next'));
      return [outlineStyle, outlineWidth];
    });
    assert.deepEqual(nextOutline, ['solid', '3px']);

    await page.tab();
    assert.equal(await page.focused(), 'skip');

    // The button on the photo comes before the field.
    await page.run(() => document.getElementById('zoom-btn').focus());
    assert.equal(await page.run(() => getComputedStyle(document.getElementById('zoom-btn')).outlineStyle), 'solid');

    await page.look({ forced: true });
    await page.run(() => document.getElementById('next').focus());
    const forcedTag = await page.run(() => {
      const { outlineStyle, outlineWidth } = getComputedStyle(document.getElementById('tag'));
      return [outlineStyle, outlineWidth];
    });
    assert.deepEqual(forcedTag, ['solid', '1px']);
  })
);

});
