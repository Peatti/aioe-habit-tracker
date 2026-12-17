// The habit tracker: habits down the side, the last 7 days across, each day done or not. One note per habit in the
// `habits` branch (see DATA.md); habits.js reads and changes the notes. It speaks the host protocol of the apps spec
// 0.1: ui/initialize first, ui/notifications/initialized once answered, then aioe/brain.list, read and write.

const BRANCH = "habits";
const DAYS_SHOWN = 7;
const { habitFrom, withDay, withFields, withTitle, newNote, slug, pathFor, today, lastDays, streaks, dayLabel } = HabitNotes;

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
  /** Habits already shown, so only a new card rises in. */
  seen: new Set(),
  /** The day just clicked, `path|day`, so its dot pops once. */
  flash: null,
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

// ---- The screen: a ring for today up top, then a card per habit with the week as dots.

const SVG = "http://www.w3.org/2000/svg";
const ICONS = {
  tick: "M5 12.5l4.5 4.5L19 7.5",
  rename: "M4 20h4L19 9l-4-4L4 16z",
  remove: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
};
/** The hues a habit's colour is picked from, by its path, so a habit keeps its colour. */
const HUES = [268, 190, 330, 150, 40, 300, 220, 10];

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

function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function iconButton(name, label, onClick, disabled) {
  const node = button("", onClick, { className: "icon-btn", ariaLabel: label, title: label, disabled });
  node.append(icon(name));
  return node;
}

function hueOf(path) {
  let hash = 0;
  for (const char of path) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return HUES[hash % HUES.length];
}

/** A day's one-letter name, as a column heading over the dots. */
function narrowDay(day) {
  const date = new Date(`${day}T00:00:00Z`);
  try {
    return new Intl.DateTimeFormat(state.context.locale || undefined, { weekday: "narrow", timeZone: "UTC" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en", { weekday: "narrow", timeZone: "UTC" }).format(date);
  }
}

function greeting() {
  let hour;
  try {
    hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: state.context.timeZone || undefined }).format(new Date()));
  } catch {
    hour = new Date().getHours();
  }
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** The headline: how today is going, in a few words. Never says a change was kept: the ring shows what's ticked. */
function headline(count, ticked) {
  const words = (plain, bright) => [plain, ...(bright ? [" ", element("em", { textContent: bright })] : [])];
  if (!state.loaded) return words("Habits");
  if (count === 0) return words("Let's", "begin.");
  if (ticked === count) return words("Every habit, today.", "Beautiful.");
  if (ticked === 0) return words(`${greeting()}.`);
  return words(`${count - ticked} to go.`, "Keep going.");
}

