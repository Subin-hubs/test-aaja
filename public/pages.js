// Everything around the task list: tonight, the week, the timer, settings, notifications and signing in.

const DAY_NAMES = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };

// ---------- pages ----------

function showPage() {
  const page = ['goals', 'evening', 'week'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'tasks';
  $('page-tasks').hidden = page !== 'tasks';
  $('goals').hidden = page !== 'goals';
  $('evening').hidden = page !== 'evening';
  $('week').hidden = page !== 'week';
  for (const a of document.querySelectorAll('nav a')) {
    if (a.hash === `#${page}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}
addEventListener('hashchange', () => { showPage(); scrollTo(0, 0); });

function renderTop() {
  const s = state.streak;
  const left = state.tasks.filter((x) => !x.done && x.due && x.due <= state.today).length;
  const done = state.week.days.at(-1).count;
  $('streak').textContent = `${left + done ? `${done} of ${left + done} done today. ` : ''}${s.now
    ? `${s.now}-day streak${s.today ? '' : ', finish one task to keep it'}.`
    : 'Finish one task to start a streak.'}`;
  const t = state.timer && state.tasks.find((x) => x.id === state.timer.id);
  $('timer').replaceChildren(...(t ? [
    h('b', {}, t.title), h('span', { id: 'ticking' }),
    h('button', { className: 'plain', onclick: () => act('timer', { on: false }, 'Timer stopped.') }, 'Stop'),
    h('button', { className: 'plain', onclick: () => act('task/edit', { id: t.id, done: true }, 'Task done.') }, 'Done'),
  ] : []));
  tick();
}
function tick() {
  if (!state.timer || !$('ticking')) return;
  const s = Math.max(0, Math.floor((Date.now() - state.timer.start) / 1000));
  $('ticking').textContent = `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
setInterval(tick, 1000);

function renderFilter() {
  const used = state.settings.categories.filter((c) => state.tasks.some((t) => t.category === c));
  if (!used.includes(filter)) filter = '';
  $('filter').replaceChildren(...(used.length ? ['', ...used] : []).map((c) => h('button', {
    className: 'plain', 'data-key': `filter-${c}`, 'aria-pressed': String(filter === c), onclick: () => { filter = c; render(); },
  }, c || 'All')));
}

// ---------- repeating ----------

function repeatName(r) {
  if (r === 'daily') return 'every day';
  if (r === 'monthly') return 'every month';
  return `every ${r.slice(7).split(',').map((d) => DAY_NAMES[d]).join(', ')}`;
}
function repeatField(t) {
  const kind = t.repeat.split(':')[0];
  const save = (repeat) => act('task/edit', { id: t.id, repeat });
  const days = t.repeat.startsWith('weekly:') ? t.repeat.slice(7).split(',') : [];
  const thatDay = Object.keys(DAY_NAMES)[asDate(t.due || state.today).getDay()];
  return [
    h('label', {}, 'Repeats',
      h('select', { 'data-key': `repeat-${t.id}`, onchange: (e) => save(e.target.value === 'weekly' ? `weekly:${thatDay}` : e.target.value) },
        [['', 'Never'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month']].map(([v, name]) => h('option', { value: v, selected: kind === v }, name)))),
    kind === 'weekly' ? h('div', { className: 'days wide' }, 'On', h('div', {}, Object.entries(DAY_NAMES).map(([d, name]) => h('label', {},
      h('input', { type: 'checkbox', checked: days.includes(d), 'data-key': `day-${d}-${t.id}`, onchange: (e) => {
        const next = e.target.checked ? [...days, d] : days.filter((x) => x !== d);
        if (next.length) save(`weekly:${next.join(',')}`); else { e.target.checked = true; toast('Pick at least one day, or set Repeats to Never.'); }
      } }), name)))) : null,
  ];
}

// ---------- tonight ----------

function plusDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function renderEvening() {
  const left = state.tasks.filter((t) => !t.done && t.due && t.due <= state.today)
    .sort((a, b) => state.top.includes(b.id) - state.top.includes(a.id) || (a.firstDue || '9').localeCompare(b.firstDue || '9') || (a.priority === 'high' ? 0 : 1) - (b.priority === 'high' ? 0 : 1));
  const finished = state.week.days.at(-1).count;
  const move = (t, due, message) => act('task/edit', { id: t.id, due }, message);
  $('evening').replaceChildren(
    h('h2', { className: 'page-title' }, left.length ? `${plural(left.length, 'task')} left tonight` : 'Nothing left for tonight'),
    h('p', { className: 'lead' }, left.length
      ? `About ${length(sum(left))} to complete${finished ? `, and ${finished} already finished today` : ''}. Finish what you can and move the rest. Anything still here moves to tomorrow by itself.`
      : finished ? `You finished ${plural(finished, 'task')} today.` : 'No tasks are due today.'),
    h('div', { className: 'habit-bar' }, habitButtons()),
    ...left.map((t) => h('section', { className: 'leftover' },
      h('b', {}, t.title),
      h('p', {}, [state.top.includes(t.id) && 'top 3', `${length(t.minutes)} to complete`, t.priority === 'high' && 'important', t.firstDue && `carried over from ${dayName(t.firstDue).replace('Yesterday', 'yesterday')}`].filter(Boolean).join(', ')),
      h('div', { className: 'choices' },
        h('button', { className: 'main-button', onclick: () => act('task/edit', { id: t.id, done: true }, 'Task done.') }, 'Done'),
        h('button', { className: 'plain', disabled: state.timer?.id === t.id, onclick: () => act('timer', { on: true, id: t.id }) }, state.timer?.id === t.id ? 'Timer running' : 'Start now'),
        h('button', { className: 'plain', onclick: () => move(t, plusDays(state.today, 1), 'Moved to tomorrow.') }, 'Tomorrow'),
        h('input', { type: 'date', min: plusDays(state.today, 1), 'aria-label': `Move to another day: ${t.title}`, onchange: (e) => e.target.value > state.today && move(t, e.target.value, 'Moved.') }),
        h('button', { className: 'quiet', onclick: () => act('task/delete', { id: t.id }, 'Task deleted.') }, 'Delete')))));
}

// ---------- the week ----------

function renderWeek() {
  const w = state.week;
  const row = (name, value) => h('tr', {}, h('td', {}, name), h('td', {}, value));
  const diff = w.count - w.lastCount;
  $('week').replaceChildren(...[
    h('h2', { className: 'page-title' }, `${plural(w.count, 'task')} finished in the last 7 days`),
    h('p', { className: 'lead' }, !w.lastCount ? 'Next week you can compare it with this one.' : diff === 0 ? 'The same as the week before.' : `${Math.abs(diff)} ${diff > 0 ? 'more' : 'fewer'} than the week before.`),
    h('ol', { className: 'week-days' }, w.days.map((d) => h('li', { className: d.count ? 'active' : '' }, asDate(d.date).toLocaleDateString('en', { weekday: 'short' }), h('b', {}, String(d.count))))),
    state.review?.text && h('p', { className: 'review-text' }, state.review.text),
    state.review?.text && h('p', { className: 'total' }, `Written ${dayName(state.review.date).replace('Today', 'today').replace('Yesterday', 'yesterday')}`),
    h('section', { className: 'group' }, h('h2', {}, 'In numbers'), h('table', { className: 'facts' }, h('tbody', {}, [
      row('Streak now', plural(state.streak.now, 'day')), row('Best streak', plural(state.streak.best, 'day')),
      row('Time on finished tasks', length(w.minutes)),
      w.timed > 0 && row(`You expected ${length(w.guessed)} for ${plural(w.timed, 'timed task')}. It took`, length(w.took)),
      state.pace.all && row('Your tasks usually take', paceName(state.pace.all)),
      row('Finished late', plural(w.late, 'task')),
    ].filter(Boolean)))),
    state.habits.length > 0 && h('section', { className: 'group' }, h('h2', {}, 'Habits'), h('table', { className: 'facts' }, h('tbody', {}, state.habits.map((x) => row(x.name, `${x.weekDone} of ${plural(x.weekDue, 'day')}`))))),
    w.categories.length > 0 && h('section', { className: 'group' }, h('h2', {}, 'By category'), h('table', { className: 'facts' }, h('tbody', {}, w.categories.map(([name, n]) => row(name, String(n)))))),
    w.stuck.length > 0 && h('section', { className: 'group' }, h('h2', {}, 'Still waiting'),
      h('table', { className: 'facts' }, h('tbody', {}, w.stuck.map((t) => row(t.title, plural(t.days, 'day')))))),
  ].filter(Boolean));
}

// ---------- notifications ----------

const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.url) { location.hash = e.data.url.split('#')[1] || 'tasks'; refresh(); } });
}
const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function turnOnPush() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked. Allow them for this site in your browser settings, then try again.');
  const { publicKey } = await api('push');
  const worker = await navigator.serviceWorker.ready;
  let sub = await worker.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
  sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api('push/on', sub.toJSON());
  await api('push/test', {});
}
async function turnOffPush() {
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (!sub) return;
  await api('push/off', { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
async function pushSection() {
  if (!canPush) {
    return h('p', {}, /iPhone|iPad/.test(navigator.userAgent)
      ? 'On iPhone, first tap Share, then “Add to Home Screen”. Open Aaja from the new icon and turn notifications on here.'
      : 'This browser cannot show notifications. Try Chrome.');
  }
  const registered = await navigator.serviceWorker.getRegistration();
  const on = Notification.permission === 'granted' && !!(await registered?.pushManager.getSubscription());
  const run = (job, message) => async (e) => {
    e.target.disabled = true;
    try { await job(); toast(message); } catch (err) { toast(err.message); }
    $('settings').close();
  };
  return h('div', { className: 'button-row' }, on
    ? [h('button', { className: 'plain', onclick: run(() => api('push/test', {}), 'Test sent.') }, 'Send a test'), h('button', { className: 'plain', onclick: run(turnOffPush, 'Notifications are off on this device.') }, 'Turn off on this device')]
    : h('button', { className: 'main-button', onclick: run(turnOnPush, 'Notifications are on. A test is on its way.') }, 'Allow notifications'));
}

// ---------- settings ----------

async function openSettings() {
  const s = state.settings;
  if (!s) return;
  if (!box.online) toast('You are offline. Notifications and the widget need the internet to set up.');
  const save = (name, read = (e) => e.value) => async (e) => {
    try { use(await api('settings', { [name]: read(e.target) })); } catch (err) { toast(err.message); openSettings(); }
  };
  const time = (label, name) => [h('label', { htmlFor: `set-${name}` }, label), h('input', { id: `set-${name}`, type: 'time', value: s[name], required: true, onchange: save(name) })];
  const pick = (label, name, options) => [h('label', { htmlFor: `set-${name}` }, label),
    h('select', { id: `set-${name}`, onchange: save(name, (e) => Number(e.value)) }, options.map(([v, text]) => h('option', { value: v, selected: s[name] === v }, text)))];

  const qr = qrcode(0, 'M');
  qr.addData(location.origin);
  qr.make();
  const code = h('div', { id: 'qr' });
  code.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async (e) => {
    try {
      const next = await api('import', JSON.parse(await e.target.files[0].text()));
      $('settings').close();
      added(next);
    } catch (err) { toast(err instanceof SyntaxError ? 'That is not a tasks file.' : err.message); }
  } });

  $('settingsBody').replaceChildren(...[
    h('h3', {}, 'Notifications'), await pushSection(),
    h('div', { className: 'settings-grid', style: 'margin-top:14px' },
      time('Plan my day at', 'morning'), time('Evening check at', 'evening'), time('Last call at', 'night'),
      pick('Weekly review on', 'weeklyDay', ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => [i, d])), time('Weekly review at', 'weekly'),
      pick('Remind me before a set time', 'lead', [...new Set([0, 5, 10, 15, 30, 60, s.lead])].sort((a, b) => a - b).map((n) => [n, n ? length(n) : 'At the time'])),
      h('label', { htmlFor: 'set-startAlerts' }, 'Tell me when a planned task starts'),
      h('input', { type: 'checkbox', id: 'set-startAlerts', checked: s.startAlerts, onchange: save('startAlerts', (e) => e.checked) })),
    h('h3', {}, 'My day'),
    h('div', { className: 'settings-grid' }, time('Start planning from', 'dayStart'), time('Finish by', 'dayEnd')),
    h('h3', {}, 'Categories'),
    h('p', {}, 'Separate them with commas.'),
    h('input', { className: 'long-input', value: s.categories.join(', '), 'aria-label': 'Categories', onchange: save('categories', (e) => e.value.split(',')) }),
    h('h3', {}, 'AI'),
    h('p', {}, state.aiReady ? 'The AI is on.' : 'The AI is off. Add a secret named AI_KEY in Cloudflare to turn it on. Everything else works without it.'),
    h('details', {}, h('summary', {}, 'Open it on another phone'), code),
    ...widgetSection(),
    h('h3', {}, 'Your data'),
    h('div', { className: 'button-row' },
      h('button', { className: 'plain', onclick: () => file.click() }, 'Import tasks'),
      h('button', { className: 'plain', onclick: async () => {
        try {
          const url = URL.createObjectURL(new Blob([JSON.stringify(await api('export'), null, 2)], { type: 'application/json' }));
          h('a', { href: url, download: `aaja-${state.today}.json` }).click();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (err) { toast(err.message); }
      } }, 'Download a backup'), file),
  ]);
  if (!$('settings').open) $('settings').showModal();
}
$('openSettings').addEventListener('click', openSettings);
$('closeSettings').addEventListener('click', () => $('settings').close());

// ---------- signing in ----------

function showSignIn() {
  document.body.classList.add('locked');
  if (!$('signIn').open) $('signIn').showModal(); }
$('signIn').addEventListener('cancel', (e) => e.preventDefault());
$('signInForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('signInError').textContent = '';
  try {
    await api('login', { password: $('password').value });
    $('password').value = '';
    $('signIn').close();
    refresh();
  } catch (err) { $('signInError').textContent = err.message; }
});

// ---------- start ----------

showPage();
renderChat();
openSaved().then(refresh);
addEventListener('online', refresh);
addEventListener('offline', () => setOnline(false));
setInterval(refresh, 15000);
document.addEventListener('visibilitychange', refresh);
