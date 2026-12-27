// Says what still has to change before the site can go live, and fails while there is anything. Run it with: tools/run.sh node tools/release-check.js
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exactKey, looseKey } from '../public/names.js';

function parseJsonc(raw) {
  if (typeof raw !== 'string') return raw;
  const stripped = raw.replace(/\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g, (match, comment) => (comment ? '' : match));
  return JSON.parse(stripped);
}

/** People are named by their id only, so that no real name ends up in a log. */
export function check({ sample, people, files, privacy, wrangler, workerJs, gameJs, pages = {} }) {
  const wrong = [], look = [], dealt = people.filter(({ cleared }) => cleared === true);
  if (sample) wrong.push('The people are made up.');
  if (files.some(file => /(^|\/)sample-/.test(file))) wrong.push('There are made-up faces in public/.');
  if (files.some(file => /(^|\/)ai-priors\.json$/i.test(file))) wrong.push('AI priors must not be placed in public/.');
  if (!dealt.length) wrong.push('Nobody is cleared, so there is nobody to guess at.');
  if (new Set(people.map(({ id }) => id)).size < people.length) wrong.push('Two people have the same id.');
  if (/data-missing/.test(privacy)) wrong.push('The privacy page has no contact yet.');
  for (const { id, name, alsoRight, face, alt } of dealt) {
    const keys = [name, ...(alsoRight ?? [])].map(exactKey);
    if (keys.some(key => looseKey(`${id} ${face} ${alt}`).includes(looseKey(key)))) wrong.push(`${id}: the id, the picture's file name or its description gives the name away.`);
    if (keys.some(key => !keys.includes(looseKey(key)))) look.push(`${id}: typed without its accents, the name counts as wrong. List that spelling too if it should be right.`);
  }
  // A picture's source page says who is in it, so the site may only send that link once the picture has been guessed.
  for (const { id, credit } of dealt) {
    if (!credit?.sourceUrl) continue;
    for (const [file, text] of Object.entries(pages)) {
      if (text.includes(credit.sourceUrl)) wrong.push(`${id}: ${file} links to the picture's source, which says who is in it.`);
    }
  }
  if (wrangler !== undefined) {
    try {
      const config = parseJsonc(wrangler);
      if (config?.workers_dev !== false) wrong.push('wrangler.jsonc must set "workers_dev": false.');
      for (const secret of ['REVIEW_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_SECRET_KEY', 'REVIEW_WEBHOOK_URL', 'REVIEW_EMAIL_TO']) if (config?.vars?.[secret]) wrong.push(`${secret} is in wrangler.jsonc, where anyone who reads the project can see it. Store it with: npx wrangler secret put ${secret}`);
      const { SUPPORT_LINK: support } = config?.vars ?? {};
      if (support && (!/^https:\/\/\S+\.\S+$/.test(support) || /example|your-?(?:name|page|handle)/i.test(support))) wrong.push('SUPPORT_LINK in wrangler.jsonc is not the address of a real page. Without a page yet, leave it empty.');
      else if (support && !/coffee/i.test(privacy ?? '')) wrong.push('SUPPORT_LINK in wrangler.jsonc is set, but privacy.html does not say yet what happens on that page.');
    } catch {
      wrong.push('wrangler.jsonc is not valid JSONC.');
    }
  }
  if (workerJs !== undefined && /\.workers\.dev\b/.test(workerJs)) {
    wrong.push('src/worker.js must not contain .workers.dev redirect hacks.');
  }
  if (gameJs !== undefined && /\.workers\.dev\b/.test(gameJs)) {
    wrong.push('public/game.js must not contain .workers.dev redirect hacks.');
  }
  return { wrong, look };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { madeUp } = await import('../src/people.js');
  const root = new URL('../', import.meta.url);
  const site = new URL('public/', root);
  const { wrong, look } = check({
    ...madeUp,
    files: readdirSync(site, { recursive: true }),
    pages: Object.fromEntries(readdirSync(site)
      .filter(file => /\.(html|js|css|txt|xml|json|svg)$/.test(file))
      .map(file => [file, readFileSync(new URL(file, site), 'utf8')])),
    privacy: readFileSync(new URL('privacy.html', site), 'utf8'),
    wrangler: readFileSync(new URL('wrangler.jsonc', root), 'utf8'),
    workerJs: readFileSync(new URL('src/worker.js', root), 'utf8'),
    gameJs: readFileSync(new URL('game.js', site), 'utf8')
  });
  // The scores that a face starts with, before the real guesses are added: saved for every face, and only names of its own gender.
  const { FILE, modelAnswers, problems } = await import('./build-estimates.js');
  wrong.push(...problems({ people: madeUp.people, saved: JSON.parse(readFileSync(FILE, 'utf8')), answers: modelAnswers() }));
  if (look.length) console.log(`Worth a look:\n${look.map(line => `- ${line}`).join('\n')}\n`);
  console.log(wrong.length ? `Not ready to go live:\n${wrong.map(line => `- ${line}`).join('\n')}` : 'Nothing made up or unfinished was found.');
  process.exitCode = wrong.length ? 1 : 0;
}