function render() {
  state.shownToday = today(state.context.timeZone);
  const days = lastDays(state.shownToday, DAYS_SHOWN);
  const labels = days.map((day) => dayLabel(day, state.context.locale));
  const shown = state.habits.filter((habit) => !habit.removed);
  const todayTicked = shown.filter((habit) => shownTicked(habit, state.shownToday)).length;
  const weekTicks = shown.reduce((sum, habit) => sum + days.filter((day) => shownTicked(habit, day)).length, 0);

  // The hero.
  const share = shown.length ? (todayTicked / shown.length) * 100 : 0;
  $("ring").style.setProperty("--p", String(share));
  $("ring").classList.toggle("full", shown.length > 0 && todayTicked === shown.length);
  $("ring-count").textContent = shown.length ? `${todayTicked}/${shown.length}` : "–";
  $("headline").replaceChildren(...headline(shown.length, todayTicked));
  $("date").textContent = labels.at(-1).long;
  $("stats").replaceChildren(
    ...(shown.length
      ? [
          element("span", { className: "chip" }, element("b", { textContent: `${Math.round((weekTicks / (shown.length * DAYS_SHOWN)) * 100)}%` }), " of the last 7 days"),
          element("span", { className: "chip" }, element("b", { textContent: String(weekTicks) }), weekTicks === 1 ? " tick in 7 days" : " ticks in 7 days"),
        ]
      : []),
  );

  // A card per habit.
  const cards = $("habits");
  cards.replaceChildren();
  const firstShow = state.seen.size === 0;
  for (const [index, habit] of shown.entries()) {
    const editing = state.editing?.path === habit.path ? state.editing.mode : null;
    const disabled = habit.content === undefined;
    const card = element("article", { className: "card habit" });
    card.dataset.path = habit.path;
    card.style.setProperty("--h", String(hueOf(habit.path)));
    if (!state.seen.has(habit.path)) {
      card.classList.add("enter");
      if (firstShow) card.style.animationDelay = `${index * 40}ms`;
    }
    if (shownTicked(habit, state.shownToday)) card.classList.add("today-ticked");

    const grow = element("div", { className: "grow" });
    if (editing === "rename") {
      const input = element("input", { className: "field", value: state.editing.draft ?? habit.title, autocomplete: "off", ariaLabel: `New name for ${habit.title}` });
      input.addEventListener("input", () => (state.editing.draft = input.value));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") rename(habit.path, input.value.trim());
        if (event.key === "Escape") stopEditing();
      });
      grow.append(input);
      queueMicrotask(() => input.focus());
    } else {
      const count = days.filter((day) => shownTicked(habit, day)).length;
      grow.append(element("h2", { textContent: habit.title }), element("small", { textContent: `${count} of the last 7 days` }));
    }
    const initial = [...habit.title.trim()][0]?.toLocaleUpperCase(state.context.locale) ?? "·";
    card.append(element("div", { className: "card-head" }, element("div", { className: "orb", textContent: initial, ariaHidden: "true" }), grow));
    card.append(
      element(
        "div",
        { className: "menu" },
        iconButton("rename", `Rename ${habit.title}`, () => startEditing(habit.path, "rename"), disabled),
        iconButton("remove", `Remove ${habit.title}`, () => startEditing(habit.path, "remove"), disabled),
      ),
    );

    const week = element("div", { className: "week" });
    days.forEach((day, i) => {
      const isToday = i === days.length - 1;
      const ticked = shownTicked(habit, day);
      const key = `${habit.path}|${day}`;
      const dot = button("", () => toggle(habit.path, day), {
        className: ["dot", ticked && "ticked", state.clicked.has(key) && "waiting", state.flash === key && "pop"].filter(Boolean).join(" "),
        ariaLabel: `${habit.title}, ${labels[i].long}: ${ticked ? "ticked" : "not ticked"}`,
        title: labels[i].long,
        disabled,
      });
      dot.dataset.key = key;
      dot.setAttribute("aria-pressed", String(ticked));
      dot.append(icon("tick"));
      week.append(
        element("div", { className: isToday ? "day today" : "day" }, element("span", { className: "day-name", ariaHidden: "true", textContent: isToday ? "Today" : narrowDay(day) }), dot),
      );
    });
    card.append(week);

    // Streaks count the days as shown, so a click is in them before its write is answered.
    const shownDays = new Set(habit.days);
    for (const day of days) if (shownTicked(habit, day)) shownDays.add(day);
    else shownDays.delete(day);
    const { current, longest } = streaks(shownDays, state.shownToday);
    const plural = (n) => `${n} ${n === 1 ? "day" : "days"}`;
    card.append(
      element(
        "div",
        { className: "streaks" },
        element("span", { className: current >= 2 ? "streak hot" : "streak", title: `${plural(current)} in a row, up to today` }, element("b", { textContent: String(current) }), current === 1 ? " day in a row" : " days in a row"),
        element("span", { className: "streak best", title: `Longest: ${plural(longest)}` }, "Best ", element("b", { textContent: String(longest) })),
      ),
    );

    if (editing === "rename") {
      card.append(
        element(
          "div",
          { className: "ask" },
          element(
            "div",
            { className: "buttons" },
            button("Rename", () => rename(habit.path, card.querySelector("input").value.trim()), { className: "btn" }),
            button("Cancel", stopEditing, { className: "btn quiet" }),
          ),
        ),
      );
    } else if (editing === "remove") {
      card.append(
        element(
          "div",
          { className: "ask danger" },
          element("p", { role: "status", textContent: `Remove ${habit.title}? Its days stay in your brain, and adding a habit of the same name brings them back.` }),
          element(
            "div",
            { className: "buttons" },
            button("Yes, remove", () => remove(habit.path), { className: "btn danger" }),
            button("Keep", stopEditing, { className: "btn quiet" }),
          ),
        ),
      );
    }
    for (const message of [state.unreadable.get(habit.path), state.messages.get(habit.path)].filter(Boolean)) {
      card.append(element("p", { className: "note", role: "status", textContent: message }));
    }
    cards.append(card);
  }
  for (const habit of shown) state.seen.add(habit.path);
  state.flash = null;

  $("empty").hidden = shown.length > 0 || !state.loaded;
}

