// Goals, the top 3, habits, and learning how long things really take.
// Like core.js, nothing here touches the network.
import { UserError, WEEKDAYS, addDays, addTask, openTasks, removeTask, weekday } from './core.js';

const cleanText = (v, max) => String(v ?? '').trim().slice(0, max);
const between = (v, low, high, normal) => Math.min(high, Math.max(low, Math.round(Number(v)) || normal));

// ---------- how long things really take ----------

const median = (list) => { const s = [...list].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };

// Compares the timer with the guess, for the last 60 days. Needs 3 timed tasks before it says anything.
export function pace(db, date) {
  const since = addDays(date, -60);
  const timed = db.log.filter((x) => x.spent && x.date >= since && x.spent / x.minutes >= 0.2);
  const factor = (list) => (list.length >= 3 ? Math.min(2.5, Math.max(0.5, median(list.map((x) => x.spent / x.minutes)))) : null);
  const byCategory = {};
  for (const c of new Set(timed.map((x) => x.category))) {
    const f = c && factor(timed.filter((x) => x.category === c));
    if (f) byCategory[c] = f;
  }
  return { all: factor(timed), byCategory, samples: timed.length };
}
export function realMinutes(task, p) {
  const f = p.byCategory[task.category] || p.all;
  if (!f || Math.abs(f - 1) < 0.1) return task.minutes;
  return Math.min(720, Math.max(5, Math.round((task.minutes * f) / 5) * 5));
}

// ---------- top 3 ----------

export function setTop(db, ids, date) {
  const known = [...new Set(ids.map(String))].filter((id) => openTasks(db).some((t) => t.id === id));
  db.top = { date, ids: known.slice(0, 3) };
}
export function switchTop(db, task, on, date) {
  const ids = db.top?.date === date ? db.top.ids : [];
  if (!on) { db.top = { date, ids: ids.filter((x) => x !== task.id) }; return; }
  if (ids.includes(task.id)) return;
  if (task.done) throw new UserError('That task is already done.');
  if (ids.length >= 3) throw new UserError('You already have three. Take one out first.');
  db.top = { date, ids: [...ids, task.id] };
}
export const topTasks = (db, date) => (db.top?.date === date ? db.top.ids.map((id) => db.tasks.find((t) => t.id === id)).filter(Boolean) : []);

// ---------- habits ----------

const isDue = (habit, date) => habit.days.includes(WEEKDAYS[weekday(date)]);
export const habitsFor = (db, date) => db.habits.filter((x) => isDue(x, date));
export const habitsLeft = (db, date) => habitsFor(db, date).filter((x) => !x.done.includes(date));

export function saveHabit(db, input, date) {
  const name = cleanText(input.name, 60);
  if (!name) throw new UserError('Give the habit a name.');
  const days = WEEKDAYS.filter((d) => Array.isArray(input.days) && input.days.includes(d));
  if (!days.length) throw new UserError('Pick at least one day.');
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time) ? input.time : '';
  const old = db.habits.find((x) => x.id === String(input.id));
  if (old) { Object.assign(old, { name, days, time }); return; }
  if (db.habits.length >= 12) throw new UserError('Twelve habits is the limit. Remove one first.');
  db.habits.push({ id: String(db.nextId++), name, days, time, done: [], since: date, reminded: '' });
}
export function findHabit(db, id) {
  const habit = db.habits.find((x) => x.id === String(id));
  if (!habit) throw new UserError('That habit no longer exists.', 404);
  return habit;
}
export function tickHabit(habit, on, date) {
  habit.done = habit.done.filter((d) => d !== date);
  if (on) habit.done = [...habit.done, date].sort().slice(-400);
}
// Only the habit's own days count, and today never breaks a streak.
export function habitView(habit, date) {
  const done = new Set(habit.done);
  let streak = done.has(date) ? 1 : 0;
  for (let i = 1; i < 400; i++) {
    const d = addDays(date, -i);
    if (done.has(d)) streak++;
    else if (isDue(habit, d)) break;
  }
  const week = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6)).filter((d) => d >= habit.since && isDue(habit, d));
  return { id: habit.id, name: habit.name, days: habit.days, time: habit.time, today: isDue(habit, date), done: done.has(date), streak, weekDone: week.filter((d) => done.has(d)).length, weekDue: week.length };
}

