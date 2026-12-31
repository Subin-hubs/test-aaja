// The rules of the to-do list: tasks, dates, the day plan, reminders and streaks.
// Nothing here touches the network, so it is easy to read and test.
// "now" is always { ms, date: 'YYYY-MM-DD', min: minutes since midnight } in the person's own time zone.

import { habitsLeft, pace, realMinutes, topTasks } from './life.js';

export const PRIORITIES = ['high', 'normal', 'low'];
export const FIELDS = ['title', 'due', 'time', 'priority', 'minutes', 'notes', 'category', 'repeat'];
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export const DEFAULT_SETTINGS = {
  tz: 'Asia/Kathmandu',
  categories: ['Work', 'Home', 'Study', 'Personal'],
  lead: 10,              // minutes of warning before a task with a set time
  startAlerts: true,     // also say when each planned task should start
  morning: '07:00', evening: '20:00', night: '23:00', weekly: '19:00',
  weeklyDay: 6,          // 0 is Sunday, 6 is Saturday
  dayStart: '09:00', dayEnd: '21:00',
};

export const emptyDb = () => ({
  nextId: 1, version: 1, tasks: [], plan: null, log: [], days: [], timer: null, sent: {}, review: null,
  goals: [], habits: [], top: null,
  settings: structuredClone(DEFAULT_SETTINGS),
});

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- dates and times ----------

