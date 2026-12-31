// Runs in the background on the phone, even when the app is closed. It shows
// notifications and handles their buttons.

// ---------- opening without internet ----------

const CACHE = 'aaja-app';
const FILES = ['/', '/app.css', '/app.js', '/offline.js', '/life.js', '/pages.js', '/qrcode.js', '/manifest.json', '/icon.svg', '/icon-192.png',
  '/shared/core.js', '/shared/life.js', '/shared/actions.js',
  ...['latin', 'devanagari'].flatMap((s) => [400, 600, 800].map((w) => `/fonts/mukta-${s}-${w}-normal.woff2`))];

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// The newest version when there is a connection, the saved one when there is not or it is slow.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  const key = e.request.mode === 'navigate' ? '/' : url.pathname;
  const fresh = fetch(e.request).then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(key, res.clone());
    return res;
  });
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith((async () => {
    const saved = await caches.match(key);
    if (!saved) return fresh;
    const slow = new Promise((done) => setTimeout(() => done(saved), 3000));
    return Promise.race([fresh.catch(() => saved), slow]);
  })());
});

// ---------- notifications ----------

const show = (note) => {
  if (note.badge !== undefined && 'setAppBadge' in navigator) navigator.setAppBadge(note.badge).catch(() => {});
  return self.registration.showNotification(note.title, {
  body: note.body, tag: note.tag, renotify: true, icon: '/icon-192.png', data: { url: note.url || '/', taskId: note.taskId, habitId: note.habitId },
  actions: note.taskId ? [{ action: 'done', title: 'Done' }, { action: 'snooze', title: 'In 15 min' }] : note.habitId ? [{ action: 'habit', title: 'Done' }] : [],
  });
};

self.addEventListener('push', (e) => {
  let note = { title: 'Aaja', body: 'Open the app to see your tasks.', tag: 'day' };
  try { note = e.data.json(); } catch { /* use the default */ }
  e.waitUntil(show(note));
});

async function act(action, id) {
  const [path, body] = action === 'habit' ? ['habit/tick', { id, on: true }] : action === 'done' ? ['task/edit', { id, done: true }] : ['snooze', { id, minutes: 15 }];
  try {
    const res = await fetch(`/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return;
  } catch { /* told below */ }
  await show({ title: 'That did not save', body: 'Open Aaja and try again there.', tag: 'problem', url: '/' });
}
async function open(url) {
  const [page] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!page) return self.clients.openWindow(url);
  await page.focus();
  page.postMessage({ url });
}
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { taskId, habitId, url } = e.notification.data || {};
  e.waitUntil(e.action && (taskId || habitId) ? act(e.action, taskId || habitId) : open(url || '/'));
});