// ---- The frame's size: the host sizes the frame to the page, so the page itself never scrolls. A page taller than its
// frame, even by a fraction of a pixel, scrolls inside it, and on a phone the first swipe then goes to that sliver
// instead of the host. So the height is rounded up, and sent again whenever the page changes size (a redraw, the
// font arriving, the phone turning), not only after a redraw.

let sentSize = "";
function sendSize() {
  const box = document.body.getBoundingClientRect();
  const size = { width: Math.ceil(box.width), height: Math.ceil(box.height) };
  if (`${size.width}x${size.height}` === sentSize) return;
  sentSize = `${size.width}x${size.height}`;
  notify("ui/notifications/size-changed", size);
}
new ResizeObserver(sendSize).observe(document.body);

// ---- Confetti, for a tick the brain kept, and more for the last habit of the day.

const fx = $("fx");
const pen = fx.getContext("2d");
let pieces = [];
const quiet = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function burst(key, big) {
  if (quiet()) return;
  const dot = key && document.querySelector(`.dot[data-key="${CSS.escape(key)}"]`);
  const box = dot?.getBoundingClientRect();
  const x = box && !big ? box.left + box.width / 2 : innerWidth / 2;
  const y = box && !big ? box.top + box.height / 2 : Math.min(innerHeight * 0.3, 220);
  const hue = dot ? Number(dot.closest(".habit")?.style.getPropertyValue("--h")) : undefined;
  const count = big ? 160 : 14;
  const wasIdle = pieces.length === 0;
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = big ? 4 + Math.random() * 9 : 2 + Math.random() * 3;
    pieces.push({
      x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - (big ? 5 : 1.5), life: 1,
      size: big ? 5 + Math.random() * 6 : 3 + Math.random() * 3, spin: (Math.random() - 0.5) * 0.4, turn: Math.random() * 6,
      hue: big || !hue ? HUES[i % HUES.length] : hue, strip: Math.random() > 0.5,
    });
  }
  if (wasIdle) requestAnimationFrame(frame);
}

function frame() {
  const ratio = devicePixelRatio || 1;
  fx.width = innerWidth * ratio;
  fx.height = innerHeight * ratio;
  pen.scale(ratio, ratio);
  pieces = pieces.filter((piece) => piece.life > 0);
  for (const piece of pieces) {
    piece.x += piece.vx;
    piece.y += piece.vy;
    piece.vy += 0.22;
    piece.vx *= 0.98;
    piece.turn += piece.spin;
    piece.life -= 0.014;
    pen.save();
    pen.globalAlpha = Math.max(piece.life, 0);
    pen.translate(piece.x, piece.y);
    pen.rotate(piece.turn);
    pen.fillStyle = `oklch(0.72 0.17 ${piece.hue})`;
    if (piece.strip) pen.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
    else {
      pen.beginPath();
      pen.arc(0, 0, piece.size / 2.4, 0, Math.PI * 2);
      pen.fill();
    }
    pen.restore();
  }
  if (pieces.length) requestAnimationFrame(frame);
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
  state.flash = key;
  navigator.vibrate?.(8);
  render();
  return enqueue(async () => {
    const habit = habitAt(path);
    let kept = false;
    try {
      if (!habit || habit.content === undefined) return;
      const when = dayLabel(day, state.context.locale).long;
      const message = await write(path, withDay(habit.content, day, want), "replace", {
        unchanged: `${habit.title} on ${when} is still ${want ? "not ticked" : "ticked"}`,
      });
      kept = message === null && want && habitAt(path)?.days.has(day);
    } finally {
      // A later click on the same day has its own write coming: leave what it shows.
      if (state.clicked.get(key) === want) state.clicked.delete(key);
      render();
    }
    // Confetti only once the brain has kept the tick; a burst for the whole screen when it was today's last habit.
    if (kept) {
      const shownNow = state.habits.filter((h) => !h.removed);
      const all = day === state.shownToday && shownNow.every((h) => h.days.has(day));
      burst(key, false);
      if (all) burst(null, true);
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
      appInfo: { name: "habit-tracker", version: "0.3.1" },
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
