// Daily round streaks, crowd histogram, countdown, and share card rendering.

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

  if (voteScored.length > 0) {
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

function make(tagName, className = '', ...content) {
  const el = document.createElement(tagName);
  if (className) el.className = className;
  el.append(...content);
  return el;
}

export function renderStreakCard({ streakCard, streakSummary, streakDots, date, resetsAt, statsRun }) {
  const streak = readStreak();
  const historySet = new Set(streak.history);
  if (statsRun) historySet.add(date);
  const displayStreak = Math.max(streak.current, statsRun ? 1 : 0);
  const nextStreak = displayStreak + 1;
  const countdown = formatCountdown(resetsAt);

  streakSummary.textContent = displayStreak > 0
    ? `${displayStreak} day streak · New daily round in ${countdown}. Play tomorrow to make it ${nextStreak}.`
    : `New daily round in ${countdown}. Play tomorrow to build a streak.`;

  const dots = [];
  let cursor = date;
  const days = [];
  for (let i = 0; i < 14; i++) {
    days.unshift(cursor);
    cursor = utcPrevDay(cursor);
  }
  for (const day of days) {
    const isDone = historySet.has(day);
    const isToday = day === date;
    const dot = make('li', `streak-dot${isDone ? ' is-done' : ''}${isToday ? ' is-today' : ''}`);
    dot.title = `${day}${isDone ? ' (completed)' : ''}`;
    dot.setAttribute('aria-label', `${day}${isDone ? ' completed' : ' not played'}`);
    dots.push(dot);
  }
  streakDots.replaceChildren(...dots);
  streakCard.hidden = false;
}

export function renderDailyStats({ dailyStats, statsHeadline, statsSub, histogramDetails, histogramBars, stats }) {
  if (!stats) {
    dailyStats.hidden = true;
    return;
  }

  if (stats.metricPoolCount > 1 && typeof stats.aheadPercent === 'number') {
    statsHeadline.textContent = stats.metric === 'vote_share'
      ? `Ahead of ${stats.aheadPercent}% of ${stats.metricPoolCount} scored players today`
      : `Ahead of ${stats.aheadPercent}% of ${stats.metricPoolCount} players today`;
  } else {
    statsHeadline.textContent = stats.totalPlayers <= 1
      ? 'First player today'
      : `${stats.totalPlayers} players completed today`;
  }

  statsSub.textContent = stats.metric === 'vote_share'
    ? `Scored across ${stats.metricPoolCount} players with human-vote consensus (${stats.totalPlayers} total completions)`
    : `${stats.totalPlayers} ${stats.totalPlayers === 1 ? 'player' : 'players'} completed today`;

  const buckets = Array.isArray(stats.buckets) ? stats.buckets : [];
  const maxCount = Math.max(1, ...buckets.map(b => b.count || 0));

  histogramBars.replaceChildren(...buckets.map(bucket => {
    const pct = bucket.count > 0 ? Math.max(6, Math.round((bucket.count / maxCount) * 100)) : 0;
    const fill = make('span', 'histogram-fill');
    fill.style.setProperty('--bar-w', `${pct}%`);
    const track = make('span', 'histogram-track', fill);
    const labelChildren = [bucket.label];
    if (bucket.isPlayer) {
      labelChildren.push(' ', make('span', 'your-bar-badge', 'Your bar'));
    }
    const label = make('span', 'histogram-label', ...labelChildren);
    const count = make('span', 'histogram-count', String(bucket.count));
    return make('li', `histogram-row${bucket.isPlayer ? ' is-player' : ''}`, label, track, count);
  }));

  histogramDetails.hidden = buckets.length === 0;
  dailyStats.hidden = false;
}
