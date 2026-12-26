// The two things the page asks for: who is in the game, and what a guess gets.
import { isName, written } from '../public/names.js';
import { whole } from './score.js';

const LONGEST_GUESS = 40, LONGEST_REQUEST = 1_000;

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }
});

export function createApp({ people: all, sample, votes, settings: { minVotes, groupAccents, guessesBy } }) {
  const people = all.filter(({ cleared }) => cleared === true);
  // The page has this before any guess. Every field is picked by name, so nothing else about a person can come along.
  const everyone = { sample, people: people.map(({ id, face, alt, width, height }) => ({ id, face, alt, width, height })) };

  async function guess(request) {
    // Other websites can make a visitor's browser send plain text or a form here, but not JSON. So they cannot vote for their visitors.
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_REQUEST) return json({ error: 'Too long.' }, 413);
    let asked = null;
    try { asked = JSON.parse(text); } catch { /* handled below */ }
    const { person: id, player, guess: typed } = asked ?? {};
    if (typeof typed !== 'string' || typed.length > LONGEST_GUESS || !isName(typed)) return json({ error: 'No name.' }, 400);
    if (typeof player !== 'string' || !/^[0-9a-f]{32}$/.test(player)) return json({ error: 'No player.' }, 400);
    const person = people.find(one => one.id === id);
    if (!person) return json({ error: 'Nobody by that id.' }, 404);
    const { right, score } = votes.take({ person, player, by: guessesBy, typed, groupAccents, minVotes });
    return json({ guess: written(typed), name: person.name, right, score: whole(score), ...(person.credit && { credit: person.credit }) });
  }

  const routes = { '/api/people': [['GET', 'HEAD'], () => json(everyone)], '/api/guess': [['POST'], guess] };

  return async request => {
    const [methods, reply] = routes[new URL(request.url).pathname] ?? [];
    if (!reply) return json({ error: 'Not found.' }, 404);
    if (!methods.includes(request.method)) return json({ error: `${methods.join(', ')} only.` }, 405, { Allow: methods.join(', ') });
    const response = await reply(request);
    if (request.method !== 'HEAD') return response;
    await response.body?.cancel();
    return new Response(null, { status: response.status, headers: response.headers });
  };
}
