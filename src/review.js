// Checking submitted photos: players see none before a person has approved it. This also keeps what each owner agreed to, and what stays once a photo is gone.
// src/votes.js and src/worker.js both build on this, so the local and the live database behave the same.
import { sha256Hex } from './evaluation.js';

/** Why a photo was not approved. Each ends the sentence "It wasn't approved because …". */
export const REASONS = {
  'not-you': 'it may not be a photo of you',
  unclear: "your face isn't clear enough to guess from",
  group: 'it shows more than one person',
  'under-18': 'it may show someone under 18',
  unsuitable: "the photo or the name isn't suitable for this game"
};

/** Salted SHA-256 revocation tombstones outlive deleted profiles without storing raw owner or Stripe keys. */
export const ML_TOMBSTONE_SETUP = [
  `CREATE TABLE IF NOT EXISTS tombstone_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ml_revoked_tombstones (
    key_hash TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    revoked_at TEXT NOT NULL
  )`
];

function randomSaltHex() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function recordMlTombstones({ all, row, revokedAt }) {
  if (!row) return;
  const hadMlConsent = Number(row.ml_consent) === 1 || row.ml_consented_at != null || row.ml_consent_revoked_at != null;
  if (!hadMlConsent) return;
  const saltRow = all("SELECT value FROM tombstone_meta WHERE key = 'ml_tombstone_salt' LIMIT 1")[0] ?? null;
  const salt = saltRow?.value;
  if (typeof salt !== 'string' || !salt.trim()) {
    throw new Error('Cannot record ML revocation tombstone: ml_tombstone_salt is missing.');
  }
  const pairs = [
    ['owner_token', row.owner_token],
    ['stripe_customer_id', row.stripe_customer_id],
    ['stripe_subscription_id', row.stripe_subscription_id]
  ];
  for (const [namespace, value] of pairs) {
    if (typeof value !== 'string' || !value) continue;
    const keyHash = sha256Hex(`${salt}:${namespace}:${value}`);
    all('INSERT OR IGNORE INTO ml_revoked_tombstones (key_hash, namespace, revoked_at) VALUES (?, ?, ?)', keyHash, namespace, revokedAt);
  }
}

export function initMlTombstones({ all }) {
  all("INSERT OR IGNORE INTO tombstone_meta (key, value) VALUES ('ml_tombstone_salt', ?)", randomSaltHex());
  const legacyRemoved = all(
    `SELECT owner_token, stripe_customer_id, stripe_subscription_id, ml_consent, ml_consented_at, ml_consent_revoked_at
     FROM profiles
     WHERE status = 'removed'
       AND (ml_consent = 1 OR ml_consented_at IS NOT NULL OR ml_consent_revoked_at IS NOT NULL)`
  );
  const now = new Date().toISOString();
  for (const row of legacyRemoved) {
    recordMlTombstones({ all, row, revokedAt: row.ml_consent_revoked_at ?? now });
  }
}

