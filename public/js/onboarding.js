// How to play: a hub of short guides, each a swipeable run of screens built
// from small copies of the real game (same cards, hole bar, route rows,
// buttons and scorecard), so players recognise them the moment they play.
// Never forced: reached from How to play links, revisitable any time.
import { $, $$, app, esc, startTee, icon, linkBody, matchup, navigate, prefs, store, topbar } from "./core.js";
import { golfMark } from "./scorecard.js";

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

// One worked example runs through the guide, checked against data/film-casts.txt:
// Tom Hanks → Apollo 13 → Kevin Bacon → Footloose → John Lithgow (the two share no film).
// Two movies, so two strokes; on a par 4 that is an eagle (−2).
const EX = { start: "Tom Hanks", target: "John Lithgow", via: "Kevin Bacon", m1: "Apollo 13", m2: "Footloose", par: 4 };
const suggest = (title) => `<ul class="mock-suggest"><li>${icon("clapperboard")}<b>${esc(title)}</b></li></ul>`;
const tick = `<div class="actor-step"><span class="icon-btn step-back">${icon("chevron-left")}</span>
  <div class="slot actor grow">${icon("user", "ico")}<span class="fake-input"><span class="type">${EX.via}</span></span></div>
  <span class="tick tap">${icon("check")}</span></div>`;
const submit = (on) => `<div class="submit-bar mock-submit"><span class="btn-like">${icon("shuffle")}Shuffle</span><span class="btn-like primary grow${on ? " tap" : ""}">Submit · 2 strokes</span></div>`;
const done = "Route complete · 2 strokes · Eagle";

/** Learn the game: three screens, one idea each. */
const LEARN = () => [
  {
    title: "Connect the stars",
    lead: "Six degrees of separation meets golf.",
    text: "Connect two actors through movies they've appeared in together, using as few connections as possible.",
    stage: `<div class="demo d1">${matchup(EX.start, EX.target, EX.par)}
      <div class="mock d1-route"><ol class="route">${start(EX.start)}<li>${link(1, EX.m1, EX.via)}</li><li>${link(2, EX.m2, EX.target, true)}</li>${endFlag(done)}</ol></div></div>`,
  },
  {
    title: "Make your connections",
    text: "Search for a movie, add a co-star, and keep going until the target was in the film.",
    // Four snapshots of the real play screen in turn, with the step being shown highlighted below.
    stage: `<div class="demo mock d2"><div class="layers">
      <div class="layer P1">${bar(EX.par, 0, 0)}<ol class="route">${start(EX.start)}
        <li><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot(EX.m1)}${suggest(EX.m1)}${choice("actor")}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P2">${bar(EX.par, 0, 0)}<ol class="route">${start(EX.start)}
        <li><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot(EX.m1)}${tick}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P3">${bar(EX.par, 1, 1)}<ol class="route">${start(EX.start)}<li>${link(1, EX.m1, EX.via)}</li>
        <li><div class="r-draft"><span class="r-num now">2</span><div class="r-body">${movieSlot(EX.m2)}${suggest(EX.m2)}${choice("target")}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P4">${bar(EX.par, 2, 2)}<ol class="route">${start(EX.start)}<li>${link(1, EX.m1, EX.via)}</li>
        <li>${link(2, EX.m2, EX.target, true)}</li>${endFlag(done)}</ol>${submit(true)}</div>
    </div></div>
    <ol class="d2-steps">
      <li class="S1"><span>Type <b>${EX.m1}</b>, pick it, tap <b>Add actor</b></span></li>
      <li class="S2"><span>Type <b>${EX.via}</b>, confirm with ${icon("check")}</span></li>
      <li class="S3"><span>Type <b>${EX.m2}</b> (with ${EX.target}), tap <b>Hit target</b></span></li>
      <li class="S4"><span>Tap <b>Submit</b>: 2 strokes</span></li>
    </ol>`,
  },
  {
    title: "Beat the par",
    text: "Every connection is a stroke. Each actor pairing is a hole, and courses have 9 or 18. Par is the target: go under it to gain, over it and you drop shots.",
    stage: `<div class="demo d3">
      ${bar(EX.par, 2, 2)}
      <p class="d3-total">Two strokes on this par 4: an <b>eagle</b>, two under par. Add up every hole: lowest total wins.</p>
      <div class="d4-terms"><span>${golfMark(1, 4)}Hole in one</span><span>${golfMark(2, 4)}Eagle −2</span><span>${golfMark(3, 4)}Birdie −1</span><span>${golfMark(4, 4)}Par</span><span>${golfMark(5, 4)}Bogey +1</span></div>
      <p class="d3-time">${icon("timer")}<span>In timed competitions every hole has a clock, and on equal scores the faster time wins.</span></p>
    </div>`,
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
    text: "A new actor pairing every day, the same for everyone.",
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
    text: "A new course each week, shared by every player.",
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
    text: "Limited-time championships through the year.",
    stage: `<div class="demo ex"><div class="ex-tiers">
        <span class="t-gold">${icon("trophy")}<b>4 Majors</b><small>Points ×4</small></span>
        <span class="t-silver">${icon("trophy")}<b>Annual Championships</b><small>Points ×2</small></span>
        <span class="t-bronze">${icon("trophy")}<b>Special Events</b><small>Points ×1</small></span></div>
      ${pts([
        ["calendar-days", "Each championship is open for a limited time: enter while it's live."],
        ["chart-column", "Earn Tour points across the season."],
        ["award", "Gross scores crown the champion; handicap winners are recognised separately."],
      ])}</div>`,
    cta: go("/tour", "Open The 6° Tour"),
  },
  {
    key: "official",
    short: "Official",
    title: "Official Courses",
    text: "Themed 9- and 18-hole courses, refreshed every month.",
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
    key: "solo",
    short: "Practice",
    title: "Practice and Solo Rounds",
    text: "Sharpen your movie knowledge at your own pace.",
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
    text: "Live together, or in your own time.",
    stage: `<div class="demo ex">
      <div class="d6-mode"><span class="cc-icon">${icon("radio")}</span><div><b>Live round</b><small>Same hole, same time</small></div></div>
      <div class="d6-mode"><span class="cc-icon">${icon("map")}</span><div><b>My Courses</b><small>Create a course and share it</small></div></div>
      <div class="d6-mode"><span class="cc-icon">${icon("users")}</span><div><b>Clubhouse</b><small>Friends, groups and their leaderboards</small></div></div>
      ${pts([["sliders-horizontal", "Play with or without handicaps where the game offers it."]])}</div>`,
    cta: `<div class="ex-two">${go("/friends", "Play with friends")}${go("/clubhouse", "Clubhouse")}</div>`,
  },
];

