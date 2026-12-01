'use strict';

const KINDS = {
  class: { name: 'Class', title: 'Subject', notes: 'Room or teacher' },
  task: { name: 'Task', title: 'What do you need to do?', notes: 'Notes' },
  exam: { name: 'Exam', title: 'Exam name', notes: 'Notes' },
  event: { name: 'Event', title: 'Event name', notes: 'Notes' },
};
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first

let user = null;
let items = [];
let planDate;
let calendarDay;
let drafts = {};

const $ = (selector) => document.querySelector(selector);

// Builds an element. Text is always added as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value' || key === 'checked') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const button = (label, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, label);

/* ---------- Dates and times ---------- */
const pad = (n) => String(n).padStart(2, '0');
const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const todayKey = () => toKey(new Date());
const addDays = (key, n) => { const d = fromKey(key); d.setDate(d.getDate() + n); return toKey(d); };
const daysUntil = (key) => Math.round((Date.parse(key) - Date.parse(todayKey())) / 86400000);
const formatDate = (key, options = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  fromKey(key).toLocaleDateString('en-GB', options);
const shortDate = (key) => formatDate(key, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const formatTime = (time) => {
  const [hour, minute] = time.split(':').map(Number);
  return `${hour % 12 || 12}:${pad(minute)} ${hour < 12 ? 'am' : 'pm'}`;
};
const timeRange = (item) => (item.start ? formatTime(item.start) + (item.end ? ` to ${formatTime(item.end)}` : '') : '');

function countdown(key) {
  const days = daysUntil(key);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return days > 0 ? `${days} days left` : `${-days} days ago`;
}

function happensOn(item, key) {
  if (item.kind === 'class') return item.weekday === fromKey(key).getDay();
  if (item.date === key) return true;
  if (item.kind !== 'event' || !item.yearly || key < item.date) return false;
  let monthDay = item.date.slice(5);
  const leapYear = new Date(Number(key.slice(0, 4)), 1, 29).getDate() === 29;
  if (monthDay === '02-29' && !leapYear) monthDay = '02-28';
  return key.slice(5) === monthDay;
}

const byTime = (a, b) => (a.start || '99').localeCompare(b.start || '99') || a.title.localeCompare(b.title);
const byDate = (a, b) => a.date.localeCompare(b.date) || byTime(a, b);
const itemsOn = (key, kinds) => items.filter((i) => kinds.includes(i.kind) && happensOn(i, key)).sort(byTime);
const overdueTasks = () => items.filter((i) => i.kind === 'task' && !i.done && i.date < todayKey()).sort(byDate);

/* ---------- Talking to the server ---------- */
async function api(url, method = 'GET', body) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data;
  if (response.status === 401 && user) showAuth('Please log in again.');
  const error = new Error((data && data.error) || `The server did not answer properly (error ${response.status}).`);
  error.status = response.status;
  throw error;
}

// Changes are sent one at a time, in the order they were made.
let queue = Promise.resolve();
let edits = 0; // stops an older download from replacing a newer change
function inOrder(job) {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

async function loadItems() {
  const owner = user;
  const stamp = edits;
  const data = await api('/api/items');
  if (user === owner && stamp === edits) items = data.items;
}

async function createItem(item) {
  const owner = user;
  const data = await inOrder(() => api('/api/items', 'POST', { item }));
  if (user === owner) items.push(data.item);
}

// Shows a small change straight away, then saves it. Reloads if saving fails.
function change(item, changes) {
  edits++;
  Object.assign(item, changes);
  const copy = structuredClone(item);
  render();
  inOrder(() => api('/api/items', 'PUT', { item: copy })).catch(async (error) => {
    toast(`Not saved. ${error.message}`);
    if (user) { await loadItems().catch(() => {}); render(); }
  });
}

/* ---------- Shared pieces ---------- */
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3500);
}

function pageHead(title, subtitle, ...actions) {
  return h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, title), subtitle && h('p', {}, subtitle)),
    actions.length > 0 && h('div', { class: 'actions' }, actions));
}

