// Schedule items (classes, tasks, exams, events). Every query is limited to the logged-in user.
const crypto = require('crypto');
const lib = require('./_lib');

const KINDS = ['class', 'task', 'exam', 'event'];
const MAX_ITEMS = 2000;

const isTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function cleanItem(input) {
  const fail = (message) => { throw new lib.HttpError(400, message); };
  const str = (value) => (typeof value === 'string' ? value.trim() : '');
  if (!input || !KINDS.includes(input.kind)) fail('Choose class, task, exam or event.');

  const item = {
    kind: input.kind,
    title: str(input.title),
    date: input.kind === 'class' ? '' : str(input.date),
    weekday: input.kind === 'class' ? input.weekday : null,
    start: str(input.start),
    end: str(input.end),
    notes: str(input.notes),
    done: input.kind === 'task' && input.done === true,
    yearly: input.kind === 'event' && input.yearly === true,
    topics: input.kind === 'exam' && Array.isArray(input.topics) ? input.topics : [],
  };

  if (!item.title || item.title.length > 120) fail('Give it a name of up to 120 characters.');
  if (item.notes.length > 1000) fail('Notes can be up to 1000 characters.');
  if (item.kind === 'class') {
    if (!Number.isInteger(item.weekday) || item.weekday < 0 || item.weekday > 6) fail('Choose a day of the week.');
    if (!item.start) fail('Add the time the class starts.');
  } else if (!isDate(item.date)) {
    fail('Choose a date.');
  }
  if ((item.start && !isTime(item.start)) || (item.end && !isTime(item.end))) fail('Check the times.');
  if (item.end && !item.start) fail('Add a start time too.');
  if (item.end && item.end <= item.start) fail('The end time must be after the start time.');
  if (item.topics.length > 100) fail('An exam can have up to 100 topics.');
  item.topics = item.topics.map((topic) => {
    const text = str(topic && topic.text);
    if (!text || text.length > 200) fail('Each topic needs 1 to 200 characters.');
    return { text, done: topic.done === true };
  });
  return item;
}

const values = (item) => [
  item.kind, item.title, item.date || null, item.weekday, item.start || null, item.end || null,
  item.notes, item.done ? 1 : 0, item.yearly ? 1 : 0, JSON.stringify(item.topics),
];

const fromRow = (row) => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  date: row.date || '',
  weekday: row.weekday,
  start: row.start_time || '',
  end: row.end_time || '',
  notes: row.notes,
  done: Boolean(row.done),
  yearly: Boolean(row.yearly),
  topics: JSON.parse(row.topics),
});

const isId = (value) => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const notFound = () => new lib.HttpError(404, 'That item no longer exists.');

module.exports = lib.route({
  async GET(req) {
    const user = await lib.requireUser(req);
    const [found] = await lib.db(['SELECT * FROM sched_items WHERE user_id = ? LIMIT ?', user.id, MAX_ITEMS]);
    return { items: found.rows.map(fromRow) };
  },

  async POST(req) {
    const user = await lib.requireUser(req);
    const item = cleanItem((await lib.readBody(req)).item);
    const id = crypto.randomUUID();
    const [added] = await lib.db([
      `INSERT INTO sched_items (id, user_id, kind, title, date, weekday, start_time, end_time, notes, done, yearly, topics)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM sched_items WHERE user_id = ?) < ?`,
      id, user.id, ...values(item), user.id, MAX_ITEMS,
    ]);
    if (!added.changes) throw new lib.HttpError(400, 'Your schedule is full. Delete some old items first.');
    return { item: { id, ...item } };
  },

  async PUT(req) {
    const user = await lib.requireUser(req);
    const input = (await lib.readBody(req)).item;
    const item = cleanItem(input);
    if (!isId(input.id)) throw notFound();
    const [updated] = await lib.db([
      `UPDATE sched_items SET kind = ?, title = ?, date = ?, weekday = ?, start_time = ?, end_time = ?,
         notes = ?, done = ?, yearly = ?, topics = ? WHERE id = ? AND user_id = ?`,
      ...values(item), input.id, user.id,
    ]);
    if (!updated.changes) throw notFound();
    return { item: { id: input.id, ...item } };
  },

  async DELETE(req) {
    const user = await lib.requireUser(req);
    const id = new URL(req.url, 'http://localhost').searchParams.get('id');
    if (!isId(id)) throw notFound();
    const [removed] = await lib.db(['DELETE FROM sched_items WHERE id = ? AND user_id = ?', id, user.id]);
    if (!removed.changes) throw notFound();
    return { ok: true };
  },
});
