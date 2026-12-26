// Monthly passes, kept apart from photos: removing a photo deletes it completely, and the pass that paid for it stays usable until it is cancelled in Stripe.
// src/votes.js and src/worker.js share this SQL, so the local and the live database behave the same.

/** Run one at a time, in this order, whenever the database is opened. Each is safe to repeat. */
export const PASS_SETUP = [
  `CREATE TABLE IF NOT EXISTS passes (
    subscription_id TEXT PRIMARY KEY,
    owner_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS passes_owner_idx ON passes (owner_token)',

  // Subscriptions from before passes were kept. A subscription's newest photo says how it stands: only cancelling leaves that one paused.
  `INSERT OR IGNORE INTO passes (subscription_id, owner_token, status, created_at, updated_at)
    SELECT p.stripe_subscription_id, p.owner_token, CASE p.status WHEN 'paused' THEN 'ended' ELSE 'active' END, p.created_at, p.updated_at
    FROM profiles p
    WHERE p.stripe_subscription_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM profiles newer WHERE newer.stripe_subscription_id = p.stripe_subscription_id AND newer.created_at > p.created_at)`,

  // Photos taken down back when removing one only hid it.
  "DELETE FROM guesses WHERE person IN (SELECT id FROM profiles WHERE status = 'removed')",
  "DELETE FROM profiles WHERE status = 'removed'"
];

/** Takes the subscription, the time twice and the id of the photo it was bought with. */
export const START_PASS = `INSERT OR IGNORE INTO passes (subscription_id, owner_token, status, created_at, updated_at)
  SELECT ?, owner_token, 'active', ?, ? FROM profiles WHERE id = ?`;

/** Takes the time and the subscription. */
export const END_PASS = "UPDATE passes SET status = 'ended', updated_at = ? WHERE subscription_id = ?";

/** Takes the owner. */
export const ACTIVE_PASS = "SELECT subscription_id FROM passes WHERE owner_token = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1";
