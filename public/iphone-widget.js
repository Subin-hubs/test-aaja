// Aaja widget for iPhone. Runs in the free Scriptable app.
// Copy it from Settings in Aaja, which fills in the next two lines for you.
const ADDRESS = 'PASTE_ADDRESS';
const KEY = 'PASTE_KEY';

const INK = new Color('#23286B'), WHITE = new Color('#FFFFFF'), SOFT = new Color('#C6CBEE'), MARIGOLD = new Color('#FFB81C');
const family = config.widgetFamily || 'medium';
const lockScreen = family.startsWith('accessory');
const files = FileManager.local();
const saved = files.joinPath(files.documentsDirectory(), 'aaja-widget.json');

async function load() {
  try {
    const req = new Request(`${ADDRESS}/api/widget`);
    req.headers = { Authorization: `Bearer ${KEY}` };
    req.timeoutInterval = 15;
    const data = await req.loadJSON();
    if (req.response.statusCode === 401) return { error: 'Copy the code again from Aaja' };
    if (data.error) throw new Error(data.error);
    files.writeString(saved, JSON.stringify(data));
    return data;
  } catch (err) {
    // No internet: show the last list, marked as old.
    if (files.fileExists(saved)) return { ...JSON.parse(files.readString(saved)), old: true };
    return { error: 'No connection' };
  }
}
function text(box, value, size, color, bold) {
  const t = box.addText(value);
  t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  if (!lockScreen) t.textColor = color;
  t.lineLimit = 1;
  return t;
}

// Sets the reminders on the phone itself, so they ring without internet.
async function setReminders(alerts) {
  const pending = (await Notification.allPending()).map((n) => n.identifier).filter((id) => id.startsWith('aaja-'));
  await Notification.removePending(pending);
  for (const a of alerts) {
    const n = new Notification();
    n.identifier = `aaja-${a.tag}-${a.at}`;
    n.title = a.title;
    n.body = a.body;
    n.sound = 'default';
    n.openURL = ADDRESS;
    n.setTriggerDate(new Date(a.at));
    await n.schedule();
  }
  // Tell Aaja, so it does not send the same ones again.
  const req = new Request(`${ADDRESS}/api/widget/set`);
  req.method = 'POST';
  req.headers = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  req.body = JSON.stringify({ alerts: alerts.map(({ tag, at }) => ({ tag, at })) });
  await req.loadJSON();
}

const data = await load();
if (data.alerts && !data.old) {
  try { await setReminders(data.alerts); } catch (err) { console.error(err); } // the widget still shows
}
const w = new ListWidget();
w.url = ADDRESS;
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
if (!lockScreen) w.backgroundColor = INK;

if (data.error) {
  text(w, 'Aaja', 14, WHITE, true);
  text(w, data.error, 12, SOFT);
} else if (family === 'accessoryInline') {
  const next = data.items.find((i) => !i.done);
  text(w, next ? next.title : 'All done today', 12);
} else if (family === 'accessoryCircular') {
  const t = text(w, String(data.left), 24, WHITE, true);
  t.centerAlignText();
  text(w, 'left', 10).centerAlignText();
} else {
  const room = { small: 3, medium: 3, large: 5, accessoryRectangular: 2 }[family] || 3;
  if (!lockScreen) {
    const head = w.addStack();
    head.centerAlignContent();
    text(head, data.left ? `${data.left} left today` : 'All done today', 15, MARIGOLD, true);
    if (family !== 'small') { head.addSpacer(); text(head, data.old ? 'offline' : `${data.streak}-day streak`, 12, SOFT); }
    w.addSpacer(8);
  }
  if (!data.items.length) text(w, 'Nothing due', 14, SOFT);
  const items = lockScreen ? data.items.filter((i) => !i.done) : data.items;
  for (const item of items.slice(0, room)) {
    const row = w.addStack();
    row.centerAlignContent();
    text(row, item.done ? '✓ ' : item.top ? '● ' : '○ ', 12, item.top ? MARIGOLD : SOFT);
    text(row, item.title, lockScreen ? 13 : 14, item.done ? SOFT : WHITE, item.top && !item.done);
    if (item.time && family !== 'small') { row.addSpacer(); text(row, item.time, 12, SOFT); }
    if (!lockScreen) w.addSpacer(5);
  }
  if (!lockScreen) {
    w.addSpacer();
    if (data.habits) text(w, `Habits ${data.habitsDone} of ${data.habits}`, 12, SOFT);
  }
}

if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
Script.complete();
