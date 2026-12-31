// Aaja on Cloudflare. Files in /public are served as they are. Everything under
// /api goes to one TodoList object, which stores the list and wakes itself up for reminders.
import { DurableObject } from 'cloudflare:workers';
import * as core from '../public/shared/core.js';
import * as life from '../public/shared/life.js';
import { actions, view, planEnd, planStart, buildPlan, simplePlan, usePlan } from '../public/shared/actions.js';
import * as ai from './ai.js';
import { makeKeys, isSubscription, sendPush } from './push.js';

const { UserError } = core;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    return env.LIST.get(env.LIST.idFromName('main')).fetch(request);
  },
};

const reply = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const same = (a, b) => {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
};

export class TodoList extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.lastUndo = null;
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get('db');
      this.db = { ...core.emptyDb(), ...saved };
      this.db.settings = { ...core.DEFAULT_SETTINGS, ...saved?.settings };
      this.secret = await ctx.storage.get('secret');
      if (!this.secret) {
        this.secret = { session: hex(crypto.getRandomValues(new Uint8Array(32))), push: await makeKeys() };
        await ctx.storage.put('secret', this.secret);
      }
      if (!this.secret.widget) {
        this.secret.widget = hex(crypto.getRandomValues(new Uint8Array(24)));
        await ctx.storage.put('secret', this.secret);
      }
      this.devices = (await ctx.storage.get('devices')) || [];
      this.handed = (await ctx.storage.get('handed')) || [];  // reminders the iPhone widget has set
      this.seen = (await ctx.storage.get('seen')) || [];      // changes already made, so a repeat does nothing
      this.tries = (await ctx.storage.get('tries')) || { count: 0, since: 0 };
    });
  }

  now() { return core.clock(this.db.settings.tz, Date.now()); }

  async save() {
    this.ctx.storage.put('db', this.db);
    await this.ctx.storage.setAlarm(core.nextWake(this.db, this.now()));
  }

  // Every change keeps a copy of what was there before, so it can be undone.
  async change(fn) {
    const before = JSON.stringify(this.db);
    let result;
    try { result = fn(); } catch (err) { this.db = JSON.parse(before); throw err; } // half a change is never kept
    core.carryForward(this.db, this.now());
    this.db.version++;
    this.lastUndo = { id: this.db.version, before };
    await this.save();
    return result;
  }

  // ---------- signing in ----------

  async token(expires) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${this.secret.session}:${this.env.APP_PASSWORD}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return `${expires}.${hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(expires))))}`;
  }
  async signedIn(request) {
    const cookie = /(?:^|;\s*)aaja=([0-9]+)\.([a-f0-9]+)/.exec(request.headers.get('cookie') || '');
    return !!cookie && Number(cookie[1]) > Date.now() && same(`${cookie[1]}.${cookie[2]}`, await this.token(cookie[1]));
  }
  async signIn(body, secure) {
    if (this.tries.count >= 10 && Date.now() - this.tries.since < 900000) throw new UserError('Too many wrong passwords. Wait 15 minutes, then try again.', 429);
    if (Date.now() - this.tries.since > 900000) this.tries = { count: 0, since: Date.now() };
    if (!same(String(body.password || ''), this.env.APP_PASSWORD)) {
      this.tries.count++;
      await this.ctx.storage.put('tries', this.tries);
      throw new UserError('That password is not right.', 403);
    }
    this.tries.count = 0;
    await this.ctx.storage.put('tries', this.tries);
    const token = await this.token(Date.now() + 365 * 864e5);
    return reply({ ok: true }, 200, { 'set-cookie': `aaja=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}` });
  }

  // ---------- requests ----------

  async fetch(request) {
    try {
      const url = new URL(request.url);
      this.origin = url.origin;
      if (!this.env.APP_PASSWORD || this.env.APP_PASSWORD.length < 8) {
        throw new UserError('Almost ready. In Cloudflare, add a secret named APP_PASSWORD with at least 8 characters.', 503);
      }
      let body = {};
      if (request.method === 'POST') {
        // Requiring JSON also stops other websites from posting to the app behind your back.
        if (!/^application\/json/.test(request.headers.get('content-type') || '')) throw new UserError('Expected JSON.', 415);
        const text = await request.text();
        if (text.length > 1000000) throw new UserError('That is too long.', 413);
        try { body = JSON.parse(text || '{}'); } catch { throw new UserError('That request was not valid.'); }
        if (!body || typeof body !== 'object') throw new UserError('That request was not valid.');
      }
      const name = `${request.method} ${url.pathname.slice(5)}`;
      // The iPhone widget and Siri use their own key. It opens these two things and nothing else.
      if (Object.hasOwn(keyRoutes, name)) {
        const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
        if (!same(given, this.secret.widget)) throw new UserError('That key is not right. Copy it again from Settings.', 401);
        if (core.carryForward(this.db, this.now())) { this.db.version++; await this.save(); }
        return reply(await keyRoutes[name].call(this, body));
      }
      if (name === 'POST login') return await this.signIn(body, url.protocol === 'https:');
      if (!(await this.signedIn(request))) throw new UserError('Sign in first.', 401);
      if (core.carryForward(this.db, this.now())) { this.db.version++; await this.save(); }
      const op = typeof body._op === 'string' ? body._op.slice(0, 60) : '';
      if (op && this.seen.includes(op)) return reply(this.state({ added: [] }));
      const action = request.method === 'POST' && Object.hasOwn(actions, name.slice(5)) && actions[name.slice(5)];
      let answer;
      if (Object.hasOwn(routes, name)) answer = await routes[name].call(this, body);
      else if (action) { const extra = await this.change(() => action(this.db, body, this.now())); answer = this.changed(extra); }
      else throw new UserError('Not found.', 404);
      if (op) await this.remember([op]);
      return reply(answer);
    } catch (err) {
      if (err instanceof UserError) return reply({ error: err.message }, err.status);
      if (err instanceof ai.AIError) return reply({ error: err.message }, 502);
      console.error(err.stack || err);
      return reply({ error: 'Something went wrong in the app. Try again.' }, 500);
    }
  }

  state(extra = {}) { return { ...view(this.db, this.now()), aiReady: !!this.env.AI_KEY, ...extra }; }
  async remember(ops) {
    this.seen = [...this.seen, ...ops].slice(-1000);
    await this.ctx.storage.put('seen', this.seen);
  }
  changed(extra) { return this.state({ undoId: this.lastUndo?.id, ...extra }); }

  ai() {
    if (!this.env.AI_KEY) throw new UserError('Add the AI_KEY secret in Cloudflare to use this.', 428);
    return { key: this.env.AI_KEY.trim(), env: this.env, now: this.now(), categories: this.db.settings.categories };
  }

  async makePlan(until) {
    const now = this.now();
    const p = life.pace(this.db, now.date);
    const real = core.plannable(this.db, now).map((t) => ({ ...t, minutes: life.realMinutes(t, p) }));
    const answer = await ai.plan(this.ai(), real, until - planStart(this.db, now, until), this.db.goals);
    return buildPlan(this.db, this.now(), until, answer);
  }

  async planGoal(goal) {
    const { db } = this;
    const open = core.openTasks(db).filter((t) => t.goalId === goal.id).map((t) => t.title);
    const finished = db.log.filter((x) => x.goalId === goal.id).slice(-20).map((x) => x.title);
    return ai.goalWeek(this.ai(), goal, { open, finished, room: Math.max(0, life.roomFor(db, goal)) });
  }

  // ---------- reminders ----------

  async alarm() {
    try {
      const now = this.now();
      core.carryForward(this.db, now);
      const due = core.takeDue(this.db, now);
      this.db.version++;
      this.ctx.storage.put('db', this.db); // saved before sending, so a retry never sends twice
      for (const item of due) {
        if (item.kind === 'morning') await this.morning();
        if (item.kind === 'weekly') await this.weekly();
        const note = item.kind === 'note' ? item : core.jobNote(this.db, item.kind, this.now());
        if (note) await this.notify(note);
      }
    } finally {
      await this.save();
    }
  }
  async morning() {
    const { date } = this.now();
    for (const { id } of life.goalsToPlan(this.db, date)) {
      const goal = life.findGoal(this.db, id);
      if (life.roomFor(this.db, goal) < 1) { goal.nextPlan = core.addDays(date, 1); continue; } // still busy with last week
      try {
        const week = await this.planGoal(goal);
        const same = this.db.goals.find((g) => g.id === id && g.status === 'active'); // it may have changed meanwhile
        if (same) life.applyGoalWeek(this.db, same, week, this.now());
      } catch (err) { console.log('No goal tasks this time:', err.message); }
    }
    if (this.db.plan?.date === date || !core.openTasks(this.db).length) return;
    const until = core.toMin(this.db.settings.dayEnd);
    let plan = null;
    try { plan = await this.makePlan(until); } catch (err) { console.log('Planning without the AI:', err.message); }
    try { usePlan(this.db, plan || simplePlan(this.db, this.now(), until)); } catch (err) { console.log('No plan today:', err.message); }
  }
  async weekly() {
    const now = this.now();
    let text = '';
    try { text = await ai.reviewWeek(this.ai(), core.review(this.db, now.date)); } catch (err) { console.log('Review without the AI:', err.message); }
    this.db.review = { date: now.date, text: String(text || '') };
  }
  async notify(note) {
    note = { ...note, badge: core.todaysTasks(this.db, this.now()).length };
    // Reminders that the iPhone widget has already set on the phone would otherwise ring twice.
    const onPhone = this.handed.some((x) => x.tag === note.tag && Math.abs(x.at - Date.now()) < 360000);
    const send = (d) => (onPhone && d.endpoint.includes('.push.apple.com') ? 'skipped' : sendPush(d, note, this.secret.push, this.env.CONTACT || d.app));
    const results = await Promise.all(this.devices.map(send));
    if (results.includes('gone')) {
      this.devices = this.devices.filter((d, i) => results[i] !== 'gone');
      await this.ctx.storage.put('devices', this.devices);
    }
    return results.filter((r) => r === 'sent').length;
  }
}

