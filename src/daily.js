// Deterministic UTC daily challenge selection and shared daily stats/histogram computation.
export const VALID_MODES = ['daily', 'vintage', 'community', 'free'];
export const DAILY_MODES = ['daily', 'vintage'];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Returns YYYY-MM-DD in UTC for the given Date (defaults to now). */
export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/** Checks YYYY-MM-DD format and valid calendar date in UTC. */
export function isValidIsoDateFormat(dateStr) {
  if (typeof dateStr !== 'string' || !ISO_DATE_RE.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateStr;
}

/** Returns YYYY-MM-DD for the previous UTC day. */
export function utcPrevDay(dateStr) {
  const ms = Date.parse(`${dateStr}T00:00:00.000Z`);
  return new Date(ms - DAY_MS).toISOString().slice(0, 10);
}

/** Returns ISO timestamp for the next UTC midnight after dateStr. */
export function utcNextMidnight(dateStr) {
  const ms = Date.parse(`${dateStr}T00:00:00.000Z`);
  const nextDate = new Date(ms + DAY_MS).toISOString().slice(0, 10);
  return `${nextDate}T00:00:00.000Z`;
}

/** Validates that dateStr is YYYY-MM-DD and equal to UTC today or yesterday. */
export function isValidDailyDate(dateStr, now = new Date()) {
  if (!isValidIsoDateFormat(dateStr)) return false;
  const today = typeof now === 'string' ? now : utcToday(now);
  return dateStr === today || dateStr === utcPrevDay(today);
}

function fnv1a32(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministically selects up to `size` portraits for a given UTC (date, mode). */
export function selectDailyDeck({ people, date, mode, size = 8 }) {
  if (!Array.isArray(people) || !people.length || !DAILY_MODES.includes(mode)) return [];
  const candidates = people
    .filter(p => (mode === 'vintage' ? p.era === 'vintage' : (p.era ?? 'modern') !== 'vintage'))
    .sort((a, b) => (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)));
  if (!candidates.length) return [];

  const rng = mulberry32(fnv1a32(`${mode}:${date}`));
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = candidates[i];
    candidates[i] = candidates[j];
    candidates[j] = tmp;
  }
  return candidates.slice(0, Math.min(size, candidates.length));
}

/** Computes the shared daily stats, percentile, and histogram response from stored daily_runs rows. */
export function buildDailyStatsResponse({ date, mode, roundSize = 8, rows, player = null }) {
  const totalPlayers = rows.length;
  const playerRow = player ? (rows.find(r => r.player === player) ?? null) : null;
  const run = playerRow
    ? {
        guessedCount: Number(playerRow.guessed_count),
        skippedCount: Number(playerRow.skipped_count),
        rightCount: Number(playerRow.right_count),
        voteScoredCount: Number(playerRow.vote_scored_count),
        avgVoteShare:
          playerRow.avg_vote_share === null || playerRow.avg_vote_share === undefined
            ? null
            : Number(playerRow.avg_vote_share)
      }
    : null;

  const scoredRows = rows.filter(r => r.avg_vote_share !== null && r.avg_vote_share !== undefined);
  const useVoteShare = scoredRows.length >= 2 && (player === null || run?.avgVoteShare !== null);

  if (useVoteShare) {
    const pool = scoredRows;
    const metricPoolCount = pool.length;
    const playerValue = run ? run.avgVoteShare : null;
    const playerBucket = playerValue !== null ? Math.min(9, Math.max(0, Math.floor(playerValue / 10))) : null;
    const aheadPercent =
      playerValue !== null && pool.length > 1
        ? Math.round((100 * pool.filter(r => Number(r.avg_vote_share) < playerValue).length) / (pool.length - 1))
        : null;

    const counts = new Array(10).fill(0);
    for (const row of pool) {
      const idx = Math.min(9, Math.max(0, Math.floor(Number(row.avg_vote_share) / 10)));
      counts[idx] += 1;
    }

    const buckets = counts.map((count, i) => {
      const min = i * 10;
      const max = i === 9 ? 100 : i * 10 + 9;
      return {
        label: `${min}\u2013${max}%`,
        min,
        max,
        count,
        isPlayer: playerBucket === i
      };
    });

    return {
      date,
      mode,
      roundSize,
      run,
      totalPlayers,
      metricPoolCount,
      metric: 'vote_share',
      playerValue,
      playerBucket,
      aheadPercent,
      buckets
    };
  }

  const pool = rows;
  const metricPoolCount = totalPlayers;
  const playerValue = run ? run.rightCount : null;
  const playerBucket = playerValue;
  const aheadPercent =
    playerValue !== null && pool.length > 1
      ? Math.round((100 * pool.filter(r => Number(r.right_count) < playerValue).length) / (pool.length - 1))
      : null;

  const counts = new Array(roundSize + 1).fill(0);
  for (const row of pool) {
    const idx = Math.min(roundSize, Math.max(0, Number(row.right_count)));
    counts[idx] += 1;
  }

  const buckets = counts.map((count, i) => ({
    label: `${i}/${roundSize}`,
    min: i,
    max: i,
    count,
    isPlayer: playerBucket === i
  }));

  return {
    date,
    mode,
    roundSize,
    run,
    totalPlayers,
    metricPoolCount,
    metric: 'matches',
    playerValue,
    playerBucket,
    aheadPercent,
    buckets
  };
}
