// The habit tracker's notes, as DATA.md lays them out: reading them leniently and changing only the tracker's own
// parts. No host protocol and no screen here, so Node can test it (test/habits.test.js). A classic script, not a
// module: the app's frame has an origin of its own, and module scripts would need CORS from the host.

(function (root) {
  const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const DAY_LINE = /^\s*[-*]\s+(\d{4}-\d{2}-\d{2})(?=\s|$)/;
  const DONE_HEADING = /^##\s+done\s*#*\s*$/i;
  const SECTION_END = /^#{1,2}\s/;
  const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

  /** Whether `text` is a real calendar date written `YYYY-MM-DD`. */
  function isDate(text) {
    const match = DATE.exec(text);
    if (!match) return false;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.toISOString().slice(0, 10) === text;
  }

  /** A front-matter value with its quotes taken off: JSON-style for double quotes, as the tracker writes them. */
  function unquote(value) {
    if (/^".*"$/.test(value)) {
      try {
        return JSON.parse(value);
      } catch {
        return value.slice(1, -1);
      }
    }
    return value.replace(/^'(.*)'$/, "$1");
  }

  /** A note's front matter as `key: value` lines (in order, raw lines kept) and its body. */
  function parseNote(content) {
    const match = FRONT.exec(content);
    if (!match) return { lines: [], fields: {}, body: content, hasFront: false };
    const lines = match[1].split(/\r?\n/);
    const fields = {};
    for (const line of lines) {
      const pair = /^([\w-]+):\s*(.*)$/.exec(line);
      if (pair) fields[pair[1]] = unquote(pair[2].trim());
    }
    return { lines, fields, body: content.slice(match[0].length), hasFront: true };
  }

  /** The note with `changes` set in its front matter, every other line and the body as they were. */
  function withFields(content, changes) {
    const note = parseNote(content);
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    const lines = [...note.lines];
    for (const [key, value] of Object.entries(changes)) {
      const at = lines.findIndex((line) => line.startsWith(`${key}:`));
      if (at >= 0) lines[at] = `${key}: ${value}`;
      else lines.push(`${key}: ${value}`);
    }
    return `---${eol}${lines.join(eol)}${eol}---${eol}${note.body}`;
  }

  /** The `## Done` section of a body's lines: the heading's index and the end (exclusive), or null. */
  function doneSection(lines) {
    const start = lines.findIndex((line) => DONE_HEADING.test(line));
    if (start < 0) return null;
    let end = start + 1;
    while (end < lines.length && !SECTION_END.test(lines[end])) end++;
    return { start, end };
  }

  /** The days a body lists as done: valid dates only. */
  function daysIn(body) {
    const lines = body.split("\n");
    const section = doneSection(lines);
    const days = new Set();
    if (!section) return days;
    for (let i = section.start + 1; i < section.end; i++) {
      const day = DAY_LINE.exec(lines[i])?.[1];
      if (day && isDate(day)) days.add(day);
    }
    return days;
  }

  /** A habit as the screen needs it, from a note. Never throws: what it can't read has a default. */
  function habitFrom(path, version, content) {
    const { fields, body } = parseNote(typeof content === "string" ? content : "");
    const heading = /^# (.+)$/m.exec(body)?.[1]?.trim();
    const title = (typeof fields.title === "string" && fields.title.trim()) || heading || path.split("/").at(-1);
    return { path, version, content, title, removed: /^true$/i.test(fields.removed ?? ""), days: daysIn(body) };
  }

  /** The note with `day` ticked (`done` true) or unticked, everything else as it was. */
  function withDay(content, day, done) {
    const note = parseNote(content);
    const eol = note.body.includes("\r\n") ? "\r\n" : "\n";
    const lines = note.body.split(/\r?\n/);
    const section = doneSection(lines);
    if (!section) {
      if (!done) return content;
      const body = note.body.replace(/\s*$/, "");
      const added = `${body}${body ? eol + eol : ""}## Done${eol}${eol}- ${day}${eol}`;
      return note.hasFront ? `${content.slice(0, content.length - note.body.length)}${added}` : added;
    }
    const dayAt = (i) => DAY_LINE.exec(lines[i])?.[1];
    if (done) {
      let insertAt = -1;
      for (let i = section.start + 1; i < section.end; i++) {
        const listed = dayAt(i);
        if (listed === day) return content;
        if (listed && listed < day) insertAt = i + 1;
        if (listed && listed > day && insertAt < 0) insertAt = i;
      }
      if (insertAt < 0) {
        // No days listed yet: after the heading and one blank line.
        insertAt = section.start + 1;
        if (lines[insertAt] === "") insertAt++;
        else lines.splice(insertAt++, 0, "");
      }
      lines.splice(insertAt, 0, `- ${day}`);
    } else {
      let removed = false;
      for (let i = section.end - 1; i > section.start; i--) {
        if (dayAt(i) === day) {
          lines.splice(i, 1);
          removed = true;
        }
      }
      if (!removed) return content;
    }
    let body = lines.join(eol);
    if (note.body.endsWith("\n") && !body.endsWith("\n")) body += eol;
    return note.hasFront ? `${content.slice(0, content.length - note.body.length)}${body}` : body;
  }

  /** The note renamed: `title` set, and the first `# ` heading too when it was the old name. */
  function withTitle(content, oldTitle, newTitle) {
    const renamed = withFields(content, { title: JSON.stringify(newTitle) });
    const note = parseNote(renamed);
    const heading = /^# (.+)$/m.exec(note.body);
    if (!heading || heading[1].trim() !== oldTitle) return renamed;
    const body = note.body.replace(heading[0], () => `# ${newTitle}`);
    return `${renamed.slice(0, renamed.length - note.body.length)}${body}`;
  }

  /** A new habit's note. */
  function newNote(title) {
    return `---\ntitle: ${JSON.stringify(title)}\n---\n# ${title}\n\n## Done\n`;
  }

  /** A name as a path segment: lowercase, every run of characters that are not letters or digits made one hyphen,
   * no hyphen at either end, and at most 60 characters. Empty when the name has no letter or digit. */
  function slug(name) {
    const dashed = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
    return Array.from(dashed).slice(0, 60).join("").replace(/-+$/, "");
  }

  /** Where a new habit called `name` goes: its slug, or the slug with `-2`, `-3`… when the path is taken. */
  function pathFor(branch, name, taken) {
    const base = `${branch}/${slug(name)}`;
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }

  /** Today's date, `YYYY-MM-DD`, in a time zone (the browser's own when it is missing or unknown). */
  function today(timeZone, now = new Date()) {
    const options = { year: "numeric", month: "2-digit", day: "2-digit" };
    let format;
    try {
      format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: timeZone || undefined });
    } catch {
      format = new Intl.DateTimeFormat("en-CA", options);
    }
    const parts = Object.fromEntries(format.formatToParts(now).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  /** The `count` days ending on `last`, oldest first. */
  function lastDays(last, count) {
    const [year, month, day] = last.split("-").map(Number);
    const days = [];
    for (let back = count - 1; back >= 0; back--) {
      days.push(new Date(Date.UTC(year, month - 1, day - back)).toISOString().slice(0, 10));
    }
    return days;
  }

  /** The day before `day`. */
  function dayBefore(day) {
    return lastDays(day, 2)[0];
  }

  /**
   * A habit's streaks from its done days: `current` is the run of consecutive days ending today, or ending yesterday
   * when today isn't ticked yet (the streak is still alive); `longest` is the longest run ever. Days after `today`
   * are ignored. Worked out each time, never stored.
   */
  function streaks(days, today) {
    const past = [...days].filter((day) => day <= today).sort();
    let longest = 0;
    let run = 0;
    let previous = null;
    for (const day of past) {
      run = previous !== null && dayBefore(day) === previous ? run + 1 : 1;
      longest = Math.max(longest, run);
      previous = day;
    }
    let current = 0;
    let day = days.has(today) ? today : dayBefore(today);
    while (days.has(day)) {
      current++;
      day = dayBefore(day);
    }
    return { current, longest };
  }

  /** A day as a column heading or in words: `{ short: "Mon 14", long: "Monday 14 December" }`. */
  function dayLabel(day, locale) {
    const date = new Date(`${day}T00:00:00Z`);
    const format = (options) => {
      try {
        return new Intl.DateTimeFormat(locale || undefined, { ...options, timeZone: "UTC" }).format(date);
      } catch {
        return new Intl.DateTimeFormat("en", { ...options, timeZone: "UTC" }).format(date);
      }
    };
    return { short: format({ weekday: "short", day: "numeric" }), long: format({ weekday: "long", day: "numeric", month: "long" }) };
  }

  const HabitNotes = { isDate, parseNote, withFields, habitFrom, withDay, withTitle, newNote, slug, pathFor, today, lastDays, streaks, dayLabel };
  if (typeof module === "object" && module.exports) module.exports = HabitNotes;
  else root.HabitNotes = HabitNotes;
})(typeof globalThis === "object" ? globalThis : this);
