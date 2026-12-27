// Shared evaluation report logic used by both local Node SQLite and Cloudflare Durable Object SQLite.
import { exactKey, written } from '../public/names.js';
import { listedGuesses } from './estimate.js';
import { whole } from './score.js';

export const ML_CONSENT_VERSION = 'wmn-ml-optin-v1';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const SHA256_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
];

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

/** Pure-JS synchronous FIPS 180-4 SHA-256 hex digest (Worker-safe without node:crypto). */
export function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = bytes.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const hash = SHA256_INIT.slice();
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  return hash.map(word => word.toString(16).padStart(8, '0')).join('');
}

const articleFor = name => (/^[aeiouáéíóúàèìòùâêîôûäëïöü]/i.test(name) && !/^(eu|uni|ulys|ewa)/i.test(name) ? 'an' : 'a');

const NO_GUESSES_YET = {
  active: 'Your portrait is live, waiting for the first guesses!',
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
  const mlConsent = Boolean(profile.mlConsent);
  const mlFields = {
    mlConsent,
    mlConsentVersion: mlConsent ? (profile.mlConsentVersion || ML_CONSENT_VERSION) : null,
    mlConsentedAt: profile.mlConsentedAt ?? null,
    mlConsentRevokedAt: profile.mlConsentRevokedAt ?? null
  };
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
      ...mlFields,
      voters: 0,
      rightCount: 0,
      rightPercent: 0,
      headline: NO_GUESSES_YET[profile.status] ?? 'Evaluation paused.',
      breakdown: [],
      unlisted: 0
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

  const breakdown = listedGuesses(profile, [...groups.values()]
    .map(bucket => {
      const display = [...bucket.forms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      return {
        name: display,
        count: bucket.count,
        percent: Math.round((100 * bucket.count) / totalVoters),
        isRight: bucket.isRight
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)));

  /** Guesses that count but are not listed: see listedGuesses. */
  const unlisted = totalVoters - breakdown.reduce((sum, { count }) => sum + count, 0);

  const top = breakdown[0];
  const runnerUp = breakdown[1];
  const headline = !top ? 'No clear name yet.' : runnerUp && runnerUp.count === top.count
    ? `Strangers are split between ${articleFor(top.name)} ${top.name} (${top.percent}%) and ${articleFor(runnerUp.name)} ${runnerUp.name} (${runnerUp.percent}%).`
    : (runnerUp
      ? `Strangers think you look most like ${articleFor(top.name)} ${top.name} (${top.percent}%), followed by ${runnerUp.name} (${runnerUp.percent}%).`
      : `${top.percent}% of strangers so far think you look like ${articleFor(top.name)} ${top.name}.`);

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
    ...mlFields,
    voters: totalVoters,
    rightCount,
    rightPercent: Math.round((100 * rightCount) / totalVoters),
    headline,
    breakdown: breakdown.slice(0, 25),
    unlisted
  };
}