/**
 * The guides on the hub, in order. A guide without screens (slides: null) is not shown, so a
 * later batch only fills in its slides here.
 */
export const GUIDES = [
  { id: "learn", title: "Learn the game", note: "60-second guide", icon: "circle-play", slides: LEARN },
  { id: "explore", title: "Explore the game", note: "Every way to play", head: "Explore", icon: "compass", slides: EXPLORE },
  { id: "career", title: "Build your career", note: "Levels, handicap and social features", icon: "trophy", slides: null },
];
const live = () => GUIDES.filter((g) => typeof g.slides === "function"); // slides are built on open, once photos are known

/** The How to play hub. */
export function howHub() {
  app.innerHTML = `<section class="screen how-hub">
    ${topbar({ center: '<span class="tb-title">How to play</span>' })}
    <p class="muted lead">Short visual guides. Dip in any time.</p>
    <nav class="how-list" aria-label="Guides">
      ${live()
        .map((g) => {
          // A guide whose screens are topics lists them, so any one can be opened directly.
          const topics = g.slides().filter((t) => t.key);
          return `<a class="nav-bar how-item" href="/how/${g.id}" data-link data-guide="${g.id}">${icon(g.icon)}<span>${esc(g.title)}<small>${esc(g.note)}</small></span>${icon("chevron-right", "chev")}</a>${
            topics.length ? `<div class="how-topics">${topics.map((t) => `<a class="chip" href="/how/${g.id}/${t.key}" data-link>${esc(t.short)}</a>`).join("")}</div>` : ""
          }`;
        })
        .join("")}
      <a class="nav-bar how-item gold" href="/quick" data-link id="how-practice">${icon("zap")}<span>Try a practice hole<small>One hole, at your own pace</small></span>${icon("chevron-right", "chev")}</a>
    </nav>
  </section>`;
}

/** One guide, in the reusable screen template: progress, Back, Next, Skip and swipe. */
export function guideScreen(id, topic = null) {
  const guide = live().find((g) => g.id === id);
  if (!guide) return navigate("/how", true);
  const SLIDES = guide.slides();
  const n = SLIDES.length;
  const bar = topbar({ center: `<span class="tb-title">${esc(guide.head ?? guide.title)}</span>`, right: `<button class="small-btn ghost" id="ob-skip">Skip</button>` });
  app.innerHTML = `<section class="onboarding" aria-roledescription="carousel" aria-label="${esc(guide.title)}">
    ${bar.replace('class="topbar"', 'class="topbar ob-top"')}
    <div class="ob-progress" aria-hidden="true">${SLIDES.map(() => "<i></i>").join("")}</div>
    <div class="carousel" id="carousel" tabindex="0">
      ${SLIDES.map(
        (s, i) => `<article class="slide${i === 0 ? " active" : ""}" aria-roledescription="slide" aria-label="${i + 1} of ${n}">
          <div class="slide-text"><p class="ob-step">${i + 1} of ${n}</p><h2>${esc(s.title)}</h2>${s.lead ? `<p class="ob-lead">${esc(s.lead)}</p>` : ""}<p>${esc(s.text)}</p></div>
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
  $("#ob-skip").addEventListener("click", () => navigate("/how"));
  $("#ob-next").addEventListener("click", () => goTo(index + 1));
  $("#ob-back").addEventListener("click", () => goTo(index - 1));
  $$(".dot-btn").forEach((d) => d.addEventListener("click", () => goTo(Number(d.dataset.go))));
  // A topic opened on its own (/how/explore/tour) starts on that screen.
  const first = topic ? SLIDES.findIndex((t) => t.key === topic) : -1;
  if (first > 0) requestAnimationFrame(() => (track.scrollTo({ left: first * track.clientWidth, behavior: "auto" }), setActive(first)));
  update();
}
