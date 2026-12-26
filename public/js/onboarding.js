// How to play: a hub of short guides, each a swipeable run of screens built
// from small copies of the real game (same cards, hole bar, route rows,
// buttons and scorecard), so players recognise them the moment they play.
// Never forced: reached from How to play links, revisitable any time.
import { $, $$, app, esc, startTee, icon, linkBody, matchup, meta, navigate, prefs, store, topbar } from "./core.js";
import { golfMark } from "./scorecard.js";
import { levelBadge, levelName } from "./progress.js";
import { accountsEnabled, signInModal, signedIn } from "./account.js";
import { drawCard, shareSheet } from "./share.js";

/** The hole-progress bar, as in play. `from`/`to` animate the stroke count. */
const bar = (par, from, to, extra = "") => `<div class="holebar mock-bar">
  <div class="hb-main">
    <div class="hb-strokes"><b class="cnt"><span class="c-from">${from}</span><span class="c-to">${to}</span></b><span>strokes</span></div>
    <div class="hb-track">${Array.from({ length: par }, (_, i) => `<i class="${i < from ? "on" : i < to ? "fill" : ""}"></i>`).join("")}</div>
    <div class="hb-par"><b>${par}</b><span>par</span></div>${extra}
  </div></div>`;

const start = (name) => `<li class="r-node r-start">${startTee()}<span class="r-who"><small>Start</small><b>${esc(name)}</b></span></li>`;
const link = (n, movie, actor, goal = false) => `<div class="r-link${goal ? " goal" : ""}"><span class="r-num">${n}</span>
  <div class="r-body"><div class="r-chips">${linkBody(movie, actor, goal)}</div></div></div>`;
const movieSlot = (text, typed = true) => `<div class="slot movie">${icon("clapperboard", "ico")}<span class="fake-input">${
  typed ? `<span class="type">${esc(text)}</span>` : `<span class="ph">${esc(text)}</span>`
}</span></div>`;
const choice = (tap) => `<div class="choice"><span class="btn-like${tap === "actor" ? " tap" : ""}">${icon("user-plus")}<span>Add actor</span></span>
  <span class="btn-like${tap === "target" ? " tap" : ""}">${icon("flag")}<span>Hit target</span></span></div>`;
const endFlag = (text = "", tag = "li") =>
  `<${tag} class="r-node r-end${text ? " reached" : ""}"><span class="end-flag">${icon("flag")}</span>${text ? `<span class="r-who"><b>${text}</b></span>` : ""}</${tag}>`;

// One worked example runs through the guide, checked against data/film-casts.txt (and in
// test/engine.test.ts): Tom Hanks → Catch Me If You Can (2002) → Leonardo DiCaprio →
// Once Upon a Time in Hollywood (2019) → Brad Pitt. Hanks and Pitt share no film, so two
// movies make two strokes; on a par 4 that is an eagle (−2).
const EX = { start: "Tom Hanks", target: "Brad Pitt", via: "Leonardo DiCaprio", m1: "Catch Me If You Can", m2: "Once Upon a Time in Hollywood", par: 4 };
const suggest = (title) => `<ul class="mock-suggest"><li>${icon("clapperboard")}<b>${esc(title)}</b></li></ul>`;
const tick = `<div class="actor-step"><span class="icon-btn step-back">${icon("chevron-left")}</span>
  <div class="slot actor grow">${icon("user", "ico")}<span class="fake-input"><span class="type">${EX.via}</span></span></div>
  <span class="tick tap">${icon("check")}</span></div>`;
const submit = (on) => `<div class="submit-bar mock-submit"><span class="btn-like">${icon("shuffle")}Shuffle</span><span class="btn-like primary grow${on ? " tap" : ""}">Submit · 2 strokes</span></div>`;
const done = "Route complete · 2 strokes · Eagle";
/** A callout directly under the control it explains, its pointer on that control's side. */
const co = (side, html) => `<p class="co co-${side}">${html}</p>`;
const n = (k) => `<b class="co-n">${k}</b>`;

