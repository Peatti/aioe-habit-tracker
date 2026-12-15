---
name: habit-tracker-setup
description: Sets up the habit tracker by asking the user which habits they want to track and making a note for each.
---

# Set up the habit tracker

The habit tracker keeps one note per habit in the `habits` branch of the user's brain; `DATA.md` in the app's folder says how a note looks. Each day is done or not done, nothing more.

1. Ask the user which habits they want to track each day, such as reading, a walk or no phone after 10pm. Suggest keeping to a few to start. Don't guess or add habits they didn't name.
2. List the `habits` branch first with `brain_list`. If a habit already has a note there, say so and leave it as it is; if it has `removed: true`, ask before bringing it back by setting `removed: false`.
3. For each new habit, make a note at `habits/<habit>` (the name in lowercase, every run of other characters a hyphen) with `brain_write` and intent `create`, holding `title` in its front matter, a `# ` heading with the name and an empty `## Done` section, as `DATA.md` shows. Don't tick any days unless the user says they did the habit on that day.
4. Tell the user which habits you made, and that each write's outcome is what the brain reported: a staged or declined write is not a habit yet. Then tell them to open the habit tracker to tick off today.