export function clock(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { ms, date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
export const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
export const toClock = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const utc = (date) => new Date(`${date}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (date, n) => { const d = utc(date); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const weekday = (date) => utc(date).getUTCDay();
export function length(min) {
  if (min < 60) return `${min} min`;
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- cleaning what people and the AI send ----------

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(utc(v)) && iso(utc(v)) === v;
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

function cleanRepeat(v) {
  if (v === 'daily' || v === 'monthly') return v;
  const m = /^weekly:([a-z,]+)$/.exec(String(v || ''));
  const days = m ? WEEKDAYS.filter((d) => m[1].split(',').includes(d)) : [];
  return days.length ? `weekly:${days.join(',')}` : '';
}
const clean = {
  title: (v) => String(v ?? '').trim().slice(0, 300),
  notes: (v) => String(v ?? '').trim().slice(0, 4000),
  due: (v) => (isDate(String(v)) ? String(v) : ''),
  time: (v) => (isTime(v) ? v : ''),
  priority: (v) => (PRIORITIES.includes(v) ? v : 'normal'),
  minutes: (v) => Math.min(720, Math.max(5, Math.round(Number(v)) || 30)),
  category: (v, db) => db.settings.categories.find((c) => c.toLowerCase() === String(v || '').toLowerCase()) || '',
  repeat: cleanRepeat,
};

export function changeSettings(db, input) {
  const s = db.settings;
  for (const f of ['morning', 'evening', 'night', 'weekly', 'dayStart', 'dayEnd']) if (isTime(input[f])) s[f] = input[f];
  if (toMin(s.dayEnd) - toMin(s.dayStart) < 60) throw new UserError('Your day needs to end at least an hour after it starts.');
  if ('lead' in input) s.lead = Math.min(120, Math.max(0, Math.round(Number(input.lead)) || 0));
  if ('startAlerts' in input) s.startAlerts = !!input.startAlerts;
  if ('weeklyDay' in input) s.weeklyDay = Math.min(6, Math.max(0, Math.round(Number(input.weeklyDay)) || 0));
  if (typeof input.tz === 'string') {
    try { clock(input.tz, 0); s.tz = input.tz; } catch { /* keep the old one */ }
  }
  if (Array.isArray(input.categories)) {
    const names = input.categories.map((c) => String(c).trim().slice(0, 30)).filter((c) => c && c.toLowerCase() !== 'none');
    s.categories = names.filter((c, i) => names.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i).slice(0, 12);
    for (const t of db.tasks) t.category = clean.category(t.category, db);
  }
}

// ---------- tasks ----------

export const openTasks = (db) => db.tasks.filter((t) => !t.done);
export const todaysTasks = (db, now) => openTasks(db).filter((t) => t.due && t.due <= now.date);
const newId = (db) => String(db.nextId++);
export const makeStep = (db, title) => ({ id: newId(db), title: clean.title(title), done: false });

export function find(db, id) {
  const task = db.tasks.find((t) => t.id === String(id));
  if (!task) throw new UserError('That task no longer exists.', 404);
  return task;
}

// Decides which reminder still makes sense after a task's date or time changes.
function setReminder(db, t, now) {
  t.reminded = '';
  t.snoozeUntil = 0;
  t.remindAtTime = false;
  if (t.due !== now.date || !t.time) return;
  if (toMin(t.time) <= now.min) t.reminded = `${t.due} ${t.time}`;            // already past
  else if (toMin(t.time) - db.settings.lead <= now.min) t.remindAtTime = true; // too close for an early warning
}

export function addTask(db, input, now) {
  if (!clean.title(input.title)) return null;
  const task = { id: newId(db), done: false, doneAt: '', createdAt: new Date(now.ms).toISOString(), steps: [], spent: 0 };
  for (const f of FIELDS) task[f] = clean[f](input[f], db);
  if ((task.time || task.repeat) && !task.due) task.due = firstDate(task.repeat, now.date);
  if (task.repeat === 'monthly') task.repeatDay = Number(task.due.slice(8));
  setReminder(db, task, now);
  db.tasks.push(task);
  return task;
}

export function editTask(db, task, input, now, fields = FIELDS) {
  const when = `${task.due} ${task.time}`;
  for (const f of fields) {
    if (!(f in input) || !clean[f]) continue;
    const value = clean[f](input[f], db);
    if (f === 'title' && !value) continue;
    task[f] = value;
    if (f === 'due') task.firstDue = ''; // a new date is a fresh start
  }
  if ((task.time || task.repeat) && !task.due) task.due = firstDate(task.repeat, now.date);
  if (task.repeat === 'monthly' && (fields.includes('due') || fields.includes('repeat'))) task.repeatDay = Number(task.due.slice(8));
  if (`${task.due} ${task.time}` !== when) setReminder(db, task, now);
  // A task moved to a later day leaves today's plan.
  if (db.plan && task.due > db.plan.date) dropFromPlan(db, task.id);
  if (db.top && task.due > db.top.date) dropFromTop(db, task.id);
}
function dropFromPlan(db, id) {
  if (db.plan) db.plan.blocks = db.plan.blocks.filter((b) => b.id !== id);
}
function dropFromTop(db, id) {
  if (db.top) db.top.ids = db.top.ids.filter((x) => x !== id);
}
export function removeTask(db, id) {
  db.tasks = db.tasks.filter((t) => t.id !== id);
  if (db.timer?.id === id) db.timer = null;
  dropFromPlan(db, id);
  dropFromTop(db, id);
}

function firstDate(repeat, date) {
  if (!repeat.startsWith('weekly:')) return date;
  const days = repeat.slice(7).split(',');
  let d = date;
  while (!days.includes(WEEKDAYS[weekday(d)])) d = addDays(d, 1);
  return d;
}
export function nextDate(task, today) {
  const from = task.due > today ? task.due : today;
  if (task.repeat !== 'monthly') return firstDate(task.repeat, addDays(from, 1));
  const [y, m] = from.split('-').map(Number);
  const day = task.repeatDay || Number(from.slice(8));
  for (let i = 0; ; i++) {
    const last = new Date(Date.UTC(y, m + i, 0)).getUTCDate();
    const next = iso(new Date(Date.UTC(y, m - 1 + i, Math.min(day, last))));
    if (next > from) return next;
  }
}

export function setDone(db, task, done, now) {
  if (!!done === task.done) return;
  if (done) {
    if (db.timer?.id === task.id) stopTimer(db, now);
    task.done = true;
    task.doneAt = new Date(now.ms).toISOString();
    db.log.push({
      id: task.id, title: task.title, category: task.category, date: now.date, minutes: task.minutes, spent: task.spent || 0, goalId: task.goalId,
      late: task.firstDue ? Math.round((utc(now.date) - utc(task.firstDue)) / 864e5) : 0,
    });
    db.log = db.log.slice(-1500);
    const goal = db.goals.find((g) => g.id === task.goalId);
    if (goal) goal.finished++;
    if (!db.days.includes(now.date)) db.days.push(now.date);
    if (task.repeat) {
      const next = addTask(db, { ...task, due: nextDate(task, now.date) }, now);
      if (task.repeatDay) next.repeatDay = task.repeatDay;
      next.steps = task.steps.map((s) => makeStep(db, s.title));
      task.nextTask = next.id;
    }
    return;
  }
  task.done = false;
  task.doneAt = '';
  const at = db.log.findLastIndex((x) => x.id === task.id);
  const [entry] = at >= 0 ? db.log.splice(at, 1) : [];
  const goal = db.goals.find((g) => g.id === task.goalId);
  if (goal && goal.finished) goal.finished--;
  if (entry && !db.log.some((x) => x.date === entry.date)) db.days = db.days.filter((d) => d !== entry.date);
  if (task.nextTask) { // take back the repeat that finishing it created
    if (db.tasks.find((t) => t.id === task.nextTask && !t.done)) removeTask(db, task.nextTask);
    task.nextTask = '';
  }
}

// ---------- timer ----------

export function stopTimer(db, now) {
  const task = db.timer && db.tasks.find((t) => t.id === db.timer.id);
  if (task) task.spent = (task.spent || 0) + Math.min(720, Math.max(1, Math.round((now.ms - db.timer.start) / 60000)));
  db.timer = null;
}
export function startTimer(db, task, now) {
  if (task.done) throw new UserError('That task is already done.');
  if (db.timer) stopTimer(db, now);
  db.timer = { id: task.id, start: now.ms };
}

// ---------- the day plan ----------

// What may go into today's plan. A repeating task waits for its own day.
export const plannable = (db, now) => openTasks(db).filter((t) => !(t.repeat && t.due > now.date));

// Used when there is no AI: oldest unfinished work first, then today, then what is important or due soon.
export function simpleOrder(db, now) {
  const soon = addDays(now.date, 3);
  const p = pace(db, now.date);
  const rank = (t) => (t.firstDue ? 0 : t.due && t.due <= now.date ? 1 : t.priority === 'high' ? 2 : 3);
  const why = ['It was left over, so clear it first.', 'It is due today.', 'It is important.', 'Its deadline is close.'];
  return plannable(db, now)
    .filter((t) => rank(t) < 3 || (t.due && t.due <= soon))
    .sort((a, b) => rank(a) - rank(b) || PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || (a.due || '9').localeCompare(b.due || '9'))
    .map((t) => ({ id: t.id, minutes: realMinutes(t, p), why: why[rank(t)] }));
}

function firstGap(blocks, from, minutes) {
  let start = from;
  for (const b of [...blocks].sort((a, z) => a.start - z.start)) {
    if (b.start + b.minutes <= start) continue;
    if (start + minutes <= b.start) break;
    start = b.start + b.minutes;
  }
  return start;
}

// The AI (or simpleOrder) picks the order. This puts it on the clock: set times
// stay where they are, and everything else goes into the first gap where it fits.
export function layOut(db, order, from, until, date) {
  const blocks = [];
  const seen = new Set();
  const p = pace(db, date);
  const why = new Map(order.map((o) => [String(o.id), o.why]));
  for (const t of openTasks(db)) {
    if (t.due !== date || !t.time || toMin(t.time) < from) continue;
    blocks.push({ id: t.id, start: toMin(t.time), minutes: realMinutes(t, p), why: why.get(t.id) || 'This one has a set time.' });
    seen.add(t.id);
  }
  for (const o of order) {
    const id = String(o.id);
    if (seen.has(id) || !openTasks(db).some((t) => t.id === id)) continue;
    seen.add(id);
    const minutes = clean.minutes(o.minutes);
    const start = firstGap(blocks, from, minutes);
    if (start + minutes <= until) blocks.push({ id, start, minutes, why: String(o.why || '') });
  }
  return blocks.sort((a, z) => a.start - z.start);
}

// Running late: a task whose time ran out moves to the next free time.
function shiftPlan(db, now) {
  const plan = db.plan;
  if (!plan || plan.date !== now.date || now.min >= plan.until) return false;
  const task = (b) => db.tasks.find((t) => t.id === b.id);
  const end = (b) => b.start + b.minutes;
  if (!plan.blocks.some((b) => !task(b).done && end(b) <= now.min && db.timer?.id !== b.id)) return false;

  const hasSetTime = (b) => task(b).due === now.date && task(b).time && toMin(task(b).time) === b.start;
  const stays = (b) => task(b).done || db.timer?.id === b.id || (end(b) > now.min && (b.start <= now.min || hasSetTime(b)));
  const kept = plan.blocks.filter(stays);
  const from = Math.ceil(now.min / 5) * 5;
  for (const b of plan.blocks.filter((x) => !stays(x))) {
    const start = firstGap(kept, from, b.minutes);
    if (start + b.minutes <= plan.until) kept.push({ ...b, start, moved: true });
    else plan.left = [...(plan.left || []), b.id];
  }
  plan.blocks = kept.sort((a, z) => a.start - z.start);
  return true;
}

// ---------- carrying unfinished work forward ----------

export function carryForward(db, now) {
  let changed = false;
  for (const t of openTasks(db)) {
    if (!t.due || t.due >= now.date) continue;
    t.firstDue = t.firstDue || t.due;
    t.due = now.date;
    setReminder(db, t, now);
    changed = true;
  }
  const old = new Date(now.ms - 30 * 864e5).toISOString();
  if (db.tasks.some((t) => t.done && t.doneAt < old)) {
    db.tasks.filter((t) => t.done && t.doneAt < old).forEach((t) => removeTask(db, t.id));
    changed = true;
  }
  return shiftPlan(db, now) || changed;
}

// ---------- reminders ----------

const JOBS = ['morning', 'evening', 'night', 'weekly'];
const jobIsToday = (db, job, date) => job !== 'weekly' || weekday(date) === db.settings.weeklyDay;
const remindMin = (db, t) => toMin(t.time) - (t.remindAtTime ? 0 : db.settings.lead);
const waitsForReminder = (t, now) => t.time && t.due === now.date && !t.snoozeUntil && t.reminded !== `${t.due} ${t.time}`;
const waitsToStart = (db, b) => {
  const t = db.tasks.find((x) => x.id === b.id);
  return t && !t.done && !t.time && !b.told && db.timer?.id !== t.id;
};

// Everything that should be sent right now. Marks each one, so nothing is sent twice.
export function takeDue(db, now) {
  const out = [];
  const taskNote = (t, title, body) => out.push({ kind: 'note', title, body, tag: `task-${t.id}`, taskId: t.id, url: '/' });
  for (const t of openTasks(db)) {
    if (t.snoozeUntil && t.snoozeUntil <= now.ms) {
      t.snoozeUntil = 0;
      t.reminded = `${t.due} ${t.time}`;
      taskNote(t, t.title, `Time to do this. It takes about ${length(t.minutes)}.`);
    } else if (waitsForReminder(t, now) && remindMin(db, t) <= now.min) {
      t.reminded = `${t.due} ${t.time}`;
      const wait = toMin(t.time) - now.min;
      if (wait > -60) taskNote(t, t.title, wait > 0 ? `In ${length(wait)}, at ${t.time}. It takes about ${length(t.minutes)}.` : `Now, at ${t.time}. It takes about ${length(t.minutes)}.`);
    }
  }
  if (db.settings.startAlerts && db.plan?.date === now.date) {
    for (const b of db.plan.blocks) {
      if (b.start > now.min || !waitsToStart(db, b)) continue;
      b.told = true;
      const t = find(db, b.id);
      if (now.min - b.start < 15) taskNote(t, `Start: ${t.title}`, `Planned from ${toClock(b.start)} to ${toClock(b.start + b.minutes)}.`);
    }
  }
  for (const x of habitsLeft(db, now.date)) {
    if (!x.time || x.reminded === now.date || toMin(x.time) > now.min) continue;
    x.reminded = now.date;
    if (now.min - toMin(x.time) < 60) out.push({ kind: 'note', title: x.name, body: 'Time for your habit.', tag: `habit-${x.id}`, habitId: x.id, url: '/#goals' });
  }
  for (const job of JOBS) {
    const at = toMin(db.settings[job]);
    if (!jobIsToday(db, job, now.date) || db.sent[job] === now.date || now.min < at) continue;
    db.sent[job] = now.date;
    if (now.min < at + 120) out.push({ kind: job });
  }
  return out;
}

// When to wake up next. Never more than an hour away, which also covers clock changes.
export function nextWake(db, now) {
  const mins = [1440];
  for (const job of JOBS) if (jobIsToday(db, job, now.date) && db.sent[job] !== now.date) mins.push(toMin(db.settings[job]));
  for (const t of openTasks(db)) if (waitsForReminder(t, now)) mins.push(remindMin(db, t));
  for (const x of habitsLeft(db, now.date)) if (x.time && x.reminded !== now.date) mins.push(toMin(x.time));
  if (db.plan?.date === now.date) {
    for (const b of db.plan.blocks) {
      if (db.settings.startAlerts && waitsToStart(db, b)) mins.push(b.start);
      if (b.start + b.minutes > now.min) mins.push(b.start + b.minutes);
    }
  }
  const minuteStart = now.ms - (now.ms % 60000);
  const times = mins.map((m) => minuteStart + Math.max(1, m - now.min) * 60000);
  for (const t of openTasks(db)) if (t.snoozeUntil) times.push(Math.max(t.snoozeUntil, now.ms + 1000));
  return Math.min(now.ms + 3600000, ...times);
}

const names = (tasks) => tasks.slice(0, 3).map((t) => t.title).join(', ') + (tasks.length > 3 ? ` and ${tasks.length - 3} more` : '');
const total = (tasks) => length(tasks.reduce((n, t) => n + t.minutes, 0));

export function jobNote(db, job, now) {
  const left = todaysTasks(db, now);
  if (job === 'morning') {
    const blocks = db.plan?.date === now.date ? db.plan.blocks.filter((b) => !find(db, b.id).done) : [];
    const top = topTasks(db, now.date).filter((t) => !t.done);
    if (top.length) {
      const first = blocks[0] ? ` Start at ${toClock(blocks[0].start)} with ${find(db, blocks[0].id).title}.` : '';
      return { title: `Today's top ${top.length === 1 ? 'task' : top.length}`, body: `${top.map((t) => t.title).join(', ')}.${first}`, tag: 'day', url: '/' };
    }
    if (!blocks.length) return { title: 'Nothing planned today', body: 'Add a task if something comes up.', tag: 'day', url: '/' };
    return { title: `Your day is planned: ${plural(blocks.length, 'task')}`, body: `First, ${toClock(blocks[0].start)}: ${find(db, blocks[0].id).title}. About ${length(blocks.reduce((n, b) => n + b.minutes, 0))} in all.`, tag: 'day', url: '/' };
  }
  if (job === 'evening') {
    const habits = habitsLeft(db, now.date).map((x) => x.name);
    const also = habits.length ? ` Habits left: ${habits.join(', ')}.` : '';
    if (left.length) return { title: `${plural(left.length, 'task')} to finish tonight`, body: `${names(left)}. About ${total(left)}. Tap to choose what to do and what can wait.${also}`, tag: 'day', url: '/#evening' };
    if (habits.length) return { title: `${plural(habits.length, 'habit')} left today`, body: `${habits.join(', ')}. Your tasks are done.`, tag: 'day', url: '/#evening' };
    const s = streak(db, now.date);
    return s.today ? { title: 'Everything is done today', body: `That makes ${plural(s.now, 'day')} in a row.`, tag: 'day', url: '/#week' } : null;
  }
  if (job === 'night') {
    return left.length ? { title: `Last call: ${plural(left.length, 'task')} left`, body: `${names(left)}. Anything unfinished moves to tomorrow.`, tag: 'day', url: '/#evening' } : null;
  }
  const r = review(db, now.date);
  return { title: `Your week: ${plural(r.count, 'task')} finished`, body: 'Tap to see how the week went.', tag: 'week', url: '/#week' };
}

