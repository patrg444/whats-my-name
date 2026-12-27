// Daily round streaks, the countdown to the next round, and the text to share.

const STREAK_KEY = 'wmn_streak';
const DAY_MS = 86_400_000;

export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function utcPrevDay(dateStr) {
  const ms = Date.parse(`${dateStr}T00:00:00.000Z`);
  return Number.isFinite(ms) ? new Date(ms - DAY_MS).toISOString().slice(0, 10) : dateStr;
}

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage disabled */
  }
}

export function readStreak() {
  const stored = readJson(STREAK_KEY);
  if (!stored || typeof stored !== 'object') {
    return { current: 0, best: 0, lastDate: null, history: [] };
  }
  return {
    current: Number.isFinite(stored.current) ? stored.current : 0,
    best: Number.isFinite(stored.best) ? stored.best : 0,
    lastDate: typeof stored.lastDate === 'string' ? stored.lastDate : null,
    history: Array.isArray(stored.history) ? stored.history.filter(d => typeof d === 'string') : []
  };
}

/** Records daily round completion in localStorage. Only call from finish(), never on page load or mid-round. */
export function recordDailyCompletion({ date }) {
  const effectiveDate = date || utcToday();
  const streak = readStreak();
  const historySet = new Set(streak.history);
  historySet.add(effectiveDate);
  let current = streak.current;
  if (streak.lastDate === effectiveDate) {
    current = Math.max(1, current);
  } else if (streak.lastDate === utcPrevDay(effectiveDate)) {
    current = Math.max(1, current + 1);
  } else {
    current = 1;
  }
  const best = Math.max(streak.best, current);
  const history = [...historySet].sort().slice(-30);
  writeJson(STREAK_KEY, { current, best, lastDate: effectiveDate, history });
}

export function formatCountdown(resetsAt) {
  const targetMs = resetsAt ? Date.parse(resetsAt) : NaN;
  const fallbackMs = Date.parse(`${utcToday()}T00:00:00.000Z`) + DAY_MS;
  const remaining = Math.max(0, (Number.isFinite(targetMs) ? targetMs : fallbackMs) - Date.now());
  const totalMinutes = Math.floor(remaining / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

export function buildShareText({ date, history = [], stats = null, roundSize = 8 }) {
  const day = date || utcToday();
  const lines = [`What's My Name? (${day})`];

  if (history.length > 0) {
    const grid = history.map(entry => {
      if (entry.skipped) return '⬜';
      return entry.result?.right ? '🟩' : '🟨';
    }).join('');
    lines.push(grid);
  }

  const run = stats?.run;
  const guessed = run?.guessedCount ?? history.filter(item => !item.skipped).length;
  const matches = run?.rightCount ?? history.filter(item => !item.skipped && item.result?.right).length;
  const total = stats?.roundSize ?? (history.length || roundSize);

  if (run && typeof run.avgVoteShare === 'number') {
    lines.push(`${run.avgVoteShare}% avg community agreement · ${matches}/${total} name matches`);
  } else {
    lines.push(`${guessed}/${total} guessed · ${matches}/${total} name matches`);
  }

  if (stats && typeof stats.aheadPercent === 'number' && stats.metricPoolCount > 1) {
    lines.push(`Ahead of ${stats.aheadPercent}% of ${stats.metricPoolCount} players today`);
  }

  lines.push(location.origin);
  return lines.join('\n');
}

/** One line after a daily round: the streak, and when the next daily round starts. */
export function renderStreakCard({ streakCard, streakSummary, resetsAt, statsRun }) {
  const streak = readStreak();
  const displayStreak = Math.max(streak.current, statsRun ? 1 : 0);
  const countdown = formatCountdown(resetsAt);

  streakSummary.textContent = displayStreak > 0
    ? `${displayStreak} day streak · New daily round in ${countdown}`
    : `New daily round in ${countdown}`;
  streakCard.hidden = false;
}
