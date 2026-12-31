// Every change that needs no AI. The server and the phone both run this same code,
// which is how the app keeps working without internet and still agrees with the server later.
import * as core from './core.js';
import * as life from './life.js';

export { clock, UserError, carryForward } from './core.js';
const { UserError, find } = core;

export const actions = {
  'tasks'(db, body, now) {
    const items = Array.isArray(body.tasks) ? body.tasks.slice(0, 200) : [];
    return { added: items.map((t) => core.addTask(db, t || {}, now)).filter(Boolean).map((t) => t.id) };
  },
  'task/edit'(db, body, now) {
    const task = find(db, body.id);
    core.editTask(db, task, body, now);
    if ('done' in body) core.setDone(db, task, body.done, now);
  },
  'task/delete'(db, body) { core.removeTask(db, find(db, body.id).id); },
  'step'(db, body) {
    const task = find(db, body.id);
    if (body.add !== undefined && !String(body.add).trim()) throw new UserError('Type a step first.');
    if (body.add) task.steps.push(core.makeStep(db, body.add));
    const step = task.steps.find((s) => s.id === body.stepId);
    if (step && 'done' in body) step.done = !!body.done;
    if (step && body.remove) task.steps = task.steps.filter((s) => s !== step);
  },
  'snooze'(db, body, now) {
    const minutes = Math.min(720, Math.max(1, Math.round(Number(body.minutes)) || 15));
    find(db, body.id).snoozeUntil = now.ms + minutes * 60000;
  },
  'timer'(db, body, now) { if (body.on) core.startTimer(db, find(db, body.id), now); else core.stopTimer(db, now); },
  'top'(db, body, now) { life.switchTop(db, find(db, body.id), !!body.on, now.date); },
  'plan'(db, body, now) {
    if (!core.openTasks(db).length) throw new UserError('Add some tasks first, then plan your day.');
    usePlan(db, simplePlan(db, now, planEnd(db, body)));
  },
  'habit/save'(db, body, now) { life.saveHabit(db, body, now.date); },
  'habit/tick'(db, body, now) { life.tickHabit(life.findHabit(db, body.id), !!body.on, now.date); },
  'habit/delete'(db, body) { const habit = life.findHabit(db, body.id); db.habits = db.habits.filter((x) => x !== habit); },
  'goal/edit'(db, body, now) { life.editGoal(db, life.findGoal(db, body.id), body, now.date); },
  'goal/delete'(db, body) { life.removeGoal(db, life.findGoal(db, body.id)); },
  'clear-done'(db) { db.tasks.filter((t) => t.done).forEach((t) => core.removeTask(db, t.id)); },
  'clear-plan'(db) { db.plan = null; },
  'settings'(db, body) { core.changeSettings(db, body); },
};

// ---------- planning ----------

export const planEnd = (db, body) => core.toMin(/^([01]\d|2[0-3]):[0-5]\d$/.test(body.until) ? body.until : db.settings.dayEnd);
export function planStart(db, now, until) {
  const from = Math.max(Math.ceil(now.min / 5) * 5, core.toMin(db.settings.dayStart));
  if (until - from < 15) throw new UserError('That time has almost passed. Pick a later finish time.');
  return from;
}
export function buildPlan(db, now, until, { order, note, top }) {
  const blocks = core.layOut(db, order, planStart(db, now, until), until, now.date);
  if (!blocks.length) throw new UserError('Nothing to plan in that time. Give a task a date, or pick a later finish time.');
  return { plan: { date: now.date, until, blocks, note: String(note || '') }, top: (top || []).map(String) };
}
export function simplePlan(db, now, until) {
  const order = core.simpleOrder(db, now);
  return buildPlan(db, now, until, { order, top: order.slice(0, 3).map((o) => o.id) });
}
// A top 3 you chose yourself is never replaced.
export function usePlan(db, { plan, top }) {
  db.plan = plan;
  if (db.top?.date !== plan.date) life.setTop(db, top.length ? top : plan.blocks.map((b) => b.id), plan.date);
}

// ---------- what the screen shows ----------

export function view(db, now) {
  const p = life.pace(db, now.date);
  const likely = {};
  for (const t of core.openTasks(db)) { const m = life.realMinutes(t, p); if (m !== t.minutes) likely[t.id] = m; }
  return {
    version: db.version, tasks: db.tasks, plan: db.plan, today: now.date, minute: now.min, timer: db.timer, settings: db.settings,
    goals: db.goals.map((g) => life.goalView(db, g, now.date)), habits: db.habits.map((x) => life.habitView(x, now.date)),
    top: db.top?.date === now.date ? db.top.ids : [], pace: p, likely,
    streak: core.streak(db, now.date), week: core.review(db, now.date), review: db.review,
  };
}
