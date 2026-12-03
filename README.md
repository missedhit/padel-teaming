# Padel Planner

A small mobile web app that plans a fair padel session. Enter the time you have, the number of courts, and each player's name and Playtomic rating. The app decides the rest:

- **Format**: Americano (12, 16, 24 or 32 points) or regular sets (race to 4 or race to 6), with the reasoning shown.
- **Rounds**: how many fit, built in blocks so that everyone has played the same amount at each "fair stopping point".
- **Pairings**: who partners whom, who plays whom, and who sits out, balancing variety against rating gaps. No winners-stay.
- **Live session**: score entry, individual leaderboard, and re-planning when someone leaves, arrives late, or time runs short.
- **Rating check**: compares results with the entered ratings, flags anyone who looks half a point or more off, and can re-balance the remaining rounds on that.
- **Saved players**: everyone you enter is remembered with their rating; next time, tap who is here.
- **History**: ended sessions are kept with an all-time table, head-to-head records and a long-run rating check.

No backend, no login, no build step. Data stays in the browser (`localStorage`). A session can be shared as text or as a link.

## Run locally

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080`.

## Tests

```bash
npm test
```

Covers the engine (timing, fair cycles, format choice, scoring, re-plan) plus a brute-force sweep of 1,300 combinations of group size, courts, time and rating profile.

## Layout

| Path | Purpose |
|---|---|
| `js/engine/` | Pure logic, no DOM: timing model, group analysis, format recommendation, schedule optimizer, fairness report, scoring, re-plan |
| `js/ui/`, `js/app.js`, `js/store.js` | Screens, events, persistence, sharing |
| `tests/` | Node test runner suites |
| `sw.js`, `manifest.webmanifest` | Offline fallback and install to home screen |
| `.github/workflows/pages.yml` | Tests on every push, GitHub Pages deploy from `main` |

## Assumptions worth knowing

- Round lengths are estimates (`js/engine/timing.js`): about 11 min for 16 points, 16 for 24, 21 for 32, 25 for a race to 4, 40 for a race to 6, each including a 2 min changeover. The live session switches to the measured pace after two finished rounds.
- Ratings are taken at face value until results say otherwise. The rating check (`js/engine/ratings.js`) assumes a pair 1.0 points stronger in total wins about 60% of the points. It is deliberately cautious: in simulation it flags 2-4% of correctly rated players and catches a 1.5-point error about 60% of the time after 9 rounds.
- Players are matched across sessions by name, and saved players and history live only in this browser.
- Side preference, mixed-gender balance and "must / must not partner" constraints are not modelled.
