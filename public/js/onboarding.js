// The swipeable "How to play" tutorial. Each slide is a small, animated
// copy of the real game screen (same cards, progress bar, route rows,
// buttons and scorecard), so players recognise it the moment they start.
// Shown once to new players, and any time from How to play.
import { $, $$, app, esc, startTee, icon, linkBody, matchup, navigate, prefs, store } from "./core.js";
import { golfMark, scorecard } from "./scorecard.js";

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

// One worked example runs through the whole guide, and it is a real, valid route:
// Tom Cruise → A Few Good Men → Kevin Bacon → Apollo 13 → Tom Hanks.
// Two movies, so two strokes; on a par 4 that is an eagle (−2).
const EX = { start: "Tom Cruise", target: "Tom Hanks", par: 4 };
const suggest = (title) => `<ul class="mock-suggest"><li>${icon("clapperboard")}<b>${esc(title)}</b></li></ul>`;
const tick = `<div class="actor-step"><span class="icon-btn step-back">${icon("chevron-left")}</span>
  <div class="slot actor grow">${icon("user", "ico")}<span class="fake-input"><span class="type">Kevin Bacon</span></span></div>
  <span class="tick tap">${icon("check")}</span></div>`;
const submit = (on) => `<div class="submit-bar mock-submit"><span class="btn-like">${icon("shuffle")}Shuffle</span><span class="btn-like primary grow${on ? " tap" : ""}">Submit · 2 strokes</span></div>`;
const tile = (ic, name, note, cls = "") => `<div class="d5-tile ${cls}"><span class="mt-icon">${icon(ic)}</span><b>${name}</b><small>${note}</small></div>`;

const SLIDES = [
  {
    title: "Connect the stars",
    text: "Get from the starting actor to the target through movies they've been in. Each hole has a par: the number of strokes to aim for.",
    stage: `<div class="demo d1">${matchup(EX.start, EX.target, EX.par)}</div>`,
  },
  {
    title: "Build your route",
    text: "Type a movie and pick it from the list. Tap Add actor and confirm with the tick. When the target was in that movie, tap Hit target, then Submit.",
    // Four snapshots of the real screen, shown in turn: each has its own stroke count.
    stage: `<div class="demo mock d2"><div class="layers">
      <div class="layer P1">${bar(EX.par, 0, 0)}<ol class="route">${start(EX.start)}
        <li><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot("A Few Good Men")}${suggest("A Few Good Men")}${choice("actor")}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P2">${bar(EX.par, 0, 0)}<ol class="route">${start(EX.start)}
        <li><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot("A Few Good Men")}${tick}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P3">${bar(EX.par, 1, 1)}<ol class="route">${start(EX.start)}<li>${link(1, "A Few Good Men", "Kevin Bacon")}</li>
        <li><div class="r-draft"><span class="r-num now">2</span><div class="r-body">${movieSlot("Apollo 13")}${suggest("Apollo 13")}${choice("target")}</div></div></li>${endFlag()}</ol></div>
      <div class="layer P4">${bar(EX.par, 2, 2)}<ol class="route">${start(EX.start)}<li>${link(1, "A Few Good Men", "Kevin Bacon")}</li>
        <li>${link(2, "Apollo 13", EX.target, true)}</li>${endFlag("Route complete · 2 strokes")}</ol>${submit(true)}</div>
    </div></div>`,
  },
  {
    title: "Beat the par",
    text: "Every movie is one stroke. Two strokes on a par 4 is an eagle, two under par. Fewest strokes over the round wins: your gross score. With a 6° Handicap (up to 28), your net score is gross minus your handicap strokes.",
    stage: `<div class="demo d3">
      ${bar(EX.par, 2, 2)}
      <div class="d4-terms"><span>${golfMark(1, 4)}Hole in one</span><span>${golfMark(2, 4)}Eagle −2</span><span>${golfMark(3, 4)}Birdie −1</span><span>${golfMark(4, 4)}Par</span><span>${golfMark(5, 4)}Bogey +1</span></div>
      ${scorecard({
        total: 3,
        coursePar: 13,
        holes: [
          { number: 1, par: 4 },
          { number: 2, par: 5 },
          { number: 3, par: 4 },
        ],
        current: null,
        showPositions: false,
        players: [{ name: "You", rank: 1, holes: [2, 4, 5], strokes: 11, toPar: -2, me: true }],
      })}
    </div>`,
  },
  {
    title: "Challenge your friends",
    text: "Play a live round together, send a course for friends to play in their own time, or share any challenge with a link.",
    stage: `<div class="demo d6">
      <div class="d6-mode"><span class="cc-icon">${icon("radio")}</span><div><b>Live round</b><small>Same hole, same time</small></div></div>
      <div class="phones">
        ${["Ava", "Sam", "Leo"].map((n, i) => `<div class="phone p${i + 1}"><small>${n}</small><b>${[2, 4, 3][i]}</b><span>strokes</span></div>`).join("")}
      </div>
      <div class="d6-mode"><span class="cc-icon">${icon("map")}</span><div><b>Course challenge</b><small>Same course, any time, one leaderboard</small></div></div>
      <div class="d6-mode"><span class="cc-icon">${icon("share-2")}</span><div><b>Share a challenge</b><small>Your score, never your route</small></div></div>
    </div>`,
  },
  {
    title: "Choose your game",
    text: "Pick a mode, then set the difficulty, actor categories and an optional timer. In a group, play stroke play (total strokes) or match play (hole by hole).",
    stage: `<div class="demo d5">
      <div class="d5-grid">
        ${tile("zap", "Practice", "Play a single hole")}
        ${tile("flag", "Solo Round", "9 or 18 holes")}
        ${tile("trophy", "Official Courses", "Themed courses, any time", "gold")}
        ${tile("calendar-days", "Daily", "Same pair for everyone")}
        ${tile("medal", "Weekly", "A new course each week", "gold")}
        ${tile("users", "With friends", "Live or any time")}
      </div>
      <div class="d5-opts"><span>Easy · Medium · Hard</span><span>Categories</span><span>${icon("timer")}Timer</span><span>Stroke play</span><span>${icon("swords")}Match play</span></div>
    </div>`,
  },
];

