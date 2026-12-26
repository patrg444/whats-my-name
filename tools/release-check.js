// Says what still has to change before the site can go live, and fails while there is anything. Run it with: tools/run.sh node tools/release-check.js
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exactKey, looseKey } from '../public/names.js';

/** People are named by their id only, so that no real name ends up in a log. */
export function check({ sample, people, files, privacy }) {
  const wrong = [], look = [], dealt = people.filter(({ cleared }) => cleared === true);
  if (sample) wrong.push('The people are made up.');
  if (files.some(file => /(^|\/)sample-/.test(file))) wrong.push('There are made-up faces in public/.');
  if (!dealt.length) wrong.push('Nobody is cleared, so there is nobody to guess at.');
  if (new Set(people.map(({ id }) => id)).size < people.length) wrong.push('Two people have the same id.');
  if (/data-missing/.test(privacy)) wrong.push('The privacy page has no contact yet.');
  for (const { id, name, alsoRight, face, alt } of dealt) {
    const keys = [name, ...(alsoRight ?? [])].map(exactKey);
    if (keys.some(key => looseKey(`${id} ${face} ${alt}`).includes(looseKey(key)))) wrong.push(`${id}: the id, the picture's file name or its description gives the name away.`);
    if (keys.some(key => !keys.includes(looseKey(key)))) look.push(`${id}: typed without its accents, the name counts as wrong. List that spelling too if it should be right.`);
  }
  return { wrong, look };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { madeUp } = await import('../src/people.js'), site = new URL('../public/', import.meta.url);
  const { wrong, look } = check({ ...madeUp, files: readdirSync(site, { recursive: true }), privacy: readFileSync(new URL('privacy.html', site), 'utf8') });
  if (look.length) console.log(`Worth a look:\n${look.map(line => `- ${line}`).join('\n')}\n`);
  console.log(wrong.length ? `Not ready to go live:\n${wrong.map(line => `- ${line}`).join('\n')}` : 'Nothing made up or unfinished was found.');
  process.exitCode = wrong.length ? 1 : 0;
}