function itemRow(item, { date = false, kind = true, time = timeRange(item), extra } = {}) {
  const details = [kind && KINDS[item.kind].name, date && shortDate(item.date), time, item.notes].filter(Boolean);
  return h('div', { class: `item ${item.kind}${item.done ? ' done' : ''}` },
    item.kind === 'task' && h('input', {
      type: 'checkbox', checked: item.done, 'aria-label': `Done: ${item.title}`, 'data-key': `done-${item.id}`,
      onchange: (e) => change(item, { done: e.target.checked }),
    }),
    h('button', { type: 'button', class: 'item-body', title: 'Edit', 'data-key': `open-${item.id}`, onclick: () => openEditor(item) },
      h('strong', {}, item.title),
      details.length > 0 && h('span', { class: 'meta' }, details.map((text) => h('span', {}, text)))),
    extra);
}

const empty = (text) => h('p', { class: 'empty' }, text);

/* ---------- Today ---------- */
function todayView() {
  const key = todayKey();
  const all = itemsOn(key, Object.keys(KINDS));
  const timed = all.filter((i) => i.start);
  const anyTime = all.filter((i) => !i.start);
  const clock = new Date();
  const nowTime = `${pad(clock.getHours())}:${pad(clock.getMinutes())}`;

  const rail = timed.map((item) => h('li', { class: 'slot' },
    h('time', {}, formatTime(item.start)),
    itemRow(item, { time: item.end ? `Until ${formatTime(item.end)}` : '' })));
  const nowAt = timed.findIndex((i) => i.start > nowTime);
  rail.splice(nowAt < 0 ? rail.length : nowAt, 0,
    h('li', { class: 'now' }, h('span', {}, `Now, ${formatTime(nowTime)}`)));

  const overdue = overdueTasks();
  const exams = items.filter((i) => i.kind === 'exam' && i.date >= key).sort(byDate).slice(0, 4);
  const soon = [];
  for (let n = 1; n <= 7; n++) {
    const day = addDays(key, n);
    for (const event of itemsOn(day, ['event'])) soon.push({ event, day });
  }

  return [
    pageHead(formatDate(key, { weekday: 'long' }), formatDate(key, { day: 'numeric', month: 'long', year: 'numeric' }),
      button('Add to schedule', () => openEditor(null, { kind: 'task', date: key }), { class: 'primary' })),
    h('div', { class: 'columns' },
      h('div', {},
        all.length === 0 && empty('Nothing planned for today. Use "Add to schedule" to add a class, task, exam or event.'),
        timed.length > 0 && h('ol', { class: 'rail' }, rail),
        anyTime.length > 0 && h('section', {}, h('h2', {}, 'Any time today'), anyTime.map((i) => itemRow(i))),
        overdue.length > 0 && h('section', {}, h('h2', {}, 'Not finished from earlier days'),
          overdue.map((i) => itemRow(i, { date: true })))),
      h('aside', {},
        h('section', {}, h('h2', {}, 'Exams coming up'),
          exams.length === 0 && empty('No exams added.'),
          exams.map((exam) => h('a', { class: 'upcoming exam', href: '#exams' },
            h('strong', {}, exam.title), h('span', {}, countdown(exam.date))))),
        h('section', {}, h('h2', {}, 'Events in the next 7 days'),
          soon.length === 0 && empty('No events this week.'),
          soon.map(({ event, day }) => h('button', { type: 'button', class: 'upcoming event', onclick: () => openEditor(event) },
            h('strong', {}, event.title), h('span', {}, formatDate(day))))))),
  ];
}

/* ---------- Timetable ---------- */
function timetableView() {
  const today = new Date().getDay();
  return [
    pageHead('Timetable', 'Classes repeat every week.'),
    h('div', { class: 'week' }, WEEK.map((day) => {
      const classes = items.filter((i) => i.kind === 'class' && i.weekday === day).sort(byTime);
      return h('section', { class: day === today ? 'day is-today' : 'day' },
        h('h2', {}, DAY_NAMES[day], day === today && h('span', { class: 'tag' }, 'Today')),
        classes.map((i) => itemRow(i, { kind: false })),
        classes.length === 0 && empty('No classes'),
        button('Add class', () => openEditor(null, { kind: 'class', weekday: day }),
          { class: 'add-slot', 'aria-label': `Add class on ${DAY_NAMES[day]}`, 'data-key': `add-${day}` }));
    })),
  ];
}

