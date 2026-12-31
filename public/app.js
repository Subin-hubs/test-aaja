const $ = (id) => document.getElementById(id);

let state = { version: 0, tasks: [], plan: null, today: '', aiReady: false };
let openId = null;          // the task whose details are showing
let showDone = false;
let fresh = new Set();      // tasks that were just added
let busy = new Set();       // what the AI is working on right now
let until = '';
let filter = '';            // the category being shown, or '' for all
const chatLog = [];

// Builds an element. Text is always added as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

// ---------- showing changes (offline.js talks to the server) ----------

function use(next) {
  document.body.classList.remove('locked');
  state = next;
  render();
}
async function act(path, body, message) {
  try {
    const next = await api(path, body);
    use(next);
    if (message) toast(message, { label: 'Undo', run: () => undo(next.undoId) });
  } catch (err) { fail(err); }
}
async function undo(undoId) {
  try { use(await api('undo', { undoId })); toast('Undone.'); } catch (err) { fail(err); }
}
function fail(err) {
  toast(err.message);
}

let toastTimer;
function toast(message, action) {
  $('toast').replaceChildren(h('span', {}, message));
  if (action) $('toast').append(h('button', { type: 'button', onclick: () => { $('toast').classList.remove('show'); action.run(); } }, action.label));
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), action ? 9000 : 5000);
}

// ---------- dates and words ----------

