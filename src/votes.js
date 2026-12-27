// Local Node SQLite storage for guesses, daily runs, and community photo-evaluation profiles.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exactKey, looseKey } from '../public/names.js';
import { buildDailyStatsResponse } from './daily.js';
import { ML_CONSENT_VERSION, sha256Hex, summarizeProfileEvaluation, summarizeTopGuesses } from './evaluation.js';
import { ACTIVE_PASS, END_PASS, PASS_SETUP, START_PASS } from './passes.js';
import { ML_TOMBSTONE_SETUP, REVIEW_SETUP, initMlTombstones, reviewStore } from './review.js';
import { SCORED, score } from './score.js';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS guesses (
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
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_vote_each ON guesses (person, player) WHERE vote = 1;

  CREATE TABLE IF NOT EXISTS profiles (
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
  );
  CREATE INDEX IF NOT EXISTS profiles_owner_idx ON profiles (owner_token);
  CREATE INDEX IF NOT EXISTS profiles_status_idx ON profiles (status);

  CREATE TABLE IF NOT EXISTS daily_runs (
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
  );
  CREATE INDEX IF NOT EXISTS daily_runs_date_mode_idx ON daily_runs (date, mode);
`;

/** The answer to woman or man as it is stored and read back: 'f', 'm', or null for a photo that came without one. */
const askedGender = value => (value === 'f' || value === 'm' ? value : null);

function parseStoredAiPriors(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function openVotes(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA secure_delete = ON;');                   // a deleted photo is overwritten in the file, not just forgotten
  db.exec(SCHEMA);
  const guessCols = db.prepare('PRAGMA table_info(guesses)').all();
  if (!guessCols.some(col => col.name === 'score_source')) {
    db.exec('ALTER TABLE guesses ADD COLUMN score_source TEXT');
  }
  const profileCols = db.prepare('PRAGMA table_info(profiles)').all();
  if (!profileCols.some(col => col.name === 'ai_priors')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ai_priors TEXT');
  }
  // 'f' or 'm': what a photo's owner answered when sending it. It decides whose names its estimate may suggest.
  if (!profileCols.some(col => col.name === 'gender')) {
    db.exec('ALTER TABLE profiles ADD COLUMN gender TEXT');
  }
  if (!profileCols.some(col => col.name === 'ml_consent')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ml_consent INTEGER NOT NULL DEFAULT 0');
  }
  if (!profileCols.some(col => col.name === 'ml_consent_version')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ml_consent_version TEXT');
  }
  if (!profileCols.some(col => col.name === 'ml_consented_at')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ml_consented_at TEXT');
  }
  if (!profileCols.some(col => col.name === 'ml_consent_revoked_at')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ml_consent_revoked_at TEXT');
  }
  const runAll = (query, ...values) => db.prepare(query).all(...values);
  for (const statement of ML_TOMBSTONE_SETUP) db.exec(statement);
  initMlTombstones({ all: runAll });
  for (const statement of [...PASS_SETUP, ...REVIEW_SETUP]) db.exec(statement);
  const emptyLog = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE);');  // until this runs, the database's side file can still hold a deleted photo
  emptyLog();
  const transaction = work => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  const others = column => db.prepare(`SELECT COUNT(*) AS voters, COALESCE(SUM(${column} = ?), 0) AS same
    FROM guesses WHERE vote = 1 AND person = ? AND player <> ?`);
  const tally = { exact: others('exact'), loose: others('loose') };
  const voted = db.prepare('SELECT 1 FROM guesses WHERE vote = 1 AND person = ? AND player = ?');
  const add = db.prepare(`INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score, score_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const topVotesStmt = db.prepare(`SELECT typed, exact, loose FROM guesses WHERE vote = 1 AND person = ? AND player <> ?`);

  const insertProfile = db.prepare(`INSERT INTO profiles
    (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, ai_priors, ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at, gender)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const findActiveProfiles = db.prepare(`
    SELECT p.id, p.owner_token, p.name, p.also_right, p.plan, p.status, p.created_at, p.ai_priors, p.gender,
           (SELECT COUNT(*) FROM guesses g WHERE g.person = p.id AND g.vote = 1) AS vote_count
    FROM profiles p
    WHERE p.status = 'active'
    ORDER BY CASE WHEN p.plan IN ('single', 'monthly') THEN 0 ELSE 1 END ASC, vote_count ASC, p.created_at DESC
  `);
  const findProfileStatus = db.prepare(`SELECT status FROM profiles WHERE id = ? LIMIT 1`);
  const findProfilePlan = db.prepare(`SELECT plan FROM profiles WHERE id = ? LIMIT 1`);
  const findGuessableProfile = db.prepare(`SELECT id, owner_token, name, also_right, gender, ai_priors FROM profiles WHERE id = ? AND status IN ('active', 'review') LIMIT 1`);
  const findPhotoRecord = db.prepare(`SELECT 1 AS yes FROM photo_records WHERE id = ? LIMIT 1`);
  const findPlayerGuessSince = db.prepare(`SELECT 1 AS yes FROM guesses WHERE person = ? AND player = ? AND time >= ? LIMIT 1`);
  const countActiveFreeStmt = db.prepare(`SELECT COUNT(*) AS count FROM profiles WHERE owner_token = ? AND plan = 'free' AND status IN ('active', 'review', 'quarantined')`);
  const findPhoto = db.prepare('SELECT image_jpeg FROM profiles WHERE id = ?');
  const updateAiPriors = db.prepare(`UPDATE profiles SET ai_priors = ?, updated_at = ? WHERE id = ? AND status = 'active'`);
  const findByOwner = db.prepare(`SELECT id, created_at, updated_at, name, also_right, gender, plan, status,
      ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at
    FROM profiles WHERE owner_token = ? ORDER BY created_at DESC`);
  const votesForPerson = db.prepare(`SELECT typed, exact, loose FROM guesses WHERE person = ? AND vote = 1 ORDER BY number ASC`);
  const paidStmt = db.prepare(`UPDATE profiles
    SET status = 'review', updated_at = ?, stripe_session_id = ?, stripe_customer_id = COALESCE(?, stripe_customer_id), stripe_subscription_id = COALESCE(?, stripe_subscription_id)
    WHERE id = ? AND status = 'pending'`);
  const pauseBySubStmt = db.prepare(`UPDATE profiles SET status = 'paused', updated_at = ? WHERE stripe_subscription_id = ? AND status IN ('active', 'review', 'quarantined')`);
  const startPass = db.prepare(START_PASS), endPass = db.prepare(END_PASS), activePass = db.prepare(ACTIVE_PASS);
  const findCustomerForSubStmt = db.prepare(`SELECT stripe_customer_id FROM profiles
    WHERE stripe_subscription_id = ? AND stripe_customer_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`);
  const grantMlConsentStmt = db.prepare(`UPDATE profiles
    SET ml_consent = 1, ml_consent_version = ?, ml_consented_at = ?, ml_consent_revoked_at = NULL, updated_at = ?
    WHERE id = ? AND owner_token = ?`);
  const revokeMlConsentStmt = db.prepare(`UPDATE profiles
    SET ml_consent = 0, ml_consent_revoked_at = ?, updated_at = ?
    WHERE id = ? AND owner_token = ?`);
  const listRevokedLinksStmt = db.prepare(`SELECT owner_token, stripe_customer_id, stripe_subscription_id
    FROM profiles WHERE ml_consent_revoked_at IS NOT NULL`);
  const listClusterLinksStmt = db.prepare(`SELECT owner_token, stripe_customer_id, stripe_subscription_id FROM profiles`);
  const listTombstonesStmt = db.prepare(`SELECT key_hash FROM ml_revoked_tombstones`);
  const getTombstoneSaltStmt = db.prepare(`SELECT value FROM tombstone_meta WHERE key = 'ml_tombstone_salt' LIMIT 1`);
  const listConsentedProfilesStmt = db.prepare(`SELECT p.id, p.created_at, p.updated_at, p.owner_token, p.name, p.also_right, p.plan, p.status,
      p.stripe_customer_id, p.stripe_subscription_id, p.ml_consent_version, p.ml_consented_at, length(p.image_jpeg) AS image_bytes
    FROM profiles p
    WHERE p.status IN ('active', 'paused')
      AND EXISTS (SELECT 1 FROM photo_records r WHERE r.id = p.id AND r.approved_at IS NOT NULL)
      AND p.ml_consent = 1
      AND p.ml_consent_version IS NOT NULL
      AND p.ml_consent_revoked_at IS NULL
      AND length(p.image_jpeg) > 0
    ORDER BY p.created_at ASC`);
  const firstExposureVotesStmt = db.prepare(`SELECT g.number, g.time, g.player, g.typed, g.exact, g.loose
    FROM guesses g
    WHERE g.person = ?
      AND g.vote = 1
      AND g.guessed_by = 'player'
      AND g.player <> ?
      AND g.number = (
        SELECT MIN(g2.number) FROM guesses g2 WHERE g2.person = g.person AND g2.player = g.player
      )
    ORDER BY g.number ASC`);

  const findDailyRun = db.prepare(`SELECT 1 FROM daily_runs WHERE date = ? AND mode = ? AND player = ? LIMIT 1`);
  const earliestDailyGuess = db.prepare(`SELECT is_right, score, score_source FROM guesses WHERE person = ? AND player = ? AND time >= ? ORDER BY number ASC LIMIT 1`);
  const insertDailyRun = db.prepare(`INSERT OR IGNORE INTO daily_runs
    (date, mode, player, completed_at, guessed_count, skipped_count, right_count, vote_scored_count, avg_vote_share)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const listDailyRuns = db.prepare(`SELECT player, guessed_count, skipped_count, right_count, vote_scored_count, avg_vote_share
    FROM daily_runs WHERE date = ? AND mode = ?`);

  return {
    ...reviewStore({ all: runAll, transaction, erased: emptyLog }),

    /**
     * Saves one guess and says how it scores against the guesses of the other players. `shown` may give the score
     * that the player is shown in place of that, for a face that has scores from the name model: the row keeps the
     * score that was shown, so that a finished round averages what the player saw.
     */
    take({ person, player, by, typed, groupAccents, minVotes, shown = null }) {
      const exact = exactKey(typed), loose = looseKey(typed);
      db.exec('BEGIN IMMEDIATE');
      try {
        const { voters, same } = groupAccents ? tally.loose.get(loose, person.id, player) : tally.exact.get(exact, person.id, player);
        const result = { ...score({ person, guess: typed, voters, same, minVotes, groupAccents }), ...shown?.() };
        const isSelf = Boolean(person.ownerToken && person.ownerToken === player);
        const vote = by === 'player' && !isSelf && !voted.get(person.id, player);
        add.run(new Date().toISOString(), person.id, player, by, typed, exact, loose, Number(vote), Number(result.right), result.score, result.source);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    topGuesses({ personId, player, groupAccents = true, limit = 5 }) {
      const voteRows = topVotesStmt.all(personId, player);
      return summarizeTopGuesses(voteRows, { groupAccents, limit });
    },

    createProfileDraft({ id, ownerToken, name, alsoRight, gender = null, plan, imageBytes, status = 'pending', aiPriors = null, mlConsent = false, mlConsentVersion = ML_CONSENT_VERSION }) {
      const now = new Date().toISOString();
      const optedIn = mlConsent === true;
      insertProfile.run(
        id,
        now,
        now,
        ownerToken,
        name,
        JSON.stringify(alsoRight),
        plan,
        status,
        imageBytes,
        aiPriors ? JSON.stringify(aiPriors) : null,
        optedIn ? 1 : 0,
        optedIn ? mlConsentVersion : null,
        optedIn ? now : null,
        null,
        askedGender(gender)
      );
      return { id, status, createdAt: now, mlConsent: optedIn, mlConsentVersion: optedIn ? mlConsentVersion : null };
    },

    /** The photo that is live stays live until this one is approved. */
    swapSubscriberPhoto({ ownerToken, newId, name, alsoRight, gender = null, imageBytes, aiPriors = null, mlConsent = false, mlConsentVersion = ML_CONSENT_VERSION }) {
      const pass = activePass.get(ownerToken);
      if (!pass) return null;
      const now = new Date().toISOString();
      const optedIn = mlConsent === true;
      const customerRow = findCustomerForSubStmt.get(pass.subscription_id);
      const stripeCustomerId = customerRow?.stripe_customer_id ?? null;
      db.prepare(`INSERT INTO profiles
        (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, stripe_customer_id, stripe_subscription_id, ai_priors, ml_consent, ml_consent_version, ml_consented_at, ml_consent_revoked_at, gender)
        VALUES (?, ?, ?, ?, ?, ?, 'monthly', 'review', ?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
        .run(
          newId,
          now,
          now,
          ownerToken,
          name,
          JSON.stringify(alsoRight),
          imageBytes,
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
      const now = new Date().toISOString();
      const moved = paidStmt.run(now, sessionId, customerId, subscriptionId, id).changes > 0;
      if (subscriptionId) startPass.run(subscriptionId, now, now, id);
      return moved;
    },

    hasActivePass: ownerToken => Boolean(activePass.get(ownerToken)),

    /** The subscription is over: the pass ends, and its photos are paused, live or still waiting for approval. */
    pauseSubscription(subscriptionId) {
      if (!subscriptionId) return false;
      const now = new Date().toISOString();
      const ended = endPass.run(now, subscriptionId).changes > 0;
      return pauseBySubStmt.run(now, subscriptionId).changes > 0 || ended;
    },

    profileStatus(id) {
      const row = findProfileStatus.get(id);
      return row ? row.status : null;
    },

    profilePlan(id) {
      const row = findProfilePlan.get(id);
      return row ? row.plan : null;
    },

    guessableProfile(id) {
      const row = findGuessableProfile.get(id);
      if (!row) return null;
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
      const statusRow = findProfileStatus.get(id);
      if (statusRow?.status === 'active') return true;
      if (findPlayerGuessSince.get(id, player, `${date}T00:00:00.000Z`)) return true;
      return Boolean(findPhotoRecord.get(id));
    },

    /** The ones waiting for approval count too. */
    countActiveFreeProfiles(ownerToken) {
      const row = countActiveFreeStmt.get(ownerToken);
      return Number(row?.count ?? 0);
    },

    photoBytes(id) {
      const row = findPhoto.get(id);
      return row ? new Uint8Array(row.image_jpeg) : null;
    },

    setProfileAiPriors(id, priors) {
      return updateAiPriors.run(priors ? JSON.stringify(priors) : null, new Date().toISOString(), id).changes > 0;
    },

    setProfileMlConsent({ id, ownerToken, mlConsent, mlConsentVersion = ML_CONSENT_VERSION }) {
      const now = new Date().toISOString();
      const optedIn = mlConsent === true;
      const info = optedIn
        ? grantMlConsentStmt.run(mlConsentVersion, now, now, id, ownerToken)
        : revokeMlConsentStmt.run(now, now, id, ownerToken);
      if (!info.changes) return null;
      return {
        id,
        mlConsent: optedIn,
        mlConsentVersion: optedIn ? mlConsentVersion : null,
        updatedAt: now
      };
    },

    activeProfiles() {
      return findActiveProfiles.all().map(row => ({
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
      return findByOwner.all(ownerToken).map(row => {
        const voteRows = votesForPerson.all(row.id);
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
      const revokedOwners = new Set();
      const revokedCustomers = new Set();
      const revokedSubs = new Set();
      for (const rev of listRevokedLinksStmt.all()) {
        if (rev.owner_token) revokedOwners.add(rev.owner_token);
        if (rev.stripe_customer_id) revokedCustomers.add(rev.stripe_customer_id);
        if (rev.stripe_subscription_id) revokedSubs.add(rev.stripe_subscription_id);
      }

      const tombstoneHashes = new Set(listTombstonesStmt.all().map(r => r.key_hash));
      const salt = getTombstoneSaltStmt.get()?.value ?? '';
      if (tombstoneHashes.size > 0 && !salt) {
        throw new Error('Cannot evaluate ML revocation tombstones: ml_tombstone_salt is missing.');
      }
      const isTombstoned = (ns, val) => Boolean(val && tombstoneHashes.size > 0 && tombstoneHashes.has(sha256Hex(`${salt}:${ns}:${val}`)));

      // Propagate cluster-level revocation transitively across active/paused/pending profile rows.
      const clusterRows = listClusterLinksStmt.all();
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

      const portraits = [];
      for (const row of listConsentedProfilesStmt.all()) {
        if (
          revokedOwners.has(row.owner_token) ||
          (row.stripe_customer_id && revokedCustomers.has(row.stripe_customer_id)) ||
          (row.stripe_subscription_id && revokedSubs.has(row.stripe_subscription_id))
        ) {
          continue;
        }
        const guesses = firstExposureVotesStmt.all(row.id, row.owner_token).map(g => ({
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
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!findDailyRun.get(date, mode, player)) {
          const minTime = `${date}T00:00:00.000Z`;
          let guessedCount = 0;
          let rightCount = 0;
          let voteScoredCount = 0;
          let voteScoreSum = 0;
          for (const personId of dailyIds) {
            const g = earliestDailyGuess.get(personId, player, minTime);
            if (!g) continue;
            guessedCount += 1;
            if (g.is_right === 1) rightCount += 1;
            if (SCORED.has(g.score_source) && g.score !== null && Number.isFinite(Number(g.score))) {
              voteScoredCount += 1;
              voteScoreSum += Number(g.score);
            }
          }
          const skippedCount = Math.max(0, roundSize - guessedCount);
          const avgVoteShare = voteScoredCount > 0 ? Math.round(voteScoreSum / voteScoredCount) : null;
          insertDailyRun.run(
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
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      const rows = listDailyRuns.all(date, mode);
      return buildDailyStatsResponse({ date, mode, roundSize, rows, player });
    },

    dailyStats({ date, mode, player = null, roundSize = 8 }) {
      const rows = listDailyRuns.all(date, mode);
      return buildDailyStatsResponse({ date, mode, roundSize, rows, player });
    },

    all: () => db.prepare('SELECT * FROM guesses ORDER BY number').all().map(row => ({ ...row })),
    close: () => db.close()
  };
}