/* ---------- Daily planner ---------- */
function plannerView() {
  const tasks = itemsOn(planDate, ['task']);
  const done = tasks.filter((i) => i.done).length;
  const offset = daysUntil(planDate);
  const dayName = { '-1': 'Yesterday', 0: 'Today', 1: 'Tomorrow' }[offset] || formatDate(planDate, { weekday: 'long' });
  const goTo = (key) => { if (key) { planDate = key; render(); } };
  const draftInput = (key, props) => h('input', {
    ...props, value: drafts[key] || '', 'data-key': key, oninput: (e) => { drafts[key] = e.target.value; },
  });

  async function quickAdd(event) {
    event.preventDefault();
    const title = (drafts['new-task'] || '').trim();
    if (!title) return;
    const start = drafts['new-time'] || '';
    delete drafts['new-task'];
    delete drafts['new-time'];
    const date = planDate;
    render();
    try {
      await createItem({ kind: 'task', title, date, start });
    } catch (error) {
      drafts['new-task'] = title;
      drafts['new-time'] = start;
      toast(`Not added. ${error.message}`);
    }
    render();
  }

  const overdue = offset === 0 ? overdueTasks() : [];
  return [
    pageHead('Planner', `${dayName}, ${formatDate(planDate, { day: 'numeric', month: 'long', year: 'numeric' })}`),
    h('div', { class: 'toolbar' },
      button('Previous day', () => goTo(addDays(planDate, -1)), { 'data-key': 'prev-day' }),
      h('input', { type: 'date', value: planDate, 'aria-label': 'Go to date', 'data-key': 'plan-date', onchange: (e) => goTo(e.target.value) }),
      button('Next day', () => goTo(addDays(planDate, 1)), { 'data-key': 'next-day' }),
      offset !== 0 && button('Go to today', () => goTo(todayKey()))),
    h('form', { class: 'quick-add', onsubmit: quickAdd },
      draftInput('new-task', { placeholder: 'Add a task', 'aria-label': 'Task', maxlength: 120, required: true }),
      draftInput('new-time', { type: 'time', 'aria-label': 'Time (optional)' }),
      h('button', { class: 'primary' }, 'Add task')),
    h('section', {},
      tasks.length > 0 && h('p', { class: 'progress-text' }, `${done} of ${tasks.length} done`),
      tasks.map((i) => itemRow(i, { kind: false })),
      tasks.length === 0 && empty('No tasks for this day. Type one above and press "Add task".')),
    overdue.length > 0 && h('section', {}, h('h2', {}, 'Not finished from earlier days'),
      overdue.map((i) => itemRow(i, {
        kind: false, date: true,
        extra: button('Move to today', () => change(i, { date: todayKey() }), { class: 'small' }),
      }))),
  ];
}

