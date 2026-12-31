// The top 3, habits, goals, and the iPhone widget.

const ALL_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let editingHabit = null;   // a habit's id, 'new', or null
let goalFormOpen = false;

const paceName = (f) => (Math.abs(f - 1) < 0.1 ? 'as long as you guess' : `${Math.round(f * 10) / 10} times your guess`);

// The number on the app icon: tasks left today.
function renderWidgetBadge() {
  if (!('setAppBadge' in navigator)) return;
  navigator.setAppBadge(state.tasks.filter((t) => !t.done && t.due && t.due <= state.today).length).catch(() => {});
}

// ---------- top 3 ----------

function renderTop3() {
  const tasks = state.top.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean);
  const done = tasks.filter((t) => t.done).length;
  $('top3').replaceChildren(...(tasks.length ? [
    h('div', { className: 'plan-head' }, h('h2', {}, done === tasks.length ? 'Your top tasks are done. Today is a success.' : `Top ${tasks.length === 1 ? 'task' : tasks.length} for today`),
      h('span', { className: 'total' }, `${done} of ${tasks.length} done`)),
    h('div', { className: 'track-3', 'aria-hidden': 'true' }, tasks.map((t, i) => h('i', { className: i < done ? 'on' : '' }))),
    h('ul', {}, tasks.map((t) => h('li', { className: t.done ? 'is-done' : '' }, checkbox(t, 'top'), h('b', {}, t.title),
      h('span', { className: 'total' }, t.time ? `At ${t.time}` : length(state.likely[t.id] || t.minutes))))),
  ] : []));
}

// ---------- habits ----------

function habitButtons() {
  return state.habits.filter((x) => x.today).map((x) => h('button', {
    className: 'habit', 'data-key': `habit-${x.id}`, 'aria-pressed': String(x.done), onclick: () => act('habit/tick', { id: x.id, on: !x.done }),
  }, x.name, x.streak > 1 && h('span', {}, `${x.streak} days`)));
}
function renderHabits() { document.querySelector('#page-tasks .habit-bar').replaceChildren(...habitButtons()); }

function habitForm(x) {
  return h('form', { className: 'card-form', onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const next = await api('habit/save', { id: x?.id, name: f.get('name'), time: f.get('time'), days: f.getAll('days') });
      editingHabit = null;
      use(next);
    } catch (err) { fail(err); }
  } },
  h('label', {}, 'Habit', h('input', { name: 'name', value: x?.name || '', placeholder: 'Read 10 pages', maxLength: 60, required: true })),
  h('div', { className: 'days' }, 'On', h('div', {}, ALL_DAYS.map((d, i) => h('label', {}, h('input', { type: 'checkbox', name: 'days', value: d, checked: !x || x.days.includes(d) }), DAY_LABELS[i])))),
  h('label', {}, 'Remind me at (optional)', h('input', { type: 'time', name: 'time', value: x?.time || '' })),
  h('div', { className: 'button-row' }, h('button', { className: 'main-button' }, 'Save habit'),
    h('button', { type: 'button', className: 'plain', onclick: () => { editingHabit = null; render(); } }, 'Cancel'),
    x && h('button', { type: 'button', className: 'quiet', onclick: () => { editingHabit = null; act('habit/delete', { id: x.id }, 'Habit deleted.'); } }, 'Delete habit')));
}
function habitRow(x) {
  if (editingHabit === x.id) return habitForm(x);
  const days = x.days.length === 7 ? 'Every day' : x.days.map((d) => DAY_LABELS[ALL_DAYS.indexOf(d)]).join(', ');
  return h('div', { className: 'habit-row' },
    h('div', {}, h('b', {}, x.name), h('p', {}, `${days}${x.time ? ` at ${x.time}` : ''}. ${x.weekDone} of ${x.weekDue} this week${x.streak ? `, ${x.streak} in a row` : ''}.`)),
    h('button', { className: 'quiet', 'aria-label': `Change habit: ${x.name}`, onclick: () => { editingHabit = x.id; render(); } }, 'Change'));
}

// ---------- goals ----------

