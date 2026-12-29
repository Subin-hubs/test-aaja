// Aaja on Cloudflare. Files in /public are served as they are. Everything under
// /api goes to one TodoList object, which stores the list and wakes itself up for reminders.
import { DurableObject } from 'cloudflare:workers';
import * as core from './core.js';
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
      this.devices = (await ctx.storage.get('devices')) || [];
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
    const result = fn();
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
      if (name === 'POST login') return await this.signIn(body, url.protocol === 'https:');
      if (!(await this.signedIn(request))) throw new UserError('Sign in first.', 401);
      if (!Object.hasOwn(routes, name)) throw new UserError('Not found.', 404);
      if (core.carryForward(this.db, this.now())) { this.db.version++; await this.save(); }
      return reply(await routes[name].call(this, body));
    } catch (err) {
      if (err instanceof UserError) return reply({ error: err.message }, err.status);
      if (err instanceof ai.AIError) return reply({ error: err.message }, 502);
      console.error(err.stack || err);
      return reply({ error: 'Something went wrong in the app. Try again.' }, 500);
    }
  }

  state(extra = {}) {
    const { db } = this;
    const now = this.now();
    return {
      version: db.version, tasks: db.tasks, plan: db.plan, today: now.date, minute: now.min, timer: db.timer, settings: db.settings,
      streak: core.streak(db, now.date), week: core.review(db, now.date), review: db.review, aiReady: !!this.env.AI_KEY, ...extra,
    };
  }
  changed(extra) { return this.state({ undoId: this.lastUndo?.id, ...extra }); }

  ai() {
    if (!this.env.AI_KEY) throw new UserError('Add the AI_KEY secret in Cloudflare to use this.', 428);
    return { key: this.env.AI_KEY.trim(), env: this.env, now: this.now(), categories: this.db.settings.categories };
  }

  async makePlan(until, useAi = true) {
    const { db } = this;
    const now = this.now();
    const from = Math.max(Math.ceil(now.min / 5) * 5, now.min < core.toMin(db.settings.dayStart) ? core.toMin(db.settings.dayStart) : 0);
    if (until - from < 15) throw new UserError('That time has almost passed. Pick a later finish time.');
    const { order, note } = useAi ? await ai.plan(this.ai(), core.plannable(db, now), until - from) : { order: core.simpleOrder(db, now), note: '' };
    const blocks = core.layOut(db, order, from, until, now.date);
    return blocks.length ? { date: now.date, until, blocks, note: String(note || '') } : null;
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
    const { db } = this;
    if (db.plan?.date === this.now().date || !core.openTasks(db).length) return;
    const until = core.toMin(db.settings.dayEnd);
    let plan = null;
    try { plan = await this.makePlan(until); } catch (err) { console.log('Planning without the AI:', err.message); }
    try { db.plan = plan || (await this.makePlan(until, false)); } catch (err) { console.log('No plan today:', err.message); }
  }
  async weekly() {
    const now = this.now();
    let text = '';
    try { text = await ai.reviewWeek(this.ai(), core.review(this.db, now.date)); } catch (err) { console.log('Review without the AI:', err.message); }
    this.db.review = { date: now.date, text: String(text || '') };
  }
  async notify(note) {
    const results = await Promise.all(this.devices.map((d) => sendPush(d, note, this.secret.push, this.env.CONTACT || d.app)));
    if (results.includes('gone')) {
      this.devices = this.devices.filter((d, i) => results[i] !== 'gone');
      await this.ctx.storage.put('devices', this.devices);
    }
    return results.filter((r) => r === 'sent').length;
  }
}

// ---------- what the app can ask for ----------
// Each one runs with "this" set to the TodoList above.

const routes = {
  'GET state'() { return this.state(); },

  async 'POST tasks'(body) {
    const items = Array.isArray(body.tasks) ? body.tasks.slice(0, 200) : [];
    const added = await this.change(() => items.map((t) => core.addTask(this.db, t || {}, this.now())).filter(Boolean));
    return this.changed({ added: added.map((t) => t.id) });
  },
  async 'POST task/edit'(body) {
    const task = core.find(this.db, body.id);
    await this.change(() => {
      core.editTask(this.db, task, body, this.now());
      if ('done' in body) core.setDone(this.db, task, body.done, this.now());
    });
    return this.changed();
  },
  async 'POST task/delete'(body) {
    core.find(this.db, body.id);
    await this.change(() => core.removeTask(this.db, String(body.id)));
    return this.changed();
  },
  async 'POST step'(body) {
    const task = core.find(this.db, body.id);
    if (body.add !== undefined && !String(body.add).trim()) throw new UserError('Type a step first.');
    await this.change(() => {
      if (body.add) task.steps.push(core.makeStep(this.db, body.add));
      const step = task.steps.find((s) => s.id === body.stepId);
      if (step && 'done' in body) step.done = !!body.done;
      if (step && body.remove) task.steps = task.steps.filter((s) => s !== step);
    });
    return this.changed();
  },
  async 'POST snooze'(body) {
    const task = core.find(this.db, body.id);
    const minutes = Math.min(720, Math.max(1, Math.round(Number(body.minutes)) || 15));
    await this.change(() => { task.snoozeUntil = Date.now() + minutes * 60000; });
    return this.changed();
  },
  async 'POST timer'(body) {
    await this.change(() => (body.on ? core.startTimer(this.db, core.find(this.db, body.id), this.now()) : core.stopTimer(this.db, this.now())));
    return this.changed();
  },
  async 'POST clear-done'() {
    await this.change(() => this.db.tasks.filter((t) => t.done).forEach((t) => core.removeTask(this.db, t.id)));
    return this.changed();
  },
  async 'POST clear-plan'() {
    await this.change(() => { this.db.plan = null; });
    return this.changed();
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
  async 'POST settings'(body) {
    const before = structuredClone(this.db.settings);
    try { core.changeSettings(this.db, body); } catch (err) { this.db.settings = before; throw err; }
    core.carryForward(this.db, this.now());
    this.db.version++;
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

  async 'GET export'() { return { app: 'aaja', tasks: this.db.tasks, log: this.db.log, settings: this.db.settings }; },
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
    const until = /^\d\d:\d\d$/.test(body.until) ? core.toMin(body.until) : core.toMin(this.db.settings.dayEnd);
    const plan = await this.makePlan(until, !!this.env.AI_KEY);
    if (!plan) throw new UserError('Nothing to plan in that time. Give a task a date, or pick a later finish time.');
    await this.change(() => { this.db.plan = plan; });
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
