// The habit tracker: habits down the side, the last 7 days across, each day done or not. One note per habit in the
// `habits` branch (see DATA.md); habits.js reads and changes the notes. It speaks the host protocol of the apps spec
// 0.1: ui/initialize first, ui/notifications/initialized once answered, then aioe/brain.list, read and write.

const BRANCH = "habits";
const DAYS_SHOWN = 7;
const { habitFrom, withDay, withFields, withTitle, newNote, slug, pathFor, today, lastDays, dayLabel } = HabitNotes;

// ---- The host protocol: JSON-RPC 2.0 over postMessage with the parent frame.

let nextId = 1;
const pending = new Map();

function request(method, params) {
  const id = nextId++;
  window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function notify(method, params) {
  window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
}

/** A failed call: its JSON-RPC error, with the brain's code from `data` when there is one. */
class CallError extends Error {
  constructor(error) {
    super(error?.message ?? "unknown error");
    this.code = error?.data?.code ?? String(error?.code ?? "error");
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  if (message.method === undefined && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new CallError(message.error));
    else resolve(message.result);
    return;
  }
  if ((message.method === "ui/resource-teardown" || message.method === "ping") && message.id !== undefined) {
    window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
    return;
  }
  if (message.method === "ui/notifications/host-context-changed") applyContext(message.params ?? {});
});

// ---- State.

const state = {
  habits: [],
  /** What happened to the last change of each habit, by path, shown under it. */
  messages: new Map(),
  /** Days clicked whose write hasn't been answered yet, by `path|day`, with what was asked: ticked or not. */
  clicked: new Map(),
  /** Habits the last load couldn't read, by path, with why: shown under them, gone once they read. */
  unreadable: new Map(),
  /** The day shown as today, so a day change redraws. */
  shownToday: null,
  /** The habit being renamed, or asked about removing: `{ path, mode: "rename" | "remove" }`. */
  editing: null,
  context: { timeZone: undefined, locale: undefined },
  loaded: false,
};
const $ = (id) => document.getElementById(id);

function applyContext(context) {
  if (typeof context.timeZone === "string") state.context.timeZone = context.timeZone;
  if (typeof context.locale === "string") state.context.locale = context.locale;
  const variables = context.styles?.variables;
  if (variables && typeof variables === "object") {
    for (const [name, value] of Object.entries(variables)) {
      if (name.startsWith("--") && typeof value === "string") document.documentElement.style.setProperty(name, value);
    }
  }
  if (context.theme === "dark" || context.theme === "light") document.documentElement.style.colorScheme = context.theme;
  if (state.loaded) render();
}

function setStatus(text) {
  $("status").textContent = text;
}

// ---- The screen.

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function button(text, onClick, properties = {}) {
  const node = element("button", { type: "button", textContent: text, ...properties });
  node.addEventListener("click", onClick);
  return node;
}

function render() {
  state.shownToday = today(state.context.timeZone);
  const days = lastDays(state.shownToday, DAYS_SHOWN);
  const labels = days.map((day) => dayLabel(day, state.context.locale));
  const shown = state.habits.filter((habit) => !habit.removed);

  const head = $("days");
  head.replaceChildren(
    element("th", { scope: "col", textContent: "Habit" }),
    ...labels.map((label, i) =>
      element("th", { scope: "col", textContent: i === days.length - 1 ? "Today" : label.short, title: label.long }),
    ),
    element("th", { scope: "col", className: "actions-head" }),
  );

  const body = $("habits");
  body.replaceChildren();
  for (const habit of shown) {
    const row = element("tr");
    row.dataset.path = habit.path;
    const editing = state.editing?.path === habit.path ? state.editing.mode : null;

    if (editing === "rename") {
      const input = element("input", { value: state.editing.draft ?? habit.title, autocomplete: "off", ariaLabel: `New name for ${habit.title}` });
      input.addEventListener("input", () => (state.editing.draft = input.value));
      const doRename = () => rename(habit.path, input.value.trim());
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") doRename();
        if (event.key === "Escape") stopEditing();
      });
      row.append(element("th", { scope: "row" }, input));
      queueMicrotask(() => input.focus());
    } else {
      row.append(element("th", { scope: "row", textContent: habit.title }));
    }

    days.forEach((day, i) => {
      const ticked = shownTicked(habit, day);
      const cell = button(ticked ? "✓" : "", () => toggle(habit.path, day), {
        className: ticked ? "day ticked" : "day",
        ariaLabel: `${habit.title}, ${labels[i].long}: ${ticked ? "ticked" : "not ticked"}`,
      });
      cell.setAttribute("aria-pressed", String(ticked));
      if (habit.content === undefined) cell.disabled = true;
      row.append(element("td", {}, cell));
    });

    const actions = element("td", { className: "actions" });
    if (editing === "rename") {
      actions.append(
        button("Rename", () => rename(habit.path, row.querySelector("input").value.trim())),
        button("Cancel", stopEditing),
      );
    } else if (editing === "remove") {
      actions.append(button("Yes, remove", () => remove(habit.path)), button("Keep", stopEditing));
    } else {
      const disabled = habit.content === undefined;
      actions.append(
        button("Rename", () => startEditing(habit.path, "rename"), { disabled }),
        button("Remove", () => startEditing(habit.path, "remove"), { disabled }),
      );
    }
    row.append(actions);
    body.append(row);

    const messages = [
      editing === "remove" && `Remove ${habit.title}? Its days stay in your brain, and adding a habit of the same name brings them back.`,
      state.unreadable.get(habit.path),
      state.messages.get(habit.path),
    ];
    for (const message of messages.filter(Boolean)) {
      body.append(
        element("tr", { className: "message-row" }, element("td", { colSpan: days.length + 2, className: "message", role: "status", textContent: message })),
      );
    }
  }
  $("empty").hidden = shown.length > 0 || !state.loaded;
  notify("ui/notifications/size-changed", {
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  });
}

