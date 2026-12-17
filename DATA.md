# The habit tracker's data

The habit tracker keeps its habits in one brain branch, `habits`.

## `habits`

One note per habit, at `habits/<habit>`, where `<habit>` is the habit's name in lowercase, every run of characters that are not letters or digits (in any script) made one hyphen, with no hyphen at either end, and cut to 60 characters (`Read 20 pages!` is `habits/read-20-pages`). If that path is taken by another habit, the tracker adds `-2`, `-3` and so on. The path never changes once the note is made, not even when the habit is renamed. A note looks like this:

```markdown
---
title: "Read 20 pages"
---
# Read 20 pages

## Done

- 2026-12-13
- 2026-12-15
```

| Part | Meaning | The tracker writes it |
|------|---------|-----------------------|
| `title` in the front matter | The habit's name as shown, as a JSON-style double-quoted string when the tracker writes it (plain or single-quoted values read too). When missing, the first `# ` heading, else the last part of the path. | Yes, when it makes the note and on rename. |
| The first `# ` heading | The habit's name, for a person reading the note. | Yes, when it makes the note, and on rename when it matched the old name. |
| The `## Done` section | The days the habit was done: one list item per day, `- YYYY-MM-DD`, each the date in the user's own time zone. A day not listed was not done. The section runs to the next `# ` or `## ` heading, or the end of the note. The list is kept in date order. | Yes: ticking a day adds its line in date order, unticking removes the line, with anything after the date on it. When the note has no `## Done` section, ticking adds one at the end. |
| `removed` in the front matter | `true` (in any case) when the habit was removed: the tracker no longer shows it. The note stays, so its days are not lost; adding a habit of the same name again brings it back with them. | Yes, on remove (`true`) and on adding it again (`false`). |
| Anything else | Not the tracker's: other front-matter fields, other sections, other text in the `## Done` section, and anything after a date on its line (`- 2026-12-13 ran instead`) while the day stays ticked. | Never changed: the tracker keeps them as they are when it rewrites a note. |

Only yes or no is kept for a day: there are no counts, times or notes per day. The tracker shows the last 7 days and keeps every earlier day as it is. Dates it can't read in the `## Done` section, and days in the future, are left alone and not shown.

The tracker also shows each habit's streaks, worked out from the `## Done` days each time and never stored: the current streak is the run of consecutive days ending today (or yesterday, while today isn't ticked yet), and the longest streak is the longest run among all listed days, however old. Days in the future don't count.

The tracker never deletes a note. Notes in `habits` that are folders, or that it can't read, are left alone.
