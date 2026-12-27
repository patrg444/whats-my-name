// The release check passes on the live Wiki portrait deck and stops anything made up, missing or leaking a name.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { check } from '../tools/release-check.js';

const person = { id: 'p1', cleared: true, name: 'Brelka', alsoRight: [], face: '/faces/a1.jpg', alt: 'Someone in a red coat' };
const fine = { sample: false, people: [person], files: ['index.html', 'faces/a1.jpg'], privacy: '<p>Write to us.</p>' };
const cleanInfra = {
  wrangler: JSON.stringify({ name: 'whats-my-name', workers_dev: false, vars: { SUPPORT_LINK: '' } }),
  workerJs: 'export default { fetch(req) { return new Response("ok"); } };',
  gameJs: 'console.log("normal url");'
};

test('the site as it is now passes the live release check with zero warnings or blockers', () => {
  const publicDir = new URL('../public/', import.meta.url);
  for (const asset of ['evaluate.html', 'evaluate.js', 'results.html', 'results.js', 'community.css', 'daily-ui.js', 'attribution.html', 'privacy.html', 'consent.js']) {
    assert.equal(existsSync(new URL(asset, publicDir)), true, `missing expected public asset: ${asset}`);
  }
  for (const removed of ['guess.html', 'guess.js', 'preview-portrait.svg']) {
    assert.equal(existsSync(new URL(removed, publicDir)), false, `${removed} must not ship in public/`);
  }
  const files = readdirSync(publicDir, { recursive: true });
  assert.equal(files.some(file => /(^|\/)sample-/.test(file)), false);
  for (const file of files.filter(f => /\.(html|js)$/.test(f))) {
    const text = readFileSync(new URL(file, publicDir), 'utf8');
    assert.equal(/friend link|Placement tier|Free Community Share|Unlimited Profile Pass/i.test(text), false, `${file} must not contain removed tier or friend-link copy`);
    assert.equal(/\$\d|\d ?(?:dollars|USD)|stripe\.com|checkout/i.test(text), false, `${file} must not ask for money: playing and sending a photo are free`);
  }

  const { status, stdout } = spawnSync(process.execPath, ['tools/release-check.js'], { encoding: 'utf8' });
  assert.equal(status, 0, stdout);
  assert.ok(stdout.includes('Nothing made up or unfinished was found.'), stdout);
});

test('each thing that is made up, missing or gives a name away is enough to stop it, and missing unaccented aliases are noted', () => {
  assert.deepEqual(check(fine), { wrong: [], look: [] });
  assert.deepEqual(check({
    ...fine,
    ...cleanInfra,
    files: [...fine.files, 'results.html', 'results.js', 'community.css', 'daily-ui.js', 'attribution.html']
  }), { wrong: [], look: [] });
  const { alsoRight: _, ...withoutAlsoRight } = person;
  assert.deepEqual(check({ ...fine, people: [withoutAlsoRight] }), { wrong: [], look: [] });
  const accentedOnly = { ...person, name: 'Kóvrik', alsoRight: [] };
  assert.equal(check({ ...fine, people: [accentedOnly] }).look.length, 1);
  const accentedWithAlias = { ...person, name: 'Kóvrik', alsoRight: ['Kovrik'] };
  assert.deepEqual(check({ ...fine, people: [accentedWithAlias] }), { wrong: [], look: [] });
  // The button for Buy Me a Coffee needs a real page, and the privacy page has to say what happens there.
  const support = (link, privacy) => check({ ...fine, ...cleanInfra, ...(privacy && { privacy }), wrangler: JSON.stringify({ workers_dev: false, vars: { SUPPORT_LINK: link } }) });
  for (const none of [undefined, '']) assert.deepEqual(support(none), { wrong: [], look: [] });
  assert.deepEqual(support('https://buymeacoffee.com/somebody', '<p>Buy Me a Coffee has its own page.</p>'), { wrong: [], look: [] });
  assert.match(support('https://buymeacoffee.com/somebody').wrong.join(), /privacy\.html/);
  for (const link of ['buymeacoffee.com/somebody', 'http://buymeacoffee.com/somebody', 'https://buymeacoffee.com/yourname', 'https://example.com']) assert.match(support(link, 'coffee').wrong.join(), /not the address of a real page/, link);
  for (const change of [
    { sample: true }, { files: ['faces/sample-3.svg'] }, { files: ['ai-priors.json'] }, { files: ['data/ai-priors.json'] },
    { privacy: '<span data-missing>' }, { people: [] }, { people: [{ ...person, cleared: undefined }] }, { people: [person, person] },
    { people: [{ ...person, face: '/faces/brelka.jpg' }] }, { people: [{ ...person, alt: 'BRÉLKA in a red coat' }] }, { people: [{ ...person, alsoRight: ['Red'] }] },
    { ...cleanInfra, wrangler: JSON.stringify({ workers_dev: true }) },
    { ...cleanInfra, wrangler: JSON.stringify({ workers_dev: false, vars: { REVIEW_WEBHOOK_URL: 'https://hooks.example.test/secret' } }) },
    { ...cleanInfra, wrangler: JSON.stringify({ workers_dev: false, vars: { STRIPE_SECRET_KEY: 'sk_test_123' } }) },
    { ...cleanInfra, wrangler: '{}' },
    { ...cleanInfra, wrangler: '{bad json' },
    { ...cleanInfra, workerJs: "if (url.hostname.endsWith('.workers.dev')) return Response.redirect('https://namemyface.com');" },
    { ...cleanInfra, gameJs: "if (location.hostname.endsWith('.workers.dev')) location.replace('https://namemyface.com');" }
  ]) assert.equal(check({ ...fine, ...change }).wrong.length, 1, JSON.stringify(change));
});

test('the site says AI in one place only: one line of small print on the privacy page', () => {
  const site = new URL('../public/', import.meta.url), said = {};
  for (const file of readdirSync(site).filter(one => /\.(html|js|css|txt|xml|svg)$/.test(one))) {
    const found = readFileSync(new URL(file, site), 'utf8').match(/\bAI\b|\bML\b|artificial intelligence|machine.learning|calibrat|(?:ai|ml)-consent/gi);
    if (found) said[file] = found;
  }
  assert.deepEqual(said, { 'privacy.html': ['AI'] });
});

test('no public/*.html, public/*.js, or src/*.js file contains an em dash (\\u2014)', () => {
  const rootDir = new URL('../', import.meta.url);
  const targets = [
    ...readdirSync(new URL('public/', rootDir)).filter(f => /\.(html|js)$/.test(f)).map(f => `public/${f}`),
    ...readdirSync(new URL('src/', rootDir)).filter(f => /\.js$/.test(f)).map(f => `src/${f}`)
  ];
  assert.ok(targets.some(f => f.startsWith('public/') && f.endsWith('.html')));
  assert.ok(targets.some(f => f.startsWith('public/') && f.endsWith('.js')));
  assert.ok(targets.some(f => f.startsWith('src/') && f.endsWith('.js')));

  const offenders = targets.filter(rel => readFileSync(new URL(rel, rootDir), 'utf8').includes('\u2014'));
  assert.deepEqual(offenders, [], `files still containing em dash (\\u2014): ${offenders.join(', ')}`);

  for (const rel of ['src/worker.js', 'src/app.js', 'src/evaluation.js', 'src/review.js', 'src/score.js', 'src/daily.js', 'src/passes.js', 'src/settings.js', 'src/stripe.js']) {
    const src = readFileSync(new URL(rel, rootDir), 'utf8');
    assert.equal(/['"]node:[^'"]+['"]/.test(src), false, `${rel} must not import node:* modules`);
  }
});