/** Learn the game: four screens, one idea each. */
const LEARN = () => [
  {
    title: "Connect the stars",
    lead: "Six degrees of separation meets golf.",
    text: "Connect two actors through movies they've appeared in together, using as few connections as possible. In golf, you aim to reach the hole. Here, you aim to reach the target actor.",
    stage: `<div class="demo d1">${matchup(EX.start, EX.target, EX.par)}
      <div class="mock d1-route"><ol class="route">${start(EX.start)}<li>${link(1, EX.m1, EX.via)}</li><li>${link(2, EX.m2, EX.target, true)}</li>${endFlag(done)}</ol></div></div>`,
  },
  {
    title: "Make your connections",
    text: "Add actor keeps your route going. Hit target finishes it, once a movie features your actor and the target.",
    // Four snapshots of the real play screen in turn, each with callouts pointing at the control in use.
    stage: `<div class="demo mock d2"><div class="layers">
      <div class="layer P1">${bar(EX.par, 0, 0)}<ol class="route">${start(EX.start)}
        <li><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot(EX.m1)}${suggest(EX.m1)}${choice("actor")}${co("left", `${n(1)}Find a movie with ${EX.start}. ${n(2)}${EX.target} isn't in it, so tap <b>Add actor</b>`)}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P2">${bar(EX.par, 0, 0)}<ol class="route">${start(EX.start)}
        <li><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot(EX.m1)}${tick}${co("right", `${n(2)}Pick a co-star from it, ${EX.via}, and confirm`)}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P3">${bar(EX.par, 1, 1)}<ol class="route">${start(EX.start)}<li>${link(1, EX.m1, EX.via)}</li>
        <li><div class="r-draft"><span class="r-num now">2</span><div class="r-body">${movieSlot(EX.m2)}${suggest(EX.m2)}${choice("target")}${co("right", `${n(3)}This movie has ${EX.via} and ${EX.target}. ${n(4)}So tap <b>Hit target</b>`)}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P4">${bar(EX.par, 2, 2)}<ol class="route">${start(EX.start)}<li>${link(1, EX.m1, EX.via)}</li>
        <li>${link(2, EX.m2, EX.target, true)}</li>${endFlag(done)}</ol>${submit(true)}${co("right", `${n(5)}Submit your connection: 2 strokes`)}</div>
    </div></div>`,
  },
  {
    title: "Beat the par",
    text: "In golf, every shot counts as a stroke. Here, every connection counts as a stroke. Par is the expected number of strokes: here, the target number of connections to beat.",
    stage: `<div class="demo d3">
      ${bar(EX.par, 2, 2)}
      <p class="d3-total">Two strokes on this par 4 is two under par, scored −2. Under par is negative, and negative is good. Add up every hole: the lowest total wins.</p>
      <p class="d3-time">${icon("timer")}<span>In timed competitions every hole has a clock, and on equal scores the faster time wins.</span></p>
    </div>`,
  },
  {
    title: "Scores have names",
    text: "In golf, scores have special names depending on how many strokes you take compared with par. We use the same names for your movie connections.",
    // A par 5, so every name from a hole in one to a double bogey fits on one hole.
    stage: `<div class="demo d4"><p class="d4-par">On a par 5 hole:</p><ul class="d4-names">${[
      [1, "Hole in one", "", "Straight to the target in one stroke"],
      [2, "Albatross", "−3", "Three under par"],
      [3, "Eagle", "−2", "Two under par"],
      [4, "Birdie", "−1", "One under par"],
      [5, "Par", "0", "Exactly the target number"],
      [6, "Bogey", "+1", "One over par"],
      [7, "Double bogey", "+2", "Two over par"],
    ].map(([k, name, sc, note]) => `<li>${golfMark(k, 5)}<b>${name}</b><span class="d4-sc">${sc}</span><small>${note}</small></li>`).join("")}</ul>
      <p class="d4-foot">Lower is always better: a minus score means you beat par.</p></div>`,
    cta: `<a class="btn primary big block lets-play" id="ob-play" href="/quick" data-link>${icon("zap")}Try a practice hole</a>`,
  },
];

/** Up to three short points with icons, under a screen's visual. */
const pts = (items) => `<ul class="ex-pts">${items.map(([ic, t]) => `<li>${icon(ic)}<span>${t}</span></li>`).join("")}</ul>`;
/** A recognisable copy of a Home card: icon, name, a short line and chips. */
const card = (ic, name, note, chips = [], gold = false) => `<div class="ex-card${gold ? " gold" : ""}"><span class="mt-icon">${icon(ic)}</span>
  <div><b>${name}</b><small>${note}</small></div>${chips.length ? `<div class="ex-chips">${chips.map((c) => `<span>${c}</span>`).join("")}</div>` : ""}</div>`;
const go = (href, label) => `<a class="btn ghost block ex-go" href="${href}" data-link>${label}${icon("chevron-right")}</a>`;

/**
 * Explore the game: one screen per way to play (checked against the app:
 * clocks in src/engine/config.ts and data files, ranking rules in docs/featured-courses.md).
 */
const EXPLORE = () => [
  {
    key: "daily",
    short: "Daily",
    title: "Daily Challenge",
    text: "One new actor pairing every day, the same for every player. You have one ranked attempt with a clock on the hole. It takes a few minutes, and everyone faces the same puzzle.",
    stage: `<div class="demo ex">${card("calendar-days", "Daily Challenge", "One pairing · 5 minutes to connect them", [`${icon("timer")}5:00`, "1 ranked attempt", `${icon("flame")}Streaks`])}
      ${pts([
        ["trophy", "Your first attempt ranks on the Daily leaderboards."],
        ["flame", "Play every day to build your streak."],
        ["puzzle", "<b>The Screen Test</b>: an optional photo puzzle, Easy, Standard or Expert, for bonus Player Points."],
      ])}</div>`,
    cta: go("/daily", "Open the Daily Challenge"),
  },
  {
    key: "weekly",
    short: "Weekly",
    title: "Weekly Challenge",
    text: "A full course that changes every week, the same holes for every player. Play whenever suits you that week; your first attempt is the one that ranks. It's a longer test to measure yourself against friends and everyone else.",
    stage: `<div class="demo ex">${card("medal", "Weekly Challenge", "One course for everyone, all week", [`${icon("timer")}3 min a hole`, "1 ranked attempt"], true)}
      ${pts([
        ["timer", "Three minutes on each hole's clock."],
        ["target", "Your first attempt is the one that counts."],
        ["users", "Compare with friends, your groups and every player."],
      ])}</div>`,
    cta: go("/leaderboards", "See the leaderboards"),
  },
  {
    key: "tour",
    short: "Tour",
    title: "The 6° Tour",
    text: "Championships that run for a limited time through the year, like golf's big tournaments. Each is a timed course where your first attempt counts. Win titles and climb the season rankings.",
    stage: `<div class="demo ex"><div class="ex-tiers">
        <span class="t-gold">${icon("trophy")}<b>4 Majors</b><small>Points ×4</small></span>
        <span class="t-silver">${icon("trophy")}<b>Annual Championships</b><small>Points ×2</small></span>
        <span class="t-bronze">${icon("trophy")}<b>Special Events</b><small>Points ×1</small></span></div>
      ${pts([
        ["calendar-days", "Each championship is open for a limited time: enter while it's live."],
        ["chart-column", "Earn Tour points across the season."],
        ["award", "Actual (gross) scores crown the champion; handicap winners are recognised separately."],
      ])}</div>`,
    cta: go("/tour", "Open The 6° Tour"),
  },
  {
    key: "official",
    short: "Official",
    title: "Official Courses",
    text: "Themed courses of 9 or 18 holes, refreshed every month. Play Competitive to rank, or Casual to relax and learn. A good way to explore one kind of film.",
    stage: `<div class="demo ex"><div class="ex-pair">
        ${card("trophy", "Competitive", "3 min a hole · leaderboards", [], true)}
        ${card("popcorn", "Casual", "Untimed · no leaderboard")}</div>
      ${pts([
        ["rotate-cw", "A fresh edition of every theme each month."],
        ["trophy", "Your best Competitive round of the month ranks."],
        ["timer", "Lowest score wins; on equal scores, the faster round."],
      ])}</div>`,
    cta: go("/official", "Browse Official Courses"),
  },
  {
    key: "create",
    short: "Create",
    title: "Create your own course",
    text: "Build a course of your own choosing: your favourite stars, your par, your rules. Keep it private for friends or make it public. It's the most personal way to challenge people.",
    stage: `<div class="demo ex">
      <div class="choice-card ex-cc"><span class="cc-icon">${icon("shuffle")}</span><span class="cc-text"><b>Automatic</b><span>Generate 9 or 18 holes in one tap, then change any actor or par.</span></span></div>
      <div class="choice-card ex-cc"><span class="cc-icon">${icon("square-pen")}</span><span class="cc-text"><b>Custom</b><span>Pick every actor and par yourself.</span></span></div>
      <div class="d5-opts"><span>9 or 18 holes</span><span>${icon("timer")}Timer per hole</span><span>${icon("lock")}Private or Public</span></div>
      ${pts([
        ["save", "Save drafts and published courses in <b>My Courses</b>."],
        ["share-2", "Share the link or code: friends play the same holes."],
        ["trophy", "Compete on the course's own leaderboard."],
      ])}</div>`,
    cta: go("/courses/mine", "Open My Courses"),
  },
  {
    key: "solo",
    short: "Practice",
    title: "Practice and Solo Rounds",
    text: "Play with no rankings or pressure. Pick a single practice connection or a full round. Use it to warm up, try harder actors or learn new films.",
    stage: `<div class="demo ex"><div class="ex-pair">
        ${card("zap", "Practice", "One pairing at a time")}
        ${card("flag", "Solo Round", "9 or 18 holes")}</div>
      <div class="d5-opts"><span>Easy · Medium · Hard</span><span>Actor categories</span><span>${icon("timer")}Off, 1, 2, 3 or 5 min</span></div>
      ${pts([
        ["zap", "Practice single connections: choose the difficulty, actors and clock."],
        ["flag", "Play a complete round of 9 or 18 holes."],
        ["trending-up", "Learn the films that link the stars."],
      ])}</div>`,
    cta: `<div class="ex-two">${go("/quick", "Practice")}${go("/golf", "Solo Round")}</div>`,
  },
  {
    key: "friends",
    short: "Friends",
    title: "Play with Friends",
    text: "Play the same holes as friends, live at the same moment or each in your own time. Scores are compared at the end. More fun with people who think they know movies.",
    stage: `<div class="demo ex">
      <div class="d6-mode"><span class="cc-icon">${icon("radio")}</span><div><b>Live round</b><small>Same hole, same time</small></div></div>
      <div class="d6-mode"><span class="cc-icon">${icon("map")}</span><div><b>My Courses</b><small>Create a course and share it</small></div></div>
      <div class="d6-mode"><span class="cc-icon">${icon("users")}</span><div><b>Clubhouse</b><small>Friends, groups and their leaderboards</small></div></div>
      ${pts([["sliders-horizontal", "Play with or without handicaps where the game offers it."]])}</div>`,
    cta: `<div class="ex-two">${go("/friends", "Play with friends")}${go("/clubhouse", "Clubhouse")}</div>`,
  },
];

/**
 * Build your career. Checked against the progression rules (progression_rules(),
 * the "How progression works" text in progress.js) and the share card renderer.
 */
const CAREER = () => {
  const guest = !signedIn();
  const yes = icon("check", "yes"), no = `<span class="no">–</span>`;
  const row = (t, g) => `<tr><td>${t}</td><td>${g ? yes : no}</td><td>${yes}</td></tr>`;
  const ladder = Array.from({ length: 10 }, (_, i) => `<li>${levelBadge(i + 1, 30)}</li>`).join("");
  const player = (name, hcp, strokes, gross, net, tag) => `<tr><td><b>${name}</b><small>Handicap ${hcp}</small></td><td>${gross}</td><td>−${strokes}</td><td>${net}</td><td>${tag}</td></tr>`;
  return [
    {
      key: "account",
      short: "Account",
      title: "Make every round count",
      text: "Guests can play every game. A free account keeps your progress safe on every device and puts your rounds on leaderboards, levels and the 6° Handicap.",
      stage: `<div class="demo ex"><table class="cr-compare"><thead><tr><th></th><th>Guest</th><th>${icon("circle-user")}Account</th></tr></thead><tbody>
        ${row("Play every game", true)}${row("Progress, stats and achievements on every device", false)}${row("Ranked leaderboards, 6° Handicap and levels", false)}${row("Friends, groups and referral rewards", false)}
        </tbody></table></div>`,
      cta: !accountsEnabled() ? "" : guest
        ? `<button class="primary big block lets-play" id="how-signup">${icon("user-plus")}Sign up free</button>`
        : `<a class="btn ghost block ex-go" href="/profile" data-link>${icon("circle-check")}You're signed in: view your profile${icon("chevron-right")}</a>`,
    },
    {
      key: "levels",
      short: "Levels",
      title: "Rise through the ranks",
      text: "Ten levels, from The Extra to Screen Legend. Playing regularly and playing well earn Player Points, and points set your level. Long breaks and a run of poor rounds cost points, so a level can be lost.",
      stage: `<div class="demo ex"><div class="cr-ladder"><ol>${ladder}</ol><div class="row between tiny muted"><span>${esc(levelName(1))}</span><span>${esc(levelName(10))}</span></div></div>
        ${pts([
          ["star", "<b>Player Points</b> reward taking part, playing well, regular play and growing the community. They set your level, which can rise or fall."],
          ["trending-up", "<b>Lifetime XP</b>, trophies, records and your highest level are kept for good."],
          ["trophy", "<b>Tour points</b> are separate: they rank The 6° Tour season, so every championship matters."],
        ])}</div>`,
      cta: go("/points#how", "How progression works"),
    },
    {
      key: "handicap",
      short: "Handicap",
      title: "Your 6° Handicap",
      text: "Your handicap measures your ability from your recent competitive rounds. In golf, it takes strokes off your score so players of any ability can compete. Lower is stronger: 0.0 (scratch) gets none, plus is better still.",
      stage: `<div class="demo ex"><div class="cr-hcp"><span><b>28.0</b><small>Maximum</small></span><span><b>0.0</b><small>Scratch</small></span><span class="gold"><b>+1.3</b><small>Plus</small></span></div>
        <table class="cr-net"><thead><tr><th>Par 45</th><th>Gross</th><th>Hcp</th><th>Net</th><th></th></tr></thead><tbody>
          ${player("Alice", "2.0", 1, 42, 41, `<span class="cr-tag gold">${icon("trophy")}Champion</span>`)}
          ${player("Aisha", "12.4", 6, 46, 40, `<span class="cr-tag">${icon("award")}Handicap Winner</span>`)}
        </tbody></table>
        ${pts([
          ["trophy", "Gross is the strokes you actually took. It decides the Champion."],
          ["users", "Net is gross minus your handicap strokes (Aisha: 46 − 6 = 40), so every ability can compete fairly."],
          ["flag", "Net scores in Official Courses, The 6° Tour and games with friends (optional). Daily and Weekly are always gross."],
        ])}</div>`,
      cta: go("/points#how", "Handicap rules"),
    },
    {
      key: "perfect",
      short: "Perfect",
      title: "Perfect Connections",
      text: "After each hole you see par, your strokes and the best possible: the shortest route our film records can verify. Match it for a Perfect Connection. It's separate from your golf score.",
      stage: `<div class="demo ex"><div class="ach gold perfect">${icon("sparkles")}<span><b>Perfect Connection!</b><small>You matched the shortest known route</small></span></div>
        <div class="rv-allow"><span class="rv-strip" aria-hidden="true"><i class="on"></i><i class="on"></i><i class="on"></i><i></i><i></i></span><b>3 of 5 weekly reveals remaining</b></div>
        ${pts([
          ["sparkles", "Each pairing counts once, on your first finished, fully verified route. Milestones at 10, 50, 100, 500 and 1,000."],
          ["eye", `Reveal the shortest route after a hole: ${meta.reveals?.guest ?? 1} a week as a guest, ${meta.reveals?.registered ?? 5} with a free account. They reset with the Weekly Challenge, unused ones don't carry over, and a route you've revealed stays free to view.`],
          ["lock", "Routes in the Daily, the Weekly, The 6° Tour and official courses stay protected until the competition closes."],
        ])}</div>`,
    },
    {
      key: "friends",
      short: "Friends",
      title: "Better together",
      lead: "Challenge your friends. See who really knows movies.",
      text: "Share results, set friends challenges and play in groups. Achievements mark your milestones along the way.",
      stage: `<div class="demo ex"><div class="cr-card" id="how-card" aria-label="A shared result card: the score, never the route"></div>
        ${pts([
          ["share-2", "Share results and dare friends to beat them: your score, never your route."],
          ["users", "Create groups, share courses and compete on private leaderboards."],
          ["gift", "Earn Player Points for referrals and group milestones."],
        ])}</div>`,
      cta: `<div class="ex-two cr-end"><a class="btn primary big" href="/" data-link id="how-start">${icon("play")}Start playing</a><button class="btn big" id="how-invite">${icon("send")}Invite a friend</button></div>`,
    },
  ];
};