function startEditing(path, mode) {
  state.editing = { path, mode };
  render();
}

function stopEditing() {
  state.editing = null;
  render();
}

// ---- Reading and writing notes.

/** What to tell the user about a write, or `null` when it was kept. Never says it was kept when it wasn't (A9). */
function describeOutcome(outcome, unchanged) {
  if (outcome.outcome === "created" || outcome.outcome === "updated") return null;
  const reason = outcome.reason ? `: ${outcome.reason}` : "";
  if (outcome.outcome === "staged") return `Your brain is holding this change for review${reason}. It isn't kept yet, so ${unchanged}.`;
  if (outcome.outcome === "declined") return `Your brain declined this change${reason}. Nothing changed, so ${unchanged}.`;
  return `Your brain answered "${outcome.outcome}", which the habit tracker doesn't know, so it can't say whether anything changed.`;
}

function describeError(error) {
  return `Couldn't reach your brain (${error.code}): ${error.message}. Nothing changed.`;
}

const byTitle = (a, b) => a.title.localeCompare(b.title, state.context.locale) || a.path.localeCompare(b.path);

/** Lists the branch and reads every habit in it, the reads all at once. */
async function load() {
  let habits = [];
  state.unreadable.clear();
  try {
    const { entries } = await request("aioe/brain.list", { path: BRANCH });
    const notes = entries.filter((entry) => entry.kind === "note");
    habits = await Promise.all(
      notes.map(async (entry) => {
        try {
          const { note } = await request("aioe/brain.read", { path: entry.path });
          return habitFrom(note.path, note.version, note.content);
        } catch (error) {
          state.unreadable.set(entry.path, `Couldn't read this habit (${error.code}), so its days aren't shown.`);
          return { path: entry.path, title: entry.title || entry.path.split("/").at(-1), removed: false, days: new Set() };
        }
      }),
    );
    setStatus("");
  } catch (error) {
    // No branch yet is no habits. Any other failure is said, and the habits last loaded stay on screen, with the
    // messages under them.
    if (error.code !== "not_found") {
      setStatus(`Couldn't load your habits again (${error.code}): ${error.message}. What you see may be out of date.`);
      state.loaded = true;
      render();
      return;
    }
    setStatus("");
  }
  habits.sort(byTitle);
  state.habits = habits;
  state.loaded = true;
  render();
}

/** Reads one habit again, after a write to it; if it can't be read, loads them all. */
async function refresh(path) {
  let note;
  try {
    ({ note } = await request("aioe/brain.read", { path }));
  } catch {
    return load();
  }
  const habit = habitFrom(note.path, note.version, note.content);
  state.habits = [...state.habits.filter((h) => h.path !== path), habit].sort(byTitle);
  state.unreadable.delete(path);
  render();
}

