// The note logic in habits.js, as DATA.md describes it. Run with `npm test` (Node 22 or later, nothing to install).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const H = require("../habits.js");

const READ = `---
title: Read 20 pages
mood: calm
---
# Read 20 pages

## Done

- 2026-12-10
- 2026-12-13 a short one

## Why

Because.
`;

test("reads a habit: title, days and removed, leniently", () => {
  const habit = H.habitFrom("habits/read", "v1", READ);
  assert.equal(habit.title, "Read 20 pages");
  assert.equal(habit.removed, false);
  assert.deepEqual([...habit.days], ["2026-12-10", "2026-12-13"]);

  assert.equal(H.habitFrom("habits/walk", "v", "# Walk\n").title, "Walk");
  assert.equal(H.habitFrom("habits/walk", "v", "").title, "walk");
  assert.equal(H.habitFrom("habits/walk", "v", undefined).title, "walk");
  assert.equal(H.habitFrom("habits/x", "v", "---\nremoved: true\n---\n").removed, true);
  const odd = H.habitFrom("habits/x", "v", "## Done\n- 2026-02-30\n- yesterday\n* 2026-12-01\n- 2026-12-02x\n");
  assert.deepEqual([...odd.days], ["2026-12-01"]);
  // Dates under another heading are not days done.
  assert.deepEqual([...H.habitFrom("habits/x", "v", "## Done\n- 2026-12-01\n## Plans\n- 2026-12-20\n").days], ["2026-12-01"]);
});

test("ticking a day adds its line in date order, keeping everything else", () => {
  const ticked = H.withDay(READ, "2026-12-11", true);
  assert.equal(ticked, READ.replace("- 2026-12-10\n", "- 2026-12-10\n- 2026-12-11\n"));
  assert.equal(H.withDay(READ, "2026-12-01", true), READ.replace("- 2026-12-10\n", "- 2026-12-01\n- 2026-12-10\n"));
  assert.equal(H.withDay(READ, "2026-12-15", true), READ.replace("a short one\n", "a short one\n- 2026-12-15\n"));
  assert.equal(H.withDay(READ, "2026-12-10", true), READ, "already ticked");
});

test("unticking a day removes its line, and nothing else", () => {
  assert.equal(H.withDay(READ, "2026-12-13", false), READ.replace("- 2026-12-13 a short one\n", ""));
  assert.equal(H.withDay(READ, "2026-12-14", false), READ, "not ticked");
});

test("a note with no Done section gets one at the end when a day is ticked", () => {
  assert.equal(H.withDay("# Walk\n\nAny length.\n", "2026-12-15", true), "# Walk\n\nAny length.\n\n## Done\n\n- 2026-12-15\n");
  assert.equal(H.withDay("---\ntitle: Walk\n---\n", "2026-12-15", true), "---\ntitle: Walk\n---\n## Done\n\n- 2026-12-15\n");
  assert.equal(H.withDay("# Walk\n", "2026-12-15", false), "# Walk\n");
  assert.equal(H.withDay("# Walk\n## Done", "2026-12-15", true), "# Walk\n## Done\n\n- 2026-12-15");
  // An empty Done section, as a new note has.
  assert.equal(H.withDay(H.newNote("Walk"), "2026-12-15", true), '---\ntitle: "Walk"\n---\n# Walk\n\n## Done\n\n- 2026-12-15\n');
  const days = H.habitFrom("habits/walk", "v", H.withDay(H.newNote("Walk"), "2026-12-15", true)).days;
  assert.deepEqual([...days], ["2026-12-15"]);
});

test("renaming sets the title, and the heading when it was the old name", () => {
  const renamed = H.withTitle(READ, "Read 20 pages", 'Read "30" pages');
  assert.equal(H.habitFrom("habits/read", "v", renamed).title, 'Read "30" pages');
  assert.match(renamed, /^# Read "30" pages$/m);
  assert.match(renamed, /^mood: calm$/m);
  assert.match(H.withTitle(READ, "Read 20 pages", "Pay $& back"), /^# Pay \$& back$/m);
  const ownHeading = H.withTitle("---\ntitle: Walk\n---\n# My walks\n", "Walk", "Stroll");
  assert.equal(ownHeading, '---\ntitle: "Stroll"\n---\n# My walks\n');
});

test("a CRLF note keeps CRLF line endings when changed", () => {
  const crlf = READ.replaceAll("\n", "\r\n");
  for (const changed of [H.withFields(crlf, { removed: "true" }), H.withDay(crlf, "2026-12-11", true), H.withTitle(crlf, "Read 20 pages", "Read")]) {
    assert.doesNotMatch(changed, /[^\r]\n/);
  }
  assert.deepEqual([...H.habitFrom("habits/read", "v", H.withDay(crlf, "2026-12-11", true)).days], ["2026-12-10", "2026-12-11", "2026-12-13"]);
  assert.equal(H.habitFrom("habits/read", "v", H.withFields(crlf, { removed: "True" })).removed, true);
});

test("a new habit's path is its slug, numbered when taken", () => {
  assert.equal(H.slug("  No phone after 10pm! "), "no-phone-after-10pm");
  assert.equal(H.slug("!!!"), "");
  assert.equal(H.slug("Läsa böcker"), "läsa-böcker");
  assert.equal(H.slug("読書"), "読書");
  assert.equal(H.slug("a".repeat(59) + " b"), "a".repeat(59));
  assert.equal(H.pathFor("habits", "Read", new Set()), "habits/read");
  assert.equal(H.pathFor("habits", "Read", new Set(["habits/read", "habits/read-2"])), "habits/read-3");
});

test("streaks: current ends today or yesterday, longest is the best run, the future is ignored", () => {
  const s = (days, today = "2026-12-16") => H.streaks(new Set(days), today);
  assert.deepEqual(s([]), { current: 0, longest: 0 });
  assert.deepEqual(s(["2026-12-14", "2026-12-15", "2026-12-16"]), { current: 3, longest: 3 });
  assert.deepEqual(s(["2026-12-14", "2026-12-15"]), { current: 2, longest: 2 });
  assert.deepEqual(s(["2026-12-13", "2026-12-15"]), { current: 1, longest: 1 });
  assert.deepEqual(s(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-16"]), { current: 1, longest: 4 });
  assert.deepEqual(s(["2026-12-16", "2026-12-17", "2026-12-18"]), { current: 1, longest: 1 });
});

test("the last 7 days end today in the user's time zone", () => {
  const now = new Date("2026-12-15T23:30:00Z");
  assert.equal(H.today("UTC", now), "2026-12-15");
  assert.equal(H.today("Pacific/Auckland", now), "2026-12-16");
  assert.equal(H.today("Not/A_Zone", now).length, 10);
  assert.deepEqual(H.lastDays("2026-03-02", 3), ["2026-02-28", "2026-03-01", "2026-03-02"]);
  assert.equal(H.lastDays("2026-12-15", 7).length, 7);
  assert.deepEqual(H.dayLabel("2026-12-14", "en-GB"), { short: "Mon 14", long: "Monday 14 December" });
});

test("every example note reads", () => {
  const folder = join(__dirname, "..", "examples", "habits");
  for (const file of readdirSync(folder)) {
    const habit = H.habitFrom(`habits/${file.replace(/\.md$/, "")}`, "v", readFileSync(join(folder, file), "utf8"));
    assert.ok(habit.title, file);
  }
});