// ---------- streak and weekly review ----------

// A day counts when at least one task is finished. Today only adds to the streak, it never breaks it.
export function streak(db, date) {
  const days = new Set(db.days);
  const today = days.has(date);
  let now = 0;
  for (let d = today ? date : addDays(date, -1); days.has(d); d = addDays(d, -1)) now++;
  let best = 0, run = 0, before = '';
  for (const d of [...days].sort()) {
    run = before && addDays(before, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    before = d;
  }
  return { now, best, today };
}

export function review(db, date) {
  const start = addDays(date, -6);
  const week = db.log.filter((x) => x.date >= start && x.date <= date);
  const last = db.log.filter((x) => x.date >= addDays(start, -7) && x.date < start);
  const byCategory = {};
  for (const x of week) byCategory[x.category || 'No category'] = (byCategory[x.category || 'No category'] || 0) + 1;
  const timed = week.filter((x) => x.spent);
  const sum = (list, f) => list.reduce((n, x) => n + x[f], 0);
  return {
    count: week.length, lastCount: last.length, late: week.filter((x) => x.late > 0).length,
    minutes: sum(week.map((x) => ({ m: x.spent || x.minutes })), 'm'),
    timed: timed.length, guessed: sum(timed, 'minutes'), took: sum(timed, 'spent'),
    days: Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((d) => ({ date: d, count: week.filter((x) => x.date === d).length })),
    categories: Object.entries(byCategory).sort((a, b) => b[1] - a[1]),
    stuck: openTasks(db).filter((t) => t.firstDue && t.firstDue < date).sort((a, b) => a.firstDue.localeCompare(b.firstDue)).slice(0, 5)
      .map((t) => ({ id: t.id, title: t.title, days: Math.round((utc(date) - utc(t.firstDue)) / 864e5) })),
  };
}

// The reminders for the rest of today and tomorrow, so a phone can set them in advance and
// ring without internet. Tags match the ones takeDue uses.
export function upcoming(db, now) {
  const out = [];
  const tomorrow = addDays(now.date, 1);
  const minuteStart = now.ms - (now.ms % 60000);
  const add = (day, min, tag, title, body) => {
    const at = minuteStart + (day * 1440 + min - now.min) * 60000;
    if (at > now.ms) out.push({ at, tag, title, body });
  };
  for (const t of openTasks(db)) {
    if (t.snoozeUntil > now.ms) out.push({ at: t.snoozeUntil, tag: `task-${t.id}`, title: t.title, body: 'Time to do this.' });
    if (waitsForReminder(t, now)) add(0, remindMin(db, t), `task-${t.id}`, t.title, `At ${t.time}. It takes about ${length(t.minutes)}.`);
    if (t.time && t.due === tomorrow) add(1, toMin(t.time) - db.settings.lead, `task-${t.id}`, t.title, `At ${t.time}. It takes about ${length(t.minutes)}.`);
  }
  if (db.settings.startAlerts && db.plan?.date === now.date) {
    for (const b of db.plan.blocks) if (waitsToStart(db, b)) add(0, b.start, `task-${b.id}`, `Start: ${find(db, b.id).title}`, `Planned from ${toClock(b.start)} to ${toClock(b.start + b.minutes)}.`);
  }
  for (const [day, date] of [now.date, tomorrow].entries()) {
    for (const x of habitsLeft(db, date)) if (x.time) add(day, toMin(x.time), `habit-${x.id}`, x.name, 'Time for your habit.');
    const s = db.settings;
    if (!(day === 0 && db.sent.morning === date)) add(day, toMin(s.morning), 'day', 'Good morning', 'Open Aaja to see your plan for today.');
    for (const job of ['evening', 'night']) {
      const note = day === 0 ? jobNote(db, job, now) : { title: job === 'evening' ? 'Evening check' : 'Last call', body: job === 'evening' ? 'See what is left to finish tonight.' : 'Anything unfinished moves to tomorrow.' };
      if (note && !(day === 0 && db.sent[job] === date)) add(day, toMin(s[job]), 'day', note.title, note.body);
    }
    if (weekday(date) === s.weeklyDay) add(day, toMin(s.weekly), 'week', 'Your week', 'Open Aaja to see how the week went.');
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 40); // iPhone keeps at most 64 per app
}