const asDate = (iso) => new Date(`${iso}T00:00:00`);
const daysAway = (iso) => Math.round((asDate(iso) - asDate(state.today)) / 864e5);
function dayName(iso) {
  const n = daysAway(iso);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return asDate(iso).toLocaleDateString('en', { weekday: 'long' });
  return asDate(iso).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short', year: iso.slice(0, 4) === state.today.slice(0, 4) ? undefined : 'numeric' });
}
function length(min) {
  if (min < 60) return `${min} min`;
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}
const clock = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const sum = (tasks) => tasks.reduce((n, t) => n + (state.likely[t.id] || t.minutes), 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- the list ----------

function render() {
  // Remember where the cursor was, because the list is drawn again from scratch.
  const focused = document.activeElement?.dataset?.key;
  const day = asDate(state.today);
  $('date').replaceChildren(day.toLocaleDateString('en', { weekday: 'long' }), h('span', {}, day.toLocaleDateString('en', { day: 'numeric', month: 'long' })));
  $('hint').textContent = state.aiReady
    ? 'Try “call Ram tomorrow at 10, report by Friday, buy milk”.'
    : 'One task per line. Add the AI_KEY secret in Cloudflare to turn on the AI.';
  renderTop();
  renderTop3();
  renderHabits();
  renderGoals();
  renderWidgetBadge();
  renderPlan();
  renderFilter();
  renderList();
  renderEvening();
  renderWeek();
  if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function renderList() {
  const rank = { high: 0, normal: 1, low: 2 };
  const order = (a, b) => (a.due || '9').localeCompare(b.due || '9') || (a.firstDue || '9').localeCompare(b.firstDue || '9') || (a.time || '99').localeCompare(b.time || '99') || rank[a.priority] - rank[b.priority];
  const shown = state.tasks.filter((t) => !filter || t.category === filter);
  const open = shown.filter((t) => !t.done).sort(order);
  const done = shown.filter((t) => t.done).sort((a, b) => b.doneAt.localeCompare(a.doneAt));
  const between = (from, to) => open.filter((t) => t.due && daysAway(t.due) >= from && daysAway(t.due) <= to);

  // Tasks in the plan are already on the page, so they are not listed twice.
  const planned = filter || state.plan?.date !== state.today ? [] : state.plan.blocks.map((b) => b.id);
  const groups = [
    [planned.length ? 'Also today' : 'Today', between(-Infinity, 0)],
    ['Tomorrow', between(1, 1)],
    ['Next 7 days', between(2, 7)],
    ['Later', between(8, Infinity)],
    ['No date', open.filter((t) => !t.due)],
  ];
  for (const g of groups) g[1] = g[1].filter((t) => !planned.includes(t.id));
  const parts = groups.filter(([, tasks]) => tasks.length).map(([name, tasks, extra]) =>
    h('section', { className: `group ${extra || ''}` }, h('div', { className: 'plan-head' }, h('h2', {}, name), h('span', { className: 'total' }, `${length(sum(tasks))} to complete`)), h('ul', {}, tasks.map(taskItem))));

  if (!open.length) {
    parts.push(h('div', { className: 'empty' },
      h('h2', {}, filter ? `Nothing in ${filter}` : done.length ? 'Everything is done' : 'Nothing here yet'),
      h('p', {}, done.length ? 'Add the next thing whenever it comes up.' : 'Type everything on your mind in the box above, all in one go.')));
  }
  if (done.length) {
    parts.push(h('section', { className: 'group' },
      h('div', { className: 'plan-head' },
        h('button', { className: 'quiet', 'data-key': 'done', 'aria-expanded': String(showDone), onclick: () => { showDone = !showDone; render(); } }, showDone ? 'Hide finished tasks' : `Show ${plural(done.length, 'finished task')}`),
        showDone && h('button', { className: 'quiet', onclick: () => act('clear-done', {}, 'Cleared finished tasks.') }, 'Clear finished')),
      showDone && h('ul', {}, done.map(taskItem))));
  }
  $('list').replaceChildren(...parts);
}

function factsOf(t) {
  const facts = [];
  if (t.due) {
    // The heading already says Today or Tomorrow, so only the time is new there.
    const inHeading = !t.done && [0, 1].includes(daysAway(t.due));
    if (!inHeading) facts.push(dayName(t.due) + (t.time ? ` at ${t.time}` : ''));
    else if (t.time) facts.push(`At ${t.time}`);
  }
  const likely = !t.done && state.likely[t.id];
  facts.push(`${length(t.minutes)}${likely ? `, likely ${length(likely)}` : ''}`);
  const goal = t.goalId && state.goals.find((g) => g.id === t.goalId);
  if (goal) facts.push(`for “${goal.title}”`);
  if (t.spent) facts.push(`${length(t.spent)} spent`);
  if (t.repeat) facts.push(repeatName(t.repeat));
  if (t.category) facts.push(t.category);
  if (t.snoozeUntil) facts.push('snoozed');
  if (t.steps.length) facts.push(`${t.steps.filter((s) => s.done).length} of ${plural(t.steps.length, 'step')} done`);
  return h('span', {}, t.priority === 'high' && h('i', { className: 'urgent', style: 'font-style:normal' }, 'Important, '), facts.join(', '));
}
function lateNote(t) {
  const days = t.firstDue && !t.done ? -daysAway(t.firstDue) : 0;
  return days > 0 && h('span', { className: days >= 3 ? 'urgent' : '' }, days >= 3 ? `Carried over for ${days} days. Try a smaller step.` : `Carried over from ${dayName(t.firstDue).replace('Yesterday', 'yesterday')}`);
}
function titleButton(t, ...lines) {
  const isOpen = openId === t.id;
  return h('button', { className: 'open-task', 'data-key': `open-${t.id}`, 'aria-expanded': String(isOpen), onclick: () => { openId = isOpen ? null : t.id; render(); } }, h('b', {}, t.title), ...lines);
}
function taskItem(t) {
  return h('li', { className: `task ${t.done ? 'is-done' : ''} ${fresh.has(t.id) ? 'new' : ''}` },
    h('div', { className: 'row' }, checkbox(t), titleButton(t, !t.done && factsOf(t), lateNote(t))),
    !t.done && t.steps.length > 0 && h('ul', { className: 'steps' }, t.steps.map((s) => stepItem(t, s))),
    openId === t.id && details(t));
}
function checkbox(t, where = 'list') {
  return h('input', {
    type: 'checkbox', className: 'check', checked: t.done, 'data-key': `check-${where}-${t.id}`, 'aria-label': `Done: ${t.title}`,
    onchange: (e) => act('task/edit', { id: t.id, done: e.target.checked }, e.target.checked ? 'Task done.' : 'Task reopened.'),
  });
}
function stepItem(t, s) {
  return h('li', {},
    h('input', { type: 'checkbox', className: 'check', checked: s.done, 'data-key': `step-${s.id}`, 'aria-label': `Done: ${s.title}`, onchange: (e) => act('step', { id: t.id, stepId: s.id, done: e.target.checked }) }),
    h('span', { className: s.done ? 'is-done' : '' }, s.title),
    openId === t.id ? h('button', { className: 'quiet', 'aria-label': `Remove step: ${s.title}`, onclick: () => act('step', { id: t.id, stepId: s.id, remove: true }, 'Step removed.') }, 'Remove') : null);
}
function details(t) {
  const save = (field) => (e) => act('task/edit', { id: t.id, [field]: e.target.value });
  const field = (label, name, props, wide) => h('label', { className: wide ? 'wide' : '' }, label,
    h('input', { value: t[name], 'data-key': `${name}-${t.id}`, onchange: save(name), ...props }));
  return h('div', { className: 'details' },
    field('Task', 'title', {}, true),
    field('Due', 'due', { type: 'date' }),
    field('Time', 'time', { type: 'time' }),
    field('Minutes to complete', 'minutes', { type: 'number', min: 5, max: 720, step: 5 }),
    h('label', {}, 'Importance',
      h('select', { 'data-key': `priority-${t.id}`, onchange: save('priority') },
        [['high', 'Important'], ['normal', 'Normal'], ['low', 'Low']].map(([v, name]) => h('option', { value: v, selected: t.priority === v }, name)))),
    h('label', {}, 'Category',
      h('select', { 'data-key': `category-${t.id}`, onchange: save('category') },
        ['', ...state.settings.categories].map((c) => h('option', { value: c, selected: t.category === c }, c || 'None')))),
    repeatField(t),
    h('div', { className: 'timer-field' }, 'Timer',
      state.timer?.id === t.id
        ? h('button', { className: 'plain', onclick: () => act('timer', { on: false }) }, 'Stop')
        : h('button', { className: 'plain', disabled: t.done, onclick: () => act('timer', { on: true, id: t.id }) }, 'Start')),
    t.done ? null : h('div', { className: 'timer-field' }, 'Top 3 today',
      h('button', { className: 'plain', 'data-key': `top-${t.id}`, 'aria-pressed': String(state.top.includes(t.id)), onclick: () => act('top', { id: t.id, on: !state.top.includes(t.id) }) }, state.top.includes(t.id) ? 'Take out' : 'Put in')),
    h('label', { className: 'wide' }, 'Notes', h('textarea', { rows: 2, value: t.notes, 'data-key': `notes-${t.id}`, onchange: save('notes') })),
    h('label', { className: 'wide' }, 'Add a step',
      h('input', { placeholder: 'Type a step and press Enter', 'data-key': `newstep-${t.id}`, onkeydown: (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.target.value.trim()) act('step', { id: t.id, add: e.target.value });
      } })),
    !t.done && h('button', { className: 'plain wide', disabled: busy.has(t.id), 'data-key': `split-${t.id}`, onclick: () => breakdown(t.id) }, busy.has(t.id) ? 'Thinking…' : 'Break into steps with AI'),
    h('button', { className: 'quiet delete wide', onclick: () => { openId = null; act('task/delete', { id: t.id }, 'Task deleted.'); } }, 'Delete task'));
}

async function breakdown(id) {
  busy.add(id); render();
  try {
    const next = await api('ai/breakdown', { id });
    busy.delete(id); use(next);
    toast('Steps added.', { label: 'Undo', run: () => undo(next.undoId) });
  } catch (err) { busy.delete(id); render(); fail(err); }
}

// ---------- the day plan ----------

function renderPlan() {
  const open = state.tasks.some((t) => !t.done);
  const current = state.plan && state.plan.date === state.today && (state.plan.blocks.length || state.plan.left?.length) ? state.plan : null;
  const thinking = busy.has('plan');
  const askRow = open && h('form', { className: 'plan-ask', onsubmit: planDay },
    h('button', { className: current ? 'again' : '', disabled: thinking, 'data-key': 'plan' }, thinking ? 'Planning…' : current ? 'Plan again' : 'Plan my day'),
    h('label', { htmlFor: 'until' }, 'until'),
    h('input', { type: 'time', id: 'until', value: until || state.settings.dayEnd, required: true, 'data-key': 'until', onchange: (e) => { until = e.target.value; } }));

  if (!current) return $('plan').replaceChildren(...(askRow ? [askRow] : []));

  const left = (current.left || []).map((id) => state.tasks.find((t) => t.id === id && !t.done && t.due <= state.today)).filter(Boolean);
  const items = [];
  let end = null;
  const isOn = (b) => b.start <= state.minute && b.start + b.minutes > state.minute && state.tasks.some((t) => t.id === b.id && !t.done);
  const running = current.blocks.find((b) => state.timer?.id === b.id) || current.blocks.find(isOn);
  for (const b of current.blocks) {
    const t = state.tasks.find((x) => x.id === b.id);
    if (!t) continue;
    if (end !== null && b.start - end >= 5) items.push(h('li', { className: 'free' }, `${length(b.start - end)} free`));
    end = Math.max(end ?? 0, b.start + b.minutes);
    const now = b === running;
    const isOpen = openId === t.id;
    const reason = !t.done && (b.moved ? 'Moved here because the time before ran out.' : (now || isOpen) && b.why);
    items.push(h('li', {},
      h('div', { className: `slot ${t.done ? 'done' : ''} ${now ? 'now' : ''}`, style: `min-height:${Math.min(150, Math.max(46, b.minutes))}px` },
        h('time', {}, now ? 'Now' : clock(b.start)), h('span', { className: 'rail' }), checkbox(t, 'plan'),
        titleButton(t, reason && h('span', {}, reason), isOpen && factsOf(t), lateNote(t)),
        h('span', { className: 'length' }, length(b.minutes))),
      isOpen && h('div', { className: 'more' }, !t.done && t.steps.length > 0 && h('ul', { className: 'steps' }, t.steps.map((x) => stepItem(t, x))), details(t))));
  }
  $('plan').replaceChildren(...[
    h('div', { className: 'plan-head' }, h('h2', {}, 'Plan for today'),
      h('button', { className: 'quiet', onclick: () => act('clear-plan', {}, 'Plan removed.') }, 'Remove plan')),
    h('ol', { className: 'track' }, items),
    current.note && h('p', { className: 'plan-note' }, current.note),
    left.length > 0 && h('p', { className: 'plan-note' }, `No time left today for: ${left.map((t) => t.title).join(', ')}. If you don't get to it, it moves to tomorrow.`),
    askRow,
  ].filter(Boolean));
}
async function planDay(e) {
  e.preventDefault();
  until = $('until').value || until;
  busy.add('plan'); render();
  try {
    const next = await api('plan', { until });
    busy.delete('plan'); use(next);
  } catch (err) { busy.delete('plan'); render(); fail(err); }
}

// ---------- adding tasks ----------

function grow(el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; }
function submitOnEnter(input, form) {
  input.addEventListener('input', () => grow(input));
  input.addEventListener('keydown', (e) => {
    // On phones Enter makes a new line, because there is a button right there.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover: hover)').matches) { e.preventDefault(); form.requestSubmit(); }
  });
}
submitOnEnter($('input'), $('composer'));
submitOnEnter($('chatInput'), $('chatForm'));
// The box is one line until it is used.
$('input').addEventListener('focus', () => $('composer').classList.add('open'));
document.addEventListener('pointerdown', (e) => { if (!$('composer').contains(e.target) && !$('input').value.trim()) $('composer').classList.remove('open'); });

function addPlain(text) {
  return api('tasks', { tasks: text.split('\n').map((title) => ({ title })).filter((t) => t.title.trim()) });
}
function added(next) {
  fresh = new Set(next.added);
  use(next);
  fresh = new Set();
  toast(`Added ${plural(next.added.length, 'task')}.`, { label: 'Undo', run: () => undo(next.undoId) });
}
$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text || $('addButton').disabled) return;
  const noteId = crypto.randomUUID();
  $('addButton').disabled = true;
  $('input').readOnly = true;
  $('addButton').textContent = state.aiReady ? 'Sorting…' : 'Adding…';
  try {
    const next = state.aiReady ? await api('ai/capture', { text, _op: noteId }) : await addPlain(text);
    $('input').value = '';
    added(next);
  } catch (err) {
    if (err.offline) { keepNote(noteId, text); $('input').value = ''; }
    // The text stays in the box, and can still be added without the AI.
    else toast(err.message, state.aiReady && { label: 'Add as written', run: async () => {
      try { const next = await addPlain(text); $('input').value = ''; grow($('input')); added(next); } catch (e2) { fail(e2); }
    } });
  }
  $('addButton').disabled = false;
  $('input').readOnly = false;
  $('addButton').textContent = 'Add tasks';
  grow($('input'));
});

