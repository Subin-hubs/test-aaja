// Runs in the background on the phone, even when the app is closed. It shows
// notifications and handles their buttons.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const show = (note) => self.registration.showNotification(note.title, {
  body: note.body, tag: note.tag, renotify: true, icon: '/icon-192.png', data: { url: note.url || '/', taskId: note.taskId },
  actions: note.taskId ? [{ action: 'done', title: 'Done' }, { action: 'snooze', title: 'In 15 min' }] : [],
});

self.addEventListener('push', (e) => {
  let note = { title: 'Aaja', body: 'Open the app to see your tasks.', tag: 'day' };
  try { note = e.data.json(); } catch { /* use the default */ }
  e.waitUntil(show(note));
});

async function act(action, id) {
  const [path, body] = action === 'done' ? ['task/edit', { id, done: true }] : ['snooze', { id, minutes: 15 }];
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
  const { taskId, url } = e.notification.data || {};
  e.waitUntil(e.action && taskId ? act(e.action, taskId) : open(url || '/'));
});
