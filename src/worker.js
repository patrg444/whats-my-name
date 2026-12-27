// Cloudflare Worker + SQLite-backed Durable Object entrypoint.
// Serves static assets from public/ via env.ASSETS and scores/persists guesses, daily runs & photo evaluations in one SQLite Durable Object.
import { exactKey, looseKey } from '../public/names.js';
import { createApp } from './app.js';
import { buildDailyStatsResponse } from './daily.js';
import { ML_CONSENT_VERSION, sha256Hex, summarizeProfileEvaluation, summarizeTopGuesses } from './evaluation.js';
import { ACTIVE_PASS, END_PASS, PASS_SETUP, START_PASS } from './passes.js';
import { madeUp } from './people.js';
import { ML_TOMBSTONE_SETUP, REVIEW_SETUP, initMlTombstones, reviewStore } from './review.js';
import { SCORED, score } from './score.js';
import { readSettings } from './settings.js';

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin'
};

export function openDurableVotes(storage) {
  storage.sql.exec(`CREATE TABLE IF NOT EXISTS guesses (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL,
    person TEXT NOT NULL,
    player TEXT NOT NULL,
    guessed_by TEXT NOT NULL,
    typed TEXT NOT NULL,
    exact TEXT NOT NULL,
    loose TEXT NOT NULL,
    vote INTEGER NOT NULL,
    is_right INTEGER NOT NULL,
    score REAL,
    score_source TEXT
  )`);
  const guessCols = storage.sql.exec('PRAGMA table_info(guesses)').toArray();
  if (!guessCols.some(col => col.name === 'score_source')) {
    storage.sql.exec('ALTER TABLE guesses ADD COLUMN score_source TEXT');
  }
  storage.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_vote_each ON guesses (person, player) WHERE vote = 1');

  storage.sql.exec(`CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    owner_token TEXT NOT NULL,
    name TEXT NOT NULL,
    also_right TEXT NOT NULL DEFAULT '[]',
    plan TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    image_jpeg BLOB NOT NULL,
    stripe_session_id TEXT,
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    ai_priors TEXT,
    ml_consent INTEGER NOT NULL DEFAULT 0,
    ml_consent_version TEXT,
    ml_consented_at TEXT,
    ml_consent_revoked_at TEXT,
    gender TEXT
  )`);
  const profileCols = storage.sql.exec('PRAGMA table_info(profiles)').toArray();
  if (!profileCols.some(col => col.name === 'ai_priors')) {
    storage.sql.exec('ALTER TABLE profiles ADD COLUMN ai_priors TEXT');
  }
  if (!profileCols.some(col => col.name === 'gender')) {
    storage.sql.exec('ALTER TABLE profiles ADD COLUMN gender TEXT');
  }
  if (!profileCols.some(col => col.name === 'ml_consent')) {
    storage.sql.exec('ALTER TABLE profiles ADD COLUMN ml_consent INTEGER NOT NULL DEFAULT 0');
  }
  if (!profileCols.some(col => col.name === 'ml_consent_version')) {
    storage.sql.exec('ALTER TABLE profiles ADD COLUMN ml_consent_version TEXT');
  }
  if (!profileCols.some(col => col.name === 'ml_consented_at')) {
    storage.sql.exec('ALTER TABLE profiles ADD COLUMN ml_consented_at TEXT');
  }
  if (!profileCols.some(col => col.name === 'ml_consent_revoked_at')) {
    storage.sql.exec('ALTER TABLE profiles ADD COLUMN ml_consent_revoked_at TEXT');
  }
  storage.sql.exec('CREATE INDEX IF NOT EXISTS profiles_owner_idx ON profiles (owner_token)');
  storage.sql.exec('CREATE INDEX IF NOT EXISTS profiles_status_idx ON profiles (status)');
  const runAll = (query, ...values) => storage.sql.exec(query, ...values).toArray();
  for (const statement of ML_TOMBSTONE_SETUP) storage.sql.exec(statement);
  initMlTombstones({ all: runAll });
  for (const statement of [...PASS_SETUP, ...REVIEW_SETUP]) storage.sql.exec(statement);

  const activePass = ownerToken => storage.sql.exec(ACTIVE_PASS, ownerToken).toArray()[0] ?? null;

  storage.sql.exec(`CREATE TABLE IF NOT EXISTS daily_runs (
    date TEXT NOT NULL,
    mode TEXT NOT NULL,
    player TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    guessed_count INTEGER NOT NULL,
    skipped_count INTEGER NOT NULL,
    right_count INTEGER NOT NULL,
    vote_scored_count INTEGER NOT NULL,
    avg_vote_share INTEGER,
    PRIMARY KEY (date, mode, player)
  )`);
  storage.sql.exec('CREATE INDEX IF NOT EXISTS daily_runs_date_mode_idx ON daily_runs (date, mode)');

  /** The answer to woman or man as it is stored and read back: 'f', 'm', or null for a photo that came without one. */
  const askedGender = value => (value === 'f' || value === 'm' ? value : null);
  const parseStoredAiPriors = raw => {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  return {
    ...reviewStore({ all: runAll, transaction: work => storage.transactionSync(work) }),

    /** As in src/votes.js: `shown` may give the score the player is shown, and the row keeps that one. */
    take({ person, player, by, typed, groupAccents, minVotes, shown = null }) {
      const exact = exactKey(typed), loose = looseKey(typed);
      return storage.transactionSync(() => {
        const col = groupAccents ? 'loose' : 'exact';
        const key = groupAccents ? loose : exact;
        const [row] = storage.sql.exec(
          `SELECT COUNT(*) AS voters, COALESCE(SUM(${col} = ?), 0) AS same
           FROM guesses WHERE vote = 1 AND person = ? AND player <> ?`,
          key, person.id, player
        ).toArray();
        const voters = Number(row?.voters ?? 0), same = Number(row?.same ?? 0);
        const result = { ...score({ person, guess: typed, voters, same, minVotes, groupAccents }), ...shown?.() };
        const alreadyVoted = storage.sql.exec(
          'SELECT 1 AS yes FROM guesses WHERE vote = 1 AND person = ? AND player = ? LIMIT 1',
          person.id, player
        ).toArray().length > 0;
        const isSelf = Boolean(person.ownerToken && person.ownerToken === player);
        const vote = by === 'player' && !isSelf && !alreadyVoted;
        storage.sql.exec(
          `INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score, score_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          new Date().toISOString(), person.id, player, by, typed, exact, loose, Number(vote), Number(result.right), result.score, result.source
        );
        return result;
      });
    },

    topGuesses({ personId, player, groupAccents = true, limit = 5 }) {
      const voteRows = storage.sql.exec(
        'SELECT typed, exact, loose FROM guesses WHERE vote = 1 AND person = ? AND player <> ?',
        personId, player
      ).toArray();
      return summarizeTopGuesses(voteRows, { groupAccents, limit });
    },

    createProfileDraft({ id, ownerToken, name, alsoRight, gender = null, plan, imageBytes, status = 'pending', aiPriors = null, mlConsent = false, mlConsentVersion = ML_CONSENT_VERSION }) {
      const now = new Date().toISOString();
      const optedIn = mlConsent === true;
      storage.sql.exec(
        `INSERT INTO profiles (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, ai_priors, ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at, gender)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        id, now, now, ownerToken, name, JSON.stringify(alsoRight), plan, status,
        imageBytes.buffer.slice(imageBytes.byteOffset, imageBytes.byteOffset + imageBytes.byteLength),
        aiPriors ? JSON.stringify(aiPriors) : null,
        optedIn ? 1 : 0,
        optedIn ? mlConsentVersion : null,
        optedIn ? now : null,
        askedGender(gender)
      );
      return { id, status, createdAt: now, mlConsent: optedIn, mlConsentVersion: optedIn ? mlConsentVersion : null };
    },

    /** The photo that is live stays live until this one is approved. */
    swapSubscriberPhoto({ ownerToken, newId, name, alsoRight, gender = null, imageBytes, aiPriors = null, mlConsent = false, mlConsentVersion = ML_CONSENT_VERSION }) {
      const pass = activePass(ownerToken);
      if (!pass) return null;
      const now = new Date().toISOString();
      const optedIn = mlConsent === true;
      const customerRow = storage.sql.exec(
        `SELECT stripe_customer_id FROM profiles
         WHERE stripe_subscription_id = ? AND stripe_customer_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
        pass.subscription_id
      ).toArray()[0] ?? null;
      const stripeCustomerId = customerRow?.stripe_customer_id ?? null;
      storage.sql.exec(
        `INSERT INTO profiles (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, stripe_customer_id, stripe_subscription_id, ai_priors, ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at, gender)
         VALUES (?, ?, ?, ?, ?, ?, 'monthly', 'review', ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        newId, now, now, ownerToken, name, JSON.stringify(alsoRight),
        imageBytes.buffer.slice(imageBytes.byteOffset, imageBytes.byteOffset + imageBytes.byteLength),
        stripeCustomerId,
        pass.subscription_id,
        aiPriors ? JSON.stringify(aiPriors) : null,
        optedIn ? 1 : 0,
        optedIn ? mlConsentVersion : null,
        optedIn ? now : null,
        askedGender(gender)
      );
      return { id: newId, status: 'review', mlConsent: optedIn, mlConsentVersion: optedIn ? mlConsentVersion : null };
    },

    /** Only a photo still waiting for payment moves on: Stripe can repeat a notice, and that must not bring back one that was swapped out or cancelled. */
    markPaid({ id, sessionId, customerId = null, subscriptionId = null }) {
      const waiting = storage.sql.exec(`SELECT id FROM profiles WHERE id = ? AND status = 'pending'`, id).toArray().length > 0;
      const now = new Date().toISOString();
      storage.sql.exec(
        `UPDATE profiles
         SET status = 'review', updated_at = ?, stripe_session_id = ?, stripe_customer_id = COALESCE(?, stripe_customer_id), stripe_subscription_id = COALESCE(?, stripe_subscription_id)
         WHERE id = ? AND status = 'pending'`,
        now, sessionId, customerId, subscriptionId, id
      );
      if (subscriptionId) storage.sql.exec(START_PASS, subscriptionId, now, now, id);
      return waiting;
    },

    hasActivePass: ownerToken => Boolean(activePass(ownerToken)),

    /** The subscription is over: the pass ends, and its photos are paused, live or still waiting for approval. */
    pauseSubscription(subscriptionId) {
      if (!subscriptionId) return false;
      const now = new Date().toISOString();
      storage.sql.exec(END_PASS, now, subscriptionId);
      storage.sql.exec(`UPDATE profiles SET status = 'paused', updated_at = ? WHERE stripe_subscription_id = ? AND status IN ('active', 'review', 'quarantined')`, now, subscriptionId);
      return true;
    },

    profileStatus(id) {
      const rows = storage.sql.exec('SELECT status FROM profiles WHERE id = ? LIMIT 1', id).toArray();
      return rows.length ? rows[0].status : null;
    },

    profilePlan(id) {
      const rows = storage.sql.exec('SELECT plan FROM profiles WHERE id = ? LIMIT 1', id).toArray();
      return rows.length ? rows[0].plan : null;
    },

    guessableProfile(id) {
      const rows = storage.sql.exec(
        `SELECT id, owner_token, name, also_right, gender, ai_priors FROM profiles WHERE id = ? AND status IN ('active', 'review') LIMIT 1`,
        id
      ).toArray();
      if (!rows.length) return null;
      const row = rows[0];
      return {
        id: row.id,
        ownerToken: row.owner_token,
        cleared: true,
        name: row.name,
        alsoRight: JSON.parse(row.also_right || '[]'),
        face: `/api/photo/${row.id}.jpg`,
        alt: 'Community portrait submitted for first-name evaluation',
        width: 800,
        height: 1000,
        community: true,
        gender: askedGender(row.gender),
        aiPriors: parseStoredAiPriors(row.ai_priors)
      };
    },

    isValidDailyCommunityId({ id, player, date }) {
      const statusRows = storage.sql.exec('SELECT status FROM profiles WHERE id = ? LIMIT 1', id).toArray();
      if (statusRows[0]?.status === 'active') return true;
      const guessRows = storage.sql.exec(
        'SELECT 1 AS yes FROM guesses WHERE person = ? AND player = ? AND time >= ? LIMIT 1',
        id, player, `${date}T00:00:00.000Z`
      ).toArray();
      if (guessRows.length) return true;
      return storage.sql.exec('SELECT 1 AS yes FROM photo_records WHERE id = ? LIMIT 1', id).toArray().length > 0;
    },

    /** The ones waiting for approval count too. */
    countActiveFreeProfiles(ownerToken) {
      const [row] = storage.sql.exec(
        `SELECT COUNT(*) AS count FROM profiles WHERE owner_token = ? AND plan = 'free' AND status IN ('active', 'review', 'quarantined')`,
        ownerToken
      ).toArray();
      return Number(row?.count ?? 0);
    },

    photoBytes(id) {
      const rows = storage.sql.exec('SELECT image_jpeg FROM profiles WHERE id = ?', id).toArray();
      if (!rows.length || !rows[0].image_jpeg) return null;
      return new Uint8Array(rows[0].image_jpeg);
    },

    setProfileAiPriors(id, priors) {
      const found = storage.sql.exec("SELECT id FROM profiles WHERE id = ? AND status = 'active'", id).toArray();
      if (!found.length) return false;
      storage.sql.exec(
        'UPDATE profiles SET ai_priors = ?, updated_at = ? WHERE id = ?',
        priors ? JSON.stringify(priors) : null,
        new Date().toISOString(),
        id
      );
      return true;
    },

    setProfileMlConsent({ id, ownerToken, mlConsent, mlConsentVersion = ML_CONSENT_VERSION }) {
      const found = storage.sql.exec('SELECT id FROM profiles WHERE id = ? AND owner_token = ?', id, ownerToken).toArray();
      if (!found.length) return null;
      const now = new Date().toISOString();
      const optedIn = mlConsent === true;
      if (optedIn) {
        storage.sql.exec(
          `UPDATE profiles
           SET ml_consent = 1, ml_consent_version = ?, ml_consented_at = ?, ml_consent_revoked_at = NULL, updated_at = ?
           WHERE id = ? AND owner_token = ?`,
          mlConsentVersion, now, now, id, ownerToken
        );
      } else {
        storage.sql.exec(
          `UPDATE profiles
           SET ml_consent = 0, ml_consent_revoked_at = ?, updated_at = ?
           WHERE id = ? AND owner_token = ?`,
          now, now, id, ownerToken
        );
      }
      return {
        id,
        mlConsent: optedIn,
        mlConsentVersion: optedIn ? mlConsentVersion : null,
        updatedAt: now
      };
    },

    activeProfiles() {
      return storage.sql.exec(`
        SELECT p.id, p.owner_token, p.name, p.also_right, p.plan, p.status, p.created_at, p.ai_priors, p.gender,
               (SELECT COUNT(*) FROM guesses g WHERE g.person = p.id AND g.vote = 1) AS vote_count
        FROM profiles p
        WHERE p.status = 'active'
        ORDER BY CASE WHEN p.plan IN ('single', 'monthly') THEN 0 ELSE 1 END ASC, vote_count ASC, p.created_at DESC
      `).toArray().map(row => ({
        id: row.id,
        ownerToken: row.owner_token,
        cleared: true,
        name: row.name,
        alsoRight: JSON.parse(row.also_right || '[]'),
        face: `/api/photo/${row.id}.jpg`,
        alt: 'Community portrait submitted for first-name evaluation',
        width: 800,
        height: 1000,
        community: true,
        gender: askedGender(row.gender),
        aiPriors: parseStoredAiPriors(row.ai_priors)
      }));
    },

    ownerEvaluations(ownerToken, groupAccents = true) {
      const rows = storage.sql.exec(
        `SELECT id, created_at, updated_at, name, also_right, gender, plan, status,
                ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at
         FROM profiles WHERE owner_token = ? ORDER BY created_at DESC`,
        ownerToken
      ).toArray();
      return rows.map(row => {
        const voteRows = storage.sql.exec(`SELECT typed, exact, loose FROM guesses WHERE person = ? AND vote = 1 ORDER BY number ASC`, row.id).toArray();
        return summarizeProfileEvaluation({
          profile: {
            id: row.id,
            name: row.name,
            alsoRight: JSON.parse(row.also_right || '[]'),
            gender: askedGender(row.gender),
            plan: row.plan,
            status: row.status,
            createdAt: row.created_at,
            mlConsent: Number(row.ml_consent) === 1,
            mlConsentVersion: row.ml_consent_version ?? null,
            mlConsentedAt: row.ml_consented_at ?? null,
            mlConsentRevokedAt: row.ml_consent_revoked_at ?? null
          },
          voteRows,
          groupAccents
        });
      });
    },

    consentedCalibrationDataset({ minVotes = 30 } = {}) {
      const revokedRows = storage.sql.exec(
        `SELECT owner_token, stripe_customer_id, stripe_subscription_id
         FROM profiles WHERE ml_consent_revoked_at IS NOT NULL`
      ).toArray();
      const revokedOwners = new Set();
      const revokedCustomers = new Set();
      const revokedSubs = new Set();
      for (const rev of revokedRows) {
        if (rev.owner_token) revokedOwners.add(rev.owner_token);
        if (rev.stripe_customer_id) revokedCustomers.add(rev.stripe_customer_id);
        if (rev.stripe_subscription_id) revokedSubs.add(rev.stripe_subscription_id);
      }

      const tombstoneHashes = new Set(
        storage.sql.exec('SELECT key_hash FROM ml_revoked_tombstones').toArray().map(r => r.key_hash)
      );
      const salt = storage.sql.exec("SELECT value FROM tombstone_meta WHERE key = 'ml_tombstone_salt' LIMIT 1").toArray()[0]?.value ?? '';
      if (tombstoneHashes.size > 0 && !salt) {
        throw new Error('Cannot evaluate ML revocation tombstones: ml_tombstone_salt is missing.');
      }
      const isTombstoned = (ns, val) => Boolean(val && tombstoneHashes.size > 0 && tombstoneHashes.has(sha256Hex(`${salt}:${ns}:${val}`)));

      const clusterRows = storage.sql.exec('SELECT owner_token, stripe_customer_id, stripe_subscription_id FROM profiles').toArray();
      let changed = true;
      while (changed) {
        changed = false;
        for (const r of clusterRows) {
          const hit =
            revokedOwners.has(r.owner_token) ||
            (r.stripe_customer_id && revokedCustomers.has(r.stripe_customer_id)) ||
            (r.stripe_subscription_id && revokedSubs.has(r.stripe_subscription_id)) ||
            isTombstoned('owner_token', r.owner_token) ||
            isTombstoned('stripe_customer_id', r.stripe_customer_id) ||
            isTombstoned('stripe_subscription_id', r.stripe_subscription_id);
          if (!hit) continue;
          if (r.owner_token && !revokedOwners.has(r.owner_token)) { revokedOwners.add(r.owner_token); changed = true; }
          if (r.stripe_customer_id && !revokedCustomers.has(r.stripe_customer_id)) { revokedCustomers.add(r.stripe_customer_id); changed = true; }
          if (r.stripe_subscription_id && !revokedSubs.has(r.stripe_subscription_id)) { revokedSubs.add(r.stripe_subscription_id); changed = true; }
        }
      }

      const consentedRows = storage.sql.exec(
        `SELECT p.id, p.created_at, p.updated_at, p.owner_token, p.name, p.also_right, p.plan, p.status,
                p.stripe_customer_id, p.stripe_subscription_id, p.ml_consent_version, p.ml_consented_at, length(p.image_jpeg) AS image_bytes
         FROM profiles p
         WHERE p.status IN ('active', 'paused')
           AND EXISTS (SELECT 1 FROM photo_records r WHERE r.id = p.id AND r.approved_at IS NOT NULL)
           AND p.ml_consent = 1
           AND p.ml_consent_version IS NOT NULL
           AND p.ml_consent_revoked_at IS NULL
           AND length(p.image_jpeg) > 0
         ORDER BY p.created_at ASC`
      ).toArray();

      const portraits = [];
      for (const row of consentedRows) {
        if (
          revokedOwners.has(row.owner_token) ||
          (row.stripe_customer_id && revokedCustomers.has(row.stripe_customer_id)) ||
          (row.stripe_subscription_id && revokedSubs.has(row.stripe_subscription_id))
        ) {
          continue;
        }
        const guesses = storage.sql.exec(
          `SELECT g.number, g.time, g.player, g.typed, g.exact, g.loose
           FROM guesses g
           WHERE g.person = ?
             AND g.vote = 1
             AND g.guessed_by = 'player'
             AND g.player <> ?
             AND g.number = (
               SELECT MIN(g2.number) FROM guesses g2 WHERE g2.person = g.person AND g2.player = g.player
             )
           ORDER BY g.number ASC`,
          row.id, row.owner_token
        ).toArray().map(g => ({
          number: Number(g.number),
          time: g.time,
          player: g.player,
          typed: g.typed,
          exact: g.exact,
          loose: g.loose
        }));
        portraits.push({
          id: row.id,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          ownerToken: row.owner_token,
          stripeCustomerId: row.stripe_customer_id ?? null,
          stripeSubscriptionId: row.stripe_subscription_id ?? null,
          name: row.name,
          alsoRight: JSON.parse(row.also_right || '[]'),
          plan: row.plan,
          status: row.status,
          mlConsentVersion: row.ml_consent_version,
          mlConsentedAt: row.ml_consented_at,
          imageByteLength: Number(row.image_bytes),
          firstExposureGuessCount: guesses.length,
          meetsMinVotes: guesses.length >= minVotes,
          guesses
        });
      }

      const eligiblePortraitsAtMinVotes = portraits.filter(p => p.meetsMinVotes).length;
      return {
        consentVersion: ML_CONSENT_VERSION,
        minVotes,
        totalConsentedPortraits: portraits.length,
        eligiblePortraitsAtMinVotes,
        revokedTombstoneCount: tombstoneHashes.size,
        portraits
      };
    },

    completeDailyRun({ date, mode, player, dailyIds, roundSize = dailyIds.length }) {
      storage.transactionSync(() => {
        const existing = storage.sql.exec(
          'SELECT 1 AS yes FROM daily_runs WHERE date = ? AND mode = ? AND player = ? LIMIT 1',
          date, mode, player
        ).toArray();
        if (!existing.length) {
          const minTime = `${date}T00:00:00.000Z`;
          let guessedCount = 0;
          let rightCount = 0;
          let voteScoredCount = 0;
          let voteScoreSum = 0;
          for (const personId of dailyIds) {
            const rows = storage.sql.exec(
              'SELECT is_right, score, score_source FROM guesses WHERE person = ? AND player = ? AND time >= ? ORDER BY number ASC LIMIT 1',
              personId, player, minTime
            ).toArray();
            if (!rows.length) continue;
            const g = rows[0];
            guessedCount += 1;
            if (Number(g.is_right) === 1) rightCount += 1;
            if (SCORED.has(g.score_source) && g.score !== null && g.score !== undefined && Number.isFinite(Number(g.score))) {
              voteScoredCount += 1;
              voteScoreSum += Number(g.score);
            }
          }
          const skippedCount = Math.max(0, roundSize - guessedCount);
          const avgVoteShare = voteScoredCount > 0 ? Math.round(voteScoreSum / voteScoredCount) : null;
          storage.sql.exec(
            `INSERT OR IGNORE INTO daily_runs
             (date, mode, player, completed_at, guessed_count, skipped_count, right_count, vote_scored_count, avg_vote_share)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            date,
            mode,
            player,
            new Date().toISOString(),
            guessedCount,
            skippedCount,
            rightCount,
            voteScoredCount,
            avgVoteShare
          );
        }
      });
      const rows = storage.sql.exec(
        'SELECT player, guessed_count, skipped_count, right_count, vote_scored_count, avg_vote_share FROM daily_runs WHERE date = ? AND mode = ?',
        date, mode
      ).toArray();
      return buildDailyStatsResponse({ date, mode, roundSize, rows, player });
    },

    dailyStats({ date, mode, player = null, roundSize = 8 }) {
      const rows = storage.sql.exec(
        'SELECT player, guessed_count, skipped_count, right_count, vote_scored_count, avg_vote_share FROM daily_runs WHERE date = ? AND mode = ?',
        date, mode
      ).toArray();
      return buildDailyStatsResponse({ date, mode, roundSize, rows, player });
    },

    all: () => storage.sql.exec('SELECT * FROM guesses ORDER BY number').toArray().map(r => ({ ...r }))
  };
}

export class Game {
  constructor(ctx, env) {
    const settings = readSettings(env);
    const votes = openDurableVotes(ctx.storage);
    const waitUntil = typeof ctx?.waitUntil === 'function' ? p => ctx.waitUntil(p) : p => p.catch(() => {});
    const makeEmailMessage = env.MAKE_EMAIL_MESSAGE
      ?? (async (from, to, raw) => {
        const { EmailMessage } = await import('cloudflare:email');
        return new EmailMessage(from, to, raw);
      });
    const sendEmail = typeof env.REVIEW_EMAIL?.send === 'function'
      ? async ({ from, to, raw }) => {
        const message = await makeEmailMessage(from, to, raw);
        await env.REVIEW_EMAIL.send(message);
      }
      : null;
    this.app = createApp({
      ...madeUp,
      people: settings.people === 'none' ? [] : madeUp.people,
      votes,
      settings,
      ai: env.AI ?? null,
      sendEmail,
      waitUntil
    });
  }

  fetch(request) {
    return this.app(request);
  }
}

export default {
  async fetch(request, env) {
    const isNoindexPath = pathname =>
      pathname.startsWith('/api/') || /^\/(?:review|results|guess)(?:\.html|\/|$)/.test(pathname);
    const url = new URL(request.url);
    const { pathname } = url;
    const noindex = isNoindexPath(pathname);
    const noindexHeaders = noindex ? { ...SECURITY_HEADERS, 'X-Robots-Tag': 'noindex' } : SECURITY_HEADERS;

    if (url.hostname === 'www.namemyface.com' && !pathname.startsWith('/api/')) {
      url.hostname = 'namemyface.com';
      url.protocol = 'https:';
      url.port = '';
      return new Response(null, {
        status: 301,
        headers: noindex ? { Location: url.toString(), 'X-Robots-Tag': 'noindex' } : { Location: url.toString() }
      });
    }
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { ...noindexHeaders, Allow: 'GET, HEAD, POST' } });
    }
    if (pathname.startsWith('/api/')) {
      const maxLen = pathname.startsWith('/api/profile/') ? 600_000 : (pathname === '/api/stripe/webhook' ? 65_536 : 10_000);
      const length = Number(request.headers.get('content-length') ?? 0);
      if (length > maxLen) {
        return new Response(JSON.stringify({ error: 'Too long.' }), {
          status: 413,
          headers: { ...noindexHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
        });
      }
      const stub = env.GAME.get(env.GAME.idFromName('game'));
      const res = await stub.fetch(request);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
      headers.set('X-Robots-Tag', 'noindex');
      return new Response(res.body, { status: res.status, headers });
    }
    if (request.method === 'POST') {
      return new Response(null, { status: 405, headers: { ...noindexHeaders, Allow: 'GET, HEAD' } });
    }
    if (pathname === '/post-a-photo') {
      return new Response(null, {
        status: 302,
        headers: { ...SECURITY_HEADERS, Location: '/evaluate.html', 'Cache-Control': 'no-store' }
      });
    }
    let assetRequest = request;
    let isDynamicPage = false;
    if (/^\/guess\/[a-zA-Z0-9_-]{1,40}$/.test(pathname)) {
      assetRequest = new Request(new URL('/guess.html', url), request);
      isDynamicPage = true;
    } else if (/^\/results\/[a-zA-Z0-9_-]{1,40}$/.test(pathname)) {
      assetRequest = new Request(new URL('/results.html', url), request);
      isDynamicPage = true;
    }
    let assetRes = await env.ASSETS.fetch(assetRequest);
    if (isDynamicPage && assetRes.status >= 300 && assetRes.status < 400) {
      const loc = assetRes.headers.get('Location');
      if (loc) {
        assetRes = await env.ASSETS.fetch(new Request(new URL(loc, url), request));
      }
    }
    const headers = new Headers(assetRes.headers);
    if (isDynamicPage) headers.set('Cache-Control', 'no-store');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
    if (noindex) headers.set('X-Robots-Tag', 'noindex');
    return new Response(assetRes.body, { status: assetRes.status, headers });
  }
};