export function onboardingScreen(first = false) {
  const finish = () => {
    store.set("onboarded", true);
    navigate("/", true);
  };
  app.innerHTML = `<section class="onboarding" aria-roledescription="carousel" aria-label="How to play">
    <header class="topbar ob-top">
      <div class="tb-left"><span class="brand-mark"><img src="/img/mark.webp" alt="" width="30" height="30"></span></div>
      <div class="tb-center"><span class="tb-title">How to play</span></div>
      <div class="tb-right"><button class="small-btn ghost" id="ob-skip">${first ? "Skip" : `${icon("house")}Home`}</button></div>
    </header>
    <div class="carousel" id="carousel" tabindex="0">
      ${SLIDES.map(
        (s, i) => `<article class="slide${i === 0 ? " active" : ""}" aria-roledescription="slide" aria-label="${i + 1} of ${SLIDES.length}">
          <div class="stage">${s.stage}</div>
          <div class="slide-text"><h2>${esc(s.title)}</h2><p>${esc(s.text)}</p>
          ${i === SLIDES.length - 1 ? `<button class="primary big lets-play" id="ob-play">Let's Play</button>` : ""}</div>
        </article>`,
      ).join("")}
    </div>
    <footer class="ob-nav">
      <button class="small-btn ghost" id="ob-back" aria-label="Previous">${icon("chevron-left")}Back</button>
      <div class="dots" role="tablist">${SLIDES.map((_, i) => `<button class="dot-btn" data-go="${i}" role="tab" aria-label="Slide ${i + 1}"></button>`).join("")}</div>
      <button class="small-btn primary" id="ob-next">Next${icon("chevron-right")}</button>
    </footer>
  </section>`;

  const track = $("#carousel");
  const slides = $$(".slide", track);
  let index = 0;
  const go = (i) => {
    i = Math.max(0, Math.min(SLIDES.length - 1, i));
    track.scrollTo({ left: i * track.clientWidth, behavior: prefs.calm ? "auto" : "smooth" });
    setActive(i);
  };
  const setActive = (i) => {
    if (i === index && slides[i].classList.contains("active")) return update();
    index = i;
    // Restart the slide's demo each time it comes into view.
    slides.forEach((s, j) => s.classList.toggle("active", j === i));
    update();
  };
  const update = () => {
    if (!$("#ob-back")) return; // the guide was closed (a late scroll event)
    $$(".dot-btn").forEach((d, j) => d.setAttribute("aria-selected", String(j === index)));
    $("#ob-back").disabled = index === 0;
    $("#ob-next").hidden = index === SLIDES.length - 1;
    // Reaching the last slide counts as having watched the guide.
    if (index === SLIDES.length - 1) store.set("howSeen", true);
  };
  let raf = 0;
  track.addEventListener("scroll", () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => setActive(Math.round(track.scrollLeft / track.clientWidth)));
  });
  track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") go(index + 1);
    if (e.key === "ArrowLeft") go(index - 1);
  });
  $("#ob-next").addEventListener("click", () => go(index + 1));
  $("#ob-back").addEventListener("click", () => go(index - 1));
  $$(".dot-btn").forEach((d) => d.addEventListener("click", () => go(Number(d.dataset.go))));
  $("#ob-skip").addEventListener("click", finish);
  $("#ob-play").addEventListener("click", finish);
  update();
}
