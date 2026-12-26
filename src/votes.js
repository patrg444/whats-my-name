// Local Node SQLite storage for guesses and paid community photo-evaluation profiles.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exactKey, looseKey } from '../public/names.js';
import { summarizeProfileEvaluation } from './evaluation.js';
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
  db.exec(SCHEMA);
  const profileCols = db.prepare('PRAGMA table_info(profiles)').all();
  if (!profileCols.some(col => col.name === 'ai_priors')) {
    db.exec('ALTER TABLE profiles ADD COLUMN ai_priors TEXT');
  }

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
  const findByOwner = db.prepare(`SELECT id, created_at, updated_at, name, also_right, plan, status, stripe_subscription_id
    FROM profiles WHERE owner_token = ? AND status <> 'removed' ORDER BY created_at DESC`);
  const votesForPerson = db.prepare(`SELECT typed, exact, loose FROM guesses WHERE person = ? AND vote = 1 ORDER BY number ASC`);
  const activateStmt = db.prepare(`UPDATE profiles
    SET status = 'active', updated_at = ?, stripe_session_id = ?, stripe_customer_id = COALESCE(?, stripe_customer_id), stripe_subscription_id = COALESCE(?, stripe_subscription_id)
    WHERE id = ? AND status <> 'removed'`);
  const pauseBySubStmt = db.prepare(`UPDATE profiles SET status = 'paused', updated_at = ? WHERE stripe_subscription_id = ? AND status = 'active'`);
  const removeOwnerStmt = db.prepare(`UPDATE profiles SET status = 'removed', updated_at = ? WHERE id = ? AND owner_token = ?`);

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
      const existing = findByOwner.all(ownerToken).find(row => row.plan === 'monthly' && row.status === 'active');
      if (!existing) return null;
      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`UPDATE profiles SET status = 'paused', updated_at = ? WHERE id = ?`).run(now, existing.id);
        db.prepare(`INSERT INTO profiles
          (id, created_at, updated_at, owner_token, name, also_right, plan, status, image_jpeg, stripe_subscription_id, ai_priors)
          VALUES (?, ?, ?, ?, ?, ?, 'monthly', 'active', ?, ?, ?)`)
          .run(newId, now, now, ownerToken, name, JSON.stringify(alsoRight), imageBytes, existing.stripe_subscription_id, aiPriors ? JSON.stringify(aiPriors) : null);
        db.exec('COMMIT');
        return { id: newId, status: 'active' };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    activateProfile({ id, sessionId, customerId = null, subscriptionId = null }) {
      const info = activateStmt.run(new Date().toISOString(), sessionId, customerId, subscriptionId, id);
      return info.changes > 0;
    },

    pauseSubscription(subscriptionId) {
      if (!subscriptionId) return false;
      return pauseBySubStmt.run(new Date().toISOString(), subscriptionId).changes > 0;
    },

    removeProfile({ id, ownerToken }) {
      return removeOwnerStmt.run(new Date().toISOString(), id, ownerToken).changes > 0;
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
