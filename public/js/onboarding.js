// The swipeable "How to play" tutorial. Each slide shows one idea with a
// small animated demo built from the same pieces as the real game. Shown
// once to new players (they can skip), and any time from How to play.
import { $, $$, app, avatar, esc, navigate, prefs, store } from "./core.js";

const card = (name, cls = "") =>
  `<div class="actor-card mini ${cls}">${avatar(name, "md")}<span class="name">${esc(name)}</span></div>`;
const movie = (title, cls = "") => `<span class="ch movie ${cls}">${esc(title)}</span>`;
const actor = (name, cls = "") => `<span class="ch actor ${cls}">${esc(name)}</span>`;

const SLIDES = [
  {
    title: "Connect the stars",
    text: "Connect two actors through the movies they've appeared in.",
    stage: `<div class="demo d1">
      ${card("Tom Hanks")}
      <div class="d1-link" aria-hidden="true"><i></i><i></i><i></i><b>?</b></div>
      ${card("Kevin Bacon", "target")}
    </div>`,
  },
  {
    title: "Build your links",
    text: "Each shared movie counts as one stroke.",
    stage: `<div class="demo d2">
      <div class="d2-row">${actor("Tom Hanks")}<span class="ch-arrow">›</span>${movie("Apollo 13", "slide-in")}<span class="ch-arrow">›</span>${actor("Kevin Bacon", "goal fade-in")}</div>
      <div class="d2-counter"><span class="from">0</span><span class="to">1</span><small>stroke</small></div>
    </div>`,
  },
  {
    title: "Find the shortest route",
    text: "Use as few connections as possible.",
    stage: `<div class="demo d3">
      <div class="d3-chain">
        ${actor("Tom Cruise")}
        <span class="d3-step s1">${movie("A Few Good Men")}<em>1</em></span>
        ${actor("Kevin Bacon", "s1b")}
        <span class="d3-step s2">${movie("Apollo 13")}<em>2</em></span>
        ${actor("⛳ Tom Hanks", "goal s2b")}
      </div>
      <div class="d3-total">2 strokes</div>
    </div>`,
  },
  {
    title: "Beat the par",
    text: "Fewer strokes. Better scores.",
    stage: `<div class="demo d4">
      <div class="d4-card"><span>Par <b>6</b></span><span>You <b>4</b></span></div>
      <div class="d4-stamp"><b>EAGLE</b><span>−2</span></div>
      <div class="d4-terms"><span class="t good"><span class="gm birdie">5</span>Birdie −1</span><span class="t great"><span class="gm eagle">4</span>Eagle −2</span><span class="t over"><span class="gm bogey">7</span>Bogey +1</span></div>
    </div>`,
  },
  {
    title: "Play a round",
    text: "Play 9 or 18 holes. Every stroke counts.",
    stage: `<div class="demo d5">
      <div class="d5-holes">
        <div class="d5-hole h1"><small>Hole 1</small>${actor("Meryl Streep")}<span class="ch-arrow">›</span>${actor("Tom Hanks", "pass")}</div>
        <div class="d5-hole h2"><small>Hole 2</small>${actor("Tom Hanks", "pass")}<span class="ch-arrow">›</span>${actor("Zendaya")}</div>
      </div>
      <table class="gc-table mini-card"><tr class="gc-hole"><th class="name">Hole</th><th>1</th><th>2</th><th>3</th><th>4</th><th class="tot">Tot</th></tr>
        <tr class="gc-par"><td class="name">Par</td><td>6</td><td>5</td><td>6</td><td>7</td><td class="tot">24</td></tr>
        <tr><td class="name">You</td><td class="f f1"><span class="gm birdie">5</span></td><td class="f f2"><span class="gm par">5</span></td><td class="f f3"><span class="gm eagle">4</span></td><td class="f f4"><span class="gm bogey">8</span></td><td class="tot f f5">22</td></tr></table>
    </div>`,
  },
  {
    title: "Challenge your friends",
    text: "Same actors. Different routes. Lowest score wins.",
    stage: `<div class="demo d6">
      <div class="phones">
        ${["Ava", "Sam", "Leo"].map((n, i) => `<div class="phone p${i + 1}"><small>${n}</small><b>${[3, 5, 4][i]}</b><span>strokes</span></div>`).join("")}
      </div>
      <ol class="d6-board"><li class="first"><span>🏆 Ava</span><b>3</b></li><li><span>Leo</span><b>4</b></li><li><span>Sam</span><b>5</b></li></ol>
    </div>`,
  },
];

export function onboardingScreen(first = false) {
  const finish = () => {
    store.set("onboarded", true);
    navigate("/", true);
  };
  app.innerHTML = `<section class="onboarding" aria-roledescription="carousel" aria-label="How to play">
    <header class="ob-top">
      <img src="/img/mark.webp" alt="" width="32" height="32">
      <span class="muted small">How to play</span>
      <button class="small-btn ghost" id="ob-skip">${first ? "Skip" : "Close"}</button>
    </header>
    <div class="carousel" id="carousel" tabindex="0">
      ${SLIDES.map(
        (s, i) => `<article class="slide${i === 0 ? " active" : ""}" aria-roledescription="slide" aria-label="${i + 1} of ${SLIDES.length}">
          <div class="stage">${s.stage}</div>
          <h2>${esc(s.title)}</h2>
          <p>${esc(s.text)}</p>
          ${i === SLIDES.length - 1 ? `<button class="primary big lets-play" id="ob-play">Let's Play</button>` : ""}
        </article>`,
      ).join("")}
    </div>
    <footer class="ob-nav">
      <button class="small-btn ghost" id="ob-back" aria-label="Previous">‹ Back</button>
      <div class="dots" role="tablist">${SLIDES.map((_, i) => `<button class="dot-btn" data-go="${i}" role="tab" aria-label="Slide ${i + 1}"></button>`).join("")}</div>
      <button class="small-btn primary" id="ob-next">Next ›</button>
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
