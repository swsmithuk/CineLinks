// The swipeable "How to play" tutorial. Each slide is a small, animated
// copy of the real game screen (same cards, progress bar, route rows,
// buttons and scorecard), so players recognise it the moment they start.
// Shown once to new players, and any time from How to play.
import { $, $$, app, avatar, esc, icon, linkBody, matchup, navigate, prefs, store } from "./core.js";
import { golfMark, scorecard } from "./scorecard.js";

/** The hole-progress bar, as in play. `from`/`to` animate the stroke count. */
const bar = (par, from, to, extra = "") => `<div class="holebar mock-bar">
  <div class="hb-main">
    <div class="hb-strokes"><b class="cnt"><span class="c-from">${from}</span><span class="c-to">${to}</span></b><span>strokes</span></div>
    <div class="hb-track">${Array.from({ length: par }, (_, i) => `<i class="${i < from ? "on" : i < to ? "fill" : ""}"></i>`).join("")}</div>
    <div class="hb-par"><b>${par}</b><span>par</span></div>${extra}
  </div></div>`;

const start = (name) => `<li class="r-node r-start">${avatar(name, "sm start")}<span class="r-who"><small>Start</small><b>${esc(name)}</b></span></li>`;
const link = (n, movie, actor, goal = false) => `<div class="r-link${goal ? " goal" : ""}"><span class="r-num">${n}</span>
  <div class="r-body"><div class="r-chips">${linkBody(movie, actor, goal)}</div></div></div>`;
const movieSlot = (text, typed = true) => `<div class="slot movie">${icon("clapperboard", "ico")}<span class="fake-input">${
  typed ? `<span class="type">${esc(text)}</span>` : `<span class="ph">${esc(text)}</span>`
}</span></div>`;
const choice = (tap) => `<div class="choice"><span class="btn-like${tap === "actor" ? " tap" : ""}">${icon("user-plus")}<span>Add actor</span></span>
  <span class="btn-like${tap === "target" ? " tap" : ""}">${icon("flag")}<span>Hit target</span></span></div>`;
const endFlag = (text = "", tag = "li") =>
  `<${tag} class="r-node r-end${text ? " reached" : ""}"><span class="end-flag">${icon("flag")}</span>${text ? `<span class="r-who"><b>${text}</b></span>` : ""}</${tag}>`;

const SLIDES = [
  {
    title: "Connect the stars",
    text: "Link the starting actor to the target through movies they've been in.",
    stage: `<div class="demo d1">${matchup("Tom Hanks", "Kevin Bacon", 6)}</div>`,
  },
  {
    title: "Build your links",
    text: "Type a movie, tap Add actor, then confirm with the tick. Each movie is one stroke.",
    stage: `<div class="demo mock d2">
      ${bar(6, 0, 1)}
      <ol class="route">
        ${start("Tom Hanks")}
        <li class="layers">
          <div class="layer L1"><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot("Apollo 13")}${choice("actor")}</div></div></div>
          <div class="layer L2"><div class="r-draft"><span class="r-num now">1</span><div class="r-body">${movieSlot("Apollo 13", true)}
            <div class="actor-step"><span class="icon-btn step-back">${icon("chevron-left")}</span>
              <div class="slot actor grow">${icon("user", "ico")}<span class="fake-input"><span class="type">Kevin Bacon</span></span></div>
              <span class="tick tap">${icon("check")}</span></div></div></div></div>
          <div class="layer L3">${link(1, "Apollo 13", "Kevin Bacon")}
            <div class="r-draft"><span class="r-num now">2</span><div class="r-body">${movieSlot("Add movie", false)}</div></div></div>
        </li>
        ${endFlag()}
      </ol>
    </div>`,
  },
  {
    title: "Hit the target",
    text: "When the target was in your movie too, tap Hit target. Then submit.",
    stage: `<div class="demo mock d3">
      ${bar(6, 1, 2)}
      <ol class="route">
        ${start("Tom Cruise")}
        <li>${link(1, "A Few Good Men", "Kevin Bacon")}</li>
        <li class="layers">
          <div class="layer L1"><div class="r-draft"><span class="r-num now">2</span><div class="r-body">${movieSlot("Apollo 13")}${choice("target")}</div></div></div>
          <div class="layer L2">${link(2, "Apollo 13", "Tom Hanks", true)}</div>
        </li>
        <li class="layers end-layers">
          <div class="layer L1"></div>
          <div class="layer L2">${endFlag("Route complete · 2 strokes", "div")}</div>
        </li>
      </ol>
      <div class="submit-bar mock-submit"><span class="give-up">Give up</span><span class="btn-like primary grow">Submit · 2 strokes</span></div>
    </div>`,
  },
  {
    title: "Beat the par",
    text: "Fewer strokes, better score. Every hole has a par.",
    stage: `<div class="demo d4">
      ${bar(6, 4, 4)}
      <div class="result-hero tier-great mini-hero"><div class="eyebrow">Hole 1 · Par 6</div><div class="rh-name">Eagle</div>
        <div class="rh-line"><span class="rh-strokes"><b>4</b> strokes</span><span class="rh-topar under">−2</span></div></div>
      <div class="d4-terms"><span>${golfMark(5, 6)}Birdie −1</span><span>${golfMark(4, 6)}Eagle −2</span><span>${golfMark(7, 6)}Bogey +1</span></div>
    </div>`,
  },
  {
    title: "Play a round",
    text: "9 or 18 holes. Each hole starts where the last one finished.",
    stage: `<div class="demo d5">${scorecard({
      total: 4,
      coursePar: 24,
      holes: [
        { number: 1, par: 6 },
        { number: 2, par: 5 },
        { number: 3, par: 6 },
        { number: 4, par: 7 },
      ],
      current: 4,
      showPositions: false,
      players: [{ name: "You", rank: 1, holes: [5, 5, 4, null], strokes: 14, toPar: -3, me: true }],
    })}</div>`,
  },
  {
    title: "Challenge your friends",
    text: "Play a Live Round together, or send a Course Challenge for friends to play in their own time.",
    stage: `<div class="demo d6">
      <div class="d6-mode"><span class="cc-icon">${icon("radio")}</span><div><b>Live Round</b><small>Same hole, same time</small></div></div>
      <div class="phones">
        ${["Ava", "Sam", "Leo"].map((n, i) => `<div class="phone p${i + 1}"><small>${n}</small><b>${[3, 5, 4][i]}</b><span>strokes</span></div>`).join("")}
      </div>
      <div class="d6-mode"><span class="cc-icon">${icon("map")}</span><div><b>Course Challenge</b><small>Same course, any time</small></div></div>
      <ol class="d6-board"><li class="first"><span>${icon("trophy")}Ava</span><b>48 <em class="under">−2</em></b></li><li><span>Leo</span><b>51 <em class="over">+1</em></b></li><li><span>Sam</span><b>55 <em class="over">+5</em></b></li></ol>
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