/** Run one at a time, in this order, whenever the database is opened. Each is safe to repeat. */
export const REVIEW_SETUP = [
  // One row for each photo, which outlives it. `owner_token` is only filled in while its owner still has something to be told or is owed another photo.
  `CREATE TABLE IF NOT EXISTS photo_records (
    id TEXT PRIMARY KEY,
    consent_version TEXT,
    consented_at TEXT,
    ai_ok INTEGER NOT NULL DEFAULT 0,
    approved_at TEXT,
    ended_at TEXT,
    ended_as TEXT,
    reason TEXT,
    owner_token TEXT,
    replacement_due INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS photo_records_owner_idx ON photo_records (owner_token)',

  `CREATE TABLE IF NOT EXISTS photo_reports (
    id TEXT NOT NULL,
    reporter TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (id, reporter)
  )`,
  'CREATE INDEX IF NOT EXISTS photo_reports_id_idx ON photo_reports (id)',

  // Photos from before anybody checked them wait their turn like the rest.
  `UPDATE profiles SET status = 'review' WHERE status = 'active'
    AND NOT EXISTS (SELECT 1 FROM photo_records r WHERE r.id = profiles.id AND r.approved_at IS NOT NULL)`
];

/** `all` runs one statement and gives its rows, `transaction` does everything or nothing, and `erased` runs after a photo was deleted. */
export function reviewStore({ all, transaction, erased = () => {} }) {
  const first = (query, ...values) => all(query, ...values)[0] ?? null;
  const now = () => new Date().toISOString();

  /** Deletes the photo, the name and every guess about it. Only the row in `photo_records` stays (plus salted SHA-256 ML revocation tombstones when applicable). */
  function erase({ id, endedAs, reason = null, tell = null, replacementDue = false }) {
    const time = now();
    const profile = first(
      'SELECT owner_token, stripe_customer_id, stripe_subscription_id, ml_consent, ml_consented_at, ml_consent_revoked_at FROM profiles WHERE id = ?',
      id
    );
    if (profile) recordMlTombstones({ all, row: profile, revokedAt: time });
    all('DELETE FROM photo_reports WHERE id = ?', id);
    all('DELETE FROM guesses WHERE person = ?', id);
    all('DELETE FROM profiles WHERE id = ?', id);
    all('INSERT OR IGNORE INTO photo_records (id) VALUES (?)', id);
    all('UPDATE photo_records SET ended_at = ?, ended_as = ?, reason = ?, owner_token = ?, replacement_due = ? WHERE id = ?',
      time, endedAs, reason, tell, Number(replacementDue), id);
  }
  function eraseIf(work) {
    const done = transaction(work);
    if (done) erased();
    return done;
  }

  return {
    /** Comes before the photo is stored, so that no photo is ever without it. */
    saveConsent({ id, version, ai }) {
      all('INSERT INTO photo_records (id, consent_version, consented_at, ai_ok) VALUES (?, ?, ?, ?)', id, version, now(), Number(ai));
    },
    /** Whether a photo's owner agreed to the estimate. With `version`: only if they agreed to that wording of the agreement. */
    aiAllowed: (id, version = null) => (version === null
      ? first('SELECT id FROM photo_records WHERE id = ? AND ai_ok = 1', id)
      : first('SELECT id FROM photo_records WHERE id = ? AND ai_ok = 1 AND consent_version = ?', id, version)) !== null,

    /** Oldest first (with quarantined items surfaced first in the review queue). `status` is 'review' for waiting/quarantined and 'active' for live. */
    photosToCheck: status => {
      const rows = status === 'review'
        ? all(`SELECT p.id, p.name, p.also_right, p.gender, p.plan, p.status, p.created_at, r.consented_at, r.ai_ok
               FROM profiles p LEFT JOIN photo_records r ON r.id = p.id
               WHERE p.status IN ('review', 'quarantined')
               ORDER BY CASE WHEN p.status = 'quarantined' THEN 0 ELSE 1 END ASC, p.created_at ASC`)
        : all(`SELECT p.id, p.name, p.also_right, p.gender, p.plan, p.status, p.created_at, r.consented_at, r.ai_ok
               FROM profiles p LEFT JOIN photo_records r ON r.id = p.id
               WHERE p.status = ?
               ORDER BY p.created_at ASC`, status);
      return rows.map(row => ({
        id: row.id,
        face: `/api/photo/${row.id}.jpg`,
        name: row.name,
        alsoRight: JSON.parse(row.also_right || '[]'),
        gender: row.gender === 'f' || row.gender === 'm' ? row.gender : null,   // what the sender answered, so that a wrong click is seen before the photo goes live
        plan: row.plan,
        sentAt: row.created_at,
        agreedAt: row.consented_at ?? null,
        ai: Number(row.ai_ok ?? 0) === 1,
        quarantined: row.status === 'quarantined',
        reports: all(
          'SELECT reason, COUNT(*) AS count FROM photo_reports WHERE id = ? GROUP BY reason ORDER BY count DESC, reason ASC',
          row.id
        ).map(rep => ({
          reason: rep.reason,
          text: REASONS[rep.reason] ?? rep.reason,
          count: Number(rep.count)
        }))
      }));
    },

    /** Records a player report. Unreviewed 'review' photos auto-quarantine on the 1st new report; already-approved 'active' photos stay active for moderator review. */
    reportPhoto: ({ id, reporter, reason }) => transaction(() => {
      const photo = first("SELECT status, plan FROM profiles WHERE id = ? AND status IN ('review', 'active', 'quarantined')", id);
      if (!photo) return { found: false };
      if (photo.status === 'quarantined') {
        return { found: true, alreadyQuarantined: true, inserted: false, status: 'quarantined', plan: photo.plan };
      }
      const existing = first('SELECT 1 AS yes FROM photo_reports WHERE id = ? AND reporter = ? LIMIT 1', id, reporter);
      if (existing) {
        return { found: true, alreadyQuarantined: false, inserted: false, status: photo.status, plan: photo.plan };
      }
      const time = now();
      all('INSERT OR IGNORE INTO photo_reports (id, reporter, reason, created_at) VALUES (?, ?, ?, ?)', id, reporter, reason, time);
      let nextStatus = photo.status;
      if (photo.status === 'review') {
        all("UPDATE profiles SET status = 'quarantined', updated_at = ? WHERE id = ? AND status = 'review'", time, id);
        nextStatus = 'quarantined';
      }
      return {
        found: true,
        alreadyQuarantined: false,
        inserted: true,
        status: nextStatus,
        previousStatus: photo.status,
        plan: photo.plan
      };
    }),

    /** Puts a waiting or quarantined photo live. A monthly pass has one photo live at a time, so its earlier one is paused now and not before. */
    approvePhoto: id => transaction(() => {
      const photo = first("SELECT stripe_subscription_id AS subscription FROM profiles WHERE id = ? AND status IN ('review', 'quarantined')", id);
      if (!photo) return false;
      const time = now();
      if (photo.subscription) all("UPDATE profiles SET status = 'paused', updated_at = ? WHERE stripe_subscription_id = ? AND status = 'active'", time, photo.subscription);
      all('DELETE FROM photo_reports WHERE id = ?', id);
      all('INSERT OR IGNORE INTO photo_records (id) VALUES (?)', id);
      all('UPDATE photo_records SET approved_at = ? WHERE id = ?', time, id);
      all("UPDATE profiles SET status = 'active', updated_at = ?, ai_priors = NULL WHERE id = ?", time, id);   // no estimate from before its owner was asked
      return true;
    }),

    /** Deletes a photo that is waiting, live, or quarantined, and leaves its owner the reason. Whoever paid for just this photo can send another. */
    rejectPhoto: (id, reason) => eraseIf(() => {
      const photo = first("SELECT plan, owner_token AS owner FROM profiles WHERE id = ? AND status IN ('review', 'active', 'quarantined')", id);
      if (!photo) return false;
      erase({ id, endedAs: 'rejected', reason, tell: photo.owner, replacementDue: photo.plan === 'single' });
      return true;
    }),

    /** For its owner. A monthly pass is not touched, and a photo that was paid for but never shown can be replaced. */
    removeProfile: ({ id, ownerToken }) => eraseIf(() => {
      const photo = first('SELECT p.plan, p.status, r.approved_at FROM profiles p LEFT JOIN photo_records r ON r.id = p.id WHERE p.id = ? AND p.owner_token = ?', id, ownerToken);
      if (!photo) return false;
      const replacementDue = photo.plan === 'single' && (photo.status === 'review' || (photo.status === 'quarantined' && photo.approved_at === null));
      erase({ id, endedAs: 'removed', tell: replacementDue ? ownerToken : null, replacementDue });
      return true;
    }),
    wasRemoved: id => first("SELECT id FROM photo_records WHERE id = ? AND ended_as = 'removed'", id) !== null,

    /** What an owner still has to be told about photos that were not approved. */
    notices: ownerToken => all("SELECT id, approved_at, ended_at, reason, replacement_due FROM photo_records WHERE owner_token = ? AND ended_as = 'rejected' ORDER BY ended_at DESC", ownerToken)
      .map(row => ({ id: row.id, at: row.ended_at, reason: REASONS[row.reason] ?? null, wasLive: row.approved_at !== null, replacement: Number(row.replacement_due) === 1 })),
    /** One that comes with a replacement stays until that is used. */
    dismissNotice({ id, ownerToken }) {
      const found = first('SELECT id FROM photo_records WHERE id = ? AND owner_token = ? AND replacement_due = 0', id, ownerToken);
      if (found) all('UPDATE photo_records SET owner_token = NULL WHERE id = ?', id);
      return found !== null;
    },

    replacementDue: ownerToken => first('SELECT id FROM photo_records WHERE owner_token = ? AND replacement_due = 1', ownerToken) !== null,
    useReplacement: ownerToken => transaction(() => {
      const due = first('SELECT id FROM photo_records WHERE owner_token = ? AND replacement_due = 1 ORDER BY ended_at ASC LIMIT 1', ownerToken);
      if (due) all('UPDATE photo_records SET replacement_due = 0, owner_token = NULL WHERE id = ?', due.id);
      return due !== null;
    }),

    isWaiting: (ownerToken, plan) => first("SELECT id FROM profiles WHERE owner_token = ? AND plan = ? AND status IN ('review', 'quarantined') LIMIT 1", ownerToken, plan) !== null,
    /** Who may look at a photo depends on whether it is live and whose it is. */
    photoAccess(id) {
      const photo = first('SELECT status, owner_token AS owner FROM profiles WHERE id = ?', id);
      return photo && { live: photo.status === 'active', status: photo.status, owner: photo.owner };
    }
  };
}