/** Career actions: sign up, the example share card, and an invitation (with the referral link when signed in). */
function mountCareer() {
  $("#how-signup")?.addEventListener("click", () => signInModal("", "create"));
  $("#how-invite")?.addEventListener("click", () =>
    shareSheet({ title: "6° to the pin", text: "Connect the stars, beat the par. Think you know movies? Play me at 6° to the pin.", url: `${location.origin}/`, note: "" }),
  );
  const el = $("#how-card");
  if (el)
    drawCard({ kind: "matchup", eyebrow: "QUICK PLAY", start: "Tom Hanks", target: "John Lithgow", par: 4, strokes: 2, completed: true, chips: [], cta: "Can you beat it?" })
      .then((c) => el.isConnected && (el.innerHTML = `<img src="${c.toDataURL("image/png")}" alt="Shared result: Tom Hanks to John Lithgow in 2 strokes, par 4. Can you beat it?">`))
      .catch(() => el.remove());
}

/**
 * The guides on the hub, in order. A guide without screens (slides: null) is not shown, so a
 * later batch only fills in its slides here.
 */
export const GUIDES = [
  { id: "learn", kicker: "The basics", desc: "Connect actors, make your shots and beat the par.", title: "Learn the game", note: "60-second guide", icon: "circle-play", slides: LEARN },
  { id: "explore", kicker: "Game formats", desc: "Discover challenges, championships and courses, or create your own.", title: "Explore the game", note: "Every way to play", head: "Explore", icon: "compass", slides: EXPLORE },
  { id: "career", kicker: "Player progression", desc: "Level up, improve your handicap and compete with friends.", title: "Build your career", note: "Levels, handicap and friends", head: "Your career", icon: "trophy", slides: CAREER, mount: mountCareer },
];
const live = () => GUIDES.filter((g) => typeof g.slides === "function"); // slides are built on open, once photos are known