/* ---------- Exam plan ---------- */
function examBlock(exam) {
  const studied = exam.topics.filter((t) => t.done).length;
  const draftKey = `topic-${exam.id}`;
  const setTopics = (topics) => change(exam, { topics });

  function addTopic(event) {
    event.preventDefault();
    const text = (drafts[draftKey] || '').trim();
    if (!text) return;
    if (exam.topics.length >= 100) { toast('An exam can have up to 100 topics.'); return; }
    delete drafts[draftKey];
    setTopics([...exam.topics, { text, done: false }]);
  }

  return h('article', { class: 'exam-block' },
    h('div', { class: 'exam-head' },
      h('div', {},
        h('h2', {}, exam.title),
        h('p', { class: 'meta' }, [shortDate(exam.date), timeRange(exam), exam.notes].filter(Boolean).map((t) => h('span', {}, t)))),
      h('p', { class: 'countdown' }, countdown(exam.date)),
      button('Edit exam', () => openEditor(exam), { class: 'small', 'data-key': `open-${exam.id}` })),
    exam.topics.length > 0
      ? [h('progress', { max: exam.topics.length, value: studied, 'aria-label': 'Topics studied' }),
        h('p', { class: 'progress-text' }, `${studied} of ${exam.topics.length} topics studied`)]
      : empty('Add the topics you need to study.'),
    h('ul', { class: 'topics' }, exam.topics.map((topic, index) => h('li', {},
      h('label', {},
        h('input', {
          type: 'checkbox', checked: topic.done, 'data-key': `${draftKey}-${index}`,
          onchange: (e) => setTopics(exam.topics.map((t, i) => (i === index ? { ...t, done: e.target.checked } : t))),
        }),
        h('span', {}, topic.text)),
      button('Remove', () => setTopics(exam.topics.filter((_, i) => i !== index)),
        { class: 'small', 'aria-label': `Remove topic ${topic.text}` })))),
    h('form', { class: 'quick-add', onsubmit: addTopic },
      h('input', {
        placeholder: 'Add a topic', 'aria-label': `Topic for ${exam.title}`, maxlength: 200, required: true,
        value: drafts[draftKey] || '', 'data-key': draftKey, oninput: (e) => { drafts[draftKey] = e.target.value; },
      }),
      h('button', {}, 'Add topic')));
}

function examsView() {
  const exams = items.filter((i) => i.kind === 'exam').sort(byDate);
  const upcoming = exams.filter((e) => e.date >= todayKey());
  const past = exams.filter((e) => e.date < todayKey()).reverse();
  return [
    pageHead('Exams', 'Count the days and tick off topics as you study.',
      button('Add exam', () => openEditor(null, { kind: 'exam' }), { class: 'primary' })),
    upcoming.length === 0 && empty('No upcoming exams. Press "Add exam" to start a study plan.'),
    h('div', { class: 'exam-list' }, upcoming.map(examBlock)),
    past.length > 0 && h('section', {}, h('h2', {}, 'Past exams'), past.map((i) => itemRow(i, { kind: false, date: true }))),
  ];
}

/* ---------- Calendar ---------- */
function calendarView() {
  const shown = fromKey(calendarDay);
  const year = shown.getFullYear();
  const month = shown.getMonth();
  const blanks = (new Date(year, month, 1).getDay() + 6) % 7;
  const length = new Date(year, month + 1, 0).getDate();
  const kinds = ['event', 'exam', 'task'];
  const select = (key) => { calendarDay = key; render(); };
  const moveMonth = (step) => select(toKey(new Date(year, month + step, 1, 12)));

  const cells = Array.from({ length: blanks }, () => h('span', { class: 'blank' }));
  for (let day = 1; day <= length; day++) {
    const key = toKey(new Date(year, month, day, 12));
    const found = itemsOn(key, kinds);
    const classes = ['cell', key === todayKey() && 'is-today', key === calendarDay && 'is-selected'].filter(Boolean).join(' ');
    cells.push(h('button', {
      type: 'button', class: classes, 'data-key': `cell-${key}`, 'aria-pressed': String(key === calendarDay),
      'aria-label': `${formatDate(key)}, ${found.length} ${found.length === 1 ? 'item' : 'items'}`,
      onclick: () => select(key),
    },
    h('span', { class: 'number' }, String(day)),
    h('span', { class: 'chips' },
      found.slice(0, 3).map((i) => h('span', { class: `chip ${i.kind}` }, i.title)),
      found.length > 3 && h('span', { class: 'more' }, `${found.length - 3} more`))));
  }

  const selected = itemsOn(calendarDay, kinds);
  return [
    pageHead(formatDate(calendarDay, { month: 'long', year: 'numeric' }), 'Events, exams and tasks. Weekly classes are in Timetable.'),
    h('div', { class: 'toolbar' },
      button('Previous month', () => moveMonth(-1), { 'data-key': 'prev-month' }),
      button('Next month', () => moveMonth(1), { 'data-key': 'next-month' }),
      button('Go to today', () => select(todayKey()), { 'data-key': 'this-month' })),
    h('div', { class: 'columns' },
      h('div', { class: 'month' },
        WEEK.map((day) => h('span', { class: 'weekday' }, DAY_NAMES[day].slice(0, 3))), cells),
      h('aside', {},
        h('h2', {}, formatDate(calendarDay)),
        selected.map((i) => itemRow(i)),
        selected.length === 0 && empty('Nothing on this day.'),
        h('div', { class: 'actions' },
          button('Add event', () => openEditor(null, { kind: 'event', date: calendarDay }), { class: 'primary' }),
          button('Add task', () => openEditor(null, { kind: 'task', date: calendarDay }))))),
  ];
}

