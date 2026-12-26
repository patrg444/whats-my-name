// The credits page lists who took the portraits. It must never say who is in them: a name, or a link to a photo's own page, is the answer to a round.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { madeUp } from '../src/people.js';
import { check } from '../tools/release-check.js';

const site = new URL('../public/', import.meta.url);
const page = readFileSync(new URL('attribution.html', site), 'utf8');
const body = page.slice(page.indexOf('<body'));
const unescape = text => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const words = unescape(body.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const dealt = madeUp.people.filter(person => person.cleared === true);

/** The photographer or source alone: without the archive's name, and without the number that finds the exact photo. */
const creditOf = person => person.credit.by.replace(/, (Wikimedia Commons|Library of Congress.*)$/, '');

/** One row for each photographer and license, with the number of portraits it covers. */
function expectedRows(people) {
  const rows = new Map();
  for (const person of people) {
    const key = `${creditOf(person)}\n${person.credit.license}`;
    const row = rows.get(key) ?? { credit: creditOf(person), license: person.credit.license, licenseUrl: person.credit.licenseUrl, count: 0 };
    row.count += 1;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) =>
    a.credit.localeCompare(b.credit, 'en', { sensitivity: 'base' }) || a.license.localeCompare(b.license, 'en'));
}

function shownRows(html) {
  return [...html.matchAll(/<tr><td>([^<]*)<\/td><td><a href="([^"]*)"[^>]*>([^<]*)<\/a><\/td><td[^>]*>(\d+)<\/td><\/tr>/g)]
    .map(([, credit, licenseUrl, license, count]) => ({ credit: unescape(credit), license, licenseUrl, count: Number(count) }));
}

test('the credits page links to no portrait and carries no number that finds one', () => {
  for (const { id, credit } of dealt) {
    assert.ok(!page.includes(credit.sourceUrl), `${id}: the credits page links to its source`);
    const file = decodeURIComponent(credit.sourceUrl.split('/').pop());
    if (file.length > 6) assert.ok(!page.includes(file), `${id}: the credits page has its file name`);
  }
  assert.doesNotMatch(page, /commons\.wikimedia\.org\/wiki\/File:/i, 'a link to a Wikimedia Commons file page names the person');
  assert.doesNotMatch(page, /loc\.gov\/(item|pictures|resource)\//i, 'a link to a Library of Congress item names the person');
  assert.doesNotMatch(page, /LC-(DIG|USW|USF)[-\w]*\d/i, 'a Library of Congress reproduction number finds the exact photo');
  assert.doesNotMatch(body, /<img\b/i, 'a picture on the credits page would pair a face with its credit');
});

test('the credits page names nobody who is in the game', () => {
  let rest = words;
  for (const credit of new Set(dealt.map(creditOf))) rest = rest.split(credit).join(' ');
  for (const { id, name, alsoRight = [] } of dealt) {
    for (const answer of [name, ...alsoRight]) {
      const asWord = new RegExp(`(^|[^\\p{L}])${answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu');
      assert.doesNotMatch(rest, asWord, `${id}: an answer to the game is written on the credits page`);
    }
  }
});

test('the credits page gives every photographer, license and count from the list of portraits', () => {
  const fromLibrary = person => person.credit.by.includes('Library of Congress');
  const modern = dealt.filter(person => !fromLibrary(person));
  const vintage = dealt.filter(fromLibrary);
  const [modernHtml, vintageHtml] = body.split('id="attr-vintage-heading"');
  assert.ok(vintageHtml, 'the credits page has a Library of Congress section');

  assert.deepEqual(shownRows(modernHtml), expectedRows(modern), 'Wikimedia Commons rows: update public/attribution.html to match src/people.js');
  assert.deepEqual(shownRows(vintageHtml), expectedRows(vintage), 'Library of Congress rows: update public/attribution.html to match src/people.js');
  assert.ok(modernHtml.includes(`<p class="attr-count">${modern.length} photos</p>`), 'the Wikimedia Commons total is out of date');
  assert.ok(vintageHtml.includes(`<p class="attr-count">${vintage.length} photos</p>`), 'the Library of Congress total is out of date');
  assert.ok(words.includes('cropped to a 4:5 portrait'), 'the page says how the photos were changed');
});

test('no page or script in public/ links to a portrait before it has been guessed', () => {
  const pages = Object.fromEntries(readdirSync(site)
    .filter(file => /\.(html|js|css|txt|xml|json|svg)$/.test(file))
    .map(file => [file, readFileSync(new URL(file, site), 'utf8')]));
  assert.ok(pages['attribution.html'] && pages['game.js']);
  const fine = { sample: false, people: madeUp.people, files: [], privacy: '' };
  assert.deepEqual(check({ ...fine, pages }).wrong, []);

  const { id, credit } = dealt[0];
  const told = check({ ...fine, pages: { 'attribution.html': `<a href="${credit.sourceUrl}">origin</a>` } });
  assert.deepEqual(told.wrong, [`${id}: attribution.html links to the picture's source, which says who is in it.`]);
});
