// Talks to the server, and keeps the app working when there is no internet.
// Without internet, changes are made on a copy of the list on this device and saved in a queue.
// When the internet is back, the queue is sent and the server makes the same changes.

let rules = null; // the same code the server uses, from /shared
const rulesReady = import('/shared/actions.js').then((m) => { rules = m; }).catch(() => {});

const read = (key, normal) => { try { return JSON.parse(localStorage.getItem(key)) ?? normal; } catch { return normal; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

const box = {
  ...read('aaja-saved', { db: null, aiReady: false }), // the copy of the list
  queue: read('aaja-queue', []),                       // changes to send
  notes: read('aaja-notes', []),                       // text waiting for the AI
  online: navigator.onLine, undo: null, syncing: null,
};
const saveCopy = () => write('aaja-saved', { db: box.db, aiReady: box.aiReady });

function setOnline(on) {
  box.online = on;
  $('offline').hidden = on && !box.queue.length;
  $('offline').textContent = on
    ? `Sending ${plural(box.queue.length, 'change')}…`
    : `You are offline. ${box.queue.length ? `${plural(box.queue.length, 'change')} saved here and sent later.` : 'Everything except the AI still works.'}`;
}

const noInternet = (path) => Object.assign(new Error(path.startsWith('ai/') || path.startsWith('goal/')
  ? 'The AI needs the internet. Everything else works offline.' : 'This needs the internet. Try again when you are connected.'), { offline: true });
async function request(path, body, wait) {
  let res, data;
  try {
    if (!navigator.onLine) throw new Error();
    res = await fetch(`/api/${path}`, body === undefined ? { signal: AbortSignal.timeout(wait) } : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(wait),
    });
    data = await res.json();
  } catch {
    setOnline(false);
    throw noInternet(path);
  }
  setOnline(true);
  if (res.status === 401 && path !== 'login') { box.db = null; saveCopy(); showSignIn(); }
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

async function api(path, body) {
  await rulesReady;
  const canRunHere = body !== undefined && rules && box.db && Object.hasOwn(rules.actions, path);
  if (path === 'undo' && String(body.undoId).startsWith('local-')) return undoHere(body.undoId);
  if (box.queue.length) {
    // Earlier changes go first, so keep the order.
    if (canRunHere) { const next = runHere(path, body, crypto.randomUUID()); setTimeout(refresh, 500); return next; }
    if (path !== 'login') { try { await sync(); } catch (err) { if (!err.offline) throw err; if (path !== 'state') throw noInternet(path); } }
    if (path === 'state' && box.queue.length) return hereState();
  }
  const op = canRunHere ? crypto.randomUUID() : null;
  try {
    const data = await request(path, op ? { ...body, _op: op } : body, op && path !== 'plan' ? 8000 : path === 'state' ? 10000 : 75000);
    keep(data);
    return data;
  } catch (err) {
    if (err.offline && op) return runHere(path, body, op);
    if (err.offline && path === 'state' && box.db && rules) return hereState();
    throw err;
  }
}

// ---------- the copy on this device ----------

let copyTimer;
function keep(data) {
  if (data.version === undefined || !data.tasks) return;
  box.aiReady = data.aiReady;
  if (box.db?.version === data.version) return;
  if (box.db) Object.assign(box.db, { tasks: data.tasks, plan: data.plan, timer: data.timer, settings: data.settings, review: data.review, top: { date: data.today, ids: data.top } });
  saveCopy();
  clearTimeout(copyTimer);
  copyTimer = setTimeout(async () => {
    try {
      const full = await request('db', undefined, 20000);
      if (box.queue.length) return;
      // A separate copy, so changing it never changes what is on the screen.
      box.db = full.db; box.aiReady = full.aiReady;
      saveCopy();
    } catch { /* the next change tries again */ }
  }, 800);
}

const hereNow = () => rules.clock(box.db.settings.tz, Date.now());
function hereState(extra = {}) {
  const now = hereNow();
  if (rules.carryForward(box.db, now)) { box.db.version += 0.001; saveCopy(); }
  return structuredClone({ ...rules.view(box.db, now), aiReady: box.aiReady, ...extra });
}
let lastFirst = 0;
function runHere(path, body, id) {
  const before = JSON.stringify(box.db);
  const now = hereNow();
  // Ids for new things: large numbers from the clock, so they never clash with the server's own.
  const first = lastFirst = Math.max(Date.now() * 1000, lastFirst + 1000);
  const { nextId } = box.db;
  let extra;
  try {
    box.db.nextId = first;
    extra = rules.actions[path](box.db, structuredClone(body), now);
    box.db.nextId = nextId;
  } catch (err) { box.db = JSON.parse(before); throw err; }
  box.db.version += 0.001;
  box.queue.push({ id, path, body, at: now.ms, first });
  if (!write('aaja-queue', box.queue)) {
    box.queue.pop(); box.db = JSON.parse(before);
    throw new Error('This device has no space left to save changes offline.');
  }
  saveCopy();
  box.undo = { id: `local-${id}`, op: id, before };
  setOnline(box.online);
  return hereState({ undoId: box.undo.id, ...extra });
}
function undoHere(undoId) {
  if (box.undo?.id !== undoId || box.queue.at(-1)?.id !== box.undo.op) throw new Error('That can no longer be undone.');
  box.queue.pop();
  box.db = JSON.parse(box.undo.before);
  box.db.version += 0.002;
  box.undo = null;
  write('aaja-queue', box.queue); saveCopy(); setOnline(box.online);
  return hereState();
}

function sync() {
  box.syncing ??= (async () => {
    let last = null;
    while (box.queue.length) {
      const ops = box.queue.slice(0, 100);
      box.undo = null;
      last = await request('sync', { ops }, 20000);
      const sent = new Set(ops.map((o) => o.id));
      box.queue = box.queue.filter((o) => !sent.has(o.id));
      write('aaja-queue', box.queue);
      if (last.skipped) toast(`${plural(last.skipped, 'offline change')} could not be used, because the task was already gone.`);
    }
    setOnline(true);
    if (last) keep(last);
    return last;
  })().finally(() => { box.syncing = null; });
  return box.syncing;
}

// Shows the saved list straight away, before the server answers.
async function openSaved() {
  await rulesReady;
  setOnline(navigator.onLine);
  renderNotes();
  if (rules && box.db) try { use(hereState()); } catch (err) { console.error(err); box.db = null; }
  navigator.storage?.persist?.().catch(() => {});
}

// ---------- text waiting for the AI ----------

function saveNotes() { write('aaja-notes', box.notes); renderNotes(); }
function keepNote(id, text) {
  box.notes.push({ id, text });
  saveNotes();
  toast('Saved. The AI turns it into tasks when you are back online.');
}
const dropNote = (note) => { box.notes = box.notes.filter((n) => n.id !== note.id); saveNotes(); };
function renderNotes() {
  $('notes').replaceChildren(...box.notes.map((note) => h('div', { className: 'note' },
    h('p', {}, note.text, h('small', {}, note.error || 'Waiting for the internet')),
    note.error && h('button', { className: 'plain', onclick: () => { note.error = ''; saveNotes(); refresh(); } }, 'Try again'),
    h('button', { className: 'plain', onclick: async () => { try { const next = await addPlain(note.text); dropNote(note); added(next); } catch (err) { fail(err); } } }, 'Add as written'),
    h('button', { className: 'quiet', onclick: () => dropNote(note) }, 'Remove'))));
}
async function sortNotes() {
  for (const note of box.notes.filter((n) => !n.error)) {
    try {
      const next = await api('ai/capture', { text: note.text, _op: note.id });
      dropNote(note);
      added(next);
    } catch (err) {
      if (err.offline) return;
      note.error = err.message; saveNotes();
    }
  }
}
