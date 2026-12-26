// Every guess, kept in a small database. Rows are added and never changed.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exactKey, looseKey } from '../public/names.js';
import { score } from './score.js';

const TABLE = `
  CREATE TABLE IF NOT EXISTS guesses (
    number INTEGER PRIMARY KEY AUTOINCREMENT,              -- the order they came in
    time TEXT NOT NULL,                                    -- in UTC
    person TEXT NOT NULL,
    player TEXT NOT NULL,
    guessed_by TEXT NOT NULL,                              -- player, owner, ai or test
    typed TEXT NOT NULL,                                   -- exactly as typed, so that votes can be grouped another way later
    exact TEXT NOT NULL,
    loose TEXT NOT NULL,
    vote INTEGER NOT NULL,                                 -- 1 for a player's first guess at this person
    is_right INTEGER NOT NULL,
    score REAL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_vote_each ON guesses (person, player) WHERE vote = 1;`;

export function openVotes(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(TABLE);
  // Everybody else's votes on this person, right and wrong. The player's own is left out.
  const others = column => db.prepare(`SELECT COUNT(*) AS voters, COALESCE(SUM(${column} = ?), 0) AS same
    FROM guesses WHERE vote = 1 AND person = ? AND player <> ?`);
  const tally = { exact: others('exact'), loose: others('loose') };
  const voted = db.prepare('SELECT 1 FROM guesses WHERE vote = 1 AND person = ? AND player = ?');
  const add = db.prepare(`INSERT INTO guesses (time, person, player, guessed_by, typed, exact, loose, vote, is_right, score)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  return {
    /** Counts the earlier votes, scores the guess and saves it, as one step. So however many arrive together, each is scored on its own. */
    take({ person, player, by, typed, groupAccents, minVotes }) {
      const exact = exactKey(typed), loose = looseKey(typed);
      db.exec('BEGIN IMMEDIATE');
      try {
        const { voters, same } = groupAccents ? tally.loose.get(loose, person.id, player) : tally.exact.get(exact, person.id, player);
        const result = score({ person, guess: typed, voters, same, minVotes });
        const vote = by === 'player' && !voted.get(person.id, player);
        add.run(new Date().toISOString(), person.id, player, by, typed, exact, loose, Number(vote), Number(result.right), result.score);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    all: () => db.prepare('SELECT * FROM guesses ORDER BY number').all().map(row => ({ ...row })),
    close: () => db.close()
  };
}