// ---------- chat ----------

function renderChat(waiting) {
  const box = $('messages');
  if (!chatLog.length) {
    const ideas = ["What's due this week?", 'Move everything from today to tomorrow', 'What can I finish in 15 minutes?'];
    box.replaceChildren(h('div', { className: 'suggestions' },
      h('p', {}, 'Ask a question, or say what to change.'),
      ideas.map((text) => h('button', { type: 'button', onclick: () => sendChat(text) }, text))));
    return;
  }
  box.replaceChildren(...chatLog.map((m) => h('div', { className: `message ${m.role === 'user' ? 'mine' : ''} ${m.failed ? 'failed' : ''}` }, m.content)));
  if (waiting) box.append(h('div', { className: 'message waiting' }, 'Thinking…'));
  box.scrollTop = box.scrollHeight;
}
async function sendChat(text) {
  if (!text.trim() || busy.has('chat')) return;
  busy.add('chat');
  chatLog.push({ role: 'user', content: text.trim() });
  renderChat(true);
  try {
    const next = await api('ai/chat', { messages: chatLog.filter((m) => !m.failed).map(({ role, content }) => ({ role, content })) });
    chatLog.push({ role: 'assistant', content: next.reply });
    use(next);
    if (next.count) toast(`Changed ${plural(next.count, 'task')}.`, { label: 'Undo', run: () => undo(next.undoId) });
  } catch (err) {
    chatLog.at(-1).failed = false;
    chatLog.push({ role: 'assistant', content: err.message, failed: true });
    if (err.status === 428) fail(err);
  }
  busy.delete('chat');
  renderChat();
}
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (busy.has('chat')) return;
  const text = $('chatInput').value;
  $('chatInput').value = '';
  grow($('chatInput'));
  sendChat(text);
});

