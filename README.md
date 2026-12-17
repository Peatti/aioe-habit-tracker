# Habit tracker

An app for the [AIOE](https://github.com/Peatti/aioe): a card per habit with the last 7 days as dots, each day done or not done, and each habit's streak (days in a row up to today) and its best. Add, rename and remove habits. Nothing more: no counts or notes per day, and streaks are worked out from the days, never stored. It is meant to be the starting point for your own copy, changed by an agent into whatever you need.

It follows the AIOE's apps spec 0.1. Your habits live in your brain, one note per habit in the `habits` branch, so other apps and your agents can read them too. [`DATA.md`](DATA.md) says how a note looks.

## Install

In the AIOE's shell, open **Apps**, give this repository's URL, `https://github.com/Peatti/aioe-habit-tracker`, check what it asks for (the `habits` branch, read and write; no connectors) and install. The AIOE clones it into `~/aioe/apps/habit-tracker/`; that clone is yours. After installing, the AIOE offers to set it up: an app session using the `habit-tracker-setup` skill asks which habits you want and makes a note for each. You can also just add them in the app.

## What's here

| File | What it is |
|------|------------|
| `app.yaml` | The manifest. |
| `index.html`, `app.js`, `style.css` | The app. `app.js` speaks the host protocol and draws the screen: a ring for today, a card per habit with the week as dots, and confetti when your brain keeps a tick. It follows the AIOE's light or dark theme and colours. |
| `fonts/` | Figtree, the AIOE's font, shipped with the app since it can load nothing from elsewhere ([SIL Open Font License](fonts/OFL.txt)). |
| `habits.js` | Reading and changing habit notes, as `DATA.md` says. No protocol or screen, so it can be tested on its own. |
| `DATA.md` | What the notes in `habits` mean. |
| `habit-tracker-setup/` | The setup skill. |
| `examples/` | Sample notes, laid out by brain path, for the apps test kit. |
| `test/` | Tests for `habits.js`: `npm test` (Node 22 or later, nothing to install). |

## Checking it against the spec

From a clone of the AIOE repository, after `npm install`:

```
npm run app-check -- <path to this folder>
```

It passes every check but K8, which is `not exercised`: the app calls no connector.

## Licence

MIT. See [`LICENSE`](LICENSE).