// ---------- goals ----------

const MAX_OPEN = 5; // unfinished tasks per goal, so a hard week does not turn into a pile

export function addGoal(db, input, date) {
  const title = cleanText(input.title, 200);
  if (!title) throw new UserError('Write your goal first.');
  if (db.goals.filter((g) => g.status === 'active').length >= 5) throw new UserError('Five goals at once is the limit. Finish or pause one first.');
  const by = /^\d{4}-\d{2}-\d{2}$/.test(input.by) && input.by > date ? input.by : '';
  const goal = { id: String(db.nextId++), title, by, why: cleanText(input.why, 500), hours: between(input.hours, 1, 40, 3), status: 'active', since: date, nextPlan: date, focus: '', path: [], finished: 0 };
  db.goals.push(goal);
  return goal;
}
export function findGoal(db, id) {
  const goal = db.goals.find((g) => g.id === String(id));
  if (!goal) throw new UserError('That goal no longer exists.', 404);
  return goal;
}
export function editGoal(db, goal, input, date) {
  if ('title' in input && cleanText(input.title, 200)) goal.title = cleanText(input.title, 200);
  if ('by' in input) goal.by = /^\d{4}-\d{2}-\d{2}$/.test(input.by) ? input.by : '';
  if ('hours' in input) goal.hours = between(input.hours, 1, 40, 3);
  if (['active', 'paused', 'reached'].includes(input.status) && input.status !== goal.status) {
    goal.status = input.status;
    if (input.status === 'active') goal.nextPlan = date;
    else dropGoalTasks(db, goal);
  }
}
const dropGoalTasks = (db, goal) => openTasks(db).filter((t) => t.goalId === goal.id).forEach((t) => removeTask(db, t.id));
export function removeGoal(db, goal) {
  dropGoalTasks(db, goal);
  db.goals = db.goals.filter((g) => g !== goal);
}
export const goalsToPlan = (db, date) => db.goals.filter((g) => g.status === 'active' && g.nextPlan <= date && !(g.by && g.by < date));
export const roomFor = (db, goal) => MAX_OPEN - openTasks(db).filter((t) => t.goalId === goal.id).length;

// Puts the AI's week into the list. Dates always land inside the next 7 days.
export function applyGoalWeek(db, goal, week, now) {
  const last = goal.by && goal.by < addDays(now.date, 6) ? goal.by : addDays(now.date, 6);
  const added = [];
  for (const t of week.tasks.slice(0, Math.max(0, roomFor(db, goal)))) {
    const due = t.due >= now.date && t.due <= last ? t.due : last;
    const task = addTask(db, { title: t.title, minutes: t.minutes, notes: t.notes, category: t.category, due }, now);
    if (task) { task.goalId = goal.id; added.push(task); }
  }
  goal.focus = cleanText(week.focus, 300);
  if (!goal.path.length) goal.path = week.path.map((x) => cleanText(x, 200)).filter(Boolean).slice(0, 8);
  goal.nextPlan = addDays(now.date, 7);
  return added;
}
export function goalView(db, goal, date) {
  const mine = openTasks(db).filter((t) => t.goalId === goal.id);
  return { ...goal, open: mine.map((t) => t.id), late: !!goal.by && goal.by < date, finishedThisWeek: db.log.filter((x) => x.goalId === goal.id && x.date > addDays(date, -7)).length };
}

// ---------- widget ----------

export function widget(db, now) {
  const top = topTasks(db, now.date);
  const left = openTasks(db).filter((t) => t.due && t.due <= now.date);
  const rest = left.filter((t) => !top.includes(t)).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  const habits = habitsFor(db, now.date);
  return {
    items: [...top, ...rest].slice(0, 5).map((t) => ({ title: t.title, time: t.time, done: t.done, top: top.includes(t) })),
    left: left.length, top: top.length, topDone: top.filter((t) => t.done).length,
    habits: habits.length, habitsDone: habits.filter((x) => x.done.includes(now.date)).length,
  };
}
