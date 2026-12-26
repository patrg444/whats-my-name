// Local Node SQLite storage for guesses and paid community photo-evaluation profiles.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exactKey, looseKey } from '../public/names.js';
import { summarizeProfileEvaluation } from './evaluation.js';
import { ACTIVE_PASS, END_PASS, PASS_SETUP, START_PASS } from './passes.js';
import { score } from './score.js';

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
    score REAL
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
    ai_priors TEXT
  );
  CREATE INDEX IF NOT EXISTS profiles_owner_idx ON profiles (owner_token);
  CREATE INDEX IF NOT EXISTS profiles_status_idx ON profiles (status);
`;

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
  const profileCols = db.prepare('PRAGMA table_info(profiles)').all();
  if (!profileCols.some(col => col.name === 'ai_priors')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ai_priors TEXT');
  }
  for (const statement of PASS_SETUP) db.exec(statement);
  const emptyLog = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE);');  // until this runs, the database's side file can still hold a deleted photo
  emptyLog();

  const others = column => db.prepare(`SELECT COUNT(*) AS voters, COALESCE(SUM(${column} = ?), 0) AS same
    FROM guesses WHERE vote = 1 AND person = ? AND player <> ?`);
  const tally = { exact: others('exact'), loose: others('loose') };
  const voted = db.prepare('SELECT 1 FROM guesses WHERE vote = 1 AND person = ? AND player = ?');
  const add = db.prepare(`INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const insertProfile = db.prepare(`INSERT INTO profiles
    (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, ai_priors)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const findActiveProfiles = db.prepare(`
    SELECT p.id, p.name, p.also_right, p.plan, p.status, p.created_at, p.ai_priors,
           (SELECT COUNT(*) FROM guesses g WHERE g.person = p.id AND g.vote = 1) AS vote_count
    FROM profiles p
    WHERE p.status = 'active'
    ORDER BY vote_count ASC, p.created_at DESC
  `);
  const findPhoto = db.prepare(`SELECT image_jpeg FROM profiles WHERE id = ? AND status IN ('active', 'pending', 'paused')`);
  const findAiPriors = db.prepare(`SELECT ai_priors FROM profiles WHERE id = ?`);
  const updateAiPriors = db.prepare(`UPDATE profiles SET ai_priors = ?, updated_at = ? WHERE id = ?`);
  const findByOwner = db.prepare(`SELECT id, created_at, updated_at, name, also_right, plan, status
    FROM profiles WHERE owner_token = ? ORDER BY created_at DESC`);
  const votesForPerson = db.prepare(`SELECT typed, exact, loose FROM guesses WHERE person = ? AND vote = 1 ORDER BY number ASC`);
  const activateStmt = db.prepare(`UPDATE profiles
    SET status = 'active', updated_at = ?, stripe_session_id = ?, stripe_customer_id = COALESCE(?, stripe_customer_id), stripe_subscription_id = COALESCE(?, stripe_subscription_id)
    WHERE id = ? AND status = 'pending'`);
  const pauseBySubStmt = db.prepare(`UPDATE profiles SET status = 'paused', updated_at = ? WHERE stripe_subscription_id = ? AND status = 'active'`);
  const deleteProfile = db.prepare('DELETE FROM profiles WHERE id = ? AND owner_token = ?');
  const deleteGuesses = db.prepare('DELETE FROM guesses WHERE person = ?');
  const startPass = db.prepare(START_PASS), endPass = db.prepare(END_PASS), activePass = db.prepare(ACTIVE_PASS);

  return {
    take({ person, player, by, typed, groupAccents, minVotes }) {
      const exact = exactKey(typed), loose = looseKey(typed);
      db.exec('BEGIN IMMEDIATE');
      try {
        const { voters, same } = groupAccents ? tally.loose.get(loose, person.id, player) : tally.exact.get(exact, person.id, player);
        const result = score({ person, guess: typed, voters, same, minVotes, groupAccents });
        const vote = by === 'player' && !voted.get(person.id, player);
        add.run(new Date().toISOString(), person.id, player, by, typed, exact, loose, Number(vote), Number(result.right), result.score);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    createProfileDraft({ id, ownerToken, name, alsoRight, plan, imageBytes, status = 'pending', aiPriors = null }) {
      const now = new Date().toISOString();
      insertProfile.run(id, now, now, ownerToken, name, JSON.stringify(alsoRight), plan, status, imageBytes, aiPriors ? JSON.stringify(aiPriors) : null);
      return { id, status, createdAt: now };
    },

    swapSubscriberPhoto({ ownerToken, newId, name, alsoRight, imageBytes, aiPriors = null }) {
      const pass = activePass.get(ownerToken);
      if (!pass) return null;
      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        pauseBySubStmt.run(now, pass.subscription_id);
        db.prepare(`INSERT INTO profiles
          (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, stripe_subscription_id, ai_priors)
          VALUES (?, ?, ?, ?, ?, ?, 'monthly', 'active', ?, ?, ?)`)
          .run(newId, now, now, ownerToken, name, JSON.stringify(alsoRight), imageBytes, pass.subscription_id, aiPriors ? JSON.stringify(aiPriors) : null);
        db.exec('COMMIT');
        return { id: newId, status: 'active' };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    /** Only a photo still waiting for payment goes live: Stripe can repeat a notice, and that must not bring back one that was swapped out or cancelled. */
    activateProfile({ id, sessionId, customerId = null, subscriptionId = null }) {
      const now = new Date().toISOString();
      const activated = activateStmt.run(now, sessionId, customerId, subscriptionId, id).changes > 0;
      if (subscriptionId) startPass.run(subscriptionId, now, now, id);
      return activated;
    },

    hasActivePass: ownerToken => Boolean(activePass.get(ownerToken)),

    /** The subscription is over: the pass ends and its live photo is paused. */
    pauseSubscription(subscriptionId) {
      if (!subscriptionId) return false;
      const now = new Date().toISOString();
      const ended = endPass.run(now, subscriptionId).changes > 0;
      return pauseBySubStmt.run(now, subscriptionId).changes > 0 || ended;
    },

    /** Deletes the photo, the name and every guess about it. A monthly pass is not touched. */
    removeProfile({ id, ownerToken }) {
      let removed;
      db.exec('BEGIN IMMEDIATE');
      try {
        removed = deleteProfile.run(id, ownerToken).changes > 0;
        if (removed) deleteGuesses.run(id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (removed) emptyLog();
      return removed;
    },

    photoBytes(id) {
      const row = findPhoto.get(id);
      return row ? new Uint8Array(row.image_jpeg) : null;
    },

    getProfileAiPriors(id) {
      const row = findAiPriors.get(id);
      return row ? parseStoredAiPriors(row.ai_priors) : null;
    },

    setProfileAiPriors(id, priors) {
      return updateAiPriors.run(priors ? JSON.stringify(priors) : null, new Date().toISOString(), id).changes > 0;
    },

    activeProfiles() {
      return findActiveProfiles.all().map(row => ({
        id: row.id,
        cleared: true,
        name: row.name,
        alsoRight: JSON.parse(row.also_right || '[]'),
        face: `/api/photo/${row.id}.jpg`,
        alt: 'Community portrait submitted for first-name evaluation',
        width: 800,
        height: 1000,
        community: true,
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
            plan: row.plan,
            status: row.status,
            createdAt: row.created_at
          },
          voteRows,
          groupAccents
        });
      });
    },

    all: () => db.prepare('SELECT * FROM guesses ORDER BY number').all().map(row => ({ ...row })),
    close: () => db.close()
  };
}