// ---------- what the iPhone widget and Siri can ask for ----------

const keyRoutes = {
  'GET widget'() { return { ...life.widget(this.db, this.now()), streak: core.streak(this.db, this.now().date).now, alerts: core.upcoming(this.db, this.now()) }; },
  // The widget says which reminders it has set, so they are not sent to the iPhone again.
  async 'POST widget/set'(body) {
    this.handed = (Array.isArray(body.alerts) ? body.alerts.slice(0, 64) : []).map((x) => ({ tag: String(x?.tag).slice(0, 60), at: Number(x?.at) || 0 }));
    await this.ctx.storage.put('handed', this.handed);
    return { ok: true };
  },
  async 'POST quick'(body) {
    const input = String(body.text || '').trim().slice(0, 2000);
    if (!input) throw new UserError('Nothing was said.');
    let items = [{ title: input }];
    try { items = await ai.capture(this.ai(), input); } catch (err) { console.log('Adding as spoken:', err.message); }
    if (!items.length) items = [{ title: input }];
    const added = await this.change(() => items.map((t) => core.addTask(this.db, t, this.now())).filter(Boolean));
    return { message: `Added: ${added.map((t) => t.title).join(', ')}` };
  },
};

// ---------- what the app can ask for ----------
// Each one runs with "this" set to the TodoList above.