/* ---------- Add and edit window ---------- */
function openEditor(item, defaults = {}) {
  const editing = Boolean(item);
  const draft = editing ? item : {
    kind: 'task', title: '', date: todayKey(), weekday: 1, start: '', end: '', notes: '',
    done: false, yearly: false, topics: [], ...defaults,
  };
  const dialog = $('#editor');
  let kind = draft.kind;

  const title = h('input', { name: 'title', value: draft.title, maxlength: 120, required: true, autofocus: true });
  const date = h('input', { type: 'date', name: 'date', value: draft.date || todayKey() });
  const weekday = h('select', { name: 'weekday' }, WEEK.map((d) => h('option', { value: String(d) }, DAY_NAMES[d])));
  weekday.value = String(draft.weekday ?? 1);
  const start = h('input', { type: 'time', name: 'start', value: draft.start });
  const end = h('input', { type: 'time', name: 'end', value: draft.end });
  const notes = h('textarea', { name: 'notes', rows: 3, maxlength: 1000 });
  notes.value = draft.notes;
  const yearly = h('input', { type: 'checkbox', checked: draft.yearly });

  const field = (label, control) => h('label', {}, h('span', {}, label), control);
  const titleField = field('', title);
  const dateField = field('Date', date);
  const weekdayField = field('Day', weekday);
  const notesField = field('', notes);
  const startField = field('', start);
  const yearlyField = h('label', { class: 'check' }, yearly, h('span', {}, 'Repeat every year (for birthdays)'));
  const heading = h('h2', { id: 'editorTitle' });
  const error = h('p', { class: 'error', role: 'alert' });

  function showFields() {
    heading.textContent = `${editing ? 'Edit' : 'Add'} ${KINDS[kind].name.toLowerCase()}`;
    titleField.firstChild.textContent = KINDS[kind].title;
    notesField.firstChild.textContent = `${KINDS[kind].notes} (optional)`;
    startField.firstChild.textContent = kind === 'class' ? 'Starts' : 'Starts (optional)';
    start.required = kind === 'class';
    dateField.hidden = kind === 'class';
    weekdayField.hidden = kind !== 'class';
    yearlyField.hidden = kind !== 'event';
  }

  const chooser = !editing && h('fieldset', { class: 'switch' }, h('legend', {}, 'Type'),
    Object.entries(KINDS).map(([value, info]) => h('label', { class: value },
      h('input', { type: 'radio', name: 'kind', value, checked: value === kind, onchange: () => { kind = value; showFields(); } }),
      h('span', {}, info.name))));

  const save = h('button', { class: 'primary' }, 'Save');
  const remove = editing && button('Delete', async () => {
    const warning = item.kind === 'class' || item.yearly ? ' It repeats, so every repeat is removed.' : '';
    if (!confirm(`Delete "${item.title}"?${warning}`)) return;
    await submit(async () => {
      await inOrder(() => api(`/api/items?id=${encodeURIComponent(item.id)}`, 'DELETE'));
      items = items.filter((i) => i.id !== item.id);
    }, 'Deleted');
  }, { class: 'danger' });

  async function submit(job, message) {
    error.textContent = '';
    save.disabled = true;
    if (remove) remove.disabled = true;
    try {
      await job();
      dialog.close();
      render();
      toast(message);
    } catch (problem) {
      error.textContent = problem.message;
    } finally {
      save.disabled = false;
      if (remove) remove.disabled = false;
    }
  }

  const form = h('form', {
    onsubmit: (event) => {
      event.preventDefault();
      const values = {
        ...draft, kind, title: title.value.trim(), date: date.value, weekday: Number(weekday.value),
        start: start.value, end: end.value, notes: notes.value.trim(), yearly: yearly.checked,
      };
      if (!values.title) { error.textContent = 'Type a name first.'; return; }
      submit(async () => {
        if (!editing) return createItem(values);
        const data = await inOrder(() => api('/api/items', 'PUT', { item: values }));
        items = items.map((i) => (i.id === data.item.id ? data.item : i));
      }, 'Saved');
    },
  },
  heading, chooser, titleField, dateField, weekdayField,
  h('div', { class: 'pair' }, startField, field('Ends (optional)', end)),
  notesField, yearlyField, error,
  h('div', { class: 'dialog-actions' }, remove, h('span', {}), button('Cancel', () => dialog.close()), save));

  showFields();
  dialog.replaceChildren(form);
  dialog.showModal();
}

