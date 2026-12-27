// Daily round streaks, countdown, and the text to share.
import { hasEstimate } from './estimate.js';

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

function isCrowdLeaderResult(result) {
  return result?.source === 'votes' &&
    result.same > 0 &&
    result.same >= (result.topGuesses?.[0]?.count ?? 0);
}

/** The same for an estimate: a guess that is as likely as the likeliest name. */
const isLikeliest = result => result.score > 0 && result.score >= (result.topGuesses?.[0]?.percent ?? 0);

export function buildShareText({ date, history = [], stats = null, roundSize = 8, origin } = {}) {
  const day = date || utcToday();
  const lines = [`What's My Name? (${day})`];

  if (history.length > 0) {
    const grid = history.map(entry => {
      if (entry.skipped) return '⬜';
      const res = entry.result;
      if (res?.source === 'votes') {
        if (isCrowdLeaderResult(res) || res.right) return '🟩';
        return res.score > 0 ? '🟨' : '⬛';
      }
      if (hasEstimate(res)) return res.right || isLikeliest(res) ? '🟩' : res.score > 0 ? '🟨' : '⬛';
      return res?.right ? '🟩' : '⬛';
    }).join('');
    lines.push(grid);
  }

  const run = stats?.run;
  const guessedList = history.filter(item => !item.skipped);
  const guessed = run?.guessedCount ?? guessedList.length;
  const matches = run?.rightCount ?? guessedList.filter(item => item.result?.right === true).length;
  const total = stats?.roundSize ?? (history.length || roundSize);
  const voteScored = guessedList.filter(item =>
    item.result?.source === 'votes' &&
    typeof item.result.score === 'number' &&
    Number.isFinite(item.result.score)
  );

  const estimated = guessedList.filter(item => hasEstimate(item.result));

  if (estimated.length > 0) {
    // As on the page: the average of the round, and it is called an estimate as long as part of it is one.
    const scores = [...voteScored, ...estimated].map(item => item.result.score);
    const avg = Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length), bestScore = Math.max(...scores);
    lines.push(
      `${avg < 1 ? '<1' : avg}% of players would agree with me (estimate)` +
      `${bestScore > avg ? ` · best guess ${bestScore}%` : ''}` +
      `${matches > 0 ? ` · ${matches} exact ${matches === 1 ? 'hit' : 'hits'}` : ''}`
    );
  } else if (voteScored.length > 0) {
    const avg = Math.round(voteScored.reduce((sum, item) => sum + item.result.score, 0) / voteScored.length);
    const leaderHits = voteScored.filter(item => isCrowdLeaderResult(item.result)).length;
    const bestScore = Math.max(...voteScored.map(item => item.result.score));
    lines.push(
      `${avg}% avg crowd match · ${leaderHits}/${voteScored.length} #1 crowd ${leaderHits === 1 ? 'call' : 'calls'}` +
      `${bestScore > 0 ? ` · best ${bestScore}%` : ''}` +
      `${matches > 0 ? ` · ${matches} exact ${matches === 1 ? 'hit' : 'hits'}` : ''}`
    );
  } else if (run && typeof run.avgVoteShare === 'number') {
    lines.push(
      `${run.avgVoteShare}% avg crowd match · ${guessed}/${total} guessed` +
      `${matches > 0 ? ` · ${matches} exact ${matches === 1 ? 'hit' : 'hits'}` : ''}`
    );
  } else {
    lines.push(
      `${guessed}/${total} portraits guessed` +
      `${matches > 0 ? ` · ${matches} exact ${matches === 1 ? 'hit' : 'hits'}` : ''}`
    );
  }

  if (stats && typeof stats.aheadPercent === 'number' && stats.metricPoolCount > 1) {
    lines.push(`Ahead of ${stats.aheadPercent}% of ${stats.metricPoolCount} players today`);
  }

  const shareOrigin = (typeof origin === 'string' && origin) ||
    (typeof location !== 'undefined' && location.origin ? location.origin : 'https://namemyface.com');
  lines.push(shareOrigin);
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
