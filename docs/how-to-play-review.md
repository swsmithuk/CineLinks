# How to Play: review for the next tutorial (no changes made yet)

Reviewed `public/js/onboarding.js` (6 slides) against the current game.

## Outdated screens

- **Slide 3, "Hit the target"**: the mock submit bar shows **Give up**. Solo Quick Play now shows
  **Shuffle** (before the first connection) or **Skip** (after one). Give up remains in golf rounds,
  courses, multiplayer and challenges, so the tutorial should show the button for the mode it is explaining.
- **Slide 6, "Challenge your friends"**: says "Live Round" and "Course Challenge". The app now calls these
  **Play with Friends** (live game: Quick Duel, golf or match play) and **Course** challenges sent from the
  Clubhouse. It doesn't mention the Clubhouse, friends, rematches or head-to-head.
- **Home** has gained the Weekly Challenge bar, Official Courses, Leaderboards, Clubhouse and Continue a game.
  The tutorial shows none of them.

## Inconsistent examples

- Slide 1 sets **Tom Hanks → Kevin Bacon** (par 6).
- Slide 2 builds Tom Hanks → *Apollo 13* → Kevin Bacon, which already reaches the target in one link,
  so it shows "Add actor" for an actor who is actually the target.
- Slide 3 changes the pair to **Tom Cruise → … → Tom Hanks** (*A Few Good Men*, then *Apollo 13*).
- Slide 4 shows an eagle (4 strokes on a par 6) that matches neither route; slide 5 shows a scorecard
  with its own numbers.

Recommendation: one pair across every slide, for example **Tom Cruise → Tom Hanks, par 4**:
1. *A Few Good Men* → Kevin Bacon (Add actor);
2. *Apollo 13* → Tom Hanks (Hit target): route complete in 2 strokes on a par 4, an **eagle** (−2).

Reuse those numbers on the result and scorecard slides.

## Missing explanations

These should each get their own short card, separate from the core "connect the stars" lesson:

- **Modes:**
  - Quick Play: Shuffle and Skip (skips are counted apart and never scored);
  - Golf Mode: 9 or 18 holes, each hole starting where the last finished;
  - Daily Challenge: one attempt, the same pair for everyone, streaks;
  - Weekly Challenge: one course a week, the first finished round counts;
  - Official Courses: 12 championships, each with a 9-hole and an 18-hole course;
  - Play with Friends, and Join a Game.
- **Scoring:**
  - strokes = movies used;
  - par and the golf terms;
  - the penalty for giving up or running out of time;
  - a saved complete route is submitted automatically when time runs out.
- **Competitive rules:**
  - only verified results count; ties share a place;
  - Daily and Weekly count your first round;
  - Official Championships count your best round;
  - player-made courses count your first round, with later rounds as practice;
  - head-to-head and leagues.
- **Settings:** difficulty, actor categories, timer, sound and motion; Continue a game (and on other
  devices with an account); accounts are optional and guest play stays available.

## The next tutorial should

- use the real interface components (the builder, holebar and result card) rather than separate mock-ups,
  so it doesn't go out of date again;
- keep one consistent actor-to-actor example throughout;
- explain modes, scoring, competitive options and settings separately, so each can be opened on its own
  from Help.