const routes = {
  'GET state'() { return this.state(); },

  async 'GET db'() { return { db: this.db, aiReady: !!this.env.AI_KEY }; },

  // Changes made while a phone had no internet, in order. New things keep the ids the phone gave them.
  async 'POST sync'(body) {
    const ops = (Array.isArray(body.ops) ? body.ops.slice(0, 200) : []).filter((o) => o && typeof o.id === 'string' && !this.seen.includes(o.id));
    let skipped = 0;
    if (ops.length) {
      await this.change(() => {
        const { db } = this;
        for (const op of ops) {
          const at = Math.min(Date.now(), Math.max(Date.now() - 30 * 864e5, Number(op.at) || 0));
          const { nextId } = db;
          if (Number.isSafeInteger(op.first) && op.first > 1e12) db.nextId = op.first;
          try {
            if (!Object.hasOwn(actions, op.path)) throw new UserError('Unknown change.');
            actions[op.path](db, op.body || {}, core.clock(db.settings.tz, at));
          } catch (err) { if (!(err instanceof UserError)) throw err; skipped++; } finally { db.nextId = nextId; }
        }
      });
      await this.remember(ops.map((o) => o.id.slice(0, 60)));
    }
    return this.state({ skipped });
  },

  async 'POST goal/add'(body) {
    this.ai(); // says what is missing before anything is saved
    const goal = await this.change(() => life.addGoal(this.db, body, this.now().date));
    // The goal stays even if the AI is busy, and the button on it tries again.
    try { return await routes['POST goal/week'].call(this, { id: goal.id }); } catch (err) {
      if (!(err instanceof ai.AIError)) throw err;
      return this.changed({ problem: `Your goal is saved, but there are no tasks yet. ${err.message}` });
    }
  },
  async 'POST goal/week'(body) {
    const goal = life.findGoal(this.db, body.id);
    if (goal.status !== 'active') throw new UserError('Continue this goal first.');
    if (goal.by && goal.by < this.now().date) throw new UserError('The date for this goal has passed. Pick a new one first.');
    if (life.roomFor(this.db, goal) < 1) throw new UserError('Finish some of the tasks you already have for this goal first.');
    const week = await this.planGoal(goal);
    const now = life.findGoal(this.db, body.id); // look again: it may be gone by now
    const added = await this.change(() => life.applyGoalWeek(this.db, now, week, this.now()));
    return this.changed({ added: added.map((t) => t.id) });
  },
  async 'GET widget-key'() { return { key: this.secret.widget }; },
  async 'POST widget-key/new'() {
    this.secret.widget = hex(crypto.getRandomValues(new Uint8Array(24)));
    await this.ctx.storage.put('secret', this.secret);
    return { key: this.secret.widget };
  },
  async 'POST undo'(body) {
    if (!this.lastUndo || this.lastUndo.id !== body.undoId || this.db.version !== body.undoId) {
      throw new UserError('The list has changed since then, so that can no longer be undone.', 409);
    }
    const { version } = this.db;
    this.db = { ...JSON.parse(this.lastUndo.before), version: version + 1 };
    this.lastUndo = null;
    await this.save();
    return this.state();
  },
  async 'GET push'() { return { publicKey: this.secret.push.publicKey, devices: this.devices.length }; },
  async 'POST push/on'(body) {
    const sub = { endpoint: String(body.endpoint), keys: { p256dh: String(body.keys?.p256dh), auth: String(body.keys?.auth) }, app: this.origin };
    if (!isSubscription(sub, this.env)) throw new UserError('This browser gave an address that cannot be used for notifications.');
    this.devices = [...this.devices.filter((d) => d.endpoint !== sub.endpoint), sub].slice(-10);
    await this.ctx.storage.put('devices', this.devices);
    await this.save();
    return { devices: this.devices.length };
  },
  async 'POST push/off'(body) {
    this.devices = this.devices.filter((d) => d.endpoint !== body.endpoint);
    await this.ctx.storage.put('devices', this.devices);
    return { devices: this.devices.length };
  },
  async 'POST push/test'() {
    const sent = await this.notify({ title: 'Notifications work', body: 'Aaja will remind you here.', tag: 'test', url: '/' });
    if (!sent) throw new UserError('No device accepted the test. Turn notifications off and on again here.');
    return { sent };
  },

  async 'GET export'() { return { app: 'aaja', tasks: this.db.tasks, goals: this.db.goals, habits: this.db.habits, log: this.db.log, settings: this.db.settings }; },
  async 'POST import'(body) {
    const items = Array.isArray(body.tasks) ? body.tasks.filter((t) => t && !t.done).slice(0, 1000) : [];
    if (!items.length) throw new UserError('That file has no unfinished tasks in it.');
    const added = await this.change(() => items.map((t) => {
      const task = core.addTask(this.db, t, this.now());
      if (task && Array.isArray(t.steps)) task.steps = t.steps.slice(0, 50).map((s) => ({ ...core.makeStep(this.db, s?.title), done: !!s?.done })).filter((s) => s.title);
      return task;
    }).filter(Boolean));
    return this.changed({ added: added.map((t) => t.id) });
  },

  async 'POST ai/capture'(body) {
    const input = String(body.text || '').trim().slice(0, 10000);
    if (!input) throw new UserError('Type something first.');
    const tasks = await ai.capture(this.ai(), input);
    if (!tasks.length) throw new UserError('No tasks found in that text. Try saying what you need to do.');
    const added = await this.change(() => tasks.map((t) => core.addTask(this.db, t, this.now())).filter(Boolean));
    return this.changed({ added: added.map((t) => t.id) });
  },
  async 'POST ai/breakdown'(body) {
    const steps = await ai.breakdown(this.ai(), core.find(this.db, body.id));
    const task = core.find(this.db, body.id); // look again: it may have changed while the AI was thinking
    await this.change(() => steps.slice(0, 10).map((s) => core.makeStep(this.db, s)).filter((s) => s.title).forEach((s) => task.steps.push(s)));
    return this.changed();
  },
  async 'POST plan'(body) {
    if (!core.openTasks(this.db).length) throw new UserError('Add some tasks first, then plan your day.');
    const until = planEnd(this.db, body);
    const plan = this.env.AI_KEY ? await this.makePlan(until) : simplePlan(this.db, this.now(), until);
    await this.change(() => usePlan(this.db, plan));
    return this.changed();
  },
  async 'POST ai/chat'(body) {
    const history = (Array.isArray(body.messages) ? body.messages : [])
      .slice(-12)
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 4000) }))
      .filter((m) => m.content);
    while (history.length && history[0].role !== 'user') history.shift();
    if (!history.length) throw new UserError('Type a question first.');
    const recentlyDone = this.db.tasks.filter((t) => t.done).slice(-30);
    const { reply: answer, actions } = await ai.chat(this.ai(), [...core.openTasks(this.db), ...recentlyDone], history);
    if (!actions.length) return this.state({ reply: answer, count: 0 });
    let count = 0;
    await this.change(() => {
      const { db } = this;
      for (const a of actions) {
        if (a.type === 'add') { if (core.addTask(db, a, this.now())) count++; continue; }
        const task = db.tasks.find((t) => t.id === String(a.id));
        if (!task) continue;
        if (a.type === 'update') core.editTask(db, task, a, this.now(), a.fields);
        if (a.type === 'complete') core.setDone(db, task, true, this.now());
        if (a.type === 'reopen') core.setDone(db, task, false, this.now());
        if (a.type === 'delete') core.removeTask(db, task.id);
        count++;
      }
    });
    return this.changed({ reply: answer, count });
  },
};