/* ---------- Pages ---------- */
const VIEWS = { today: todayView, timetable: timetableView, planner: plannerView, exams: examsView, calendar: calendarView };
const currentView = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function render() {
  if (!user) return;
  const view = currentView();
  const focused = document.activeElement && document.activeElement.dataset.key;
  $('#view').replaceChildren(...VIEWS[view]().filter(Boolean));
  for (const link of document.querySelectorAll('.side nav a')) {
    if (link.hash === `#${view}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (focused) {
    const again = document.querySelector(`[data-key="${CSS.escape(focused)}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

function showApp(account) {
  user = account;
  planDate = todayKey();
  calendarDay = todayKey();
  $('#who').textContent = user.username;
  $('#boot').hidden = true;
  $('#auth').hidden = true;
  $('#app').hidden = false;
}

function showAuth(message = '') {
  user = null;
  items = [];
  drafts = {};
  if ($('#editor').open) $('#editor').close();
  $('#editor').replaceChildren();
  $('#view').replaceChildren();
  $('#boot').hidden = true;
  $('#app').hidden = true;
  $('#auth').hidden = false;
  $('#authForm').elements.password.value = '';
  $('#authError').textContent = message;
}

async function enter(account) {
  showApp(account);
  $('#view').replaceChildren(empty('Loading your schedule…'));
  try {
    await loadItems();
    render();
  } catch (error) {
    if (user) $('#view').replaceChildren(empty(error.message), button('Try again', () => enter(account)));
  }
}

let mode = 'login';
for (const tab of document.querySelectorAll('[data-mode]')) {
  tab.addEventListener('click', () => {
    mode = tab.dataset.mode;
    for (const other of document.querySelectorAll('[data-mode]')) other.setAttribute('aria-pressed', String(other === tab));
    $('#authSubmit').textContent = tab.textContent;
    $('#authHint').hidden = mode !== 'signup';
    $('#authForm').elements.password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    $('#authError').textContent = '';
  });
}

$('#authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const { username, password } = event.target.elements;
  $('#authSubmit').disabled = true;
  $('#authError').textContent = '';
  try {
    const data = await api('/api/auth', 'POST', { action: mode, username: username.value, password: password.value });
    password.value = '';
    location.hash = 'today';
    await enter(data.user);
  } catch (error) {
    $('#authError').textContent = error.message;
  } finally {
    $('#authSubmit').disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  try {
    await inOrder(() => api('/api/auth', 'POST', { action: 'logout' }));
    showAuth();
  } catch (error) {
    toast(`Could not log out. ${error.message}`);
  }
});

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

// Keep the "Now" line current, and pick up changes made on another device.
const busyTyping = () => $('#editor').open || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
setInterval(() => { if (user && currentView() === 'today' && !busyTyping()) render(); }, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !user || busyTyping()) return;
  inOrder(loadItems).then(() => { if (!busyTyping()) render(); }).catch(() => {});
});

api('/api/auth')
  .then((data) => enter(data.user))
  .catch((error) => showAuth(error.status === 401 ? '' : error.message));
