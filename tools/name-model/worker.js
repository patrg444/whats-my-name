// A worker for this computer only: tools/ask-name-model.js sends it one face of the deck at a time, and it asks the
// name model exactly as the site does for an approved photo (src/ai.js). It answers nobody but this computer.
import { ensureProfileAiPriors } from '../../src/ai.js';

const HERE = new Set(['127.0.0.1', 'localhost', '[::1]']);

export default {
  async fetch(request, env) {
    if (!HERE.has(new URL(request.url).hostname)) return new Response('Only on the computer it runs on.', { status: 403 });
    if (request.method !== 'POST') return new Response('ready');
    const gender = { women: 'f', men: 'm' }[request.headers.get('X-Names')] ?? null;
    const found = await ensureProfileAiPriors({ ai: env.AI, imageBytes: new Uint8Array(await request.arrayBuffer()), gender });
    return Response.json({ top: found?.top ?? null });
  }
};