// ---------- the floating button ----------

function openChat() {
  document.body.classList.add('chat-open');
  renderChat(busy.has('chat'));
  // On a phone the keyboard would hide the suggestions, so it waits for a tap.
  (matchMedia('(hover: hover)').matches ? $('chatInput') : $('closeChat')).focus({ preventScroll: true });
}
function closeChat() { document.body.classList.remove('chat-open'); $('openChat').focus({ preventScroll: true }); }
$('closeChat').addEventListener('click', closeChat);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('chat-open') && !document.querySelector('dialog[open]')) closeChat(); });

// Drag it to either side of the screen. It stays where you leave it.
// Dropped at the bottom right, it goes back beside the tab bar.
const TOP = 70, BELOW = 160;
function placeButton() {
  const spot = read('aaja-chat-spot', null); // { left, y } where y is a share of the free height
  document.body.classList.toggle('undocked', !!spot);
  document.body.classList.toggle('on-left', !!spot?.left);
  if (spot) document.body.style.setProperty('--chat-y', `${Math.round(TOP + Math.min(1, Math.max(0, spot.y)) * Math.max(0, innerHeight - TOP - BELOW))}px`);
  else document.body.style.removeProperty('--chat-y');
}
placeButton();
addEventListener('resize', placeButton);
{
  const button = $('openChat');
  let from = null;
  let moved = false;
  button.addEventListener('pointerdown', (e) => {
    const box = button.getBoundingClientRect();
    from = { x: e.clientX, y: e.clientY, dx: e.clientX - box.left, dy: e.clientY - box.top };
    moved = false;
    button.setPointerCapture(e.pointerId);
  });
  button.addEventListener('pointermove', (e) => {
    if (!from || (!moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 8)) return;
    moved = true;
    button.classList.add('dragging');
    Object.assign(button.style, { left: `${e.clientX - from.dx}px`, top: `${e.clientY - from.dy}px`, right: 'auto', bottom: 'auto' });
  });
  const drop = (e) => {
    if (!from) return;
    if (moved) {
      const left = e.clientX < innerWidth / 2;
      const top = e.clientY - from.dy;
      write('aaja-chat-spot', !left && top > innerHeight - BELOW + 20 ? null : { left, y: (top - TOP) / Math.max(1, innerHeight - TOP - BELOW) });
      placeButton();
    }
    from = null;
    button.classList.remove('dragging');
    button.removeAttribute('style');
  };
  button.addEventListener('pointerup', drop);
  button.addEventListener('pointercancel', drop);
  button.addEventListener('click', () => { if (!moved) openChat(); moved = false; });
}
// Keeps the chat window inside the part of the screen the keyboard leaves free.
// iPhone also slides the whole page when the keyboard opens, by an amount that changes along the
// way, so the window is placed by where the visible part really is, each time it moves.
{
  const view = window.visualViewport;
  const panel = $('chat');
  let full = 0;
  let width = 0;
  const fit = () => {
    if (width !== innerWidth) { width = innerWidth; full = 0; } // turned sideways: measure again
    full = Math.max(full, view.height);
    const keyboard = document.activeElement === $('chatInput') && view.height < full - 120;
    if (!keyboard) { panel.removeAttribute('style'); return; }
    const height = Math.min(480, view.height - 16);
    Object.assign(panel.style, { height: `${height}px`, top: `${view.offsetTop + view.height - height - 8}px`, bottom: 'auto' });
    $('messages').scrollTop = $('messages').scrollHeight;
  };
  if (view) {
    fit();
    view.addEventListener('resize', fit);
    view.addEventListener('scroll', fit);
    $('chatInput').addEventListener('focus', fit);
    $('chatInput').addEventListener('blur', () => setTimeout(fit, 50));
  }
}

// ---------- start, and keep every device in step ----------

async function refresh() {
  if (document.hidden || refresh.running) return;
  refresh.running = true;
  try {
    if (box.queue.length) { const synced = await sync().catch(() => null); if (synced && !box.queue.length) use(synced); }
    const next = await api('state');
    const typing = document.activeElement?.closest?.('.details, #settings');
    if (!typing && (next.version !== state.version || next.today !== state.today || !$('week').hasChildNodes())) use(next);
    // Reminders follow the time zone this device is in.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz !== next.settings.tz && !refresh.told) { refresh.told = true; use(await api('settings', { tz })); }
    if (box.online) await sortNotes();
  } catch (err) { if (!state.today && err.status !== 401) toast(err.message); } finally { refresh.running = false; }
}