async function goalAct(key, path, body) {
  busy.add(key); render();
  try {
    const next = await api(path, body);
    busy.delete(key); goalFormOpen = false; use(next);
    if (next.problem) toast(next.problem);
    else toast(next.added?.length ? `Added ${plural(next.added.length, 'task')} for this week.` : 'No new tasks were needed this week.', { label: 'Undo', run: () => undo(next.undoId) });
  } catch (err) { busy.delete(key); render(); fail(err); }
}
function goalForm() {
  const thinking = busy.has('goal');
  return h('form', { className: 'card-form', onsubmit: (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    goalAct('goal', 'goal/add', Object.fromEntries(f));
  } },
  h('label', {}, 'What do you want to reach?', h('input', { name: 'title', placeholder: 'Speak English with confidence', maxLength: 200, required: true })),
  h('div', { className: 'two' },
    h('label', {}, 'By (optional)', h('input', { type: 'date', name: 'by' })),
    h('label', {}, 'Hours you can give each week', h('input', { type: 'number', name: 'hours', value: 3, min: 1, max: 40 }))),
  h('label', {}, 'Why it matters, or where you are now (optional)', h('textarea', { name: 'why', rows: 2, maxLength: 500 })),
  h('div', { className: 'button-row' },
    h('button', { className: 'main-button', disabled: thinking }, thinking ? 'Making your first week…' : 'Start this goal'),
    h('button', { type: 'button', className: 'plain', disabled: thinking, onclick: () => { goalFormOpen = false; render(); } }, 'Cancel')));
}
function goalCard(g) {
  const thinking = busy.has(`goal-${g.id}`);
  const open = g.open.map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean).sort((a, b) => a.due.localeCompare(b.due));
  const edit = (body, message) => act('goal/edit', { id: g.id, ...body }, message);
  const when = g.by ? `By ${asDate(g.by).toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' })}, ` : '';
  return h('section', { className: 'goal' },
    h('h3', {}, g.title),
    h('p', { className: 'lead' }, `${when}${plural(g.hours, 'hour')} a week. ${plural(g.finished, 'task')} finished, ${g.finishedThisWeek} in the last 7 days.`),
    g.status === 'active' && g.late && h('label', { className: 'late-goal' }, 'The date has passed. Pick a new one, or mark the goal as reached. ', h('input', { type: 'date', min: plusDays(state.today, 1), onchange: (e) => e.target.value > state.today && edit({ by: e.target.value }, 'Date changed.') })),
    g.status === 'active' && g.focus && h('p', { className: 'focus' }, g.focus),
    g.status === 'active' && open.length > 0 && h('ul', {}, open.map((t) => h('li', {}, checkbox(t, 'goal'), h('b', {}, t.title), h('span', { className: 'total' }, dayName(t.due))))),
    g.path.length > 0 && h('details', { 'data-key': `path-${g.id}` }, h('summary', {}, 'The way there'), h('ol', {}, g.path.map((p) => h('li', {}, p)))),
    h('div', { className: 'button-row' },
      g.status === 'active' && !g.late && h('button', { className: 'plain', disabled: thinking, onclick: () => goalAct(`goal-${g.id}`, 'goal/week', { id: g.id }) }, thinking ? 'Thinking…' : 'Add more tasks now'),
      g.status === 'active' && h('button', { className: 'plain', onclick: () => edit({ status: 'reached' }, 'Goal reached. Well done.') }, 'Reached'),
      g.status === 'active' ? h('button', { className: 'plain', onclick: () => edit({ status: 'paused' }, 'Goal paused. Its open tasks are removed.') }, 'Pause')
        : h('button', { className: 'plain', onclick: () => edit({ status: 'active' }, 'New tasks come with your next morning plan.') }, 'Continue'),
      h('button', { className: 'quiet', onclick: () => act('goal/delete', { id: g.id }, 'Goal deleted.') }, 'Delete')));
}
function renderGoals() {
  // Do not redraw while someone is filling in a form.
  if ($('goals').contains(document.activeElement) && document.activeElement.closest('form') && (goalFormOpen || editingHabit) && !busy.has('goal') && renderGoals.shape === `${goalFormOpen}${editingHabit}`) return;
  renderGoals.shape = `${goalFormOpen}${editingHabit}`;
  const opened = new Set([...document.querySelectorAll('#goals details[open]')].map((d) => d.dataset.key));
  const saved = goalFormOpen && busy.has('goal') ? new FormData($('goals').querySelector('form')) : null;
  const list = (status) => state.goals.filter((g) => g.status === status);
  const others = [...list('paused'), ...list('reached')];
  $('goals').replaceChildren(...[
    h('div', { className: 'plan-head' }, h('h2', { className: 'page-title' }, 'Goals'),
      !goalFormOpen && h('button', { className: 'main-button', disabled: !state.aiReady, onclick: () => { goalFormOpen = true; render(); $('goals').querySelector('input')?.focus(); } }, 'Add a goal')),
    !state.goals.length && !goalFormOpen && h('p', { className: 'lead' }, state.aiReady ? 'Write something you want to reach. Each week it becomes a few small tasks in your daily plan.' : 'Goals need the AI. Add the AI_KEY secret in Cloudflare to use them.'),
    goalFormOpen && goalForm(),
    ...list('active').map(goalCard),
    others.length > 0 && h('details', { 'data-key': 'others' }, h('summary', {}, `Paused and reached (${others.length})`), others.map(goalCard)),
    h('div', { className: 'plan-head habits-head' }, h('h2', { className: 'page-title' }, 'Habits'),
      editingHabit !== 'new' && h('button', { className: 'main-button', onclick: () => { editingHabit = 'new'; render(); $('goals').querySelector('[name=name]')?.focus(); } }, 'Add a habit')),
    !state.habits.length && editingHabit !== 'new' && h('p', { className: 'lead' }, 'Small things you want to do again and again. A missed day never piles up.'),
    editingHabit === 'new' && habitForm(null),
    ...state.habits.map(habitRow),
  ].filter(Boolean));
  for (const d of document.querySelectorAll('#goals details')) d.open = opened.has(d.dataset.key);
  if (saved) for (const [name, value] of saved) { const el = $('goals').querySelector(`form [name=${name}]`); if (el) el.value = value; }
}

