// Shared evaluation report logic used by both local Node SQLite and Cloudflare Durable Object SQLite.
import { exactKey, written } from '../public/names.js';
import { whole } from './score.js';

const articleFor = name => (/^[aeiouáéíóúàèìòùâêîôûäëïöü]/i.test(name) && !/^(eu|uni|ulys|ewa)/i.test(name) ? 'an' : 'a');

const NO_GUESSES_YET = {
  active: 'Your portrait is live — waiting for the first guesses!',
  review: 'Waiting for approval. We check every photo before it goes live.',
  pending: 'Complete checkout to send your photo for approval.'
};

/** Aggregates top human guesses from voteRows (`vote = 1`), grouped by loose or exact key. */
export function summarizeTopGuesses(voteRows, { groupAccents = true, limit = 5 } = {}) {
  const totalVoters = voteRows.length;
  if (!totalVoters || !Number.isInteger(limit) || limit <= 0) return [];

  const groups = new Map();
  for (const row of voteRows) {
    const key = groupAccents ? row.loose : row.exact;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { count: 0, forms: new Map() };
      groups.set(key, bucket);
    }
    bucket.count += 1;
    const tidy = written(row.typed);
    bucket.forms.set(tidy, (bucket.forms.get(tidy) ?? 0) + 1);
  }

  return [...groups.values()]
    .map(bucket => {
      const display = [...bucket.forms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      return {
        name: display,
        percent: whole((100 * bucket.count) / totalVoters),
        count: bucket.count
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Builds the owner's live Name-Evaluation Report for a submitted portrait from its counted votes. */
export function summarizeProfileEvaluation({ profile, voteRows, groupAccents }) {
  const acceptedKeys = new Set([profile.name, ...(profile.alsoRight ?? [])].map(exactKey));
  const totalVoters = voteRows.length;
  if (!totalVoters) {
    return {
      id: profile.id,
      name: profile.name,
      alsoRight: profile.alsoRight ?? [],
      plan: profile.plan,
      status: profile.status,
      face: `/api/photo/${profile.id}.jpg`,
      guessUrl: `/guess/${profile.id}`,
      resultsUrl: `/results/${profile.id}`,
      createdAt: profile.createdAt,
      voters: 0,
      rightCount: 0,
      rightPercent: 0,
      headline: NO_GUESSES_YET[profile.status] ?? 'Evaluation paused.',
      breakdown: []
    };
  }

  const groups = new Map();
  let rightCount = 0;
  for (const row of voteRows) {
    const isRight = acceptedKeys.has(row.exact);
    if (isRight) rightCount += 1;
    const key = groupAccents ? row.loose : row.exact;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { count: 0, isRight: false, forms: new Map() };
      groups.set(key, bucket);
    }
    bucket.count += 1;
    if (isRight) bucket.isRight = true;
    const tidy = written(row.typed);
    bucket.forms.set(tidy, (bucket.forms.get(tidy) ?? 0) + 1);
  }

  const breakdown = [...groups.values()]
    .map(bucket => {
      const display = [...bucket.forms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      return {
        name: display,
        count: bucket.count,
        percent: Math.round((100 * bucket.count) / totalVoters),
        isRight: bucket.isRight
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const top = breakdown[0];
  const runnerUp = breakdown[1];
  const headline = runnerUp && runnerUp.count === top.count
    ? `Strangers are split between ${articleFor(top.name)} ${top.name} (${top.percent}%) and ${articleFor(runnerUp.name)} ${runnerUp.name} (${runnerUp.percent}%).`
    : (runnerUp
      ? `Strangers think you look most like ${articleFor(top.name)} ${top.name} (${top.percent}%), followed by ${runnerUp.name} (${runnerUp.percent}%).`
      : `100% of strangers so far think you look like ${articleFor(top.name)} ${top.name}.`);

  return {
    id: profile.id,
    name: profile.name,
    alsoRight: profile.alsoRight ?? [],
    plan: profile.plan,
    status: profile.status,
    face: `/api/photo/${profile.id}.jpg`,
    guessUrl: `/guess/${profile.id}`,
    resultsUrl: `/results/${profile.id}`,
    createdAt: profile.createdAt,
    voters: totalVoters,
    rightCount,
    rightPercent: Math.round((100 * rightCount) / totalVoters),
    headline,
    breakdown: breakdown.slice(0, 25)
  };
}
