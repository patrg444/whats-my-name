// Daily challenge streaks, progress checklist, crowd histogram, countdown, and share card rendering.

const STREAK_KEY = 'wmn_streak';
const PROGRESS_KEY = 'wmn_daily_progress';
const DAY_MS = 86_400_000;

export const MODE_LABELS = {
  daily: 'Daily Classic',
  vintage: '1940s Archive',
  community: 'Community Faces',
  free: 'Free Play'
};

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

export function readDailyProgress(date = utcToday()) {
  const stored = readJson(PROGRESS_KEY);
  if (!stored || stored.date !== date || !stored.completed || typeof stored.completed !== 'object') {
    return { date, completed: {} };
  }
  return { date, completed: { ...stored.completed } };
}

/** Records round completion in localStorage. Only call from finish(), never on page load or mid-round. */
export function recordDailyCompletion({ date, mode, summary }) {
  const effectiveDate = date || utcToday();
  const progress = readDailyProgress(effectiveDate);
  progress.completed[mode] = {
    completedAt: new Date().toISOString(),
    ...summary
  };
  writeJson(PROGRESS_KEY, progress);

  if (mode === 'daily' || mode === 'vintage') {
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

export function buildShareText({ mode, date, history = [], stats = null, roundSize = 8 }) {
  const label = MODE_LABELS[mode] ?? 'Daily Classic';
  const day = date || utcToday();
  const lines = [`What's My Name? · ${label} (${day})`];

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
    ? `${displayStreak} day streak · New rounds in ${countdown}. Play tomorrow to make it ${nextStreak}.`
    : `New rounds in ${countdown}. Play tomorrow to build a streak.`;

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

export function renderModeChecklist({ checklistCount, checklistGrid, date, activeMode, modesMeta, onSwitchMode }) {
  const progress = readDailyProgress(date);
  const dailyDone = ['daily', 'vintage'].filter(m => Boolean(progress.completed[m]) || m === activeMode).length;
  checklistCount.textContent = `${dailyDone} of 2 dailies`;

  const entries = [
    { id: 'daily', title: 'Daily Classic', sub: '8 curated modern faces' },
    { id: 'vintage', title: '1940s Archive', sub: '8 Library of Congress faces' },
    { id: 'community', title: 'Community Faces', sub: modesMeta?.community?.count ? `${modesMeta.community.count} live portraits` : 'Real player uploads' },
    { id: 'free', title: 'Free Play', sub: 'Endless shuffled rounds' }
  ];

  checklistGrid.replaceChildren(...entries.map(item => {
    const done = Boolean(progress.completed[item.id]);
    const isCurrent = item.id === activeMode;
    const status = done
      ? make('span', 'checklist-state is-done', '✓ Completed')
      : (isCurrent ? make('span', 'checklist-state', 'Current') : make('span', 'checklist-state is-play', 'Play →'));
    const btn = make(
      'button',
      `secondary checklist-btn${done ? ' is-done' : ''}`,
      make('span', 'checklist-btn-top', make('span', 'checklist-title', item.title), status),
      make('span', 'checklist-sub', item.sub)
    );
    btn.type = 'button';
    btn.dataset.mode = item.id;
    btn.addEventListener('click', () => onSwitchMode(item.id));
    return btn;
  }));
}