// Writes run one at a time, each from the notes as they are once the one before has been answered and read again,
// so two quick clicks on one habit don't write over each other.
let queue = Promise.resolve();
function enqueue(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

/**
 * Writes a note, reads it again, and gives what to tell the user, or `null` when it was kept. `unchanged` says what is still
 * so if it wasn't kept. The message is shown under the habit, unless `underHabit` is false (a new habit has no row).
 */
async function write(path, content, intent, { unchanged, underHabit = true }) {
  let message = null;
  try {
    const result = await request("aioe/brain.write", { path, content, intent });
    const outcomes = Array.isArray(result?.outcomes) ? result.outcomes : [];
    const outcome = outcomes.find((o) => o.path === path) ?? outcomes[0];
    message = outcome ? describeOutcome(outcome, unchanged) : "Your brain gave no outcome for this change, so it may not be kept.";
  } catch (error) {
    message = describeError(error);
  }
  if (underHabit && message) state.messages.set(path, message);
  else if (underHabit) state.messages.delete(path);
  await refresh(path);
  return message;
}

const habitAt = (path) => state.habits.find((habit) => habit.path === path);

/** Whether a day shows as ticked: as clicked while its write is waiting, else as the note says. */
function shownTicked(habit, day) {
  const key = `${habit.path}|${day}`;
  return state.clicked.has(key) ? state.clicked.get(key) : habit.days.has(day);
}

// A click shows straight away; the write follows in the queue. If it isn't kept, the note read after it shows the
// day as it really is, with the message saying why.
function toggle(path, day) {
  const shown = habitAt(path);
  if (!shown || shown.content === undefined) return;
  const key = `${path}|${day}`;
  const want = !shownTicked(shown, day);
  state.clicked.set(key, want);
  render();
  return enqueue(async () => {
    const habit = habitAt(path);
    try {
      if (!habit || habit.content === undefined) return;
      const when = dayLabel(day, state.context.locale).long;
      await write(path, withDay(habit.content, day, want), "replace", {
        unchanged: `${habit.title} on ${when} is still ${want ? "not ticked" : "ticked"}`,
      });
    } finally {
      // A later click on the same day has its own write coming: leave what it shows.
      if (state.clicked.get(key) === want) state.clicked.delete(key);
      render();
    }
  });
}

function rename(path, name) {
  return enqueue(async () => {
    const habit = habitAt(path);
    if (!habit || habit.content === undefined) return;
    const problem = nameProblem(name, path);
    if (problem) {
      state.messages.set(path, problem);
      render();
      return;
    }
    state.editing = null;
    if (name === habit.title) return render();
    await write(path, withTitle(habit.content, habit.title, name), "replace", { unchanged: `it is still called ${habit.title}` });
  });
}

function remove(path) {
  return enqueue(async () => {
    const habit = habitAt(path);
    state.editing = null;
    if (!habit || habit.content === undefined) return render();
    const message = await write(path, withFields(habit.content, { removed: "true" }), "replace", { unchanged: `${habit.title} is still here` });
    $("add-message").textContent = message ? "" : `Removed ${habit.title}. Its days are still in your brain.`;
  });
}

const sameName = (habit, name) => habit.title.toLowerCase() === name.toLowerCase();

/** Why `name` can't be a habit's name (the habit at `ownPath`'s, if given), or `null` when it can. */
function nameProblem(name, ownPath = null) {
  if (!slug(name)) return "Give the habit a name with a letter or digit in it.";
  const taken = state.habits.find((habit) => !habit.removed && habit.path !== ownPath && sameName(habit, name));
  return taken ? `You already track ${taken.title}.` : null;
}

function add(name) {
  return enqueue(async () => {
    const addMessage = $("add-message");
    const problem = nameProblem(name);
    if (problem) {
      addMessage.textContent = problem;
      return;
    }
    const before = state.habits.find((habit) => habit.removed && sameName(habit, name) && habit.content !== undefined);
    let message;
    if (before) {
      message = await write(before.path, withFields(before.content, { removed: "false" }), "replace", {
        unchanged: `${name} is not back yet`,
        underHabit: false,
      });
      addMessage.textContent = message ?? `Brought back ${name}, with its days.`;
    } else {
      const path = pathFor(BRANCH, name, new Set(state.habits.map((habit) => habit.path)));
      message = await write(path, newNote(name), "create", { unchanged: `there is no habit ${name} yet`, underHabit: false });
      addMessage.textContent = message ?? `Added ${name}.`;
    }
  });
}

function addFromInput() {
  const name = $("name").value.trim();
  $("name").value = "";
  add(name);
}
$("add").addEventListener("click", addFromInput);
$("name").addEventListener("keydown", (event) => {
  if (event.key === "Enter") addFromInput();
});

// Left open past midnight, the columns move on a day.
setInterval(() => {
  if (state.loaded && today(state.context.timeZone) !== state.shownToday) render();
}, 60_000);

// ---- Start: the handshake, then the habits.

async function start() {
  let result;
  try {
    result = await request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "habit-tracker", version: "0.1.0" },
      appCapabilities: {},
    });
  } catch (error) {
    setStatus(`The host did not start the habit tracker: ${error.message}.`);
    return;
  }
  notify("ui/notifications/initialized", {});
  applyContext(result?.hostContext ?? {});
  const scope = result?.hostCapabilities?.experimental?.["aioe/apps"]?.branches ?? [];
  if (!scope.includes(BRANCH)) {
    state.loaded = true;
    setStatus(`The habit tracker has no access to the ${BRANCH} branch, so it can't show or keep habits.`);
    render();
    return;
  }
  setStatus("Loading…");
  await load();
}

start();
