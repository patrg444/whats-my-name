// Asks the name model once about faces of the deck, and saves what it gave in src/deck-model-names.json.
// It needs Cloudflare's wrangler, signed in to the site's account. In one terminal:
//   npx wrangler dev --config tools/name-model/wrangler.jsonc --port 8798 --ip 127.0.0.1
// and in another:
//   node tools/ask-name-model.js           asks about every face that has no answer yet
//   node tools/ask-name-model.js c01 c02   asks about these faces again
// Afterwards run node tools/build-estimates.js, which makes the lists the game shows and checks them.
// The model gets the cropped photo and whether the deck says woman or man, never a name. A face costs about 48 of the
// account's daily "neurons". Only ids and the names the model gave are printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WORKERS_AI_MODELS } from '../src/ai.js';
import { madeUp } from '../src/people.js';

const FILE = fileURLToPath(new URL('../src/deck-model-names.json', import.meta.url));
const WORKER = `http://127.0.0.1:${process.env.PORT ?? 8798}/`;
const again = process.argv.slice(2);
const { faces } = JSON.parse(readFileSync(FILE, 'utf8'));

/** One face on each line, so that a change shows which face it is about. */
const fileText = () => `{\n  "model": ${JSON.stringify(WORKERS_AI_MODELS[0])},\n  "faces": {\n${Object.entries(faces).map(([id, names]) => `    ${JSON.stringify(id)}: ${JSON.stringify(names)}`).join(',\n')}\n  }\n}\n`;

for (const { id, gender, face } of madeUp.people) {
  if (again.length ? !again.includes(id) : faces[id]) continue;
  if (gender !== 'f' && gender !== 'm') {
    console.log(`${id}: the deck doesn't say woman or man, so the model isn't asked.`);
    continue;
  }
  const photo = readFileSync(fileURLToPath(new URL(`../public${face}`, import.meta.url)));
  const answer = await fetch(WORKER, { method: 'POST', headers: { 'X-Names': gender === 'f' ? 'women' : 'men', 'Content-Type': 'image/jpeg' }, body: photo })
    .then(response => (response.ok ? response.json() : null), () => null);
  if (!answer?.top) {
    console.log(`${id}: no answer. Is the worker running? See the top of this file.`);
    process.exitCode = 1;
    continue;
  }
  faces[id] = answer.top.map(({ name, score }) => [name, score]);
  writeFileSync(FILE, fileText());
  console.log(`${id}: ${faces[id].map(([name, score]) => `${name} ${score}`).join(', ')}`);
}
