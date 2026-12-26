// Offline exporter for consented portraits and real pre-reveal, first-exposure human guesses.
// Hashes owner/billing/player tokens with SHA-256 so raw secret keys never leave SQLite.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openVotes } from '../src/votes.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function parseArgs(argv) {
  const opts = {
    db: join(ROOT, 'data/guesses.db'),
    minVotes: 30,
    out: null,
    salt: null,
    saltFile: null
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--db' && argv[i + 1]) opts.db = argv[++i];
    else if (arg === '--min-votes' && argv[i + 1]) opts.minVotes = Math.max(1, Number.parseInt(argv[++i], 10) || 30);
    else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (arg === '--salt' && argv[i + 1]) opts.salt = argv[++i];
    else if (arg === '--salt-file' && argv[i + 1]) opts.saltFile = argv[++i];
  }
  return opts;
}

export function resolveExportSalt({ db, salt = null, saltFile = null } = {}) {
  if (typeof salt === 'string') {
    const trimmed = salt.trim();
    if (!trimmed) throw new Error('--salt must not be empty.');
    return trimmed;
  }
  const resolvedPath = saltFile ?? join(dirname(db), '.ml-export-salt');
  if (existsSync(resolvedPath)) {
    const stored = readFileSync(resolvedPath, 'utf8').trim();
    if (!stored) throw new Error(`Export salt file is empty: ${resolvedPath}`);
    return stored;
  }
  const generated = randomBytes(16).toString('hex');
  mkdirSync(dirname(resolvedPath), { recursive: true });
  writeFileSync(resolvedPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  chmodSync(resolvedPath, 0o600);
  return generated;
}

export function exportConsentedSnapshot(votes, { minVotes = 30, hashSalt = randomBytes(16).toString('hex') } = {}) {
  const hashToken = (namespace, value) => {
    if (!value) return null;
    return `${namespace}_${createHash('sha256').update(`${hashSalt}:${namespace}:${value}`).digest('hex').slice(0, 24)}`;
  };

  const raw = votes.consentedCalibrationDataset({ minVotes });
  const portraits = raw.portraits.map(p => ({
    portrait_id: p.id,
    created_at: p.created_at ?? p.createdAt,
    owner_key_hash: hashToken('own', p.ownerToken),
    owner_player_hash: hashToken('plr', p.ownerToken),
    stripe_customer_hash: hashToken('cus', p.stripeCustomerId),
    stripe_subscription_hash: hashToken('sub', p.stripeSubscriptionId),
    self_reported_name: p.name,
    also_right: p.alsoRight,
    consent: {
      opted_in: true,
      consent_version: p.mlConsentVersion,
      consented_at: p.mlConsentedAt,
      adult_18_plus: true,
      own_photo_attested: true,
      offline_ml_scope: true
    },
    image_byte_length: p.imageByteLength,
    first_exposure_guess_count: p.firstExposureGuessCount,
    meets_min_votes: p.meetsMinVotes,
    guesses: p.guesses.map(g => ({
      number: g.number,
      guessed_at: g.time,
      player_hash: hashToken('plr', g.player),
      typed: g.typed,
      exact: g.exact,
      loose: g.loose
    }))
  }));

  return {
    exported_at: new Date().toISOString(),
    consent_version: raw.consentVersion,
    min_votes_threshold: raw.minVotes,
    total_consented_portraits: raw.totalConsentedPortraits,
    eligible_portraits_at_min_votes: raw.eligiblePortraitsAtMinVotes,
    ready_for_held_out_calibration: raw.eligiblePortraitsAtMinVotes >= 40,
    portraits
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.db)) {
    console.log(`No local SQLite database at ${opts.db} yet (0 consented portraits collected so far).`);
    process.exit(0);
  }
  const hashSalt = resolveExportSalt(opts);
  const votes = openVotes(opts.db);
  try {
    const snapshot = exportConsentedSnapshot(votes, { minVotes: opts.minVotes, hashSalt });
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify({
      consent_version: snapshot.consent_version,
      min_votes_threshold: snapshot.min_votes_threshold,
      total_consented_portraits: snapshot.total_consented_portraits,
      eligible_portraits_at_min_votes: snapshot.eligible_portraits_at_min_votes,
      ready_for_held_out_calibration: snapshot.ready_for_held_out_calibration,
      ...(opts.out ? { written_to: opts.out } : {})
    }, null, 2));
  } finally {
    votes.close();
  }
}