/** The How to play hub. */
export function howHub() {
  app.innerHTML = `<section class="screen how-hub">
    ${topbar({ center: '<span class="tb-title">How to play</span>' })}
    <div class="how-intro"><p class="how-tag">Easy to learn. Challenging to master.</p>
      <p>Learn the basics in just 60 seconds, discover everything the game has to offer and start building your movie-golf career.</p></div>
    <nav class="how-cards" aria-label="Guides">
      ${live()
        .map(
          (g, i) => `<a class="comp-tile weekly-tile how-card" href="/how/${g.id}" data-link data-guide="${g.id}">
            <span class="dt-icon">${icon(g.icon)}${esc(g.kicker)}</span>
            <span class="dt-text"><b>${esc(g.title)}</b><small>${esc(g.desc)}</small></span>
            <span class="dt-go how-num" aria-label="Section ${i + 1}">${i + 1}</span></a>`,
        )
        .join("")}
    </nav>
    <a class="how-practice" href="/quick" data-link id="how-practice">${icon("zap")}<span>Try a practice hole<small>One hole, at your own pace</small></span>${icon("chevron-right", "chev")}</a>
  </section>`;
}

/** One guide, in the reusable screen template: progress, Back, Next, Skip and swipe. */
export function guideScreen(id, topic = null) {
  const guide = live().find((g) => g.id === id);
  if (!guide) return navigate("/how", true);
  const SLIDES = guide.slides();
  const n = SLIDES.length;
  const bar = topbar({ right: `<button class="small-btn ghost ob-menu" id="ob-menu" aria-label="How to play menu">${icon("list-ordered")}<span>How to play</span></button>` });
  app.innerHTML = `<section class="onboarding" aria-roledescription="carousel" aria-label="${esc(guide.title)}">
    ${bar.replace('class="topbar"', 'class="topbar ob-top"')}
    <div class="ob-progress" aria-hidden="true">${SLIDES.map(() => "<i></i>").join("")}</div>
    <div class="carousel" id="carousel" tabindex="0">
      ${SLIDES.map(
        (s, i) => `<article class="slide${i === 0 ? " active" : ""}" aria-roledescription="slide" aria-label="${i + 1} of ${n}">
          <div class="slide-text"><p class="ob-step">${esc(guide.title)} · ${i + 1} of ${n}</p><h2>${esc(s.title)}</h2>${s.lead ? `<p class="ob-lead">${esc(s.lead)}</p>` : ""}${s.text ? `<p>${esc(s.text)}</p>` : ""}</div>
          <div class="stage">${s.stage}</div>
          ${s.cta ?? ""}
        </article>`,
      ).join("")}
    </div>
    <footer class="ob-nav">
      <button class="small-btn ghost" id="ob-back" aria-label="Previous">${icon("chevron-left")}Back</button>
      <div class="dots" role="tablist">${SLIDES.map((_, i) => `<button class="dot-btn" data-go="${i}" role="tab" aria-label="Screen ${i + 1}"></button>`).join("")}</div>
      <button class="small-btn primary" id="ob-next">Next${icon("chevron-right")}</button>
    </footer>
  </section>`;

  const track = $("#carousel");
  const slides = $$(".slide", track);
  let index = 0;
  const goTo = (i) => {
    i = Math.max(0, Math.min(n - 1, i));
    track.scrollTo({ left: i * track.clientWidth, behavior: prefs.calm ? "auto" : "smooth" });
    setActive(i);
  };
  const setActive = (i) => {
    if (i === index && slides[i].classList.contains("active")) return update();
    index = i;
    // Restart the screen's demo each time it comes into view.
    slides.forEach((s, j) => s.classList.toggle("active", j === i));
    update();
  };
  const update = () => {
    if (!$("#ob-back")) return; // the guide was closed (a late scroll event)
    $$(".dot-btn").forEach((d, j) => d.setAttribute("aria-selected", String(j === index)));
    $$(".ob-progress i").forEach((d, j) => d.classList.toggle("on", j <= index));
    $("#ob-back").disabled = index === 0;
    $("#ob-next").hidden = index === n - 1;
    if (index === n - 1) store.set(guide.id === "learn" ? "howSeen" : `how:${guide.id}`, true); // howSeen: the Home newcomer link
  };
  let raf = 0;
  track.addEventListener("scroll", () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => setActive(Math.round(track.scrollLeft / track.clientWidth)));
  });
  track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") goTo(index + 1);
    if (e.key === "ArrowLeft") goTo(index - 1);
  });
  $("#ob-menu").addEventListener("click", () => navigate("/how"));
  $("#ob-next").addEventListener("click", () => goTo(index + 1));
  $("#ob-back").addEventListener("click", () => goTo(index - 1));
  $$(".dot-btn").forEach((d) => d.addEventListener("click", () => goTo(Number(d.dataset.go))));
  guide.mount?.(); // a guide's own buttons and drawn visuals
  // A topic opened on its own (/how/explore/tour) starts on that screen.
  const first = topic ? SLIDES.findIndex((t) => t.key === topic) : -1;
  if (first > 0) requestAnimationFrame(() => (track.scrollTo({ left: first * track.clientWidth, behavior: "auto" }), setActive(first)));
  update();
}