// ---------- iPhone widget and Siri ----------

async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); toast(message); } catch {
    $('settings').querySelector('.copy-box')?.remove();
    $('settingsBody').prepend(h('textarea', { className: 'copy-box long-input', rows: 5, readOnly: true, value: text }));
    toast('Copy the text at the top of Settings.');
  }
}
function widgetSection() {
  const step = (...parts) => h('li', {}, ...parts);
  let script = '';
  const ready = Promise.all([api('widget-key'), fetch('/iphone-widget.js').then((r) => r.text())])
    .then(([{ key }, code]) => { script = code.replace('PASTE_ADDRESS', location.origin).replace('PASTE_KEY', key); return key; });
  ready.catch(() => {});
  // iPhone only allows copying straight after a tap, so the text is prepared before that.
  const copyWhenReady = (make, message) => async () => {
    if (!script) { try { await ready; } catch (err) { return toast(err.message); } }
    copy(make(await ready), message);
  };
  return [h('details', {}, h('summary', {}, 'iPhone widget, offline reminders and Siri'),
    h('h3', {}, 'Widget'),
    h('p', {}, 'The widget shows your day. It also sets the reminders for today and tomorrow on the phone itself, so they ring without internet.'),
    h('ol', { className: 'steps-list' },
      step('Install the free app ', h('a', { href: 'https://apps.apple.com/app/id1405459188', target: '_blank', rel: 'noopener' }, 'Scriptable'), '.'),
      step('Copy the code here, on your iPhone. ', h('button', { type: 'button', className: 'plain', onclick: copyWhenReady(() => script, 'Code copied. Paste it in Scriptable.') }, 'Copy widget code')),
      step('In Scriptable, tap +, paste the code, name it Aaja, tap the play button and allow notifications.'),
      step('Hold your Home Screen, add a Scriptable widget, then hold the widget, choose Edit Widget and pick Aaja.')),
    h('h3', {}, 'Add tasks with Siri'),
    h('ol', { className: 'steps-list' },
      step('In the Shortcuts app, make a new shortcut named “Add to Aaja”.'),
      step('Add the action Dictate Text.'),
      step('Add Get Contents of URL. Paste this address. ', h('button', { type: 'button', className: 'plain', onclick: () => copy(`${location.origin}/api/quick`, 'Address copied.') }, 'Copy address')),
      step('Set Method to POST. Add a header named Authorization and paste this. ', h('button', { type: 'button', className: 'plain', onclick: copyWhenReady((key) => `Bearer ${key}`, 'Key copied.') }, 'Copy key')),
      step('Set Request Body to JSON. Add a text field named text, and choose Dictated Text as its value.'),
      step('Say “Hey Siri, Add to Aaja”, then say your tasks.')),
    h('p', {}, 'The widget and Siri use their own key. It can show today and add tasks, nothing else. ',
      h('button', { type: 'button', className: 'quiet', onclick: async () => { try { await api('widget-key/new', {}); toast('Old key turned off. Set up the widget and Siri again.'); $('settings').close(); } catch (err) { toast(err.message); } } }, 'Make a new key')))];
}
