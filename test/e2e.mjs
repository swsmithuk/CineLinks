// End-to-end test: separate browser sessions play real games against a
// running server (wrangler dev locally, or the deployed site).
//   BASE=http://127.0.0.1:8787 node test/e2e.mjs
//   BASE=https://sixtothepin.example.workers.dev node test/e2e.mjs
// SHOTS=dir saves phone-sized screenshots of each screen.
// QUICK=1 skips the slow checks (timer, 18 holes, the one-minute away-player close, host claim).
// ONLY=daily,layouts runs just those suites.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const SHOTS = process.env.SHOTS;
const QUICK = process.env.QUICK === "1";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch();
const phone = { ...devices["iPhone 13"], deviceScaleFactor: 1 };
const errors = [];
const open = [];

/** A separate device (own storage). Onboarding is marked as seen unless fresh=true. */
async function player(label, { fresh = false, viewport, desktop = false } = {}) {
  const opts = desktop ? { viewport: viewport ?? { width: 1280, height: 800 } } : { ...phone, ...(viewport ? { viewport } : {}) };
  const ctx = await browser.newContext(opts);
  // Returning players: the onboarding and first practice hole are behind them (fresh players see both).
  if (!fresh) await ctx.addInitScript(() => (localStorage.setItem("cinelinks:onboarded", "true"), localStorage.setItem("cinelinks:fp:done", "true")));
  // Capture shares instead of opening the system share sheet.
  await ctx.addInitScript(() => {
    navigator.share = async (d) => { window.__shared = [d.text, d.url].filter(Boolean).join("\n"); };
  });
  const page = await ctx.newPage();
  open.push({ page, label });
  page.on("pageerror", (e) => errors.push(`${label}: ${e.message}${process.env.STACKS ? "\n" + e.stack : ""}`));
  page.on("console", (m) => m.type() === "error" && !/WebSocket|Failed to load resource/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  return { ctx, page, label };
}
const toParText = (d) => (d === 0 ? "E" : d > 0 ? `+${d}` : `−${-d}`);
const shot = async (p, name, full = true) => SHOTS && p.page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: full });
const text = (p, sel) => p.page.locator(sel).first().innerText();
// Actor cards show given names over surnames; the full name is the text with spaces.
const cardName = async (p, sel) => (await p.page.locator(sel).first().textContent()).replace(/\s+/g, " ").trim();
const target = (p) => cardName(p, ".matchup .actor-card.target .name");
const start = (p) => cardName(p, ".matchup .actor-card:not(.target) .name");
const step = (msg) => console.log("  ✓", msg);
const count = (p, sel) => p.page.locator(sel).count();
const topbarHas = (p, re) => p.page.waitForFunction((src) => new RegExp(src).test(document.querySelector(".topbar")?.innerText || ""), re.source);

// ---------- Route builder helpers ----------
async function addLink(p, movie, actor) {
  await p.page.fill("#d-movie", movie);
  await p.page.click("#add-actor");
  await p.page.fill("#d-actor", actor);
  await p.page.click("#add-link");
  await p.page.waitForSelector("#d-movie");
}
async function finishWith(p, movie) {
  await p.page.fill("#d-movie", movie);
  await p.page.click("[data-act=finishDraft]");
  await p.page.waitForSelector("#complete-banner");
}
/** Build a complete route of n strokes: n-1 links to co-stars, then the target. */
async function buildRoute(p, n) {
  await p.page.waitForSelector("#d-movie");
  for (let i = 1; i < n; i++) await addLink(p, `${p.label} Film ${i}`, `${p.label} Costar ${i}`);
  await finishWith(p, `${p.label} Film ${n}`);
  // One segment per stroke up to par; strokes past par add red segments and a +N tag.
  const par = Number(await text(p, ".hb-par b"));
  assert.equal(await count(p, "#pips i"), Math.max(par, n));
  assert.equal(await count(p, "#pips i.over"), Math.max(0, n - par));
  assert.equal(await count(p, "#pips .over-tag"), n > par ? 1 : 0);
}
/** Submit without waiting for a score (Pass & Play hides it). */
async function submitRouteNoWait(p, n) {
  await buildRoute(p, n);
  await p.page.click("#submit-route");
}
async function submitRoute(p, n) {
  await buildRoute(p, n);
  assert.match(await text(p, "#submit-route"), new RegExp(`Submit · ${n} stroke`));
  await p.page.click("#submit-route");
  await p.page.waitForSelector(".big-score, .result-hero");
}

// ---------- 1. Onboarding, Quick Play and the builder ----------
async function onboardingAndQuickPlay() {
  console.log("Onboarding, then instant Quick Play and the route builder");
  const p = await player("Q", { fresh: true });
  // Never forced: a new player lands on Home, with How to play offered.
  await p.page.goto(BASE + "/");
  await p.page.waitForSelector(".modes");
  assert.equal(await count(p, "#carousel"), 0);
  await p.page.waitForSelector("#daily-tile");
  await shot(p, "03-home", false);
  assert.match(await text(p, ".tagline"), /Connect the stars\. Beat the par\./);
  // The hub lists only the guides that exist, plus a practice hole.
  await p.page.click("#how-to-play");
  await p.page.waitForSelector(".how-cards");
  // Intro, three numbered guides of equal height, then the practice hole (unnumbered, primary).
  assert.match(await text(p, ".how-intro"), /Easy to learn\. Challenging to master\.[\s\S]*60 seconds/);
  assert.deepEqual(await p.page.$$eval(".how-card", (els) => els.map((e) => `${e.querySelector(".how-num").textContent} ${e.querySelector(".dt-icon").textContent.trim()} ${e.querySelector(".dt-text b").textContent}`)), ["1 The basics Learn the game", "2 Game formats Explore the game", "3 Player progression Build your career"]);
  assert.equal(await count(p, ".how-topics"), 0, "no topic pills on the hub");
  assert.equal(new Set(await p.page.$$eval(".how-card", (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)))).size, 1, "guide cards share one height");
  assert.match(await text(p, "#how-practice"), /Try a practice hole/);
  assert.equal(await count(p, "#how-practice .how-num"), 0);
  await p.page.click("[data-guide=learn]");
  await p.page.waitForSelector("#carousel");
  await shot(p, "01-onboarding-1", false);
  assert.deepEqual(await p.page.$$eval(".slide h2", (els) => els.map((e) => e.textContent)), ["Connect the stars", "Make your connections", "Beat the par", "Scores have names"]);
  // One verified example throughout: Tom Hanks → Catch Me If You Can → Leonardo DiCaprio → Once Upon a Time in Hollywood → Brad Pitt, 2 strokes on par 4.
  for (const i of [1, 2]) {
    const t = await p.page.$eval(`.slide:nth-child(${i})`, (e) => e.textContent);
    for (const w of ["Tom Hanks", "Catch Me If You Can", "Leonardo DiCaprio", "Once Upon a Time in Hollywood", "Brad Pitt", "2 strokes"]) assert.ok(t.includes(w), `${i}: ${w}`);
  }
  assert.match(await text(p, ".slide:nth-child(1) .par-chip"), /Par\s*4/i);
  // Callouts sit with the controls they explain: Add actor, the tick, Hit target, Submit (steps 1 to 5).
  assert.equal(await count(p, ".slide:nth-child(2) .co"), 4);
  assert.match(await p.page.$eval(".slide:nth-child(2) .d2", (e) => e.textContent), /1Find a movie with Tom Hanks[\s\S]*Add actor[\s\S]*2Pick a co-star[\s\S]*3This movie has Leonardo DiCaprio and Brad Pitt[\s\S]*4So tap Hit target[\s\S]*5Submit your connection/);
  const active = (i) => p.page.waitForFunction((i) => document.querySelectorAll(".slide")[i].classList.contains("active"), i);
  assert.match(await text(p, ".slide.active .ob-step"), /^Learn the game · 1 of 4$/i);
  assert.equal(await count(p, ".ob-progress i.on"), 1);
  await p.page.click("#ob-next");
  await active(1);
  assert.equal(await count(p, ".ob-progress i.on"), 2);
  // Swipe: scroll the carousel by a screen, as a finger would.
  await p.page.evaluate(() => { const c = document.querySelector("#carousel"); c.scrollTo({ left: c.clientWidth * 2, behavior: "instant" }); });
  await active(2);
  await p.page.click("#ob-back");
  await active(1);
  await p.page.click('.dot-btn[data-go="3"]');
  await active(3);
  // Score names, from a hole in one to a double bogey, on a par 5.
  assert.match(await text(p, ".slide:nth-child(4)"), /special names[\s\S]*Hole in one[\s\S]*Albatross[\s\S]*−3[\s\S]*Eagle[\s\S]*Birdie[\s\S]*Par[\s\S]*Bogey[\s\S]*Double bogey[\s\S]*\+2[\s\S]*Lower is always better/);
  assert.equal(await count(p, ".slide:nth-child(4) .d4-names .gm"), 7);
  await p.page.waitForFunction(() => document.querySelector("#ob-next").hidden, null, { timeout: 5000 }).catch(() => assert.fail("no Next on the last screen"));
  // Mobile: every screen fits without sideways scroll, and Back/Next stay on screen.
  assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".ob-nav").getBoundingClientRect().bottom <= innerHeight + 1));
  await shot(p, "02-onboarding-5", false);
  // The How to play menu button returns to the hub; the Home button leaves at any time.
  assert.match(await text(p, "#ob-menu"), /How to play/);
  await p.page.click("#ob-menu");
  await p.page.waitForSelector(".how-cards");
  await p.page.goto(BASE + "/how/learn");
  await p.page.waitForSelector("#carousel");
  await p.page.click(".topbar a[href='/']");
  await p.page.waitForSelector(".modes");
  await p.page.goto(BASE + "/how/nothing");
  await p.page.waitForSelector(".how-cards");
  // The last screen's button starts a practice hole.
  await p.page.goto(BASE + "/how/learn");
  await p.page.click('.dot-btn[data-go="3"]');
  await p.page.click("#ob-play");
  // A fresh player's practice starts with the first-practice screen (checked in full below).
  await p.page.waitForSelector(".first-practice #start-quick");
  await p.page.evaluate(() => localStorage.setItem("cinelinks:fp:done", "true"));
  await p.page.goto(BASE + "/");
  await p.page.waitForSelector(".modes");
  // Explore the game: six topics, each openable on its own from the hub, each linking to its game section.
  await p.page.goto(BASE + "/how");
  await p.page.goto(BASE + "/how/explore/tour");
  await p.page.waitForFunction(() => document.querySelector(".slide.active h2")?.textContent === "The 6° Tour");
  assert.deepEqual(await p.page.$$eval(".slide h2", (els) => els.map((e) => e.textContent)), ["Daily Challenge", "Weekly Challenge", "The 6° Tour", "Official Courses", "Create your own course", "Practice and Solo Rounds", "Play with Friends"]);
  assert.match(await text(p, ".slide.active"), /3 of 7[\s\S]*4 Majors[\s\S]*Annual Championships[\s\S]*Special Events[\s\S]*handicap winners/i);
  assert.equal(await count(p, ".ob-progress i.on"), 3);
  assert.deepEqual(await p.page.$$eval(".slide .ex-go", (els) => els.map((e) => e.getAttribute("href"))), ["/daily", "/leaderboards", "/tour", "/official", "/courses/mine", "/quick", "/golf", "/friends", "/clubhouse"]);
  assert.match(await p.page.$eval(".slide:nth-child(1)", (e) => e.textContent), /5:00[\s\S]*Screen Test[\s\S]*Easy, Standard or Expert/);
  assert.ok(await p.page.evaluate(() => [...document.querySelectorAll(".slide")].every((s) => s.scrollWidth <= s.clientWidth + 1) && document.documentElement.scrollWidth <= innerWidth && document.querySelector(".ob-nav").getBoundingClientRect().bottom <= innerHeight + 1), "Explore screens: no sideways scroll, Back and Next on screen (longer text scrolls inside the slide)");
  await p.page.click(".slide.active .ex-go");
  await p.page.waitForURL(/\/tour$/);
  // Build your career: five topics; the share card is drawn by the real renderer; guests here have no accounts, so no Sign up.
  await p.page.goto(BASE + "/how/career/handicap");
  await p.page.waitForFunction(() => document.querySelector(".slide.active h2")?.textContent === "Your 6° Handicap");
  assert.deepEqual(await p.page.$$eval(".slide h2", (els) => els.map((e) => e.textContent)), ["Make every round count", "Rise through the ranks", "Your 6° Handicap", "Perfect Connections", "Better together"]);
  assert.match(await text(p, ".slide.active"), /28\.0[\s\S]*Scratch[\s\S]*\+1\.3[\s\S]*Alice[\s\S]*42[\s\S]*41[\s\S]*Champion[\s\S]*Aisha[\s\S]*46[\s\S]*40[\s\S]*Handicap Winner[\s\S]*Daily and Weekly are always gross/);
  assert.equal(await count(p, ".cr-ladder .lv-badge"), 10);
  assert.match(await text(p, ".cr-ladder"), /The Extra[\s\S]*Screen Legend/);
  await p.page.waitForSelector("#how-card img");
  assert.equal(await count(p, "#how-signup"), 0);
  assert.deepEqual(await p.page.$$eval(".slide .ex-go", (els) => els.map((e) => e.getAttribute("href"))).then((h) => h.slice(-2)), ["/points#how", "/points#how"]);
  assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".ob-nav").getBoundingClientRect().bottom <= innerHeight + 1), "Career screens: no sideways scroll; Back and Next stay on screen (taller screens scroll inside)");
  await p.page.click('.dot-btn[data-go="3"]');
  await p.page.locator("#how-start").scrollIntoViewIfNeeded();
  await p.page.click("#how-start");
  await p.page.waitForSelector(".modes");
  await p.page.goto(BASE + "/");
  await p.page.waitForSelector(".modes");
  step("How to play: hub (only live guides), Learn the game in 3 screens with one verified example, progress, Next, swipe, Back, dots, Skip, Home, practice hole; never forced");

  // Quick Play (Practice): a short setup (Medium, All actors, 3 minutes a hole for new players), no name needed.
  await p.page.click("[data-home=quick]");
  await p.page.waitForSelector("#start-quick");
  assert.equal(await text(p, ".tb-title"), "Practice", "shown as Practice; /quick and stored games unchanged");
  await p.page.waitForSelector("[data-seg=difficulty] [data-value=medium][aria-pressed=true]");
  await p.page.waitForSelector("[data-seg=timer] [data-value='180'][aria-pressed=true]");
  assert.deepEqual(await p.page.$$eval("[data-seg=timer] [data-value]", (b) => b.map((x) => x.dataset.value)), ["0", "60", "120", "180", "300"], "Practice: untimed, 1, 2, 3 or 5 minutes");
  // Untimed from here on (remembered), so the rest of this walk-through is unchanged.
  await p.page.click("[data-seg=timer] [data-value='0']");
  assert.equal(await p.page.inputValue("#setup-category"), "all");
  const cats = await p.page.$$eval("#setup-category option", (o) => o.map((x) => x.value));
  assert.ok(cats.includes("classic") && cats.includes("modern"), "categories with enough actors are offered");
  await p.page.selectOption("#setup-category", "modern");
  await shot(p, "02a-quick-setup", false);
  await p.page.click("#start-quick");
  await p.page.waitForSelector("#d-movie");
  await topbarHas(p, /Challenge 1/);
  assert.equal(await text(p, "#stroke-count"), "0");
  assert.ok(await p.page.isDisabled("#submit-route"));
  assert.equal(await p.page.getAttribute("#d-movie", "placeholder"), "Add movie");
  assert.equal(await count(p, ".r-draft"), 1, "one empty connection to start");
  step("Quick Play started instantly with one empty connection, no name asked");

  // Shuffle before the first connection (no prompt, same settings); Skip once one is started.
  assert.equal(await count(p, "[data-act=giveUp]"), 0, "solo Quick Play has no Give up");
  const pair = async () => (await text(p, "#matchup")).replace(/\s+/g, " ");
  const before = await pair();
  await p.page.click("[data-act=swapPair]:has-text('Shuffle')");
  await p.page.waitForFunction((b) => document.querySelector("#matchup")?.innerText.replace(/\s+/g, " ") !== b, before);
  await topbarHas(p, /Challenge 1/);
  await p.page.fill("#d-movie", "Film S");
  await p.page.waitForSelector("[data-act=swapPair]:has-text('Skip')");
  const shuffled = await pair();
  await p.page.click("[data-act=swapPair]");
  await p.page.click("#m-ok");
  await p.page.waitForFunction((b) => document.querySelector("#matchup")?.innerText.replace(/\s+/g, " ") !== b, shuffled);
  await p.page.waitForSelector("[data-act=swapPair]:has-text('Shuffle')");
  assert.equal(await p.page.inputValue("#d-movie"), "", "the new pair starts empty");
  const st = await p.page.evaluate(() => JSON.parse(localStorage.getItem("cinelinks:stats") || "{}"));
  assert.equal(st.skips, 1);
  assert.ok(!st.holes, "skipped pairs are not holes, completions or XP");
  step("Shuffle before a connection, Skip after (confirmed, counted apart, no score); no Give up in solo Quick Play");

  // Add actor / Hit target appear once a movie is typed.
  assert.ok(await p.page.locator("#draft-next").isHidden());
  await p.page.fill("#d-movie", "Film A");
  await p.page.waitForSelector("#draft-next:visible");
  assert.equal(await count(p, "#d-actor"), 0, "no actor box until Add actor");
  assert.ok(!/verified/i.test(await p.page.innerText("body")), "no verification wording");
  const [a, b] = await Promise.all(["#add-actor", "#hit-target"].map((s) => p.page.locator(s).boundingBox()));
  assert.ok(a.x < b.x && Math.abs(a.width - b.width) < 2, "Add actor left, Hit target right, equal widths");
  // Add actor: the actor box replaces the bar and takes focus; the tick waits for text.
  await p.page.click("#add-actor");
  await p.page.waitForSelector("#d-actor");
  assert.equal(await count(p, "#hit-target"), 0);
  assert.equal(await p.page.evaluate(() => document.activeElement?.id), "d-actor");
  assert.ok(await p.page.isDisabled("#add-link"));
  // Cancel (Escape) goes back to the two choices, keeping the movie.
  await p.page.keyboard.press("Escape");
  await p.page.waitForSelector("#hit-target");
  assert.equal(await p.page.inputValue("#d-movie"), "Film A");
  await p.page.click("#add-actor");
  await p.page.fill("#d-actor", "Costar A");
  assert.ok(!(await p.page.isDisabled("#add-link")));
  await shot(p, "04a-actor-step", false);
  await p.page.press("#d-actor", "Enter");
  await p.page.waitForFunction(() => document.querySelector("#stroke-count").textContent === "1");
  assert.equal(await count(p, ".r-link"), 1);
  assert.equal(await p.page.inputValue("#d-movie"), "", "next connection offered automatically");
  assert.equal(await p.page.evaluate(() => document.activeElement?.id), "d-movie", "focus moved to the next box");
  await addLink(p, "Film B", "Costar B");
  await addLink(p, "Film C", "Costar C");
  assert.equal(await text(p, "#stroke-count"), "3");
  await shot(p, "04-building");

  // Undo steps back one move at a time; ✕ removes a middle link.
  await p.page.click("[data-act=undoLink]");
  assert.equal(await count(p, ".r-link"), 2);
  assert.equal(await p.page.inputValue("#d-movie"), "Film C");
  assert.equal(await p.page.inputValue("#d-actor"), "Costar C");
  await p.page.click("[data-act=undoLink]"); // back to the two choices
  await p.page.waitForSelector("#hit-target");
  await p.page.click("[data-act=undoLink]"); // clears the draft
  assert.equal(await p.page.inputValue("#d-movie"), "");
  await p.page.click('.r-del[data-i="0"]');
  assert.equal(await count(p, ".r-link"), 1);
  assert.match(await text(p, ".r-link .r-chips"), /Film B/);
  step("add, undo and remove links; counter follows");

  // Edit link 1, then finish by typing the target as the actor.
  await p.page.click('[data-act=editLink][data-i="0"]');
  await p.page.fill("#e-movie", "Film B (edited)");
  await p.page.click("[data-act=saveEdit]");
  assert.match(await text(p, ".r-link .r-chips"), /Film B \(edited\)/);
  const t = await target(p);
  await p.page.fill("#d-movie", "Film Z");
  await p.page.click("#add-actor");
  await p.page.fill("#d-actor", t.toUpperCase());
  await p.page.waitForSelector("#add-link.reaches");
  await p.page.click("#add-link");
  await p.page.waitForSelector("#complete-banner");
  assert.equal(await text(p, "#stroke-count"), "2");
  assert.equal(await count(p, ".result-hero"), 0, "completing never submits by itself");
  await shot(p, "05-complete");
  step("edited a link; typing the target as an actor finished the route (2 strokes)");

  // Undo a target connection: the movie comes back with the two choices.
  await p.page.waitForSelector(".saved-line"); // complete routes are saved to the server
  await p.page.click("[data-act=undoLink]");
  await p.page.waitForSelector("#hit-target");
  assert.equal(await p.page.inputValue("#d-movie"), "Film Z");
  assert.equal(await count(p, "#complete-banner"), 0);
  await p.page.waitForFunction(() => /Submit saved · 2 strokes/.test(document.querySelector("#submit-route").textContent));
  await p.page.click("#hit-target");
  await p.page.waitForSelector("#complete-banner");
  step("undid the target connection, then hit the target again");

  // Shorten: changing link 1's actor to the target cuts the rest.
  await p.page.click('[data-act=editLink][data-i="0"]');
  await p.page.fill("#e-actor", t);
  await p.page.click("[data-act=saveEdit]");
  await p.page.waitForFunction(() => document.querySelector("#stroke-count").textContent === "1");
  assert.match(await text(p, "#submit-route"), /Submit · 1 stroke/);
  step("shortened the route to a hole in one by editing a link");
  await p.page.click("#submit-route");
  await p.page.waitForSelector(".result-hero");
  assert.match(await text(p, ".rh-name"), /Hole in one/);
  await shot(p, "06-hole-in-one");
  step("submitted: result shows 'Hole in one'");

  await p.page.click("[data-act=randomChallenge]");
  await topbarHas(p, /Challenge 2/);
  await submitRoute(p, 4);
  assert.match(await text(p, ".rh-line"), /4/);
  step("challenge 2 played with a 4-stroke route");
  await p.page.click("[data-act=endSession]"); // solo: no confirmation
  await p.page.waitForSelector(".winner");
  step("session finished");

  // Stats and settings.
  await p.page.goto(BASE + "/stats");
  await p.page.waitForSelector(".stats");
  assert.match(await text(p, ".stats"), /2\s*Challenges finished/);
  assert.equal(await count(p, ".badges li.got:has-text('Hole in one')"), 1);
  await shot(p, "07-stats");
  await p.page.click("[data-ui=settings]");
  await p.page.click("label:has(#s-calm)");
  assert.ok(await p.page.evaluate(() => document.documentElement.classList.contains("calm")));
  step("stats recorded both challenges and the hole-in-one badge; calm mode toggles");
  await p.page.goto(BASE + "/quick");
  await p.page.waitForSelector("#start-quick");
  assert.equal(await p.page.inputValue("#setup-category"), "modern");
  step("Quick Play setup remembers the previous choices");
  await p.ctx.close();
}

// ---------- 2. Solo golf ----------
async function soloGolf(holes) {
  console.log(`Solo golf, ${holes} holes`);
  const p = await player(`G${holes}`);
  await p.page.goto(BASE + "/golf");
  await p.page.click(`.hole-pick [data-value=${holes === 9 ? "nine" : "eighteen"}]`);
  await p.page.click("#tee-off");
  let prevTarget = null;
  let total = 0;
  let parTotal = 0;
  for (let h = 1; h <= holes; h++) {
    await topbarHas(p, new RegExp(`Hole ${h}\\b`));
    await p.page.waitForSelector("#d-movie");
    if (prevTarget) assert.equal(await start(p), prevTarget, "each hole starts at the last target");
    prevTarget = await target(p);
    parTotal += Number(await text(p, ".hb-par b"));
    if (h === 2) {
      // The scorecard opens mid-hole without losing the route.
      await addLink(p, "Mid Film", "Mid Costar");
      await p.page.click("[data-act=scorecard]");
      await p.page.waitForSelector("#modal .scorecard tr.cur");
      // Every hole's par from the start; unplayed scores blank; course par apart from the played-so-far line.
      const card = await p.page.$eval("#modal .sc-table", (t) => ({
        pars: [...t.querySelectorAll("tbody tr:not(.sub) .c-par")].map((td) => Number(td.textContent)),
        later: [...t.querySelectorAll("tbody tr:not(.sub)")].slice(2).map((tr) => tr.querySelector(".c-st").textContent).join(""),
        played: [...t.querySelectorAll("tfoot tr.played td")].map((td) => td.textContent.trim()),
        total: [...t.querySelectorAll("tfoot tr.tot td")].map((td) => td.textContent.trim()),
      }));
      assert.equal(card.pars.length, holes);
      assert.ok(card.pars.every((n) => n >= 3), "par shown for every hole");
      assert.equal(card.pars.reduce((a, b) => a + b, 0), holes === 9 ? 50 : 100);
      assert.equal(card.later, "", "unplayed holes have no score");
      assert.deepEqual(card.played, [String(card.pars[0]), "1", toParText(1 - card.pars[0])]);
      assert.deepEqual(card.total, [String(holes === 9 ? 50 : 100), "", ""], "total is the course par; no total score until the round is done");
      await shot(p, `10-golf${holes}-card-midhole`, false);
      await p.page.keyboard.press("Escape");
      await p.page.waitForSelector("#modal", { state: "hidden" });
      assert.equal(await count(p, ".r-link"), 1);
      await p.page.click("[data-act=clearRoute]");
      await p.page.click("#m-ok");
      assert.equal(await count(p, ".r-link"), 0);
    }
    const n = h === 1 ? 1 : (h % 4) + 2;
    total += n;
    await submitRoute(p, n);
    if (h === 1 || h === holes) await shot(p, `11-golf${holes}-hole${h}`);
    const cta = await text(p, ".cta-bar button");
    assert.match(cta, h === holes ? /See final results/ : new RegExp(`Next hole · ${h + 1} of ${holes}`));
    await p.page.click("[data-act=advance]");
  }
  await p.page.waitForSelector(".winner");
  assert.match(await p.page.innerText("body"), new RegExp(`\\b${total}\\b`));
  assert.equal(parTotal, holes === 9 ? 50 : 100);
  await p.page.waitForSelector(".scorecard");
  if (holes === 18) {
    // Front 9 / Back 9 tabs.
    await p.page.click(".sc-tabs label.f");
    assert.ok(await p.page.locator(".sc-table tbody.front").isVisible());
    assert.ok(await p.page.locator(".sc-table tbody.back").isHidden());
    await p.page.click(".sc-tabs label.b");
    assert.ok(await p.page.locator(".sc-table tbody.back").isVisible());
    assert.match(await text(p, ".sc-table tbody.back"), /In/);
  }
  await shot(p, `12-golf${holes}-final`);
  step(`played all ${holes} holes (${total} strokes, par ${parTotal}); chained starts, mid-hole scorecard, final card`);
  await p.ctx.close();
}

// ---------- 3. Multiplayer ----------
async function multiplayer() {
  console.log("Multiplayer, 9 holes, untimed");
  const host = await player("Host");
  const bea = await player("Bea");
  const cal = await player("Cal");

  await host.page.goto(BASE + "/create");
  await host.page.fill("#name", "Host");
  await host.page.click("[data-seg=mode] [data-value=nine]");
  await host.page.click("[data-seg=timer] [data-value='0']");
  await host.page.click("#setup button[type=submit]");
  await host.page.waitForSelector(".room-code");
  const code = (await text(host, ".room-code")).trim();
  assert.match(code, /^[A-Z0-9]{5}$/);
  await host.page.waitForSelector(".qr img");
  step(`room ${code} created with QR code`);

  // Bea joins with the invite link, Cal types the code.
  await bea.page.goto(`${BASE}/join/${code}`);
  await bea.page.waitForSelector("#join");
  await bea.page.fill("#name", "Bea");
  await bea.page.click("#join button[type=submit]");
  await bea.page.waitForSelector(".room-code");
  await cal.page.goto(BASE + "/join");
  await cal.page.fill("#code", code.toLowerCase());
  await cal.page.click("#code-form button[type=submit]");
  await cal.page.waitForSelector("#join");
  await cal.page.fill("#name", "Cal");
  await cal.page.click("#join button[type=submit]");
  await cal.page.waitForSelector(".room-code");
  await host.page.waitForFunction(() => document.querySelectorAll(".players li").length === 3);
  await shot(host, "20-lobby-host");
  await shot(bea, "21-lobby-guest");
  assert.equal(await count(bea, "[data-act=start]"), 0);
  assert.match(await text(bea, ".lobby"), /9 holes/);
  step("joined by link and by code; live player list; settings shown to guests");

  await host.page.click("[data-act=start]");
  for (const p of [host, bea, cal]) await p.page.waitForSelector("#d-movie");
  const h1 = { start: await start(host), target: await target(host) };
  assert.equal(await target(bea), h1.target);
  assert.equal(await target(cal), h1.target);
  step(`same hole 1 for everyone: ${h1.start} → ${h1.target}`);

  // Host submits 2 strokes. Bea starts a route, then reloads (reconnect).
  await submitRoute(host, 2);
  await addLink(bea, "Bea Film 1", "Bea Costar 1");
  await bea.page.reload();
  await bea.page.waitForSelector("#d-movie");
  assert.equal(await count(bea, ".r-link"), 1);
  assert.equal(await text(bea, "#stroke-count"), "1");
  step("reconnected after a reload with the half-built route intact");

  await bea.page.waitForSelector(".status.ok");
  assert.match(await text(bea, ".statuses"), /1\s*of 3 submitted/);
  assert.match(await text(bea, ".statuses"), /Thinking/);
  assert.ok(!(await bea.page.content()).includes("Host Film"), "routes hidden until the reveal");
  await shot(bea, "22-playing-statuses");
  step("statuses show Submitted / Thinking; nobody's route is revealed early");

  await addLink(bea, "Bea Film 2", "Bea Costar 2");
  await finishWith(bea, "Bea Film 3");
  await bea.page.click("#submit-route");
  await bea.page.waitForSelector(".big-score");
  await cal.page.click("[data-act=giveUp]");
  await cal.page.click("#m-giveup");
  for (const p of [host, bea, cal]) await p.page.waitForSelector(".result-hero");
  assert.ok((await bea.page.content()).includes("Host Film 2"));
  assert.match(await text(host, ".winner-row"), /Host[\s\S]*Best route/);
  for (const p of [host, bea]) await p.page.waitForSelector(".scorecard .c-pl");
  assert.equal(await count(host, ".scorecard thead .c-pl"), 3, "a column per player");
  await shot(host, "23-reveal");
  step("hole closed; routes revealed; best route highlighted; scorecard shown");

  // Bea challenges the host's route; the host rejects it.
  await bea.page.click(".result[data-pid]:has-text('Host') [data-act=dispute]");
  await host.page.waitForSelector(".disputed");
  await host.page.click(".result:has(.disputed) [data-act=reject]");
  await bea.page.waitForSelector("text=Host rejected this route");
  step("challenge raised and resolved by the host");

  // A late joiner sees the 'in progress' screen, with no join form.
  const late = await player("Late");
  await late.page.goto(`${BASE}/join/${code}`);
  await late.page.waitForSelector("text=Game in progress");
  assert.equal(await count(late, "#join"), 0);
  await shot(late, "24-join-in-progress", false);
  await late.ctx.close();
  step("late joiner gets 'Game in progress' with only working actions");

  await host.page.click("[data-act=advance]");
  for (const p of [host, bea, cal]) await topbarHas(p, /Hole 2\b/);
  assert.equal(await start(host), h1.target);
  step("host advanced; hole 2 starts at hole 1's target");

  // Cal's phone drops. The others submit; the hole must not wait for Cal forever.
  await cal.ctx.close();
  await submitRoute(host, 4);
  await submitRoute(bea, 5);
  await host.page.waitForSelector(".status.off");
  // Untimed: the hole waits for everyone until the host ends it.
  await host.page.waitForTimeout(1500);
  assert.equal(await count(host, ".result-hero"), 0, "untimed hole keeps waiting for Cal");
  await host.page.click("[data-act=endHole]");
  await host.page.click("#m-ok");
  await host.page.waitForSelector(".result-hero");
  // Whole-word match: an actor such as Pedro Pascal must not count as Cal.
  assert.match(await host.page.locator(".result").filter({ hasText: /\bCal\b/ }).first().innerText(), /11/);
  step("untimed hole waited for disconnected Cal until the host ended it; Cal took the penalty");

  await host.page.click("[data-act=advance]");
  await topbarHas(host, /Hole 3\b/);
  await host.page.click(".players li:has-text('Cal') [data-act=remove]");
  await host.page.click("#m-ok");
  await host.page.waitForFunction(() => !document.querySelector(".statuses")?.innerText.includes("Cal"));
  step("host removed Cal");
  for (let h = 3; h <= 9; h++) {
    for (const p of [host, bea]) await topbarHas(p, new RegExp(`Hole ${h}\\b`));
    await submitRoute(host, 3);
    await submitRoute(bea, 6);
    await host.page.waitForSelector(".result-hero");
    await host.page.click("[data-act=advance]");
  }
  for (const p of [host, bea]) await p.page.waitForSelector(".winner");
  // Host: 11 (rejected) + 4 + 7×3 = 36. Bea: 3 + 5 + 7×6 = 50.
  assert.match(await text(host, ".winner"), /Host/);
  assert.match(await host.page.innerText("body"), /\b36\b/);
  assert.match(await bea.page.innerText("body"), /\b50\b/);
  await shot(bea, "25-final");
  step("course finished: Host 36, Bea 50");

  const after = await player("After");
  await after.page.goto(`${BASE}/join/${code}`);
  await after.page.waitForSelector("text=This game has finished");
  await after.ctx.close();
  step("join link after the game: 'This game has finished'");

  await host.page.click("[data-act=playAgain]");
  await bea.page.waitForSelector(".room-code");
  step("play again returns everyone to the lobby");
  await host.ctx.close();
  await bea.ctx.close();
}

// ---------- 4. Quick Play with friends ----------
async function quickWithFriends() {
  console.log("Quick Duel at the same time: custom challenge, random, end");
  const host = await player("Qhost");
  const amy = await player("Amy");
  await host.page.goto(BASE + "/duel");
  await host.page.click("[data-seg=style] [data-value=live]");
  await host.page.fill("#d-name", "Qhost");
  await host.page.click("[data-seg=timer] [data-value='0']");
  await host.page.click("#duel-setup button[type=submit]");
  await host.page.waitForSelector(".room-code");
  const code = (await text(host, ".room-code")).trim();
  await amy.page.goto(`${BASE}/join/${code}`);
  await amy.page.fill("#name", "Amy");
  await amy.page.click("#join button[type=submit]");
  await amy.page.waitForSelector(".room-code");
  await host.page.waitForSelector(".players :text('Amy')");
  assert.equal(await count(amy, "#challenge-card"), 0);

  await host.page.waitForSelector("#challenge-card");
  await host.page.click("[data-act=dice][data-for=start]");
  await host.page.waitForFunction(() => document.querySelector("#c-start").value.length > 2);
  const rolled = await host.page.inputValue("#c-start");
  await host.page.fill("#c-target", "Bea Arthur Testperson");
  await host.page.click("[data-seg=cpar] [data-value='5']");
  await host.page.click("[data-act=customChallenge]");
  for (const p of [host, amy]) await p.page.waitForSelector("#d-movie");
  assert.equal(await start(amy), rolled);
  assert.equal(await target(amy), "Bea Arthur Testperson");
  assert.equal(await text(amy, ".hb-par b"), "5");
  step(`custom challenge: ${rolled} → Bea Arthur Testperson (par 5)`);

  await submitRoute(host, 2);
  await submitRoute(amy, 1);
  for (const p of [host, amy]) await p.page.waitForSelector(".result-hero");
  assert.match(await text(amy, ".rh-name"), /Hole in one/);
  assert.equal(await count(host, ".scorecard"), 0);
  await host.page.click("[data-act=randomChallenge]");
  for (const p of [host, amy]) await topbarHas(p, /Quick Duel · 2/);
  await submitRoute(host, 3);
  await amy.page.click("[data-act=giveUp]");
  await amy.page.click("#m-giveup");
  for (const p of [host, amy]) await p.page.waitForSelector(".result-hero");
  await host.page.click("[data-act=endSession]");
  await host.page.click("#m-ok");
  for (const p of [host, amy]) await p.page.waitForSelector(".winner");
  assert.match(await amy.page.innerText("body"), /Bea Arthur Testperson/);
  step("two challenges played; session ended with standings");
  await host.ctx.close();
  await amy.ctx.close();
}

// ---------- Quick Duel: Pass & Play and a shared link ----------
async function quickDuel() {
  console.log("Quick Duel: Pass & Play, shared link, hidden results, own clocks");
  const p = await player("Pass");
  await p.page.goto(BASE + "/friends");
  await p.page.waitForSelector("#quick-duel");
  for (const id of ["#quick-duel", "#live-round", "#course-challenge"]) assert.equal(await count(p, id), 1);
  await p.page.click("#quick-duel");
  await p.page.waitForSelector("#duel-setup");
  assert.equal(await p.page.getAttribute("[data-seg=style] [data-value=pass]", "aria-pressed"), "true"); // default
  await p.page.fill("[data-seat='0']", "Ann");
  await p.page.fill("[data-seat='1']", "Bob");
  await p.page.click("#add-seat");
  await p.page.fill("[data-seat='2']", "Cy");
  await p.page.click("[data-drop='2']");
  assert.equal(await count(p, "[data-seat]"), 2);
  await p.page.click("[data-seg=timer] [data-value='60']");
  await shot(p, "60-duel-setup");
  await p.page.click("#duel-setup button[type=submit]");
  await p.page.waitForSelector(".turn-card :text(\"Ann's turn\")");
  assert.equal(await count(p, "#matchup"), 0); // pairing hidden until Ann starts
  assert.match(await text(p, ".turn-card"), /1 min/);
  await shot(p, "61-duel-turn");
  await p.page.click("[data-act=beginTurn]");
  await p.page.waitForSelector("#d-movie");
  const pair = [await start(p), await target(p)];
  assert.equal(await count(p, "[data-timer]"), 1);
  // The clock is in the header: in view however far a long route scrolls.
  const pinned = await p.page.evaluate(async () => {
    const pad = document.createElement("div");
    pad.style.setProperty("height", "2000px");
    document.querySelector("section.screen").appendChild(pad);
    window.scrollTo(0, 600);
    await new Promise((r) => setTimeout(r, 400));
    const el = document.querySelector("[data-timer]");
    const t = el.getBoundingClientRect();
    const seen = t.top >= 0 && t.bottom <= innerHeight && el.contains(document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2));
    const inHeader = !!el.closest(".topbar") && !document.querySelector(".holebar [data-timer]");
    pad.remove();
    window.scrollTo(0, 0);
    return seen && inHeader;
  });
  assert.ok(pinned, "the clock sits in the header and stays visible when scrolled");
  await submitRouteNoWait(p, 2);
  await p.page.waitForSelector("[data-act=passNext]");
  assert.match(await text(p, "[data-act=passNext]"), /Pass to Bob/);
  assert.equal(await count(p, ".big-score"), 0); // Ann's score stays hidden from Bob
  assert.equal(await count(p, "#matchup"), 0);
  await shot(p, "62-duel-pass");
  await p.page.click("[data-act=passNext]");
  await p.page.waitForSelector(".turn-card :text(\"Bob's turn\")");
  await p.page.reload(); // reconnecting keeps Bob's turn
  await p.page.waitForSelector(".turn-card :text(\"Bob's turn\")");
  await p.page.click("[data-act=beginTurn]");
  await p.page.waitForSelector("#d-movie");
  assert.deepEqual([await start(p), await target(p)], pair);
  await submitRoute(p, 1);
  await p.page.waitForSelector(".result-hero");
  const body = await p.page.innerText("body");
  assert.match(body, /Ann/);
  assert.match(body, /Bob/);
  await p.page.waitForSelector("[data-act=randomChallenge]"); // Ann (host) holds the phone between duels
  await topbarHas(p, /Quick Duel/);
  step("Pass & Play: hidden pairing per turn, hidden results, same pairing, revealed together");
  await p.page.click("[data-act=randomChallenge]");
  await p.page.waitForSelector(".turn-card :text(\"Ann's turn\")");
  step("rematch: a new pairing, Ann starts again");

  const host = await player("Duelhost");
  const friend = await player("Duelfriend");
  await host.page.goto(BASE + "/duel");
  await host.page.click("[data-seg=style] [data-value=async]");
  await host.page.fill("#d-name", "Hana");
  await host.page.click("[data-seg=timer] [data-value='0']");
  await host.page.click("#duel-setup button[type=submit]");
  await host.page.waitForSelector(".turn-card :text('Your turn')");
  const code = host.page.url().split("/room/")[1];
  assert.equal(await count(host, "[data-act=copyLink]"), 1);
  await host.page.click("[data-act=beginTurn]");
  await submitRoute(host, 3);
  await host.page.waitForSelector(".statuses :text('1 of 2 played')");
  await host.page.waitForSelector(":text('1 more player')");
  await friend.page.goto(`${BASE}/join/${code}`);
  await friend.page.waitForSelector("#join :text('Accept challenge')");
  await friend.page.fill("#name", "Finn");
  await friend.page.click("#join button[type=submit]");
  await friend.page.waitForSelector(".turn-card :text('Your turn')");
  assert.equal(await count(friend, "#matchup"), 0);
  assert.equal(await count(friend, ".result-hero, .big-score"), 0);
  await friend.page.waitForSelector(".statuses :text('Submitted')");
  await friend.page.click("[data-act=beginTurn]");
  await friend.page.waitForSelector("#d-movie");
  await friend.page.reload(); // reconnecting mid-turn
  await friend.page.waitForSelector("#d-movie");
  await submitRoute(friend, 2);
  for (const x of [host, friend]) await x.page.waitForSelector(".result-hero");
  assert.match(await friend.page.innerText("body"), /Hana/);
  const third = await player("Late");
  await third.page.goto(`${BASE}/join/${code}`);
  await third.page.waitForSelector("text=Game in progress");
  step("shared link: plays in turn, late joiner by link, results only once both played");
  for (const x of [p, host, friend, third]) await x.ctx.close();
}

// ---------- Golf Match Play ----------
async function matchPlay() {
  console.log("Live Golf match play: points, up/down, decided early, played out");
  const ann = await player("Mann");
  const bob = await player("Mbob");
  await ann.page.goto(BASE + "/create");
  await ann.page.fill("#name", "Mann");
  await ann.page.click("[data-seg=mode] [data-value=nine]");
  await ann.page.click("[data-seg=format] [data-value=match]");
  assert.match(await text(ann, "#format-hint"), /Two players/);
  await ann.page.click("[data-seg=timer] [data-value='0']");
  await ann.page.click("#setup button[type=submit]");
  await ann.page.waitForSelector(".room-code");
  assert.equal(await ann.page.isDisabled(".cta-bar button"), true); // needs an opponent
  const code = (await text(ann, ".room-code")).trim();
  await bob.page.goto(`${BASE}/join/${code}`);
  await bob.page.fill("#name", "Mbob");
  await bob.page.click("#join button[type=submit]");
  await ann.page.waitForSelector("[data-act=start]");
  assert.match(await text(ann, "[data-act=start]"), /match play/);
  await ann.page.click("[data-act=start]");
  for (let h = 1; h <= 9; h++) {
    if (h <= 5) {
      await submitRoute(ann, 1);
      await submitRoute(bob, 2);
    } else if (h === 6) {
      await submitRoute(ann, 3);
      await submitRoute(bob, 3);
    } else {
      // Played out after the match is decided: Bob takes these holes.
      await submitRoute(ann, 3);
      await submitRoute(bob, 2);
    }
    for (const p of [ann, bob]) await p.page.waitForSelector("#match-card");
    const card = await text(bob, "#match-card");
    if (h === 1) assert.match(card, /Mann 1 up/), assert.match(card, /Mann wins hole 1/);
    if (h === 3) await shot(bob, "70-match-reveal");
    if (h === 5) assert.match(card, /Mann wins 5 & 4/), assert.match(card, /Decided after hole 5/);
    if (h === 6) assert.match(card, /Hole 6 halved/);
    await ann.page.click("[data-act=advance]");
    if (h < 9) await bob.page.waitForSelector("#d-movie");
  }
  for (const p of [ann, bob]) await p.page.waitForSelector("#winner");
  assert.match(await text(bob, "#winner h2"), /Mann wins 5 & 4/);
  const final = await text(ann, "#match-card");
  assert.match(final, /5½/); // five holes won and one halved
  assert.match(final, /3½/); // three won after the match was decided, and the half
  assert.equal(await count(ann, ".podium"), 0);
  await shot(ann, "71-match-final");
  step("match won 5 & 4, remaining holes played; halved hole scores ½ each; strokes kept on the card");
  for (const p of [ann, bob]) await p.ctx.close();
}


/** A first-ever practice hole, for a guest: from How to Play, resumable, congratulated, then normal practice. */
async function firstPractice() {
  console.log("First practice hole: beginner pool, par 5, untimed, resumable, congratulations");
  const f = await player("First", { fresh: true });
  await f.page.goto(BASE + "/how/learn");
  await f.page.click('.dot-btn[data-go="3"]');
  await f.page.click("#ob-play");
  // A first-ever practice hole: a friendly pair from the beginner pool, par 5, untimed,
  // How to play in reach, resumable, then congratulations and what's next.
  await f.page.waitForSelector(".first-practice #start-quick");
  assert.equal(await count(f, "[data-seg=timer]"), 0, "no settings for the first hole");
  await f.page.click("#start-quick");
  await f.page.waitForSelector("#d-movie");
  const pool = [...readFileSync(new URL("../src/engine/beginner.ts", import.meta.url), "utf8").matchAll(/\["([^"]+)", "([^"]+)"\]/g)].map((m) => [m[1], m[2]]);
  await f.page.waitForFunction((pool) => pool.some(([a, b]) => { const m = (document.querySelector("#matchup")?.textContent ?? "").replace(/\s+/g, ""); return m.includes(a.replace(/\s+/g, "")) && m.includes(b.replace(/\s+/g, "")); }), pool, { timeout: 10000 });
  const fpMatch = await text(f, "#matchup");
  const squash = (x) => x.replace(/\s+/g, "");
  assert.ok(pool.some(([a, b]) => squash(fpMatch).includes(squash(a)) && squash(fpMatch).includes(squash(b)) && !(a === "Tom Hanks" && b === "Brad Pitt")), `beginner pair: ${fpMatch}`);
  assert.equal(await text(f, ".hb-par b"), "5");
  assert.equal(await count(f, ".tb-clock"), 0, "untimed");
  assert.equal(await count(f, ".topbar .how-mini[href='/how']"), 1, "How to play during practice");
  await f.page.goto(BASE + "/");
  await f.page.waitForSelector(".modes");
  await f.page.goto(BASE + "/quick");
  await f.page.waitForSelector(".first-practice #start-quick:has-text('Continue your first practice hole')");
  await f.page.click("#start-quick");
  await f.page.waitForSelector("#d-movie");
  assert.equal(await text(f, "#matchup"), fpMatch, "the same hole, resumed");
  await finishWith(f, "Shared Film");
  await f.page.click("#submit-route");
  await f.page.waitForSelector("#fp-done");
  assert.match(await text(f, "#fp-done"), /Congratulations[\s\S]*Another practice hole[\s\S]*Daily Challenge/);
  assert.equal(await f.page.getAttribute("#fp-daily", "href"), "/daily");
  assert.equal(await f.page.evaluate(() => localStorage.getItem("cinelinks:fp:done")), "true");
  await f.page.click("#fp-more");
  await f.page.waitForSelector("[data-seg=timer]");
  await f.page.waitForSelector("#start-quick");
  step("first practice: beginner pair at par 5, untimed, How to play in reach, resumed, congratulated, then normal settings");
}

/** A registered player's first practice hole is remembered on the account, so another device skips it. */
async function accountFirstPractice() {
  console.log("First practice hole for a registered player: recorded against the account");
  const id = Date.now().toString(36);
  const a = await player("FPAcct", { fresh: true });
  await a.page.goto(BASE + "/");
  await signUp(a, `fp_${id}@example.com`, `fp_${id}`);
  const rpc = (p, fn) => p.page.evaluate(async (fn) => (await import("/js/account.js")).rpcCall(fn), fn);
  assert.equal((await rpc(a, "first_practice")).done, false, "a new account has not had its first practice");
  await a.page.goto(BASE + "/quick");
  await a.page.waitForSelector(".first-practice #start-quick");
  await a.page.click("#start-quick");
  await a.page.waitForSelector("#d-movie");
  assert.equal(await text(a, ".hb-par b"), "5");
  await finishWith(a, "Shared Film");
  await a.page.click("#submit-route");
  await a.page.waitForSelector("#fp-done");
  await a.page.waitForFunction(async () => (await (await import("/js/account.js")).rpcCall("first_practice")).done === true, null, { timeout: 10000, polling: 500 });
  // Another device, same account: straight to the normal practice settings.
  const b = await player("FPAcct2", { fresh: true });
  await b.page.goto(BASE + "/");
  await signInAs(b, `fp_${id}@example.com`, `fp_${id}`);
  await b.page.goto(BASE + "/quick");
  await b.page.waitForSelector("[data-seg=timer]");
  assert.equal(await count(b, ".first-practice"), 0);
  step("registered player: first practice recorded on the account; another device gets normal practice");
}
// ---------- Actor photos ----------
async function photos() {
  console.log("Actor photos: start and target cards, credits, initials fallback");
  const credits = await (await fetch(BASE + "/img/actors/credits.json")).json();
  const [name, c] = Object.entries(credits).find(([n]) => n === "Tom Hanks") ?? Object.entries(credits)[0];
  for (const k of ["file", "qid", "source", "photographer", "licence", "licenceUrl", "attribution"]) assert.ok(c[k], `credit field ${k}`);
  const p = await player("Photo");
  await p.page.goto(BASE + "/credits");
  await p.page.waitForSelector("#credits-list li");
  assert.match(await text(p, "#legal-doc"), /Wikidata[\s\S]*Outfit[\s\S]*Lucide/);
  assert.ok((await count(p, "#credits-list li")) >= Object.keys(credits).length);
  assert.match(await text(p, "#credits-list"), new RegExp(c.licence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  // The guide's first card pairs Tom Hanks with Brad Pitt.
  await p.page.goto(BASE + "/how/learn");
  if (name === "Tom Hanks") {
    await p.page.waitForSelector(".actor-card .avatar.photo img");
    await p.page.waitForFunction(() => document.querySelector(".actor-card .avatar.photo img")?.naturalWidth > 0);
    await p.page.waitForSelector(".photo-credit a[href='/credits']");
  }
  // Route lists mark the start with the Start card's tee, not a photo or initials.
  await p.page.waitForSelector(".r-node.r-start .start-tee .i", { state: "attached" });
  assert.equal(await count(p, ".r-node .avatar"), 0);
  const q = await player("NoPhoto");
  await q.page.route("**/img/actors/*.webp", (r) => r.abort());
  await q.page.goto(BASE + "/how/learn");
  await q.page.waitForSelector(".actor-card .avatar");
  if (name === "Tom Hanks") await q.page.waitForSelector(".actor-card .avatar.mono:text('TH')");
  assert.equal(await count(q, ".actor-card .avatar img"), 0);
  step("photo with credit on the cards; a photo that fails to load falls back to initials");
  for (const x of [p, q]) await x.ctx.close();
}

// ---------- 5. Join screens ----------
async function joinStates() {
  console.log("Join screens");
  const p = await player("J");
  await p.page.goto(`${BASE}/join/ZZZZZ`);
  await p.page.waitForSelector("text=Room not found");
  assert.equal(await count(p, "#join"), 0);
  await shot(p, "30-join-404", false);
  const s = await player("S");
  await s.page.goto(BASE + "/");
  await s.page.click("[data-home=quick]");
  await s.page.click("#start-quick");
  await s.page.waitForSelector("#d-movie");
  const soloCode = s.page.url().split("/").pop();
  await p.page.goto(`${BASE}/join/${soloCode}`);
  await p.page.waitForSelector("text=That's a solo game");
  // The solo player's own link takes them straight back in.
  await s.page.goto(`${BASE}/join/${soloCode}`);
  await s.page.waitForSelector("#d-movie");
  await s.page.goto(BASE + "/");
  await s.page.waitForSelector("#continue .count");
  step("not found, solo room, and rejoin from the same device handled");
  await s.ctx.close();
  await p.ctx.close();
}

// ---------- 5b. Home mid-game, and Continue a game ----------
async function continueGames() {
  console.log("Home mid-game, Continue a game, delete and leave");
  const p = await player("C");
  await p.page.goto(BASE + "/");
  await p.page.waitForSelector(".modes");
  assert.equal(await count(p, "#continue"), 0, "no Continue button without games");
  // A solo golf hole, part built, then Home.
  await p.page.goto(BASE + "/golf");
  await p.page.click("[data-seg=timer] [data-value='60']");
  await p.page.click("#tee-off");
  await p.page.waitForSelector("#d-movie");
  const golfCode = p.page.url().split("/").pop();
  await addLink(p, "Kept Film", "Kept Costar");
  await p.page.click(".topbar [data-home]");
  await p.page.waitForSelector("#modal :text('Leave for now?')");
  assert.match(await text(p, "#modal"), /timer keeps running/i);
  await shot(p, "35-home-guard", false);
  await p.page.click("#modal [data-close]");
  assert.equal(await count(p, ".r-link"), 1, "Stay keeps you in the game");
  await p.page.click(".topbar [data-home]");
  await p.page.click("#m-ok");
  await p.page.waitForSelector("#continue .count");
  assert.equal(await text(p, "#continue .count"), "1");
  // A Quick Play game too, untimed, then Home (same guard, no timer note).
  await p.page.click("[data-home=quick]");
  await p.page.click("[data-seg=timer] [data-value='0']");
  await p.page.click("#start-quick");
  await p.page.waitForSelector("#d-movie");
  const quickCode = p.page.url().split("/").pop();
  await p.page.click(".topbar [data-home]");
  assert.ok(!/timer/i.test(await text(p, "#modal")));
  await p.page.click("#m-ok");
  await p.page.waitForFunction(() => document.querySelector("#continue .count")?.textContent === "2");
  // A multiplayer lobby.
  await p.page.goto(BASE + "/create");
  await p.page.fill("#name", "Cee");
  await p.page.click("#setup button[type=submit]");
  await p.page.waitForSelector(".room-code");
  const multiCode = (await text(p, ".room-code")).trim();
  await p.page.click(".topbar [data-home]");
  await p.page.waitForFunction(() => document.querySelector("#continue .count")?.textContent === "3");
  await p.page.click("#continue");
  await p.page.waitForSelector(".game-row");
  assert.equal(await count(p, ".game-row"), 3);
  assert.match(await text(p, ".game-row:nth-child(1)"), new RegExp(`1 player · Room ${multiCode}`));
  assert.match(await text(p, ".game-row:nth-child(2)"), /Practice[\s\S]*Solo/);
  assert.match(await text(p, ".game-row:nth-child(3)"), /Golf · 9 holes[\s\S]*Hole 1 of 9/);
  await shot(p, "36-continue-list", false);
  step("Home asks first mid-hole; three games listed, most recent first");

  // Resume the golf game with its link intact.
  await p.page.click(`.game-row[data-code="${golfCode}"] a`);
  await p.page.waitForSelector(".r-link");
  assert.match(await text(p, ".r-link"), /Kept Film/);
  step("resumed the golf hole with the half-built route");

  // Delete the Quick Play game (with confirmation); leave the multiplayer one.
  await p.page.goto(BASE + "/games");
  await p.page.waitForSelector(".game-row");
  assert.equal(await p.page.getAttribute(".game-row:nth-child(1)", "data-code"), golfCode, "resumed game moves to the top");
  const quickRow = `.game-row[data-code="${quickCode}"] [data-remove]`;
  await p.page.click(quickRow);
  assert.match(await text(p, "#modal"), /Delete this game/);
  await p.page.click("#modal [data-close]");
  assert.equal(await count(p, ".game-row"), 3, "Cancel keeps it");
  await p.page.click(quickRow);
  await p.page.click("#m-ok");
  await p.page.waitForFunction(() => document.querySelectorAll(".game-row").length === 2);
  await p.page.click(`.game-row[data-code="${multiCode}"] [data-remove]`);
  assert.match(await text(p, "#modal"), /carries on for everyone else/);
  await p.page.click("#m-ok");
  await p.page.waitForFunction(() => document.querySelectorAll(".game-row").length === 1);
  // Leaving only forgets this device's seat: the room still exists.
  const info = await (await fetch(`${BASE}/api/rooms/${multiCode}`)).json();
  assert.equal(info.phase, "lobby");
  step("deleted a solo game after confirming; left a multiplayer game without closing it");
  await p.ctx.close();
}

// ---------- 9. Course Challenge (asynchronous) ----------
/** Play a whole solo course attempt: strokes[i] for hole i+1 (0 = give up). */
/** A timed course round holds hole 1 behind Play (initials only, no clock): press it. */
async function teeOff(p) {
  await p.page.waitForSelector("#d-movie, #play-hole");
  if (await p.page.$("#play-hole")) {
    await p.page.click("#play-hole");
    await p.page.waitForSelector("#d-movie");
  }
}

async function playCourse(p, strokes, first = 1) {
  for (let h = 0; h < strokes.length; h++) {
    await topbarHas(p, new RegExp(`Hole ${h + first}\\b`));
    await teeOff(p);
    if (strokes[h]) await submitRoute(p, strokes[h]);
    else {
      await p.page.click("[data-act=giveUp]");
      await p.page.click("#m-giveup");
      await p.page.waitForSelector(".result-hero");
    }
    await p.page.click("[data-act=advance]");
  }
  await p.page.waitForSelector(".winner");
}

async function courseChallenge() {
  console.log("Course Challenge: build, share, play at different times, leaderboard");
  const ann = await player("Ann");
  const bob = await player("Bob");

  // Play with Friends offers the two experiences.
  await ann.page.goto(BASE + "/");
  await ann.page.click(".mode-tile[href='/friends']");
  await ann.page.waitForSelector("#live-round");
  await shot(ann, "60-friends", false);
  await ann.page.click("#course-challenge");
  await ann.page.click("#build-course");
  await ann.page.waitForSelector("#cb-start");

  // Custom course: a chain of actors, par per hole, total par, duplicates refused.
  await ann.page.fill("#cb-name", "Friday Links");
  await ann.page.fill("#cb-desc", "Can you beat me?");
  await ann.page.fill("#cb-creator", "Ann");
  await ann.page.fill("#cb-start", "Tom Hanks");
  await ann.page.click('[data-dice="0"]');
  await ann.page.waitForFunction(() => document.querySelector('.cb-target[data-i="0"]').value.length > 2);
  step("dice picked a random target for hole 1");
  for (let i = 0; i < 8; i++) await ann.page.fill(`.cb-target[data-i="${i}"]`, `Course Star ${i + 1}`);
  assert.equal(await text(ann, '.cb-hole[data-i="1"] .cb-from b'), "Course Star 1", "each hole starts at the last target");
  await ann.page.fill('.cb-target[data-i="2"]', "Course Star 2");
  await ann.page.waitForSelector('.cb-hole[data-i="2"].bad');
  await ann.page.click("#cb-publish");
  await ann.page.waitForSelector(".toast.error");
  await ann.page.fill('.cb-target[data-i="2"]', "Course Star 3");
  assert.equal(await count(ann, ".cb-hole.bad"), 0);
  await ann.page.click('.cb-par[data-i="0"] [data-par="4"]');
  await ann.page.click("#cb-fill"); // fills hole 9 with a random actor and par
  await ann.page.waitForFunction(() => document.querySelector('.cb-target[data-i="8"]')?.value.length > 2);
  const pars = await ann.page.$$eval(".cb-par [aria-pressed=true]", (b) => b.map((x) => Number(x.dataset.par)));
  assert.equal(pars.length, 9);
  const coursePar = pars.reduce((a, b) => a + b, 0);
  assert.equal(Number(await text(ann, "#cb-par")), coursePar);
  await shot(ann, "61-course-builder");
  await ann.page.click("#cb-preview");
  await ann.page.waitForSelector("#modal .preview-list li:nth-child(9)");
  await shot(ann, "62-course-preview", false);
  await ann.page.click("#pv-publish");
  await ann.page.waitForSelector(".course-hero");
  const code = ann.page.url().split("/").pop();
  assert.match(code, /^[A-Z0-9]{6}$/);
  assert.match(await text(ann, ".course-hero"), new RegExp(`Friday Links[\\s\\S]*Ann[\\s\\S]*9[\\s\\S]*${coursePar}`));
  step(`custom course ${code} published: 9 holes, par ${coursePar}, chained and checked`);

  // Bob opens the invitation: summary only, no actors.
  await bob.page.goto(`${BASE}/join`);
  await bob.page.fill("#code", code);
  await bob.page.click("#code-form button[type=submit]");
  await bob.page.waitForSelector(".course-hero");
  const body = await bob.page.innerText("body");
  assert.match(body, /Friday Links/);
  assert.ok(!/Course Star|Tom Hanks/.test(body), "the actor sequence stays hidden");
  assert.match(await text(bob, "#leaderboard"), /No rounds yet/);
  await shot(bob, "63-course-invite", false);
  step("a course code in Join a Game opens the invitation; actors hidden");

  // Bob plays two holes, leaves, and resumes later from the course page.
  await bob.page.fill("#pc-name", "Bob");
  await bob.page.click("#play-course-btn");
  await topbarHas(bob, /Hole 1\b/);
  assert.equal(await start(bob), "Tom Hanks");
  await submitRoute(bob, 3);
  assert.equal(await count(bob, "#rv-box [data-reveal], #rv-box .route"), 0, "no reveal on a course");
  const mid = await askPath(bob, 1);
  assert.ok(mid.locked, "no shortest route while the course is still being played");
  const midApi = await revealApi(bob, 1);
  assert.ok(midApi.locked && !midApi.route, "the reveal API refuses too, and uses nothing");
  await bob.page.click("[data-act=advance]");
  await topbarHas(bob, /Hole 2\b/);
  assert.equal(await start(bob), "Course Star 1");
  await submitRoute(bob, 5);
  await bob.page.goto(`${BASE}/c/${code}`);
  await bob.page.waitForSelector("#resume-course");
  assert.match(await text(bob, "#resume-course"), /2 of 9/);
  assert.match(await text(bob, "#leaderboard"), /Still playing[\s\S]*Bob[\s\S]*2 of 9/);
  assert.match(await text(ann, ".course-hero"), /Friday Links/);
  await ann.page.reload();
  await ann.page.waitForSelector("#leaderboard :text('Still playing')");
  step("progress reported hole by hole; Bob resumes from the course page");
  await bob.page.click("#resume-course");
  await bob.page.waitForSelector(".result-hero");
  await bob.page.click("[data-act=advance]");
  await playCourse(bob, [0, 4, 5, 6, 6, 6, 6], 3); // gives up hole 3
  await bob.page.click("#course-board");
  await bob.page.waitForSelector("#leaderboard table");
  const bobTotal = 3 + 5 + 11 + 4 + 5 + 6 + 6 + 6 + 6;
  assert.match(await text(bob, "#leaderboard tbody tr"), new RegExp(`1[\\s\\S]*Bob[\\s\\S]*Leader[\\s\\S]*${bobTotal}`));
  await bob.page.waitForSelector(".course-page .scorecard");
  assert.match(await text(bob, "#route-list"), /Bob/);
  step(`Bob finished (${bobTotal}); leaderboard, scorecard and routes unlocked for him`);

  // Ann, the creator, plays later and beats him. Ties and positions follow strokes.
  await ann.page.click("#play-course-btn");
  await playCourse(ann, [2, 3, 3, 3, 3, 3, 3, 3, 3]);
  await ann.page.goto(`${BASE}/c/${code}`);
  await ann.page.waitForSelector("#leaderboard table");
  const rows = await ann.page.$$eval("#leaderboard tbody tr", (r) => r.map((x) => x.innerText.replace(/\s+/g, " ")));
  assert.match(rows[0], /^1 .*Ann.*Leader.*Creator.* 26 /);
  assert.match(rows[1], /^2 .*Bob/);
  assert.equal(await count(ann, ".course-page .scorecard thead .c-pl"), 2);
  await ann.page.selectOption("#route-hole", "2");
  assert.match(await text(ann, "#route-list"), /Course Star 1[\s\S]*Course Star 2/);
  await shot(ann, "64-course-leaderboard");
  step("creator Ann played later and leads; creator and leader marked; scorecards compared");

  // Bob tries again: a practice round, listed apart from the rankings.
  await bob.page.goto(`${BASE}/c/${code}`);
  await bob.page.click("#play-course-btn");
  await playCourse(bob, [1, 1, 1, 1, 1, 1, 1, 1, 1]);
  await bob.page.goto(`${BASE}/c/${code}`);
  await bob.page.waitForSelector(".board-sub:has-text('Other rounds')");
  assert.match(await text(bob, "#leaderboard tbody tr:nth-child(1)"), /Bob[\s\S]*\b9\b/, "his best round ranks");
  assert.equal(await count(bob, "#leaderboard tbody tr"), 2, "one entry per player");
  assert.match(await text(bob, ".board-sub + ul, .board-sub ~ ul"), /Bob/, "the earlier round is kept, listed apart");
  step("a replay that beats the first round ranks; one entry per player; every round kept");

  // Ann archives the course: no new rounds, results kept.
  await ann.page.reload();
  await ann.page.click(".creator-card summary");
  await ann.page.click("#archive-course");
  await ann.page.click("#m-ok");
  await ann.page.waitForSelector(".course-hero .tag:has-text('Archived')");
  await bob.page.reload();
  await bob.page.waitForSelector(".notice:has-text('stopped sharing')");
  assert.equal(await count(bob, "#play-course-btn"), 0);
  assert.equal(await count(bob, "#leaderboard tbody tr"), 2);
  step("creator archived the course; leaderboard kept, no new rounds");

  // My Courses: listed with status, leader and your result; removing only affects this device.
  await bob.page.goto(`${BASE}/courses/mine`);
  const card = `.course-card[data-code="${code}"]`;
  await bob.page.waitForSelector(`${card} .cc-stats:has-text('Your best')`);
  const stats = await text(bob, `${card} .cc-stats`);
  assert.match(stats, /Finished\s*3/i);
  assert.match(stats, /Record\s*9\b/i);
  assert.match(stats, /Your best\s*9\b/i);
  assert.match(await text(bob, card), /9 holes · Par \d+[\s\S]*Private/);
  await bob.page.click("[data-seg=show] [data-value=created]");
  await bob.page.waitForSelector(".empty:has-text('created a course')");
  await bob.page.click("[data-seg=show] [data-value=received]");
  await bob.page.waitForSelector(card);
  await shot(bob, "65-my-courses", false);
  await bob.page.click(`[data-more="${code}"]`);
  assert.equal(await count(bob, "[data-menu=archive]"), 0, "management actions are for the creator only");
  await bob.page.click("[data-menu=forget]");
  await bob.page.click("#m-ok");
  await bob.page.waitForSelector(".empty");
  await bob.page.click("[data-seg=show] [data-value=all]");
  await ann.page.goto(`${BASE}/courses/mine`);
  await ann.page.waitForSelector(`${card} .cc-stats`);
  await ann.page.click("[data-seg=show] [data-value=created]");
  await ann.page.waitForSelector(`${card} [data-share]`);
  await ann.page.click(`[data-more="${code}"]`);
  await ann.page.waitForSelector("[data-menu=archive]");
  await shot(ann, "66-course-menu", false);
  await ann.page.click("#modal [data-close]");
  step("My Courses cards: record, your best, finished count, visibility; filters; overflow menu; removing is local only");

  // Rename keeps the competition; duplicate opens a prefilled draft.
  await ann.page.goto(`${BASE}/c/${code}`);
  await ann.page.click(".creator-card summary");
  await ann.page.click("#rename-course");
  await ann.page.fill("#rn-name", "Renamed Links");
  await ann.page.click("#rn-go");
  await ann.page.waitForSelector(".course-hero h2:has-text('Renamed Links')");
  assert.equal(await count(ann, "#leaderboard tbody tr"), 2);
  await ann.page.click(".creator-card summary");
  await ann.page.click("#duplicate-course");
  await ann.page.waitForSelector("#cb-name");
  assert.equal(await ann.page.inputValue("#cb-name"), "Copy of Renamed Links");
  assert.equal(await count(ann, ".cb-hole"), 9);
  await ann.page.click("#cb-draft");
  await ann.page.waitForSelector(".course-card.draft:has-text('Copy of Renamed Links')");
  // Drafts come back automatically when you open the builder again.
  await ann.page.goto(`${BASE}/courses/build`);
  await ann.page.waitForSelector(".notice:has-text('unfinished draft is back')");
  assert.equal(await ann.page.inputValue("#cb-name"), "Copy of Renamed Links");
  await ann.page.click("text=Start a new one");
  await ann.page.waitForSelector("#cb-name");
  assert.equal(await ann.page.inputValue("#cb-name"), "");
  const par = Number(await text(ann, "#cb-par"));
  assert.ok(par >= 36 && par <= 63, "default pars are a balanced mix");
  await ann.page.click("#cb-pars");
  step("renamed without touching results; duplicated into a draft that is restored automatically");

  // Automatic creation: generated in one tap, then edited before publishing.
  await ann.page.goto(`${BASE}/courses/mine`);
  await ann.page.click("#mc-create");
  await ann.page.click("#cc-auto");
  await ann.page.waitForFunction(() => document.querySelector("#cb-start")?.value.length > 2);
  await ann.page.click("[data-seg=holes] [data-value='18']");
  await ann.page.click("#cb-generate");
  await ann.page.click("#m-ok");
  await ann.page.waitForFunction(() => document.querySelectorAll(".cb-target").length === 18 && [...document.querySelectorAll(".cb-target")].every((i) => i.value.length > 2));
  assert.equal(Number(await text(ann, "#cb-par")), 100);
  await ann.page.fill('.cb-target[data-i="17"]', "Edited Final Star");
  await ann.page.fill("#cb-name", "Random 18");
  await ann.page.click('.icon-pick [data-icon="rocket"]');
  await ann.page.click("#cb-publish");
  await ann.page.waitForSelector(".course-hero");
  assert.match(await text(ann, ".course-facts"), /18[\s\S]*100/);
  const gen = ann.page.url().split("/").pop();
  const api1 = await (await fetch(`${BASE}/api/courses/${gen}`)).json();
  assert.equal(api1.holes, null, "holes are never sent to players who haven't finished");
  const mine = await ann.page.evaluate((c) => fetch(`/api/courses/${c}`, { headers: { "x-player-key": JSON.parse(localStorage.getItem("cinelinks:playerKey")) } }).then((r) => r.json()), gen);
  assert.equal(mine.holes[17].target, "Edited Final Star");
  assert.equal(mine.icon, "rocket");
  assert.equal(mine.settings.difficulty, "medium");
  step("automatic 18-hole course (par 100) edited before publishing; icon kept; holes hidden from the public API");
  await ann.ctx.close();
  await bob.ctx.close();
}

// ---------- 6. Daily Challenge ----------
async function daily() {
  console.log("Daily Challenge");
  const p = await player("D");
  const api = await (await fetch(BASE + "/api/daily")).json();
  // Today's actors never leave the server before Play: initials only, and a five-minute clock from Daily #26.
  assert.equal(api.start, undefined);
  assert.equal(api.target, undefined);
  assert.match(api.initials.start, /^[A-Z0-9?]{1,2}$/);
  assert.equal(api.timer, api.number >= 26 ? 300 : 180);
  await p.page.goto(BASE + "/daily");
  await p.page.waitForSelector("#play-daily");
  assert.equal(await count(p, ".matchup.concealed .actor-card.concealed"), 2);
  assert.equal(await text(p, ".actor-card.start .avatar"), api.initials.start);
  assert.equal(await text(p, ".actor-card.target .avatar"), api.initials.target);
  assert.match(await text(p, ".actor-card.start .name"), /^[—\s]+$/);
  assert.equal(await count(p, ".matchup img"), 0, "no photographs before Play");
  assert.equal(await text(p, ".max-time"), `Max ${api.timer / 60} mins`, "Daily: maximum playing time from its timer");
  const cardBox = await p.page.$eval(".actor-card.start", (e) => Math.round(e.getBoundingClientRect().height));
  await p.page.click("#play-daily");
  await p.page.waitForSelector("#d-movie");
  await topbarHas(p, new RegExp(`Daily #${api.number}`));
  const named = await start(p);
  assert.ok(named.length > 2 && !/—/.test(named), "revealed on Play");
  assert.equal(await p.page.$eval(".actor-card.start", (e) => Math.round(e.getBoundingClientRect().height)), cardBox, "cards keep their size on reveal");
  // Opening today's Daily again (refresh, a new tab, Play again) returns the same room on the same clock.
  const code = p.page.url().split("/").pop();
  const again = await inPage(p, async () => (await import("/js/core.js")).api("/api/rooms", { daily: true, name: "D" }));
  assert.equal(again.code, code);
  assert.equal(again.resumed, true);
  await p.page.reload();
  await p.page.waitForSelector("#d-movie");
  assert.equal(await start(p), named);
  step("Daily: initials and dashes before Play; Play reveals both with the clock; reopening keeps the same room and clock");
  await submitRoute(p, 3);
  await p.page.waitForSelector("[data-act=shareDaily]");
  await p.page.click("[data-act=shareDaily]");
  await p.page.waitForSelector("#share-preview img");
  await p.page.click("#sh-native");
  await p.page.waitForFunction(() => window.__shared);
  const shared = await p.page.evaluate(() => window.__shared);
  for (const line of [`6° to the pin — Daily Challenge #${api.number}`, "🟩🟩🟩" + "⬜".repeat(api.par - 3), `3 strokes | Par ${api.par}`])
    assert.ok(shared.includes(line), `share text has "${line}":\n${shared}`);
  assert.ok(shared.includes("/daily"));
  assert.ok(!shared.includes("D Film"), "share never reveals the route");
  await p.page.waitForFunction(() => /\d+:\d\d:\d\d/.test(document.querySelector("#daily-count")?.textContent || ""));
  assert.equal(await count(p, "#rv-box [data-reveal], #rv-box .route"), 0, "no reveal on today's Daily");
  const dailyPath = await askPath(p, 1);
  assert.ok(dailyPath.locked && dailyPath.until > Date.now(), "the Daily's route is protected until it closes");
  const dailyApi = await revealApi(p, 1);
  assert.ok(dailyApi.locked && !dailyApi.route, "the reveal API keeps the Daily's route secret");
  await shot(p, "40-daily-result");
  await p.page.goto(BASE + "/daily");
  await p.page.waitForSelector("#share-daily");
  assert.equal(await count(p, "#play-daily"), 0, "one attempt per day");
  const replay = await inPage(p, async () => (await import("/js/core.js")).api("/api/rooms", { daily: true, name: "D" }));
  assert.equal(replay.practice, true, "a Daily room after the first one is practice");
  assert.notEqual(replay.code, code);
  assert.equal(await count(p, ".matchup.concealed"), 0, "after playing, the Daily page names the actors");
  assert.match(await p.page.innerText("body"), /1\s*day streak/i);
  await shot(p, "41-daily-done", false);
  await p.page.goto(BASE + "/");
  await p.page.waitForSelector("#daily-tile.done");
  step(`daily #${api.number}: same pair as the API, share text in the brief's format, countdown, one attempt, streak`);
  // Earlier Dailies list strokes and score against par, newest first; a practice replay never changes them.
  const n = api.number;
  await p.page.evaluate((n) => {
    const d = JSON.parse(localStorage.getItem("cinelinks:daily"));
    d.results[n - 1] = { strokes: 4, par: 6, completed: true, route: null };
    d.results[n - 2] = { strokes: 7, par: 6, completed: true, route: null };
    d.results[n - 3] = { strokes: 9, par: 7, completed: false, route: null };
    localStorage.setItem("cinelinks:daily", JSON.stringify(d));
  }, n);
  await p.page.goto(BASE + "/daily");
  await p.page.waitForSelector(".past-dailies");
  const rows = await p.page.$$eval(".past-dailies li", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
  assert.deepEqual(rows, [`#${n - 1} Par 6 4 −2`, `#${n - 2} Par 6 +1 7 +1`, `#${n - 3} Par 7 Didn't finish`]);
  assert.equal(await p.page.getAttribute(".past-dailies li:first-child .pd-score b", "class"), "under");
  // The film strip: par frames, strokes lit; past par, extra frames after the par mark and a +n tag.
  const strip = (i) => p.page.$eval(`.past-dailies li:nth-child(${i}) .pd-strip`, (e) => [e.querySelectorAll("i").length, e.querySelectorAll("i.on").length, e.querySelectorAll("i.over").length]);
  assert.deepEqual(await strip(1), [6, 4, 0]);
  assert.deepEqual(await strip(2), [7, 7, 1]);
  assert.deepEqual(await strip(3), [7, 0, 0]);
  assert.match(await p.page.getAttribute(".past-dailies li:first-child a", "aria-label"), /4 strokes, −2 against par 6/);
  assert.match(await text(p, ".card h3:text('Your Previous Scores')"), /Your Previous Scores/);
  step("previous scores: film strip per Daily (par frames, extra strokes past par), strokes and score, unfinished shown as such");
  await p.ctx.close();
}

// ---------- 7. Small screen with the keyboard, and desktop ----------
async function layouts() {
  console.log("Layouts");
  // 375×420 approximates an iPhone SE with the keyboard open.
  const s = await player("Small", { viewport: { width: 375, height: 420 } });
  await s.page.goto(BASE + "/");
  await s.page.click("[data-home=quick]");
  await s.page.click("#start-quick");
  await s.page.waitForSelector("#d-movie");
  await addLink(s, "Small Film", "Small Costar");
  await s.page.fill("#d-movie", "Typing");
  await s.page.click("#add-actor");
  await s.page.waitForTimeout(400);
  const vis = await s.page.evaluate(() => {
    const inView = (el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; };
    return { hb: inView(document.querySelector("#holebar")), submit: inView(document.querySelector("#submit-route")), input: inView(document.querySelector("#d-actor")) };
  });
  await shot(s, "50-small-keyboard", false);
  assert.ok(vis.hb, "hole bar (target, strokes, par) stays visible");
  assert.ok(vis.submit, "submit stays reachable");
  assert.ok(vis.input, "the box being typed in is visible");
  assert.ok(!(await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), "no sideways scrolling");
  step("small screen with keyboard: target, strokes, par, the input and Submit all visible");
  await s.ctx.close();

  const d = await player("Desk", { desktop: true });
  await d.page.goto(BASE + "/");
  await d.page.waitForSelector(".modes");
  await shot(d, "51-desktop-home", false);
  await d.page.click("[data-home=quick]");
  await d.page.click("#start-quick");
  await d.page.waitForSelector("#d-movie");
  assert.equal(await d.page.evaluate(() => document.activeElement?.id), "d-movie");
  await shot(d, "52-desktop-play", false);
  step("desktop layout; cursor starts in the first box");
  await d.ctx.close();
}

// ---------- 8. Slow checks ----------
async function soloTimed() {
  console.log("Solo with a 30-second timer");
  const p = await player("Timed");
  await p.page.goto(BASE + "/golf");
  await p.page.click("[data-seg=timer] [data-value='30']");
  await p.page.click("#tee-off");
  await p.page.waitForSelector("[data-timer]");
  await buildRoute(p, 4);
  await p.page.waitForSelector(".saved-line");
  await p.page.click("[data-act=undoLink]"); // un-hits the target: the route is incomplete again
  await p.page.waitForSelector("#hit-target");
  assert.match(await text(p, "#submit-route"), /Submit saved · 4/);
  assert.ok(!(await p.page.isDisabled("#submit-route")));
  step("route autosaved, then reopened while hunting for a shorter one");
  await p.page.waitForSelector(".result-hero", { timeout: 45_000 });
  assert.match(await text(p, ".rh-line"), /4/);
  step("timer expired; the saved route (4) was submitted automatically");
  await p.ctx.close();
}

async function hostHandover() {
  console.log("Host leaves; a guest takes over");
  const host = await player("Host2");
  const guest = await player("Guest");
  await host.page.goto(BASE + "/create");
  await host.page.fill("#name", "Hosty");
  await host.page.click("#setup button[type=submit]");
  await host.page.waitForSelector(".room-code");
  const code = (await text(host, ".room-code")).trim();
  await guest.page.goto(`${BASE}/join/${code}`);
  await guest.page.fill("#name", "Guest");
  await guest.page.click("#join button[type=submit]");
  await guest.page.waitForSelector(".room-code");
  await host.ctx.close();
  await guest.page.waitForSelector("[data-act=claimHost]");
  await guest.page.waitForTimeout(31_000);
  await guest.page.click("[data-act=claimHost]");
  await guest.page.waitForSelector("[data-act=start], #challenge-card");
  step("guest claimed host 30 s after the host disconnected");
  await guest.ctx.close();
}

// ---------- Connection database: records, achievements, shortest known route ----------
/** Solo Quick Play: skip the random first challenge, then set our own. */
async function soloCustomChallenge(p, from, to, first) {
  if (first) {
    await p.page.goto(BASE + "/");
    await p.page.click("[data-home=quick]");
    await p.page.click("#start-quick");
    await p.page.waitForSelector("#d-movie");
    // Solo Quick Play has no Give up (Shuffle or Skip instead): finish the pair to reach the next challenge.
    await submitRoute(p, 2);
  }
  await p.page.waitForSelector("#challenge-card");
  await p.page.click("#challenge-card details.custom summary");
  await p.page.fill("#c-start", from);
  await p.page.fill("#c-target", to);
  await p.page.click("[data-act=customChallenge]");
  await p.page.waitForSelector("#d-movie");
}
async function playSteps(p, steps) {
  for (const [movie, actor] of steps.slice(0, -1)) await addLink(p, movie, actor);
  await finishWith(p, steps[steps.length - 1][0]);
  await p.page.click("#submit-route");
  await p.page.waitForSelector(".result-hero");
}

async function records() {
  console.log("Connection database: records and shortest known routes");
  const id = Math.random().toString(36).slice(2, 7);
  const S = `Rec Start ${id}`;
  const T = `Rec Target ${id}`;
  const X = `Rec Middle ${id}`;
  const Y = `Rec Other ${id}`;
  const a = await player("RecA");
  await soloCustomChallenge(a, S, T, true);
  // Every mode uses the same matchup: the par pill sits on the connector between the cards.
  assert.equal(await a.page.getAttribute(".matchup .par-chip", "aria-label"), `Par ${await text(a, ".hb-par b")}`);
  assert.equal(await count(a, ".avatar.start"), 1); // the Start card's photo or initials
  assert.equal(await count(a, ".route .r-start .start-tee .i"), 1); // the route starts at the tee
  assert.equal(await count(a, ".matchup .avatar.target"), 1);
  await playSteps(a, [[`Film One ${id}`, X], [`Film Two ${id}`, Y], [`Film Three ${id}`, T]]);
  await a.page.waitForSelector("#benchmarks .ach:has-text('First route recorded')");
  // Made-up films are recorded, but never shown as a route to anyone: the shortest route uses genuine credits only.
  assert.match(await text(a, "#benchmarks"), /Personal best\s*3 strokes[\s\S]*Community record(?: \(timed\))?\s*3 strokes/);
  await a.page.waitForSelector("#solution .sol-compare");
  assert.match(await text(a, "#solution"), /Best possible\s*–[\s\S]*can't verify a route for this pairing/i); // never an invented solution
  assert.equal(await count(a, "#rv-box"), 0, "nothing to reveal");
  // Made-up films and actors are shown as can't-verify warnings (gold), never verified.
  assert.equal(await count(a, "#builder .r-check.ok"), 0);
  await shot(a, "70-records-first");
  step("first route recorded; personal best and community record shown; an unvalidated route is never shown as the shortest");

  // A shorter route through a different film: a personal best and a new community record.
  await soloCustomChallenge(a, S, T);
  await playSteps(a, [[`The Film One ${id}`, X], [`Film Four ${id}`, T]]);
  await a.page.waitForSelector("#benchmarks .ach.gold:has-text('New community record')");
  assert.match(await text(a, "#benchmarks"), /Provisional/);
  assert.match(await text(a, ".ach-more"), /New personal best/);
  assert.match(await text(a, "#benchmarks"), /Community record(?: \(timed\))?\s*2 strokes/);
  step("shorter route: new community record (provisional) and new personal best; 'The Film One' matched 'Film One'");

  // Another player, other direction of the same pairing: the record is matched.
  const b = await player("RecB");
  await soloCustomChallenge(b, T, S, true);
  await playSteps(b, [[`film four ${id}`, X.toUpperCase()], [`FILM ONE ${id}`, S]]);
  await b.page.waitForSelector("#benchmarks .ach:has-text('Community record matched')");
  assert.match(await text(b, "#benchmarks"), /Personal best\s*2 strokes/);
  step("reverse direction counts as the same pairing; record matched by a second player");

  // A pairing nobody has played: the database joins genuine connections (in the reference casts) from different games.
  await soloCustomChallenge(b, "Kate Winslet", "Leonardo DiCaprio");
  await playSteps(b, [["Titanic", "Leonardo DiCaprio"]]);
  await b.page.waitForSelector("#solution .sol-compare");
  assert.match(await text(b, "#solution"), /Perfect Connection!/i);
  assert.match(await text(b, "#solution"), /Par\s*\d[\s\S]*Your strokes\s*1[\s\S]*Verified[\s\S]*Best possible\s*1/i);
  assert.equal(await count(b, "#solution .route"), 0, "the route is never shown unasked");
  step("a route as short as the shortest verified one is recognised");
  await soloCustomChallenge(b, "Leonardo DiCaprio", "Jonah Hill");
  await playSteps(b, [["The Wolf of Wall Street", "Jonah Hill"]]);
  await soloCustomChallenge(b, "Kate Winslet", "Jonah Hill");
  await playSteps(b, [[`Long A ${id}`, `Rec P ${id}`], [`Long B ${id}`, `Rec Q ${id}`], [`Long C ${id}`, `Rec R ${id}`], [`Long D ${id}`, "Jonah Hill"]]);
  await b.page.waitForSelector("#solution .sol-compare");
  assert.match(await text(b, "#solution"), /Your strokes\s*4[\s\S]*Best possible\s*2[\s\S]*2 strokes shorter/i);
  await b.page.waitForSelector("#rv-box [data-reveal]");
  assert.match(await text(b, "#rv-box"), /Reveal shortest route[\s\S]*1 of 1 weekly reveal remaining[\s\S]*limited number of reveals each week[\s\S]*Resets .+ remaining/i);
  await b.page.click("#rv-box [data-reveal]");
  assert.match(await text(b, "#modal"), /Reveal this route\?[\s\S]*This will use 1 of your remaining 1 weekly reveal/);
  await b.page.click("#m-ok");
  await b.page.waitForSelector("#rv-box .route");
  const path = await text(b, "#rv-box");
  assert.match(path, /\(\d{4}\)[\s\S]*\(\d{4}\)[\s\S]*Jonah Hill/, "films are shown with their years");
  assert.doesNotMatch(path, /Long [A-D]|Rec [PQR]/, "made-up films and actors are never part of a shortest route");
  assert.equal(await count(b, "#rv-box .route .r-link"), 2);
  assert.match(path, /never uses another reveal[\s\S]*0 of 1 weekly reveal remaining/i);
  await shot(b, "71-shortest-verified", false);
  step("par, your strokes and best possible; the route only after a confirmed reveal (records only)");
  // The guest's one weekly reveal is used: the same pairing (either way round) stays free to view...
  await soloCustomChallenge(b, "Jonah Hill", "Kate Winslet");
  await playSteps(b, [[`Rev A ${id}`, `Rec S ${id}`], [`Rev B ${id}`, "Kate Winslet"]]);
  await b.page.waitForSelector("#rv-box .route"); // already revealed: shown again, nothing asked or used
  assert.match(await text(b, "#rv-box"), /never uses another reveal[\s\S]*0 of 1 weekly reveal remaining/);
  // ...while a new pairing can't be revealed until the week resets (shown with a live countdown).
  await soloCustomChallenge(b, "Tom Hanks", "Leonardo DiCaprio");
  await playSteps(b, [[`Rev C ${id}`, "Leonardo DiCaprio"]]);
  await b.page.waitForSelector("#rv-box [data-reveal][disabled]");
  assert.match(await text(b, "#rv-box"), /Weekly reveal limit reached[\s\S]*Resets Monday.+\d+ (day|hour|minute)s? .*remaining/i);
  step("guest: one reveal a week; revisits free, a new pairing locked with the reset time and countdown");


  // Statistics: records and contributions.
  await a.page.goto(BASE + "/stats");
  await a.page.waitForSelector("#records-stats .stat");
  const st = await text(a, "#records-stats");
  assert.match(st, /1\s*Personal bests set/);
  // 5 in the routes above, plus 2 for the random first pair (finished, as solo Quick Play has no Give up).
  assert.match(st, /7\s*Connections submitted/);
  assert.match(st, /First routes recorded/);
  await shot(a, "72-stats-records");
  step("statistics show records held, personal bests and contributions");
  await a.ctx.close();
  await b.ctx.close();
}

// ---------- Connection checks, fuzzy search ----------
async function connectionChecks() {
  console.log("Connection checks and fuzzy search");
  const p = await player("Checks");
  await soloCustomChallenge(p, "Tom Hanks", "Brad Pitt", true);
  // A misspelt film: a "Did you mean?" suggestion with its year, used only when tapped.
  await p.page.click("#d-movie");
  await p.page.keyboard.type("catch me if you cn");
  await p.page.waitForSelector("#d-movie-suggest:not([hidden]) .sg-head");
  assert.match(await text(p, "#d-movie-suggest"), /Did you mean\?[\s\S]*Catch Me If You Can \(2002\)/i);
  assert.equal(await p.page.inputValue("#d-movie"), "catch me if you cn", "never replaced automatically");
  await p.page.click("#d-movie-suggest [role=option]");
  assert.equal(await p.page.inputValue("#d-movie"), "Catch Me If You Can (2002)");
  // Exact and spacing variants of a name come first.
  await p.page.click("#add-actor");
  await p.page.keyboard.type("leonardo di caprio");
  await p.page.waitForSelector("#d-actor-suggest:not([hidden])");
  assert.match(await text(p, "#d-actor-suggest [role=option]"), /^Leonardo DiCaprio$/);
  assert.equal(await count(p, "#d-actor-suggest .sg-head"), 0, "a close match, not a guess");
  await p.page.click("#d-actor-suggest [role=option]");
  await p.page.click("#add-link");
  await p.page.waitForSelector('#builder .r-check.ok[data-ck="0"]');
  step("fuzzy search: Did you mean? with years, confirmed by a tap; verified link shows a mint tick");

  // An impossible connection: a red cross, the reason, and Submit refused until it's fixed.
  await addLink(p, "Star Wars (1977)", "Tom Holland");
  await finishWith(p, "Titanc");
  await p.page.waitForSelector('#builder .r-check.bad[data-ck="1"]');
  assert.match(await text(p, "#builder .r-why.bad"), /Tom Holland was born in 1996, after Star Wars \(1977\)/);
  await p.page.waitForSelector('#builder .r-check.warn[data-ck="2"]');
  assert.match(await text(p, "#builder .r-why.warn >> nth=-1"), /Titanc isn't in our film records[\s\S]*Did you mean Titanic \(1997\)\?/);
  await p.page.click("#submit-route");
  await p.page.waitForSelector(".toast:has-text(\"Connection 2 isn't possible\")");
  assert.equal(await count(p, ".result-hero"), 0);
  // The server refuses it too, whatever the browser does.
  const refused = await inPage(p, () => new Promise(async (done) => {
    const core = await import("/js/core.js");
    const seen = new MutationObserver(() => {
      const t = [...document.querySelectorAll(".toast")].map((x) => x.textContent).find((x) => /isn't possible: /.test(x));
      if (t) done(t);
    });
    seen.observe(document.body, { childList: true, subtree: true });
    (await import("/js/conn.js")).send({ type: "submit", route: [
      { movie: "Catch Me If You Can (2002)", actor: "Leonardo DiCaprio" }, { movie: "Star Wars (1977)", actor: "Tom Holland" }, { movie: "Titanc", actor: "Brad Pitt" }] });
    setTimeout(() => done(""), 5000);
  }));
  assert.match(refused, /Connection 2 isn't possible: Tom Holland was born in 1996/);
  assert.equal(await count(p, ".result-hero"), 0);
  step("impossible connection: red cross with the reason; Submit refused in the browser and by the server");

  // Corrected: the suggestion is tapped, the impossible link edited, and the route goes in.
  await p.page.click("#builder [data-act=useGuess]");
  await p.page.click('[data-act=editLink][data-i="1"]');
  await p.page.fill("#e-movie", "Once Upon a Time in Hollywood (2019)");
  await p.page.fill("#e-actor", "Brad Pitt");
  await p.page.keyboard.press("Escape");
  await p.page.click("[data-act=saveEdit]");
  await p.page.waitForSelector("#complete-banner");
  await p.page.waitForSelector('#builder .r-check.ok[data-ck="1"]');
  assert.equal(await count(p, "#builder .r-check.bad"), 0);
  await shot(p, "73-connection-checks");
  await p.page.click("#submit-route");
  await p.page.waitForSelector(".result-hero");
  await p.page.waitForSelector("#solution .sol-compare");
  assert.match(await text(p, "#solution"), /Perfect Connection![\s\S]*Your strokes\s*2[\s\S]*Verified[\s\S]*Best possible\s*2/i);
  await shot(p, "74-shortest-matched", false);
  step("corrected route submitted: all verified, matched the shortest verified route");
  await p.ctx.close();
}

// ---------- Weekly reveals and Perfect Connections with an account ----------
async function accountReveals() {
  console.log("Weekly reveals and Perfect Connections: server allowance, devices, duplicates, guest to account");
  const id = Date.now().toString(36);
  const p = await player("Reveal");
  // As a guest (counted on the server against this device), use the one weekly reveal...
  await soloCustomChallenge(p, "Tom Hanks", "Brad Pitt", true);
  await playSteps(p, [["Catch Me If You Can (2002)", "Leonardo DiCaprio"], ["Once Upon a Time in Hollywood (2019)", "Brad Pitt"]]);
  await p.page.waitForSelector("#solution .ach.perfect");
  await p.page.waitForSelector("#rv-box [data-reveal]");
  assert.match(await text(p, "#rv-box"), /1 of 1 weekly reveal remaining/);
  await p.page.click("#rv-box [data-reveal]");
  await p.page.click("#m-ok");
  await p.page.waitForSelector("#rv-box .route");
  assert.equal((await inPage(p, async () => (await import("/js/core.js")).api("/api/reveals"))).used, 1);
  step("guest reveal counted on the server for this device");

  // ...then create an account on this device: the guest reveal counts, so switching adds nothing.
  await signUp(p, `rev_${id}@example.com`, `rev_${id}`);
  let st = await inPage(p, async () => (await import("/js/core.js")).api("/api/reveals"));
  assert.equal(st.limit, 5);
  assert.equal(st.used, 1, "the guest's reveal this week is carried into the account");
  await p.page.goto(BASE + "/profile");
  await p.page.waitForSelector(".rv-card .rv-strip");
  assert.match(await text(p, ".rv-card"), /Weekly reveals[\s\S]*4 of 5 weekly reveals remaining[\s\S]*Resets .+ remaining/i);
  assert.equal(await count(p, ".rv-card .rv-strip i.on"), 4);
  assert.equal(await count(p, ".rv-card .rv-strip i"), 5);
  step("signed in: 5 a week; the guest reveal counted once; profile shows the film strip and reset countdown");

  // A new hole: the reveal is recorded on the account; duplicate simultaneous requests use one reveal.
  await soloCustomChallenge(p, "Kate Winslet", "Jonah Hill", true);
  await playSteps(p, [[`Acc A ${id}`, `Acc X ${id}`], [`Acc B ${id}`, `Acc Y ${id}`], [`Acc C ${id}`, "Jonah Hill"]]);
  await p.page.waitForSelector("#rv-box [data-reveal]");
  const hole = Number(await p.page.getAttribute("#solution", "data-hole"));
  const results = await Promise.all([1, 2, 3, 4].map(() => revealApi(p, hole)));
  assert.ok(results.every((r) => r.route?.steps?.length === 2), "each request gets the route");
  assert.equal(results.filter((r) => r.free === false).length, 1, "only one request used a reveal");
  st = await inPage(p, async () => (await import("/js/core.js")).api("/api/reveals"));
  assert.equal(st.used, 2);
  step("repeated simultaneous requests use a single reveal");

  // Another device, signed in to the same account: the same count and reveals, without using another.
  const q = await player("Reveal2");
  await signInAs(q, `rev_${id}@example.com`, `rev_${id}`);
  await q.page.goto(BASE + "/profile");
  await q.page.waitForSelector(".rv-card .rv-strip");
  assert.match(await text(q, ".rv-card"), /3 of 5 weekly reveals remaining/);
  await soloCustomChallenge(q, "Jonah Hill", "Kate Winslet", true);
  await playSteps(q, [[`Acc D ${id}`, "Kate Winslet"]]);
  await q.page.waitForSelector("#rv-box [data-reveal]");
  assert.match(await text(q, "#rv-box [data-reveal]"), /View revealed route/);
  step("cross-device: the same allowance, and a route revealed on one device is free on another");

  // Perfect Connections are recorded on the account by the server (from the room), once per pairing:
  // a verified route one longer than the shortest, then a perfect one, then the same pairing again.
  await soloCustomChallenge(p, "Kate Winslet", "Leonardo DiCaprio", true);
  await playSteps(p, [["Titanic (1997)", "Kathy Bates"], ["Titanic (1997)", "Leonardo DiCaprio"]]);
  await p.page.waitForSelector("#solution .sol-compare");
  assert.equal(await count(p, "#solution .ach.perfect"), 0);
  await soloCustomChallenge(p, "Mark Hamill", "Harrison Ford");
  await playSteps(p, [["Star Wars (1977)", "Harrison Ford"]]);
  await p.page.waitForSelector("#solution .ach.perfect");
  await soloCustomChallenge(p, "Harrison Ford", "Mark Hamill");
  await playSteps(p, [["Star Wars (1977)", "Mark Hamill"]]);
  await p.page.waitForSelector("#solution .ach.perfect"); // recognised, but the replayed pairing isn't counted again
  await p.page.waitForTimeout(1500); // the results are recorded on the account
  await p.page.goto(BASE + "/profile");
  await p.page.waitForFunction(() => /\b1\s*Perfect Connections/.test(document.querySelector("#perfect-stats")?.innerText || ""));
  assert.match(await text(p, "#perfect-card"), /1\s*Perfect Connections[\s\S]*50%\s*Of eligible holes[\s\S]*1\s*Longest streak/i);
  step("Perfect Connections on the profile from the account: total, share of eligible holes, longest streak");
  await p.ctx.close();
  await q.ctx.close();
}

// ---------- Home screen and My Courses navigation ----------
async function homeAndShare() {
  console.log("Home screen, sharing a golf round as a course");
  const p = await player("Share");
  await p.page.goto(BASE + "/");
  await p.page.waitForSelector(".logo-hero[src^=\"/img/logo.webp?v=\"]");
  assert.equal(await count(p, ".home .topbar .brand-mark"), 0, "no small logo on the home header");
  const boxes = await p.page.$$eval(".home .tb-right .icon-btn", (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height, r.top]; }));
  assert.equal(boxes.length, 2);
  assert.deepEqual(boxes[0], boxes[1], "stats and settings buttons share size and row");
  // New player: How to Play sits above the game modes until watched.
  const order = await p.page.$$eval(".home > a, .home > nav", (els) => els.map((e) => e.id || e.className));
  assert.ok(order.indexOf("how-to-play") < order.indexOf("modes"));
  // One two-column grid of eight cards, in the agreed order, all the same height.
  const grid = await p.page.$$eval(".modes .mode-tile", (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [e.querySelector("b").textContent, Math.round(r.height), Math.round(r.left)]; }));
  assert.deepEqual(grid.map((g) => g[0]), ["Practice", "Solo Round", "Play with Friends", "Join a Game", "Official Courses", "My Courses", ...(grid.length === 8 ? ["Clubhouse"] : []), "Leaderboards"]);
  assert.equal(new Set(grid.map((g) => g[1])).size, 1, "every card the same height");
  assert.equal(new Set(grid.map((g) => g[2])).size, 2, "two columns");
  // Two-line descriptions, every line shown in full, and one muted mint for every icon.
  const tiles = await p.page.$$eval(".modes .mode-tile", (els) => els.map((e) => ({ lines: [...e.querySelectorAll("small span")].map((x) => [x.textContent, x.scrollWidth <= x.clientWidth + 1]), color: getComputedStyle(e.querySelector(".mt-icon")).color })));
  assert.ok(tiles.every((t) => t.lines.length === 2 && t.lines.every(([, fits]) => fits)), JSON.stringify(tiles.map((t) => t.lines)));
  assert.deepEqual(tiles[0].lines.map((l) => l[0]), ["Sharpen your skills", "one hole at a time"]);
  assert.equal(new Set(tiles.map((t) => t.color)).size, 1, "every icon the same colour");
  await shot(p, "01-home", false);
  await p.page.click("#my-courses");
  await p.page.waitForSelector(".my-courses .empty");
  step("ticket logo, aligned header icons, How to Play first for new players, My Courses on home");

  // A finished random golf round becomes a course with the round as its first score.
  await p.page.goto(BASE + "/golf");
  await p.page.click("#tee-off");
  for (let h = 1; h <= 9; h++) {
    await topbarHas(p, new RegExp(`Hole ${h}\\b`));
    await submitRoute(p, 2);
    await p.page.click("[data-act=advance]");
  }
  await p.page.waitForSelector(".share-course");
  // Scorecard image: drawn on the device, previewed, never showing the route.
  await p.page.click("[data-act=shareCard]");
  await p.page.waitForSelector("#share-preview img");
  await p.page.click("#sh-native");
  await p.page.waitForFunction(() => window.__shared);
  const card = await p.page.evaluate(() => window.__shared);
  assert.match(card, /18 strokes/);
  assert.ok(!card.includes("Share Film"), "scorecard share never reveals routes");
  await shot(p, "15-share-scorecard", false);
  await p.page.waitForSelector("#modal", { state: "hidden" }); // a completed share closes the sheet
  await p.page.click("[data-act=shareCourse]");
  await p.page.fill("#sc-name", "Share Test Nine");
  await p.page.fill("#sc-creator", "Shay");
  await p.page.click("#sc-go");
  await p.page.waitForSelector(".notice.good");
  assert.match(await text(p, ".course-hero"), /Share Test Nine[\s\S]*Shay/);
  assert.equal(await count(p, "#leaderboard tbody tr"), 1);
  assert.match(await text(p, "#leaderboard tbody tr"), /Shay[\s\S]*18/);
  const code = p.page.url().split("/").pop().split("?")[0];
  // The course holds exactly the round's holes.
  const info = await (await fetch(`${BASE}/api/courses/${code}`)).json();
  assert.equal(info.holeCount, 9);
  assert.equal(info.holes, null);
  await p.page.goBack();
  await p.page.waitForSelector("#shared-course");
  // Challenge a friend now sends the identical course.
  await p.page.evaluate(() => (window.__shared = null));
  await p.page.click("[data-act=challengeCourse]");
  await p.page.click("#sh-native");
  await p.page.waitForFunction(() => window.__shared);
  assert.ok((await p.page.evaluate(() => window.__shared)).includes(`/c/${code}`), "challenge links to the same course");
  await p.page.goto(BASE + "/");
  await p.page.click("#my-courses");
  await p.page.waitForSelector(`.course-card[data-code="${code}"] .cc-stats:has-text('18')`);
  step(`golf round shared as course ${code}; round is the first leaderboard score; listed in My Courses`);
  await p.ctx.close();
}

// ---------- Sharing: challenge links, daily links, profile, official courses, previews ----------
async function sharing() {
  console.log("Sharing and growth");
  const m = await (await fetch(BASE + "/api/meta")).json();
  const [a, b] = [m.actors[10], m.actors[200]];
  const link = `/q?s=${encodeURIComponent(a)}&t=${encodeURIComponent(b)}&p=5&d=hard&sc=3&by=Zed&via=share`;

  // Another device opens a challenge link, sees it first, then plays exactly that challenge.
  const p = await player("Fresh");
  await p.page.addInitScript(() => localStorage.setItem("cinelinks:ach:seen", "[]"));
  await p.page.goto(BASE + link);
  await p.page.waitForSelector("#ch-play");
  assert.match(await p.page.innerText("h2"), /Zed challenges you/);
  assert.equal(await start(p), a);
  assert.equal(await target(p), b);
  assert.match(await text(p, ".vs-score"), /3[\s\S]*not verified/);
  await shot(p, "70-challenge-invite", false);
  await p.page.click("#ch-play");
  await p.page.waitForSelector("#d-movie");
  assert.equal(await start(p), a);
  assert.equal(await target(p), b);
  assert.equal(await text(p, ".hb-par b"), "5");
  await submitRoute(p, 2);
  await p.page.waitForSelector(".vs-result");
  assert.match(await text(p, ".vs-result"), /Zed[\s\S]*You win/);
  await p.page.waitForSelector(".unlock");
  assert.match(await text(p, ".unlock"), /First links/);
  await shot(p, "71-challenge-result", false);
  step("challenge link: invite screen, same actors and par, sender's score shown as unverified, unlock notice");

  // Share back: same challenge, with my score; result card preview; no route in the text.
  await p.page.click("[data-act=challengeFriend]");
  await p.page.waitForSelector("#share-preview img");
  await shot(p, "72-share-sheet", false);
  await p.page.click("#sh-native");
  await p.page.waitForFunction(() => window.__shared);
  const back = await p.page.evaluate(() => window.__shared);
  assert.ok(back.includes("/q?") && back.includes("p=5") && back.includes("d=hard") && back.includes("sc=2"), back);
  assert.ok(!back.includes("Fresh Film"), "never the route");
  await p.page.waitForSelector("#modal", { state: "hidden" });
  await p.page.evaluate(() => (window.__shared = null));
  await p.page.click("[data-act=shareResult]");
  await p.page.waitForSelector("#share-preview img");
  await p.page.click("#sh-link");
  step("challenge back and share result: link keeps actors, par, difficulty; card preview drawn");

  // Broken links say so and never start a different game.
  for (const bad of [`/q?s=Nobody%20Real&t=${encodeURIComponent(b)}&p=5`, `/q?s=${encodeURIComponent(a)}&t=${encodeURIComponent(b)}&p=9`, `/q?s=${encodeURIComponent(a)}&t=${encodeURIComponent(a)}&p=5`]) {
    await p.page.goto(BASE + bad);
    await p.page.waitForSelector(".state-card");
    assert.match(await text(p, ".state-card"), /doesn't work/);
  }
  step("invalid challenge links show an explanation");

  // Daily links: past days open that day (practice only); future days say so; never another day.
  const today = await (await fetch(BASE + "/api/daily")).json();
  const first = await (await fetch(BASE + "/api/daily?n=1")).json();
  assert.equal(first.number, 1);
  assert.equal((await fetch(BASE + `/api/daily?n=${today.number + 1}`)).status, 404);
  assert.equal((await fetch(BASE + "/api/daily?n=0")).status, 404);
  if (today.number > 1) {
    await p.page.goto(BASE + "/daily/1");
    await p.page.waitForSelector("#practise");
    assert.equal(await start(p), first.start);
    assert.equal(await target(p), first.target);
    assert.match(await p.page.innerText("body"), /won't count/);
  }
  await p.page.goto(BASE + `/daily/${today.number + 5}`);
  await p.page.waitForSelector(".state-card");
  assert.match(await text(p, ".state-card"), new RegExp(`no Daily #${today.number + 5}`));
  assert.ok(p.page.url().endsWith(`/daily/${today.number + 5}`), "no silent redirect");
  await p.page.goto(BASE + `/daily/${today.number}`);
  await p.page.waitForSelector("#share-challenge");
  await p.page.click("#share-challenge");
  await p.page.click("#sh-native");
  await p.page.waitForFunction(() => window.__shared);
  assert.ok((await p.page.evaluate(() => window.__shared)).includes(`/daily/${today.number}`));
  step("daily links: past day as practice, future day refused without redirect, share before playing");

  // My Profile: rank, nickname, trophies; /stats still works.
  await p.page.goto(BASE + "/profile");
  await p.page.waitForSelector(".profile-head");
  assert.match(await text(p, ".rank-line"), /Rookie/);
  await p.page.click("#pf-name");
  await p.page.fill("#pf-input", "Zara");
  await p.page.click("#pf-form button.primary");
  await p.page.waitForSelector(".profile-name:has-text('Zara')");
  assert.equal(await count(p, "#trophies li"), 25); // including Weekly Champion and the five Perfect Connection milestones
  await shot(p, "73-profile");
  await p.page.goto(BASE + "/stats");
  await p.page.waitForSelector(".profile-head");
  step("My Profile: rank, nickname saved, trophies; /stats opens it");

  // Explore links to Official Courses, kept apart from community courses; each opens as Official.
  await p.page.goto(BASE + "/courses/explore");
  await p.page.waitForSelector("#ex-list li");
  for (const code of ["HLLYWD", "CLASSC"]) assert.equal(await count(p, `#ex-list [data-code="${code}"]`), 0, "official courses aren't in the community list");
  await p.page.click("#ex-official-link");
  await p.page.waitForSelector(".family-card");
  await shot(p, "74-explore-official", false);
  await p.page.click('.family-card a.fam-head[data-family="hollywood"]');
  await p.page.waitForSelector("#leaderboard .len-switch");
  await p.page.click("#leaderboard .len-switch a:has-text('18 holes')");
  // The card opens this month's edition (Untimed by default).
  const hw = (await (await fetch(BASE + "/api/meta")).json()).families.find((f) => f.id === "hollywood").edition;
  await p.page.waitForSelector(`.course-hero :text('${hw.untimed["18"]}')`);
  assert.match(await text(p, ".course-hero"), new RegExp(`Official course[\\s\\S]*Hollywood Hills[\\s\\S]*${hw.label} · Casual[\\s\\S]*6° to the pin`, "i"));
  const info = await (await fetch(BASE + `/api/courses/${hw.untimed["18"]}`)).json();
  assert.equal(info.holeCount, 18);
  assert.equal(info.holes, null, "actors stay hidden");
  step("Explore links to Official Courses, apart from community courses; official course page works and hides the actors");

  // Link previews and counters.
  const html = await (await fetch(BASE + link)).text();
  assert.ok(html.includes(`Can you link ${a.replace(/&/g, "&amp;").replace(/'/g, "'")} to`), "challenge preview title");
  assert.ok(html.includes(`content="${BASE}/img/og.jpg?v=`), "absolute preview image");
  const evil = await (await fetch(BASE + "/q?s=%3Cscript%3E&t=x&p=5")).text();
  assert.ok(!evil.includes("<script>") && evil.includes("6° to the pin · Connect the stars. Beat the par."), "unknown names never reach the preview");
  assert.match(await (await fetch(BASE + "/c/HLLYWD")).text(), /Hollywood Hills · 6° to the pin/);
  assert.match(await (await fetch(BASE + "/daily/1")).text(), /Daily Challenge #1/);
  assert.equal((await fetch(BASE + "/api/event", { method: "POST", body: JSON.stringify({ type: "open", src: "challenge" }) })).status, 200);
  assert.equal((await fetch(BASE + "/api/event", { method: "POST", body: JSON.stringify({ type: "open", src: "me@x.com" }) })).status, 400);
  step("link previews for challenge, course and daily links; unknown names rejected; anonymous counters validated");
  await p.ctx.close();
}

// ---------- Accounts (needs the local Supabase stand-in: see README) ----------
const MOCK = process.env.SUPABASE_MOCK || "http://127.0.0.1:54321";
const restAs = (key, path) => fetch(`${MOCK}/rest/v1/${path}`, { headers: { apikey: key } }).then((r) => r.json());
async function signUp(p, email, username = email.split("@")[0].replace(/\W/g, "_")) {
  await p.page.goto(BASE + "/profile");
  await p.page.click("[data-act-acc=signin]");
  await p.page.fill("#au-user", username);
  await p.page.fill("#au-email", email);
  await p.page.fill("#au-pass", "correct-horse-1");
  await p.page.fill("#au-pass2", "correct-horse-1");
  await p.page.check("#au-agree");
  await p.page.click("#au-go");
  await p.page.waitForSelector(`.account-card:has-text('@${username}')`);
}
const inPage = (p, fn, arg) => p.page.evaluate(fn, arg);
/** Ask the reveal API directly for a hole's route, as a modified client could. */
const revealApi = (p, hole) =>
  inPage(p, async (hole) => {
    const code = location.pathname.split("/")[2] ?? document.querySelector("[data-code]")?.dataset.code;
    const sessions = Object.keys(localStorage).filter((k) => k.startsWith("cinelinks:session:")).map((k) => JSON.parse(localStorage[k]));
    const s = sessions.find((x) => x.code === code) ?? sessions.sort((a, b) => b.at - a.at)[0];
    return (await import("/js/core.js")).api("/api/reveal", { room: s.code, playerId: s.pid, token: s.token, hole }).catch((e) => ({ error: e.message }));
  }, hole);
/** Ask the room server for a hole's shortest route directly, as a modified client could. */
const askPath = (p, hole) =>
  inPage(p, (hole) => new Promise(async (done) => {
    const c = await import("/js/conn.js");
    c.setRoomHooks({ path: done });
    c.send({ type: "path", hole });
    setTimeout(() => done({ timeout: true }), 5000);
  }), hole);
async function accounts() {
  console.log("Accounts: guest play, sign-up, import, recording, security, devices");
  const m = await (await fetch(BASE + "/api/meta")).json();
  assert.ok(m.accounts?.enabled, "run against a Worker with the local Supabase stand-in");
  const ann = await player("Ann");
  // Guest play first: nothing needs an account.
  await ann.page.goto(BASE + `/q?s=${encodeURIComponent(m.actors[5])}&t=${encodeURIComponent(m.actors[300])}&p=5`);
  await ann.page.click("#ch-play");
  await submitRoute(ann, 2);
  await ann.page.goto(BASE + "/profile");
  await ann.page.waitForSelector(".account-cta");
  await shot(ann, "80-profile-guest", false);
  await ann.page.click("[data-act-acc=signin]");
  await ann.page.waitForSelector("#au-google");
  await shot(ann, "81-sign-in", false);
  await ann.page.click("[data-close]");

  // The Create account form: checks before sending, then the e-mail confirmation link.
  const cf = await player("Confirm");
  await cf.page.goto(BASE + "/");
  await cf.page.click("[data-auth=signin]");
  await cf.page.waitForSelector(".auth-tabs [data-mode=signin][aria-pressed=true]");
  assert.equal(await count(cf, "#au-pass2"), 0);
  await cf.page.click(".auth-tabs [data-mode=create]");
  await cf.page.fill("#au-user", "Cleo Film!");
  assert.equal(await cf.page.inputValue("#au-user"), "cleofilm");
  await cf.page.fill("#au-email", "cleo+confirm@example.com");
  await cf.page.fill("#au-pass", "correct-horse-1");
  await cf.page.fill("#au-pass2", "correct-horse-2");
  await cf.page.click("#au-go");
  await cf.page.waitForSelector("#au-error:has-text(\"don't match\")");
  await cf.page.click("#au-show");
  assert.equal(await cf.page.getAttribute("#au-pass", "type"), "text");
  await shot(cf, "81-create-account");
  await cf.page.fill("#au-pass2", "correct-horse-1");
  await cf.page.click("#au-go");
  await cf.page.waitForSelector("#au-error:has-text('13 or older')");
  assert.equal(await count(cf, ".au-agree a[href='/terms'][target=_blank], .au-agree a[href='/privacy'][target=_blank]"), 2, "the policies are linked on the form");
  await cf.page.check("#au-agree");
  await cf.page.click("#au-go");
  await cf.page.waitForSelector(":text('Check your e-mail')");
  assert.match(await text(cf, "#modal"), /@cleofilm/);
  await cf.page.click("[data-close]");
  await cf.page.click("[data-auth=signin]");
  await cf.page.fill("#au-email", "cleo+confirm@example.com");
  await cf.page.fill("#au-pass", "correct-horse-1");
  await cf.page.click("#au-go");
  await cf.page.waitForSelector("#au-error:has-text('confirm your e-mail')");
  const link = (await (await fetch(`${MOCK}/auth/v1/__confirm_link?email=${encodeURIComponent("cleo+confirm@example.com")}`, { headers: { apikey: "sb_publishable_test" } })).json()).url;
  await cf.page.goto(link);
  await cf.page.waitForSelector("#toast:has-text('Welcome to 6° to the pin, @cleofilm')");
  await cf.page.goto(BASE + "/profile");
  await cf.page.waitForSelector(".account-card:has-text('@cleofilm')");
  await cf.ctx.close();
  step("Create account: username, e-mail, password twice; mismatch caught; confirmation link signs in with the username set");

  await signUp(ann, "ann@example.com", "ann");
  const imported = Number((await text(ann, ".rank-line")).match(/([\d,]+) XP/)[1].replace(/,/g, ""));
  assert.equal(imported, 35, `guest progress imported (${imported} XP)`);
  assert.match(await text(ann, "#account-card"), /Includes [\d,]+ XP brought in from guest play/);
  step(`guest plays first; sign-up imports this device's progress (${imported} XP, marked imported)`);

  // Username, display name, country, privacy.
  await ann.page.click("[data-act-acc=edit]");
  await ann.page.fill("#acc-user", "Ann_Test!");
  assert.equal(await ann.page.inputValue("#acc-user"), "ann_test");
  await ann.page.fill("#acc-name", "Ann");
  await ann.page.selectOption("#acc-country", "GB");
  await ann.page.click("#acc-form button.primary");
  await ann.page.waitForSelector(".account-card:has-text('@ann_test')");
  assert.match(await text(ann, ".account-card"), /United Kingdom/);
  step("username, display name and country saved");

  // The Daily and a golf round are recorded from the game rooms.
  await ann.page.goto(BASE + "/daily");
  await ann.page.click("#play-daily");
  await submitRoute(ann, 3);
  await ann.page.waitForSelector("[data-act=shareDaily]");
  await ann.page.goto(BASE + "/golf");
  await ann.page.click("#tee-off");
  for (let h = 1; h <= 9; h++) {
    await topbarHas(ann, new RegExp(`Hole ${h}\\b`));
    await submitRoute(ann, 2);
    await ann.page.click("[data-act=advance]");
  }
  await ann.page.waitForSelector(".final");
  await ann.page.waitForTimeout(800);
  await ann.page.goto(BASE + "/profile");
  await ann.page.waitForSelector(".history li");
  const hist = await text(ann, ".history");
  assert.match(hist, /Golf round[\s\S]*18 \(−32\)|Golf round/);
  assert.match(hist, /Daily #\d+/);
  assert.match(await text(ann, "#account-card"), /1\s*Daily streak/);
  await shot(ann, "82-profile-account");
  step("Daily and 9-hole round recorded from the server; streak and history on the profile");

  // Claiming the same game again changes nothing.
  const again = await inPage(ann, async () => {
    const { api, store } = await import("/js/core.js");
    const live = store.get("daily:room");
    const s = store.get("session:" + live.code);
    return api("/api/account/claim", { room: live.code, playerId: s.pid, token: s.token, hole: 1 });
  });
  assert.equal(again.duplicate, true);
  const xpBefore = await text(ann, ".rank-line");
  await ann.page.reload();
  await ann.page.waitForSelector(".account-card");
  assert.equal(await text(ann, ".rank-line"), xpBefore, "XP unchanged by a repeated claim");
  step("a repeated claim is ignored (no extra XP)");

  // Another player can't read or change Ann's data, or claim her games.
  const bob = await player("Bob");
  await signUp(bob, "bob@example.com");
  const probe = await inPage(bob, async (mock) => {
    const { store, api } = await import("/js/core.js");
    const t = store.get("auth").access_token;
    const h = { apikey: "sb_publishable_test", authorization: `Bearer ${t}`, "content-type": "application/json" };
    const games = await fetch(`${mock}/rest/v1/games?select=user_id`, { headers: h }).then((r) => r.json());
    const profiles = await fetch(`${mock}/rest/v1/profiles?select=username`, { headers: h }).then((r) => r.json());
    const xp = await fetch(`${mock}/rest/v1/player_progress`, { method: "PATCH", headers: h, body: JSON.stringify({ xp: 99999 }) }).then((r) => r.status);
    const rpc = await fetch(`${mock}/rest/v1/rpc/record_game`, { method: "POST", headers: h, body: JSON.stringify({ p_user: store.get("auth").user.id, p_game: {} }) }).then((r) => r.status);
    const ach = await fetch(`${mock}/rest/v1/player_achievements`, { method: "POST", headers: h, body: JSON.stringify({ user_id: store.get("auth").user.id, achievement: "grand_tour", source: "server" }) }).then((r) => r.status);
    let claim;
    try { await api("/api/account/claim", { room: "ABCDE", playerId: "x", token: "y", hole: 1 }); } catch (e) { claim = e.status; }
    return { games, profiles, xp, rpc, ach, claim };
  }, MOCK);
  assert.deepEqual(probe.games, [], "Bob sees no one else's games");
  assert.deepEqual(probe.profiles.map((r) => r.username), ["bob"], "Bob sees only his own profile");
  assert.ok(probe.xp >= 400 && probe.rpc >= 400 && probe.ach >= 400, `writes refused: ${JSON.stringify(probe)}`);
  assert.ok(probe.claim >= 400, "claiming someone else's game is refused");
  const pub = await restAs("sb_publishable_test", "rpc/public_profiles");
  assert.ok(pub.some((r) => r.username === "ann_test") && pub.every((r) => !("email" in r)), "public profiles: chosen fields only, no e-mail");
  assert.equal((await restAs("sb_publishable_test", "games")).code, "42501", "visitors can't read games");
  step("second player and visitor: no access to others' rows; XP, achievements and results can't be written");

  // Same account on another device: same profile; that device adds nothing twice.
  const ann2 = await player("Ann2");
  await ann2.page.goto(BASE + "/profile");
  await ann2.page.click("[data-act-acc=signin]");
  await ann2.page.click(".auth-tabs [data-mode=signin]");
  await ann2.page.fill("#au-email", "ann@example.com");
  await ann2.page.fill("#au-pass", "correct-horse-1");
  await ann2.page.click("#au-go");
  await ann2.page.waitForSelector(".account-card:has-text('@ann_test')");
  assert.equal(await text(ann2, ".rank-line"), xpBefore, "same XP on the second device");
  assert.match(await text(ann2, ".history"), /Daily #\d+/);
  step("signed in on a second device: same username, XP and history");

  // Google (pretend provider in the stand-in), then delete that account.
  const gail = await player("Gail");
  await gail.page.goto(BASE + "/profile");
  await gail.page.click("[data-act-acc=signin]");
  await gail.page.click("#au-google");
  await gail.page.waitForSelector(".account-card");
  assert.match(await text(gail, ".profile-name"), /Gail Google/);
  // Signed up without the form (Google): asked once to accept the current Terms and Privacy Policy.
  await gail.page.waitForSelector("#pol-ok");
  await gail.page.click("#pol-ok");
  await gail.page.waitForSelector("#modal", { state: "hidden" });
  const gid = (await restAs("sb_secret_test", "profiles?select=id&display_name=eq.Gail%20Google"))[0].id;
  assert.equal((await restAs("sb_secret_test", `policy_acceptances?select=document&user_id=eq.${gid}`)).length, 2, "acceptance recorded");
  // Deletion from the account form: typed confirmation; a recent Google sign-in stands in for a password.
  await gail.page.click("[data-act-acc=edit]");
  await gail.page.click("#acc-del");
  assert.ok(await gail.page.$eval("#del-ok", (b) => b.disabled), "delete stays off until DELETE is typed");
  await gail.page.fill("#del-word", "delete");
  await gail.page.click("#del-ok");
  await gail.page.waitForSelector(".account-cta");
  assert.deepEqual(await restAs("sb_secret_test", "profiles?select=id&display_name=eq.Gail%20Google"), [], "deleted account leaves no profile");
  step("Google sign-in returns to the profile; policies accepted once; account deletion removes the data");

  // Settings: download a copy of the account's data, then delete it (password required).
  const dee = await player("Dee");
  await signUp(dee, "dee@example.com", "dee");
  await dee.page.click("[data-ui=settings]");
  const [dl] = await Promise.all([dee.page.waitForEvent("download"), dee.page.click("[data-acc=download]")]);
  const data = JSON.parse(await (await import("node:fs/promises")).readFile(await dl.path(), "utf8"));
  assert.equal(data.account.account.email, "dee@example.com");
  assert.equal(data.account.profile.username, "dee");
  assert.equal(data.account.policy_acceptances.length, 2, "sign-up recorded the accepted policy versions");
  assert.ok(data.device && !JSON.stringify(data.device).includes("access_token"), "device data without the session");
  await dee.page.click("#s-delete");
  await dee.page.fill("#del-word", "DELETE");
  await dee.page.fill("#del-pass", "wrong-password-1");
  await dee.page.click("#del-ok");
  await dee.page.waitForSelector("#del-err:has-text(\"isn't right\")");
  assert.equal((await restAs("sb_secret_test", "profiles?select=id&username=eq.dee")).length, 1, "a wrong password deletes nothing");
  await dee.page.fill("#del-pass", "correct-horse-1");
  await dee.page.click("#del-ok");
  await dee.page.waitForSelector("#toast:has-text('Your account has been deleted')");
  assert.deepEqual(await restAs("sb_secret_test", "profiles?select=id&username=eq.dee"), []);
  await dee.ctx.close();
  step("Settings: download my data (account and device); delete account needs DELETE and the password");

  // Sign out: back to guest, games still playable.
  await ann2.page.click("[data-act-acc=edit]");
  await ann2.page.click("#acc-out");
  await ann2.page.waitForSelector(".account-cta");
  await ann2.page.goto(BASE + "/daily");
  await ann2.page.waitForSelector(".matchup");
  step("sign out returns to guest play");
  for (const p of [ann, bob, ann2, gail]) await p.ctx.close();
}

// ---------- Clubhouse (needs the local Supabase stand-in) ----------
async function setUsername(p, username, name) {
  await p.page.goto(BASE + "/profile");
  await p.page.click("[data-act-acc=edit]");
  await p.page.fill("#acc-user", username);
  await p.page.fill("#acc-name", name);
  await p.page.click("#acc-form button.primary");
  await p.page.waitForSelector(`.account-card:has-text('@${username}')`);
}
async function clubhouse() {
  console.log("Clubhouse: friends, privacy, challenges, head to head, notifications");
  const guest = await player("Guest");
  await guest.page.goto(BASE + "/clubhouse");
  await guest.page.waitForSelector(".club-pitch [data-auth]");
  await shot(guest, "85-club-guest", false);
  const ann = await player("Annie");
  const bob = await player("Bobby");
  await signUp(ann, "annie@example.com");
  await setUsername(ann, "annie", "Annie");
  await signUp(bob, "bobby@example.com");
  await setUsername(bob, "bobby", "Bobby");
  step("guest sees what an account adds; two players choose usernames");

  await ann.page.goto(BASE + "/clubhouse");
  await ann.page.fill("#find-q", "bobby");
  await ann.page.click("#find-results [data-cl=add]");
  await ann.page.waitForSelector("#requests :text('Requested')");
  await bob.page.goto(BASE + "/");
  await bob.page.waitForSelector("#club-badge:not([hidden])");
  assert.equal(await text(bob, "#club-badge"), "1");
  await bob.page.click("#clubhouse-link");
  await bob.page.waitForSelector(".notes :text('sent you a friend request')");
  await shot(bob, "86-club-request");
  await bob.page.click("#requests [data-cl=accept]");
  await bob.page.waitForSelector("#friends :text('Annie')");
  await ann.page.goto(BASE + "/clubhouse");
  await ann.page.waitForSelector("#friends :text('Bobby')");
  await ann.page.waitForSelector(".notes :text('accepted your friend request')");
  await ann.page.fill("#find-q", "bobby");
  await ann.page.waitForSelector("#find-results .tag:text('Friend')");
  step("search by username, request, unread badge, accept; both see the friendship");

  // Privacy: Bobby hides his stats; Annie sees his profile without them; a guest sees Annie's public profile.
  await bob.page.goto(BASE + "/profile");
  await bob.page.click("[data-act-acc=edit]");
  await bob.page.selectOption("#acc-stats", "private");
  await bob.page.click("#acc-form button.primary");
  await bob.page.waitForSelector(".account-card:has-text('only you')");
  await ann.page.goto(BASE + "/u/bobby");
  await ann.page.waitForSelector(":text('keeps their stats private')");
  assert.equal(await count(ann, "[data-pl=challenge]"), 1);
  await guest.page.goto(BASE + "/u/annie?invite=1");
  await guest.page.waitForSelector(".nudge:has-text('invited you')");
  await guest.page.waitForSelector("[data-auth]:has-text('Sign in to add Annie')");
  assert.ok(!(await guest.page.innerText("body")).includes("@example.com"));
  await shot(guest, "87-player-guest");
  await bob.page.goto(BASE + "/u/annie");
  await bob.page.waitForSelector(".stats");
  await shot(bob, "88-player-friend");
  step("profiles: stats hidden when private; invite link for guests; no e-mail shown");

  // A direct challenge: Annie invites Bobby to a Quick Duel from the Clubhouse.
  await ann.page.goto(BASE + "/clubhouse");
  await ann.page.click("#friends [data-cl=challenge]");
  await ann.page.click("#ch-live");
  await ann.page.click("#quick-duel");
  await ann.page.click("[data-seg=style] [data-value=async]");
  await ann.page.fill("#d-name", "Annie");
  await ann.page.click("[data-seg=timer] [data-value='0']");
  await ann.page.click("#duel-setup button[type=submit]");
  await ann.page.waitForSelector(".turn-card :text('Your turn')");
  await ann.page.waitForSelector("#toast:has-text('has been invited')");
  await ann.page.click("[data-act=beginTurn]");
  await submitRoute(ann, 2);
  await bob.page.goto(BASE + "/clubhouse");
  await bob.page.waitForSelector(".notes :text('challenged you')");
  await bob.page.click("[data-cl=play]");
  await bob.page.waitForSelector("#join");
  await bob.page.fill("#name", "Bobby");
  await bob.page.click("#join button[type=submit]");
  await bob.page.click("[data-act=beginTurn]");
  await submitRoute(bob, 3);
  await bob.page.waitForSelector(".result-hero");
  await ann.page.waitForSelector(".result-hero");
  await ann.page.waitForTimeout(1500);
  step("challenge sent from the Clubhouse into a Quick Duel; the friend plays it from the notification");

  await ann.page.goto(BASE + "/clubhouse");
  await ann.page.waitForSelector(".notes :text('is complete')");
  await ann.page.click("#friends [data-cl=h2h]");
  await ann.page.waitForSelector(".h2h-score");
  assert.match(await text(ann, ".h2h-score"), /1\s*Won\s*0\s*Tied\s*0\s*Lost/);
  assert.match(await text(ann, "#modal"), /Won 2–3/);
  await shot(ann, "89-head-to-head");
  await ann.page.click("[data-close]");
  await bob.page.goto(BASE + "/clubhouse");
  await bob.page.click("#friends [data-cl=h2h]");
  await bob.page.waitForSelector(".h2h-score");
  assert.match(await text(bob, ".h2h-score"), /0\s*Won\s*0\s*Tied\s*1\s*Lost/);
  await bob.page.click("#modal [data-close]");
  // The completed challenge offers a rematch, straight into a new challenge to the same friend.
  await bob.page.click("[data-cl=rematch]");
  await bob.page.waitForSelector("#modal h2:has-text('Challenge')");
  await bob.page.click("#modal [data-close]");
  step("head to head from the verified result, the same from both sides; challenge completed; rematch offered");

  // Removing a friend; blocking.
  await ann.page.goto(BASE + "/u/bobby");
  await ann.page.click("[data-pl=more]");
  await ann.page.click("#pm-block");
  await ann.page.waitForURL(/\/clubhouse$/);
  await bob.page.goto(BASE + "/u/annie");
  await bob.page.waitForSelector(":text('Profile not available')");
  await bob.page.goto(BASE + "/clubhouse");
  await bob.page.fill("#find-q", "annie");
  await bob.page.waitForSelector("#find-results :text('No players found')");
  step("blocking removes the friendship and hides the player from search and profiles");

  await guest.page.goto(BASE + "/daily");
  await guest.page.waitForSelector(".matchup");
  step("guest play unchanged");
  for (const p of [guest, ann, bob]) await p.ctx.close();
}

// ---------- Public courses: visibility, sharing, Explore, live rounds on a course ----------
async function publicCourses() {
  console.log("Public courses: visibility, sharing, Explore Courses, live rounds on a course");
  const ann = await player("Ann");
  const bob = await player("Bob");
  const tag = Math.random().toString(36).slice(2, 7);
  const name = `Explore ${tag}`;

  // Golf Mode offers the three ways to play.
  await bob.page.goto(BASE + "/golf");
  for (const id of ["#go-new", "#go-explore", "#go-code"]) await bob.page.waitForSelector(id);
  await bob.page.click("#go-code");
  await bob.page.waitForSelector("#gc-code");
  await shot(bob, "80-golf-options", false);
  step("Golf Mode: New Round, Explore Courses, Enter Course Code");

  // Ann generates a course: Private by default, then publishes one as Public.
  await ann.page.goto(BASE + "/courses/new");
  await ann.page.waitForSelector("[data-seg=visibility] [data-value=private][aria-pressed=true]");
  await ann.page.waitForFunction(() => document.querySelector("#cb-start")?.value.length > 2);
  await ann.page.fill("#cb-creator", "Ann");
  await ann.page.fill("#cb-name", name);
  await ann.page.click("[data-seg=visibility] [data-value=public]");
  await ann.page.click("#cb-publish");
  await ann.page.waitForSelector(".course-hero");
  const code = ann.page.url().split("/").pop();
  assert.match(await text(ann, ".hero-vis"), /Public/);
  const holes = (await ann.page.evaluate((c) => fetch(`/api/courses/${c}`, { headers: { "x-player-key": localStorage.getItem("cinelinks:playerKey").replace(/"/g, "") } }).then((r) => r.json()), code)).holes;
  assert.equal(holes?.length, 9, "the creator can read the holes");
  await ann.page.click("#copy-code");
  await ann.page.waitForSelector(".toast");
  await ann.page.click("#share-course");
  await ann.page.click("#sh-native");
  await ann.page.waitForFunction(() => window.__shared);
  const shared = await ann.page.evaluate(() => window.__shared);
  assert.ok(shared.includes(name) && shared.includes(code), "the invitation names the course and its code");
  step(`course ${code} published as Public; code copy and share include name and code`);

  // Bob finds it in Explore by name, with the 9-hole filter and Recent sort, and plays it.
  await bob.page.evaluate(() => localStorage.setItem("cinelinks:name", JSON.stringify("Bob")));
  await bob.page.goto(BASE + "/courses/explore");
  await bob.page.fill("#ex-q", tag);
  await bob.page.click("[data-seg=holes] [data-value='9']");
  await bob.page.click("[data-seg=sort] [data-value=recent]");
  await bob.page.waitForSelector(`.ex-row[data-code="${code}"]`);
  const row = await text(bob, `.ex-row[data-code="${code}"]`);
  assert.match(row, new RegExp(`${name}[\\s\\S]*by Ann[\\s\\S]*9 holes[\\s\\S]*Par \\d+`));
  await shot(bob, "81-explore", false);
  await bob.page.click("[data-seg=holes] [data-value='18']");
  await bob.page.waitForSelector(".ex-empty");
  await bob.page.click("[data-seg=holes] [data-value='9']");
  await bob.page.click(`[data-play="${code}"]`);
  await topbarHas(bob, /Hole 1\b/);
  assert.equal(await start(bob), holes[0].start, "same actors as the published course");
  step("found by search, filter and sort; Play starts the course with its original holes");

  // Ann makes it Private from My Courses: gone from Explore, the code still works.
  await ann.page.goto(BASE + "/courses/mine");
  await ann.page.waitForSelector(`.course-card[data-code="${code}"] .tag.vis.public`);
  await shot(ann, "82-my-courses-share", false);
  await ann.page.click(`[data-more="${code}"]`);
  assert.match(await text(ann, "#modal"), new RegExp(code));
  await ann.page.click("[data-menu=vis]");
  await ann.page.waitForFunction((c) => /Private/.test(document.querySelector(`.course-card[data-code="${c}"]`)?.innerText || ""), code);
  const listed = await ann.page.evaluate((q) => fetch(`/api/courses/public?q=${q}`).then((r) => r.json()), tag);
  assert.deepEqual(listed.courses, [], "private courses are not listed");
  const info = await ann.page.evaluate((c) => fetch(`/api/courses/${c}`).then((r) => r.json()), code);
  assert.equal(info.visibility, "private");
  assert.equal(info.code, code);
  assert.equal(info.board.inProgress.length + info.board.ranked.length, 1, "Bob's attempt is kept");
  step("made Private: removed from Explore; code, attempts and leaderboard unchanged");

  // A live multiplayer round on the saved course: its holes and timer, fixed.
  await ann.page.goto(`${BASE}/c/${code}`);
  await ann.page.click("#live-course");
  await ann.page.waitForSelector("#fc-code");
  assert.equal(await ann.page.inputValue("#fc-code"), code);
  await ann.page.fill("#name", "Ann");
  await ann.page.click("#setup button[type=submit]");
  await ann.page.waitForSelector("#lobby-course");
  assert.match(await text(ann, "#lobby-course"), new RegExp(name));
  const room = (await text(ann, ".room-code")).trim();
  const cal = await player("Cal");
  await cal.page.goto(`${BASE}/join/${room}`);
  await cal.page.fill("#name", "Cal");
  await cal.page.click("#join button[type=submit]");
  await cal.page.waitForSelector("#lobby-course");
  await ann.page.waitForFunction(() => document.querySelectorAll(".players li").length === 2);
  await ann.page.click("[data-act=start]");
  for (const p of [ann, cal]) await p.page.waitForSelector("#d-movie");
  assert.equal(await start(cal), holes[0].start);
  assert.equal(await target(cal), holes[0].target);
  step("live room on the course: same first hole as the published course");
  for (const p of [ann, bob, cal]) await p.ctx.close();
}

async function recovery() {
  console.log("Account recovery: forgotten password, reset link, sign-in links that land on Home");
  const r = await player("Rita");
  await signUp(r, "rita@example.com", "rita");
  await r.page.click("[data-act-acc=signout]");
  await r.page.waitForSelector(".account-cta:has-text('Playing as a guest')");
  await r.page.click("[data-act-acc=signin]");
  await r.page.click(".auth-tabs [data-mode=signin]");
  await r.page.fill("#au-email", "rita@example.com");
  await r.page.click("#au-forgot");
  await r.page.waitForSelector("#modal :text('set a new password')");
  // The live project may send the link to its Site URL (Home) instead of /auth/callback: both must work.
  const link = await (await fetch(MOCK + "/auth/v1/__recovery_link?root=1&email=rita@example.com", { headers: { apikey: "sb_publishable_test" } })).json();
  await r.page.goto(link.url);
  await r.page.waitForSelector("#np-pass");
  await r.page.fill("#np-pass", "new-horse-battery-2");
  await r.page.click("#np button");
  await r.page.waitForSelector(".account-card:has-text('@rita')");
  assert.ok(!(await r.page.innerText("body")).includes("Playing as a guest"));
  await r.page.goto(BASE + "/");
  assert.equal(await count(r, ".signin-btn"), 0, "no Sign in button when signed in");
  step("forgot password: e-mail, link (even when it lands on Home), new password, signed in, no Sign in button");
  // The session survives a reload and a new tab; signing out in one tab updates the other.
  await r.page.reload();
  await r.page.waitForSelector("#club-badge, .home");
  assert.equal(await count(r, ".signin-btn"), 0);
  const other = await r.ctx.newPage();
  await other.goto(BASE + "/profile");
  await other.waitForSelector(".account-card:has-text('@rita')");
  await other.click("[data-act-acc=signout]");
  await r.page.waitForSelector(".signin-btn");
  await other.close();
  // The new password works; the old one doesn't.
  await r.page.goto(BASE + "/profile");
  await r.page.click("[data-act-acc=signin]");
  await r.page.click(".auth-tabs [data-mode=signin]");
  await r.page.fill("#au-email", "rita@example.com");
  await r.page.fill("#au-pass", "correct-horse-1");
  await r.page.click("#au-go");
  await r.page.waitForSelector("#au-error:not([hidden])");
  await r.page.fill("#au-pass", "new-horse-battery-2");
  await r.page.click("#au-go");
  await r.page.waitForSelector(".account-card:has-text('@rita')");
  step("session persists across reloads and tabs; sign-out reaches every tab; new password works, old one doesn't");
}

async function signInAs(p, email, username) {
  await p.page.goto(BASE + "/profile");
  await p.page.click("[data-act-acc=signin]");
  await p.page.click(".auth-tabs [data-mode=signin]");
  await p.page.fill("#au-email", email);
  await p.page.fill("#au-pass", "correct-horse-1");
  await p.page.click("#au-go");
  await p.page.waitForSelector(`.account-card:has-text('@${username}')`);
}
async function library() {
  console.log("My Courses library: played, favourites, official, search, sort, sync between devices");
  const l = await player("Lib");
  // Filters in the agreed order; the search field is labelled and has real width beside Sort.
  await l.page.goto(BASE + "/courses/mine");
  await l.page.waitForSelector("#my-filter button");
  assert.deepEqual(await l.page.$$eval("#my-filter button", (b) => b.map((x) => x.textContent.trim())), ["All", "Favourites", "My Creations", "From Friends", "Played", "Drafts"]);
  assert.equal(await text(l, "label[for=mc-q]"), "Search");
  assert.ok((await l.page.$eval("#mc-q", (e) => e.getBoundingClientRect().width)) > 150, "search field is usable");
  // Viewing or playing an official course doesn't add it; favouriting it (on its page) does.
  await l.page.goto(BASE + "/c/HLLYW9");
  await l.page.waitForSelector("[data-play-len='9']");
  // The launch course's page plays this month's edition; the library keeps it under the permanent code.
  if (await l.page.$("#pc-name")) await l.page.fill("#pc-name", l.label);
  assert.match(await l.page.getAttribute("[data-play-len='9']", "data-code"), /^UHW[A-HJ-NP-Z2-9]{2}9$/);
  await l.page.click("[data-play-len='9']");
  await l.page.waitForURL(/\/room\//);
  await l.page.goto(BASE + "/courses/mine");
  await l.page.waitForSelector(".empty:has-text('No courses yet')");
  await l.page.goto(BASE + "/c/HLLYW9");
  await l.page.click("#fav-course");
  await l.page.waitForSelector("#fav-course[aria-pressed=true]");
  await l.page.goto(BASE + "/courses/mine");
  const card = '.course-card[data-code="HLLYW9"]';
  await l.page.waitForSelector(`${card} .tag:has-text('Official')`);
  // Its history is kept: it counts as played, and Play Again / View Leaderboard are equal.
  for (const f of ["favourites", "played"]) {
    await l.page.click(`[data-seg=show] [data-value=${f}]`);
    await l.page.waitForSelector(card);
  }
  const widths = await l.page.$$eval(`${card} .cc-actions > .grow`, (els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  assert.equal(widths.length, 2);
  assert.ok(Math.abs(widths[0] - widths[1]) <= 1, `equal buttons ${widths}`);
  await l.page.click("[data-seg=show] [data-value=all]");
  await l.page.fill("#mc-q", "zzzz");
  await l.page.waitForSelector(".empty:has-text('No matches')");
  await l.page.fill("#mc-q", "hlly");
  await l.page.waitForSelector(card);
  await l.page.selectOption("#mc-sort", "name");
  await shot(l, "70-my-courses-library", false);
  step("official course joins My Courses only when favourited (not viewed or played); filter order; labelled search; sort; equal buttons");

  // Registered: the library follows the account to another device, and removals sync too.
  await signUp(l, "lib@example.com", "lib_user");
  const l2 = await player("Lib2");
  await signInAs(l2, "lib@example.com", "lib_user");
  await l2.page.goto(BASE + "/courses/mine");
  await l2.page.waitForSelector(`${card} [data-fav][aria-pressed=true]`);
  await l2.page.click(`[data-more="HLLYW9"]`);
  await l2.page.click("[data-menu=forget]");
  await l2.page.click("#m-ok");
  await l2.page.waitForSelector(".empty");
  await new Promise((r) => setTimeout(r, 800));
  await l.page.goto(BASE + "/courses/mine");
  await l.page.waitForSelector(".empty:has-text('No courses yet')");
  // Removing it deleted nothing else: the course and its page are still there.
  await l.page.goto(BASE + "/c/HLLYW9");
  await l.page.waitForSelector(".course-hero");
  step("library synced to a second device (favourite kept); removal synced back; course untouched");
}

async function resume() {
  console.log("Continue a game on another device: exact hole, connections, scorecard; abandon; no duplicates");
  const a = await player("Ria");
  const id = Date.now().toString(36).slice(-5);
  const email = `ria${id}@example.com`;
  const user = `ria_${id}`;
  await signUp(a, email, user);
  await a.page.goto(BASE + "/golf");
  await a.page.click("#tee-off");
  await a.page.waitForSelector("#d-movie");
  const code = a.page.url().split("/").pop();
  await submitRoute(a, 3);
  await a.page.click("[data-act=advance]");
  await topbarHas(a, /Hole 2\b/);
  await addLink(a, "Carried Film", "Carried Costar");
  await new Promise((r) => setTimeout(r, 2000)); // the unfinished connection autosaves
  await a.page.goto(BASE + "/");
  // A second device: same account, nothing local.
  const b = await player("Ria2");
  await signInAs(b, email, user);
  await b.page.goto(BASE + "/games");
  await b.page.waitForSelector(`.game-row[data-code="${code}"]`);
  assert.match(await text(b, `.game-row[data-code="${code}"]`), /Golf · 9 holes[\s\S]*Hole 2 of 9/);
  await b.page.click(`.game-row[data-code="${code}"] a`);
  await topbarHas(b, /Hole 2\b/);
  await b.page.waitForSelector(".r-link");
  assert.match(await text(b, ".r-link"), /Carried Film[\s\S]*Carried Costar/);
  step("second device: game listed from the account; resumed on hole 2 with the unfinished connection");
  // Finish hole 2 on device B; device A sees the same scorecard and carries on.
  await finishWith(b, "Final Film");
  await b.page.click("#submit-route");
  await b.page.waitForSelector("[data-act=advance]");
  await a.page.goto(BASE + `/room/${code}`);
  await a.page.waitForSelector("[data-act=advance]");
  await a.page.click("[data-act=scorecard]").catch(() => {});
  // Abandon on device B: gone from the account; the game never produces a result twice.
  await b.page.goto(BASE + "/games");
  await b.page.click(`.game-row[data-code="${code}"] [data-remove]`);
  await b.page.click("#m-ok");
  await b.page.waitForSelector(".game-row, .message, h2");
  const c = await player("Ria3");
  await signInAs(c, email, user);
  await c.page.goto(BASE + "/games");
  await c.page.waitForSelector("text=No games in progress");
  step("both devices share one game state; abandoned games leave every device's list");
}

// ---------- Header account control ----------
async function header() {
  console.log("Header: Sign in for guests, avatar when signed in, everywhere; My Stats in Settings");
  const g = await player("Hdr");
  await g.page.goto(BASE + "/");
  await g.page.waitForSelector(".home .tb-right .signin-btn");
  assert.equal(await count(g, ".tb-right .acc-avatar"), 0, "no avatar for guests");
  await g.page.goto(BASE + "/courses");
  await g.page.waitForSelector(".tb-right .signin-btn");
  // In a game the header is crowded: Sign in becomes an icon.
  await g.page.goto(BASE + "/golf");
  await g.page.click("#tee-off");
  await g.page.waitForSelector("#d-movie");
  await g.page.waitForSelector(".tb-right .signin-icon[aria-label='Sign in']");
  // Guests reach their stats from Settings; leaving a hole in progress asks first.
  await g.page.click("[data-ui=settings]");
  await g.page.click(".settings-link");
  await g.page.waitForSelector("#m-ok:has-text('Leave for now')");
  await g.page.click("#m-ok");
  await g.page.waitForSelector(".score-dist");
  step("guests: Sign in on every header (an icon in games); My Stats in Settings; leaving a game asks first");

  const id = Date.now().toString(36).slice(-5);
  await signUp(g, `hdr${id}@example.com`, `hdr_${id}`);
  await g.page.goto(BASE + "/");
  await g.page.waitForSelector(".tb-right .acc-avatar");
  assert.equal(await count(g, ".tb-right .signin-btn, .tb-right .signin-icon"), 0, "no Sign in once signed in");
  // The avatar the player picks is the one in every header.
  await g.page.goto(BASE + "/profile");
  await g.page.click("#pf-avatar");
  await g.page.click("[data-av=rocket]");
  await g.page.waitForFunction(() => localStorage.getItem("cinelinks:account:avatar")?.includes("rocket"));
  await g.page.goto(BASE + "/leaderboards");
  const html = await g.page.$eval(".tb-right .acc-avatar", (e) => e.innerHTML);
  assert.ok(html.includes('d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"'), "the chosen (rocket) avatar is shown");
  // Reloading never flashes the guest state: the header is right on first paint.
  await g.page.reload();
  await g.page.waitForSelector(".tb-right .acc-avatar");
  step("signed in: the chosen avatar replaces Sign in on every header, with no guest flash");
}

// Official courses have a button per length; other courses one Play button.
const playSel = (code) => `#play-course-btn, [data-play-len][data-code="${code}"]`;
async function startCourse(p, code) {
  await p.page.goto(BASE + `/c/${code}`);
  await p.page.waitForSelector(playSel(code));
  if (await p.page.$("#pc-name")) await p.page.fill("#pc-name", p.label);
  await p.page.click(playSel(code));
}
async function competition() {
  console.log("Competition: Official Courses, leaderboards, Weekly Challenge, groups, activity");
  const meta = await (await fetch(BASE + "/api/meta")).json();
  assert.equal(meta.families.length, 12);
  const week = meta.weekly.find((w) => w.startsAt <= Date.now() && w.startsAt + 7 * 864e5 > Date.now());
  assert.ok(week, "a Weekly Challenge is open");

  // A guest finds both from Home, sees every championship in both lengths, and can open the rankings.
  const guest = await player("Guest");
  await guest.page.goto(BASE + "/");
  // The Weekly Challenge sits right under the Daily Challenge.
  // Title and competition name on separate lines; week, length and time left kept.
  assert.match(await text(guest, "#weekly-tile"), new RegExp(`Week ${week.week}[\\s\\S]*left[\\s\\S]*Weekly Challenge\\n${week.name.replace(/^Weekly Challenge:\s*/i, "")}\\n${week.holes} holes`, "i"));
  assert.equal(await guest.page.$eval("#daily-tile", (d) => d.nextElementSibling?.id), "weekly-tile");
  await guest.page.click("#official-link");
  await guest.page.waitForSelector(".family-card");
  assert.equal(await count(guest, ".family-card"), 12);
  // One card per championship, both lengths with their par in separate pills; no length buttons.
  // Each shows this month's edition: Untimed codes to play, Ranked codes for the leaderboards.
  const f0 = meta.families[0];
  const E0 = f0.edition;
  assert.ok(E0 && /\d{4}$/.test(E0.label), "a monthly edition is live");
  const H = `.family-card:has([data-family="${f0.id}"])`;
  const off = (meta.official ?? []).reduce((m, c) => ((m[c.code] = c), m), {});
  assert.equal(await count(guest, ".family-card .len, [data-seg=olen]"), 0);
  assert.deepEqual(await guest.page.$$eval(`${H} .len-pill`, (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim())), [`9 HOLES Par ${off[E0.untimed["9"]].par}`, `18 HOLES Par ${off[E0.untimed["18"]].par}`, `COMPETITIVE 2 min a hole`]);
  assert.match(await text(guest, `${H} .anytime`), new RegExp(`${E0.label} edition`));
  assert.match(await text(guest, ".refresh-note"), new RegExp(`${E0.label} editions\\. Next refresh: 1 \\w+ \\d{4} \\((in \\d+ days|tomorrow|today)\\)`));
  // No Featured section: every permanent course is listed once, under "All courses", each marked "Play anytime".
  assert.equal(await count(guest, ".official .featured"), 0);
  assert.equal(await count(guest, "#fam-list .family-card"), meta.families.length);
  assert.equal(await count(guest, "#fam-list .anytime"), meta.families.length);
  assert.match(await text(guest, ".official"), /All courses/);
  assert.doesNotMatch(await text(guest, ".official"), /All championships|Featured/);
  assert.equal(await count(guest, ".official #weekly-card, .official .weekly-card"), 0, "the Weekly Challenge stays on Home, not repeated here");
  const order = await guest.page.$$eval("#fam-list .family-card [data-family]", (els) => els.map((e) => e.dataset.family));
  const rank = { easy: 0, medium: 1, hard: 2 };
  const diffs = order.map((id) => rank[meta.families.find((f) => f.id === id).difficulty]);
  assert.deepEqual(diffs, [...diffs].sort((a, b) => a - b), "sorted Easy, Medium, Hard");
  // Every course has a Ranked option, with its clock.
  assert.equal(await count(guest, ".family-card .len-pill.timed"), 12);
  const tf = meta.families.find((f) => f.id === "comedy");
  // Filters: played status and difficulty combine, easiest first throughout.
  const fams = async () => guest.page.$$eval("#fam-list .family-card [data-family]", (els) => els.map((e) => e.dataset.family));
  await guest.page.click("[data-seg=odiff] [data-value='hard']");
  const hard = meta.families.filter((f) => f.difficulty === "hard").map((f) => f.id);
  assert.deepEqual((await fams()).sort(), [...hard].sort());
  await guest.page.click("[data-seg=ostatus] [data-value='new']");
  assert.deepEqual((await fams()).sort(), [...hard].sort(), "nothing played yet");
  await guest.page.click("[data-seg=ostatus] [data-value='played']");
  assert.equal(await count(guest, "#fam-list .family-card"), 0);
  assert.match(await text(guest, "#fam-list"), /No courses match these filters/);
  await guest.page.click("#off-reset");
  await guest.page.waitForSelector("[data-seg=ostatus] [data-value='all'][aria-pressed=true]");
  assert.equal(await count(guest, "#fam-list .family-card"), 12);
  await shot(guest, "90-official");
  await guest.page.click(`${H} a.fam-head`);
  // The course page: "Play 9-hole course" and "Play 18-hole course", each with its par.
  await guest.page.waitForSelector("[data-play-len='9']");
  assert.match(await text(guest, "[data-play-len='9']"), new RegExp(`Play 9-hole course\\s*Par ${off[E0.untimed["9"]].par}`));
  assert.match(await text(guest, "[data-play-len='18']"), new RegExp(`Play 18-hole course\\s*Par ${off[E0.untimed["18"]].par}`));
  assert.equal(await count(guest, "#play-course-btn"), 0);
  await guest.page.click("#leaderboard .len-switch a:has-text('18 holes')");
  await guest.page.waitForSelector(`.course-hero :text('${E0.untimed["18"]}')`);
  // The 18-hole choice carries through: Official Courses and its leaderboard links now open 18 holes.
  await guest.page.goto(BASE + "/official");
  assert.equal(await guest.page.getAttribute(`${H} a.fam-head`, "href"), `/c/${E0.untimed["18"]}`);
  await guest.page.click(`${H} a:has-text('Leaderboard')`);
  await guest.page.waitForSelector("[data-seg=length] [data-value='18'][aria-pressed=true]");
  await guest.page.goto(BASE + `/c/${E0.untimed["9"]}`);
  await guest.page.waitForSelector("[data-play-len='9']");
  await guest.page.goto(BASE + "/official");
  assert.equal(await guest.page.getAttribute(`${H} a.fam-head`, "href"), `/c/${E0.untimed["9"]}`);
  // Untimed by default, explained before starting; Ranked switches both lengths to this month's Ranked courses.
  const TE = tf.edition;
  await guest.page.goto(BASE + `/c/${TE.untimed["9"]}`);
  await guest.page.waitForSelector("[data-seg=clock] [data-value='off'][aria-pressed=true]");
  assert.match(await text(guest, "#mode-note"), /Casual: no clock\.\s*Counts towards your stats, XP and trophies, but not the leaderboard/);
  assert.match(await text(guest, ".edition-line"), new RegExp(`${TE.label} edition\\.\\s*Next refresh`));
  assert.equal(await guest.page.getAttribute("[data-play-len='18']", "data-code"), TE.untimed["18"]);
  await guest.page.click("[data-seg=clock] [data-value='on']");
  assert.match(await text(guest, "#mode-note"), /Competitive: (2 minutes a hole\.\s*Max 18 mins for 9 holes, Max 36 mins for 18|3 minutes a hole\.\s*Max 27 mins for 9 holes, Max 54 mins for 18)\. Each hole has its own clock[\s\S]*best verified round this month[\s\S]*Replay to improve it/);
  assert.equal(await guest.page.getAttribute("[data-play-len='9']", "data-code"), TE.ranked["9"]);
  assert.equal(await guest.page.getAttribute("[data-play-len='18']", "data-code"), TE.ranked["18"]);
  assert.match(await text(guest, "[data-play-len='18']"), /Play 18-hole course\s*Competitive · 2 minutes a hole/);
  // The Untimed page has no leaderboard of its own; the Ranked page has this month's, by length, with the archive.
  assert.match(await text(guest, "#leaderboard"), /Casual rounds count towards your stats, XP and trophies, not the leaderboard/);
  await guest.page.goto(BASE + `/c/${TE.ranked["18"]}`);
  await guest.page.waitForSelector("#timed-note");
  assert.match(await text(guest, "#timed-note"), /Timed course: 2 minutes a hole/);
  await guest.page.waitForSelector("[data-seg=clock] [data-value='on'][aria-pressed=true]");
  assert.match(await text(guest, "#leaderboard h3"), new RegExp(`${TE.label} · 18 holes`));
  assert.equal(await guest.page.$eval("#ed-pick", (s) => s.value), TE.ranked["18"]);
  assert.deepEqual(await guest.page.$$eval("#ed-pick option", (o) => o.map((x) => x.textContent)).then((l) => [l[0], l[l.length - 1]]), [`${TE.label} (this month)`, "Launch edition"]);
  // The launch courses keep their own boards and say where new rounds are played.
  await guest.page.goto(BASE + `/c/${tf.timed.codes["9"]}`);
  await guest.page.waitForSelector("#timed-note");
  assert.match(await text(guest, ".len-actions"), new RegExp(`viewing the launch edition\\. Its results are kept; new rounds are played on the ${TE.label} edition`));
  assert.equal(await guest.page.getAttribute("#leaderboard .len-switch a:has-text('Untimed')", "href"), `/c/${tf.codes["9"]}#leaderboard`);
  await guest.page.goto(BASE + `/leaderboards?board=course&code=${TE.ranked["18"]}`);
  await guest.page.waitForSelector("[data-seg=length] [data-value='18'][aria-pressed=true]");
  assert.equal(await guest.page.$eval("#lb-edition", (s) => s.value), "cur");
  await guest.page.goto(BASE + `/leaderboards?board=course&code=${tf.timed.codes["9"]}`);
  await guest.page.waitForSelector("#lb-edition");
  assert.equal(await guest.page.$eval("#lb-edition", (s) => s.value), "launch-timed");
  // Both lengths play from the same page: the 18-hole course starts from the 9-hole page...
  await guest.page.goto(BASE + `/c/${E0.untimed["9"]}`);
  if (await guest.page.$("#pc-name")) await guest.page.fill("#pc-name", "Guest");
  await guest.page.click("[data-play-len='18']");
  await guest.page.waitForURL(/\/room\//);
  await topbarHas(guest, /Hole 1\b[\s\S]*of 18/);
  const room18 = guest.page.url();
  // ...and the unfinished round is offered as Continue on that length, never lost.
  await guest.page.goto(BASE + `/c/${E0.untimed["9"]}`);
  await guest.page.waitForSelector("[data-resume-len='18']");
  assert.match(await text(guest, "[data-resume-len='18']"), /Continue 18-hole round/);
  await guest.page.click("[data-resume-len='18']");
  await guest.page.waitForURL(room18);
  // A weekly round in progress: Home and the weekly card both offer Continue, back to the same round.
  await startCourse(guest, week.code);
  await guest.page.waitForURL(/\/room\//);
  const wkRoom = guest.page.url();
  await guest.page.waitForSelector("#d-movie");
  await guest.page.goto(BASE + "/");
  await guest.page.waitForSelector("#weekly-tile");
  assert.match(await text(guest, "#weekly-tile"), /Weekly Challenge\s*\S[\s\S]*Continue/);
  assert.equal(new URL(await guest.page.$eval("#weekly-tile", (a) => a.href)).pathname, new URL(wkRoom).pathname);
  await guest.page.click("#weekly-tile");
  await guest.page.waitForURL(wkRoom);
  step("Official Courses: all courses, Easy to Hard, this month's edition and next refresh; combinable filters; par pills; untimed by default and Ranked explained before starting; monthly Ranked boards with the archive; launch boards kept; unfinished rounds and the weekly round continue");
  await guest.page.goto(BASE + "/");
  await guest.page.click("#leaderboards-link");
  await guest.page.waitForSelector("#lb-body .card");
  await shot(guest, "91-leaderboards-guest");
  step("guest: Weekly beside Daily on Home; Official Courses (12 x 9 and 18 holes); chosen length carried to course page and leaderboard");

  const fay = await player("Fay");
  const gus = await player("Gus");
  await signUp(fay, "fay@example.com", "fay");
  await signUp(gus, "gus@example.com", "gus");
  // Friends: Fay asks, Gus accepts.
  await fay.page.goto(BASE + "/clubhouse");
  await fay.page.waitForSelector(".weekly-card");
  await fay.page.fill("#find-q", "gus");
  await fay.page.click("#find-results [data-cl=add]");
  await gus.page.goto(BASE + "/clubhouse");
  await gus.page.click("#requests [data-cl=accept]");
  await gus.page.waitForSelector("#friends :text('fay')");
  step("two accounts become friends; the Weekly Challenge leads the Clubhouse");

  // Groups: Fay creates one (name and icon) and invites Gus, a friend; Gus accepts in the Clubhouse.
  await fay.page.click("#gr-new");
  await fay.page.fill("#gr-name", "Friday Film Club");
  await fay.page.click(".icon-pick label:has(input[value=popcorn])");
  await fay.page.click("#gr-f button.primary");
  await fay.page.waitForURL(/\/groups\//);
  const gid = new URL(fay.page.url()).pathname.split("/")[2];
  await fay.page.click("[data-inv]");
  await fay.page.waitForSelector("[data-inv]:has-text('Invited')");
  await fay.page.click(".modal [data-close]:has-text('Done')");
  await fay.page.waitForSelector(".group-head :text('Friday Film Club')");
  assert.match(await text(fay, ".group .notice"), /work with two/, "a hint while the group is small");
  await gus.page.goto(BASE + "/clubhouse");
  await gus.page.waitForSelector(".notes :text('invited you to Friday Film Club')");
  await gus.page.click("#groups [data-gi=accept]");
  await gus.page.waitForURL(new RegExp(`/groups/${gid}`));
  await gus.page.click("[data-seg=gtab] [data-value=members]");
  await gus.page.waitForSelector("#g-body .pl-row:has-text('fay') .tag:has-text('Owner')");
  assert.equal(await count(gus, "[data-g=member], [data-g=reset], #g-edit"), 0, "members can't manage the group");
  await shot(gus, "92-group-members");
  step("groups: create with name and icon, invite a friend, accept from the Clubhouse; members can't manage it");

  // Invitation link: a visitor with no account signs up from the link and lands in the group.
  await fay.page.click("[data-seg=gtab] [data-value=members]");
  const code = (await text(fay, ".league-code")).trim();
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  const hal = await player("Hal");
  await hal.page.goto(BASE + `/l/${code}`);
  await hal.page.waitForSelector("#gi :text('Friday Film Club')");
  await hal.page.click("#gi-create");
  await hal.page.fill("#au-user", "hal");
  await hal.page.fill("#au-email", "hal@example.com");
  await hal.page.fill("#au-pass", "correct-horse-1");
  await hal.page.fill("#au-pass2", "correct-horse-1");
  await hal.page.check("#au-agree");
  await hal.page.click("#au-go");
  await hal.page.waitForURL(new RegExp(`/groups/${gid}`));
  step("invitation link: a new player signs up and joins in one go");

  // Admin controls: Fay removes Hal and blocks him from rejoining, then replaces the link.
  await fay.page.goto(BASE + `/groups/${gid}`);
  await fay.page.click("[data-seg=gtab] [data-value=members]");
  await fay.page.click("#g-body .pl-row:has-text('hal') [data-g=member]");
  await fay.page.click("#mm-ban");
  await fay.page.waitForSelector("#g-body :text('Removed and blocked from rejoining')");
  await hal.page.goto(BASE + `/groups/${gid}`);
  await hal.page.waitForSelector("#grp :text('private to its members')");
  await hal.page.goto(BASE + `/g/${code}`);
  await hal.page.click("#gi-join");
  await hal.page.waitForSelector("#toast:has-text(\"can't join\")");
  await fay.page.click("[data-g=reset]");
  await fay.page.click("#cf-ok");
  await fay.page.waitForFunction((old) => document.querySelector(".league-code")?.textContent.trim() !== old, code);
  const anon = await player("Anon");
  await anon.page.goto(BASE + `/l/${code}`);
  await anon.page.waitForSelector("#gi :text('Invitation not found')");
  step("admins remove and ban members, replace the link (the old one stops working); removed players lose access");

  // Fay plays this week's course: 9 holes, 2 strokes each; later rounds are practice.
  await startCourse(fay, week.code);
  await playCourse(fay, Array(9).fill(2));
  await startCourse(gus, week.code);
  await playCourse(gus, Array(9).fill(3));
  for (const p of [fay, gus]) {
    await p.page.goto(BASE + "/leaderboards?board=weekly");
    await p.page.waitForSelector(".lb li:has-text('fay')");
  }
  const rows = await gus.page.$$eval(".lb li", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ")));
  assert.match(rows[0], /^1 .*fay/);
  assert.match(rows[1], /^2 .*gus/);
  await gus.page.click("[data-seg=scope] [data-value=friends]");
  await gus.page.waitForSelector(".lb li:has-text('fay')");
  assert.equal(await count(gus, ".lb li"), 2);
  await shot(gus, "93-weekly-board");
  // A second round does not change the standings.
  await startCourse(fay, week.code);
  await playCourse(fay, Array(9).fill(1));
  await gus.page.goto(BASE + "/leaderboards?board=weekly");
  await gus.page.waitForSelector(".lb li:has-text('fay')");
  assert.match(await text(gus, ".lb li:first-child .lb-score"), /\b18\b/);
  step("weekly: first finished round counts; global and friends standings agree; practice ignored");
  // The group's boards show members' existing results without separate attempts.
  await gus.page.goto(BASE + `/groups/${gid}`);
  await gus.page.click("[data-seg=gtab] [data-value=board]");
  await gus.page.waitForSelector("#g-body .lb li:has-text('fay')");
  assert.match(await text(gus, "#g-body"), /No one in the group has played today's Daily yet[\s\S]*Still to play: fay, you/);
  const wk = await gus.page.$$eval("#g-body .lb-card:nth-of-type(2) .lb li, #g-body .lb-card .lb li", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ")));
  assert.ok(wk.some((r) => /^1 .*fay/.test(r)) && wk.some((r) => /^2 .*gus/.test(r)), "group weekly board matches the global one");
  await shot(gus, "93-group-boards");
  step("group dashboard: Daily and Weekly boards from existing results, with who is still to play");

  // This month's edition of an Official Course: an Untimed round never ranks.
  const ed1 = meta.families[1].edition;
  await startCourse(gus, ed1.untimed["9"]);
  await playCourse(gus, Array(9).fill(1));
  await gus.page.goto(BASE + `/leaderboards?board=course&code=${ed1.ranked["9"]}`);
  await gus.page.waitForSelector("#lb-body .empty-card");
  // Ranked (120s a hole): the best Ranked round counts, a better replay moves Gus up, a worse one changes nothing.
  const nine = ed1.ranked["9"];
  await startCourse(gus, nine);
  await playCourse(gus, Array(9).fill(2));
  await gus.page.goto(BASE + `/leaderboards?board=course&code=${nine}`);
  await gus.page.waitForSelector(".lb li:has-text('gus')");
  assert.match(await text(gus, ".lb li:has-text('gus') .lb-score"), /\b18\b/);
  for (const n of [1, 3]) {
    await startCourse(gus, nine);
    await playCourse(gus, Array(9).fill(n));
  }
  await gus.page.goto(BASE + `/leaderboards?board=course&code=${nine}`);
  await gus.page.waitForSelector(".lb li:has-text('gus')");
  assert.equal(await count(gus, ".lb li:has-text('gus')"), 1, "one entry per player");
  assert.match(await text(gus, ".lb li:has-text('gus') .lb-score"), /\b9\b/);
  assert.match(await text(gus, ".lb-rules"), /best Competitive round[\s\S]*Casual rounds don't rank/);
  await gus.page.goto(BASE + `/c/${nine}#leaderboard`);
  await gus.page.waitForSelector("#leaderboard table.board");
  assert.match(await text(gus, "#leaderboard table.board"), /gus[\s\S]*\b9\b/i);
  await gus.page.goto(BASE + `/leaderboards?board=course&code=${ed1.ranked["18"]}`);
  await gus.page.waitForSelector("#lb-body .empty-card");
  // The launch courses keep their boards, now in the archive.
  await gus.page.goto(BASE + `/leaderboards?board=course&code=${meta.families[1].codes["9"]}`);
  await gus.page.waitForSelector("#lb-edition");
  assert.equal(await gus.page.$eval("#lb-edition", (s) => s.value), "launch");
  step("monthly editions: Untimed never ranks; Ranked keeps each player's best Ranked round; 9 and 18 separate; launch boards kept");

  // Group challenge: Fay challenges the group to a course; entries come from verified rounds after it.
  await fay.page.goto(BASE + `/groups/${gid}`);
  await fay.page.click("#g-challenge");
  await fay.page.click(`.pick-list [data-code="${nine}"]`);
  await fay.page.waitForSelector("#g-body .gch :text('0 of 2 played')");
  await gus.page.goto(BASE + "/clubhouse");
  await gus.page.waitForSelector(".notes :text('fay challenged Friday Film Club')");
  await gus.page.waitForSelector("#groups :text('1 to play')");
  await startCourse(gus, nine);
  await playCourse(gus, Array(9).fill(2));
  await fay.page.goto(BASE + `/groups/${gid}`);
  await fay.page.waitForSelector("#g-body .gch :text('1 of 2 played')");
  await startCourse(fay, nine);
  await playCourse(fay, Array(9).fill(3));
  // Fay shares her verified scorecard with the group (score only, never the route).
  await fay.page.click("[data-act=shareCard]");
  await fay.page.click("#sh-group");
  await fay.page.click("[data-share-group]");
  await fay.page.waitForSelector("[data-share-group]:has-text('Shared')");
  await gus.page.goto(BASE + "/clubhouse");
  await gus.page.waitForSelector(".notes :text('group challenge in Friday Film Club is complete')");
  await gus.page.goto(BASE + `/groups/${gid}`);
  await gus.page.click("[data-seg=gtab] [data-value=challenges]");
  await gus.page.waitForSelector("#g-body .gch .tag:has-text('Complete')");
  const entries = await gus.page.$$eval("#g-body .gch-entries li", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ")));
  assert.match(entries[0], /gus.*18/);
  assert.match(entries[1], /fay.*27/);
  await gus.page.click("[data-seg=gtab] [data-value=activity]");
  await gus.page.waitForSelector("#g-activity :text('shared a result')");
  assert.match(await text(gus, "#g-activity"), /27/);
  assert.match(await text(gus, ".g-records"), /Most challenge wins\s*1\s*gus/i);
  await shot(gus, "94-group-activity");
  // The existing "Challenge a friend" flow on a course page offers the whole group too.
  await fay.page.goto(BASE + `/c/${nine}`);
  await fay.page.click("#challenge-course");
  await fay.page.click("[data-to-group]");
  await fay.page.waitForSelector("#toast:has-text('Challenge sent to Friday Film Club')");
  await gus.page.goto(BASE + `/groups/${gid}`);
  await gus.page.click("[data-seg=gtab] [data-value=challenges]");
  await gus.page.waitForSelector("#g-body .gch :text('1 of 2 played') >> nth=0"); // the sender's existing verified round counts
  assert.equal(await count(gus, "#g-body .gch [data-g=play]"), 1, "an open challenge offers Play");
  step("group challenge: members notified, entries from verified rounds, completion notice; shared result, records; groups in the challenge picker");

  // Activity: Fay sees Gus's course record; the feed never shows routes.
  await fay.page.goto(BASE + "/clubhouse");
  await fay.page.waitForSelector("#activity :text('gus')");
  await shot(fay, "94-clubhouse");
  // Persistence: Gus on a second device sees his group and its challenge.
  const gus2 = await player("Gus2");
  await gus2.page.goto(BASE + "/profile");
  await gus2.page.click("[data-act-acc=signin]");
  await gus2.page.click(".auth-tabs [data-mode=signin]");
  await gus2.page.fill("#au-email", "gus@example.com");
  await gus2.page.fill("#au-pass", "correct-horse-1");
  await gus2.page.click("#au-go");
  await gus2.page.waitForSelector(".account-card:has-text('@gus')");
  await gus2.page.goto(BASE + "/clubhouse");
  await gus2.page.waitForSelector("#groups :text('Friday Film Club')");
  await gus2.page.goto(BASE + `/leagues/${gid}`);
  await gus2.page.waitForSelector(".group-head :text('Friday Film Club')");
  step("activity feed; a second device sees the same group (old /leagues/ links still open it)");
}

// ---------- About, support and policies; footer ----------
async function legal() {
  console.log("Legal and support: pages without signing in, footer, settings links");
  for (const [w, h] of [[360, 780], [1280, 900]]) {
    const p = await player("Reader" + w);
    await p.page.setViewportSize({ width: w, height: h });
    await p.page.goto(BASE + "/");
    await p.page.waitForSelector("#site-footer:not([hidden])");
    const links = await p.page.$$eval("#site-footer a", (els) => els.map((a) => a.getAttribute("href")));
    assert.deepEqual(links, ["/about", "/how", "/privacy", "/terms", "/guidelines", "/support", "/credits"]);
    assert.match(await text(p, "#site-footer"), /© 20\d\d/);
    for (const [path, re] of [["/privacy", /Privacy Policy[\s\S]*Cloudflare[\s\S]*Supabase[\s\S]*Resend[\s\S]*Children/], ["/terms", /Terms of Use[\s\S]*Fair play[\s\S]*Australian Consumer Law/],
      ["/guidelines", /Community Guidelines[\s\S]*Reporting and blocking/], ["/about", /About 6° to the pin/], ["/support", /Contact & Support[\s\S]*Delete account/]]) {
      await p.page.click(`#site-footer a[href="${path}"]`);
      await p.page.waitForSelector("#legal-doc h2");
      assert.match(await text(p, "#legal-doc"), re, path);
      assert.equal(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${path} fits ${w}px`);
    }
    // Details still to be confirmed are marked, never invented.
    assert.ok((await count(p, "#legal-doc mark.tbc")) > 0);
    if (w === 360) await shot(p, "95-support");
    // Never during a game.
    await p.page.goto(BASE + "/daily");
    await p.page.waitForSelector(".matchup");
    assert.equal(await p.page.$eval("#site-footer", (f) => f.hidden), true, "no footer during play");
    await p.page.click("[data-ui=settings]");
    await p.page.click(".settings-legal a[href='/privacy']");
    await p.page.waitForSelector("#legal-doc h2:text('Privacy Policy')");
    assert.equal(await count(p, ".draft-note"), 0, "approved policies carry no draft notice");
    await p.ctx.close();
  }
  step("footer on browsing pages only; every page readable signed out on mobile and desktop; settings link the policies");
}

async function tourEnter(p, len) {
  await p.page.goto(BASE + "/tour");
  await p.page.waitForSelector(`[data-tour-play][data-len="${len}"]`);
  await p.page.click(`[data-tour-play][data-len="${len}"]`);
  await p.page.waitForSelector(".tour-confirm");
  const note = await text(p, ".tour-confirm");
  await p.page.click("#tour-go");
  await topbarHas(p, /Hole 1\b/);
  // Timed: hole 1 waits for Play, which reveals the actors and starts the clock.
  await p.page.waitForSelector("#play-hole, #d-movie, .holebar");
  if (await p.page.$("#play-hole")) {
    assert.match(await text(p, ".held-card"), /3 min clock/);
    await p.page.click("#play-hole");
    await p.page.waitForSelector("#d-movie, .holebar");
  }
  return note;
}
async function tour() {
  console.log("The 6° Tour: Home card, tabs, guests unranked, one ranked round, boards, solo only");
  const d = await (await fetch(BASE + "/api/tour")).json();
  assert.ok(d.live && d.live.ranked, "a championship is live");
  assert.equal(JSON.stringify(d).match(/"holes"|"start"|"target"/), null, "the calendar never reveals actors");
  const e = d.live;
  for (const [w, h] of [[360, 780], [1280, 900]]) {
    const g = await player("TourGuest" + w);
    await g.page.setViewportSize({ width: w, height: h });
    await g.page.goto(BASE + "/");
    await g.page.waitForSelector("#tour-card");
    // Daily, Weekly, then the Tour, then the game cards.
    assert.deepEqual(await g.page.$$eval("#daily-tile, #weekly-tile, #tour-card", (els) => els.map((x) => x.id)), ["daily-tile", "weekly-tile", "tour-card"]);
    assert.equal(await g.page.$eval("#weekly-tile", (x) => x.nextElementSibling?.id), "tour-card");
    assert.match(await text(g, "#tour-card"), new RegExp(`The 6° Tour[\\s\\S]*${e.name}[\\s\\S]*9 or 18 holes[\\s\\S]*${e.timer % 60 ? `${e.timer}s` : `${e.timer / 60} min`} a hole[\\s\\S]*left[\\s\\S]*Enter Championship[\\s\\S]*View Tour`, "i"));
    for (const tab of ["live", "calendar", "standings", "history"]) {
      await g.page.goto(BASE + "/tour" + (tab === "live" ? "" : `?tab=${tab}`));
      await g.page.waitForFunction(() => !/Loading…/.test(document.querySelector("#tour-body")?.innerText ?? "Loading…"));
      assert.equal(await g.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${tab} fits ${w}px`);
      if (w === 360) await shot(g, `96-tour-${tab}`);
    }
    await g.ctx.close();
  }
  step("Home order Daily, Weekly, Tour; four tabs readable on mobile and desktop; no actors in the calendar");

  // Calendar: the three categories, the 6° Majors (clickable), and a season shared across tabs.
  const cg = await player("TourCal");
  const y = d.years.find((x) => x > d.year) ?? d.year;
  await cg.page.goto(BASE + `/tour?tab=calendar&year=${y}`);
  await cg.page.waitForSelector(".tour-majors-cal");
  const cal = await text(cg, "#tour-body");
  assert.match(cal, /The 6° to the pin Majors/i);
  assert.equal(await count(cg, "a.tm-cal .tm-trophy"), 4);
  assert.match(cal, /Major[\s\S]*Annual Championship[\s\S]*Special Event/);
  assert.doesNotMatch(cal, /Premium|Recurring|Dynamic|Finished/);
  assert.equal(await count(cg, "a.tm-cal"), 4);
  assert.ok((await count(cg, ".tour-cal a.tc-row")) >= 24);
  assert.match(cal, /Starts in \d+ days/);
  await cg.page.click("[data-seg=tab] [data-value='standings']");
  await cg.page.waitForSelector("[data-tour-year]");
  assert.equal(await cg.page.$eval("[data-tour-year]", (x) => x.value), String(y), "the season carries to Standings");
  await cg.page.click("[data-seg=tab] [data-value='history']");
  await cg.page.waitForSelector("[data-tour-hyear]");
  assert.equal(await cg.page.$eval("[data-tour-hyear]", (x) => x.value), String(y), "and to History");
  assert.equal(await count(cg, "[data-tour-tier] option"), 4);
  await cg.page.click("[data-seg=tab] [data-value='calendar']");
  await cg.page.waitForSelector(".tour-majors-cal");
  assert.match(await text(cg, ".tour-cal"), new RegExp(String(y)) ) ;
  // Every championship of the season has its page: upcoming ones show what's coming but can't be played.
  const season = (await (await fetch(BASE + `/api/tour?year=${y}`)).json()).editions.filter((x) => x.year === y);
  for (const ev of season) {
    await cg.page.goto(BASE + `/tour/${ev.id}`);
    await cg.page.waitForFunction(() => !/Loading…/.test(document.querySelector("#tour-body")?.innerText ?? "Loading…"));
    const body = await text(cg, "#tour-body");
    assert.match(body, new RegExp(`(Major|Annual Championship|Special Event)[\\s\\S]*${ev.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"));
    assert.match(body, /9 holes \(par \d+\) or 18 holes \(par \d+\)/);
    if (ev.startsAt > Date.now()) {
      assert.match(body, /Starts (in|tomorrow)/);
      assert.equal(await count(cg, "[data-tour-play]"), 0, `${ev.id}: no early access`);
    }
  }
  await shot(cg, "98-tour-event-upcoming");
  // A completed championship: its page shows the results instead (the clock moved on past its end).
  const done = season[0];
  await cg.page.route("**/api/tour?year=*", async (route) => {
    const r = await (await route.fetch()).json();
    await route.fulfill({ json: { ...r, now: done.endsAt + 86_400_000 } });
  });
  await cg.page.goto(BASE + `/tour/${done.id}`);
  await cg.page.waitForSelector("#tour-final .card, #tour-final .notice");
  assert.match(await text(cg, "#tour-body"), /Completed[\s\S]*(Final standings|Play 9 holes \(unranked\))/);
  assert.equal(await count(cg, "[data-tour-play][data-unranked='1']"), 2);
  await shot(cg, "99-tour-event-completed");
  await cg.ctx.close();
  // The live championship's page is the Live view.
  const lg = await player("TourLivePage");
  await lg.page.goto(BASE + `/tour/${e.id}`);
  await lg.page.waitForSelector(".tour-len button[data-tour-play]");
  await lg.ctx.close();
  step("calendar: three categories, the 6° Majors, Starts in X days, one season across tabs; every championship page; completed and live pages");

  // A guest plays unranked, after the clock is disclosed.
  const guest = await player("TourGuest");
  await guest.page.goto(BASE + "/tour");
  await guest.page.waitForSelector(".tour-facts");
  assert.match(await text(guest, "#tour-body"), new RegExp(`${e.timer} seconds a hole|${e.timer / 60} minute`));
  await guest.page.click(".tour-rules summary");
  assert.match(await text(guest, ".tour-rules"), /incomplete penalty[\s\S]*faster active playing time; equal on both share the place/);
  assert.match(await tourEnter(guest, "9"), /guest[\s\S]*unranked/i);
  assert.ok(await guest.page.$(".holebar, #d-movie"));
  await guest.ctx.close();
  step("guests can play, unranked; the clock, par and difficulty are shown before entry");

  // Live Tour courses are solo: no live room scouting the pairings.
  const room = await fetch(BASE + "/api/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "X", mode: "golf", holes: 9, course: e.codes["9"] }) });
  assert.equal(room.status, 403, "no multiplayer room on a live Tour course");

  // A signed-in player: the first round is ranked, then replays are unranked.
  const tia = await player("Tia");
  const tid = `tia_${Date.now() % 1e6}`; // unique, so the suite can rerun on the same database
  await signUp(tia, `${tid}@example.com`, tid);
  assert.match(await tourEnter(tia, "9"), /This is your ranked round/);
  await playCourse(tia, Array(9).fill(2));
  await tia.page.goto(BASE + "/tour");
  await tia.page.waitForSelector(".tour-len :text('Ranked round: 18')");
  await tia.page.waitForSelector(`#tour-board .lb li:has-text('@${tid}')`);
  assert.match(await text(tia, `#tour-board .lb li:has-text('@${tid}') .lb-score`), /\b18\b/);
  assert.match(await text(tia, ".tour-len:has-text('9 holes') button"), /Play again \(unranked\)/);
  assert.match(await tourEnter(tia, "9"), /unranked/);
  await playCourse(tia, Array(9).fill(1));
  await tia.page.goto(BASE + "/tour");
  await tia.page.waitForSelector(`#tour-board .lb li:has-text('@${tid}')`);
  assert.equal(await count(tia, `#tour-board .lb li:has-text('@${tid}')`), 1);
  assert.match(await text(tia, `#tour-board .lb li:has-text('@${tid}') .lb-score`), /\b18\b/, "a replay never replaces the ranked round");
  // The 18-hole course is its own competition.
  await tia.page.click("[data-seg=len] [data-value='18']");
  await tia.page.waitForSelector("#tour-board .empty-card");
  step("first round ranked and on the board; replays unranked and never replace it; 9 and 18 holes separate");

  // Standings and history answer (points appear when championships close; see supabase/tests/tour.sql).
  await tia.page.goto(BASE + "/tour?tab=standings");
  await tia.page.waitForSelector(".tour-me :text('Tour points')");
  await tia.page.goto(BASE + "/tour?tab=history");
  await tia.page.waitForSelector("#tour-trophies .majors-strip");
  assert.equal(await count(tia, ".majors-strip li"), 4);
  await shot(tia, "97-tour-history");
  await tia.ctx.close();
  step("standings and history with the four-Major progress");
}

// ---------- Daily leaderboards and shared challenge links (two accounts) ----------
async function sharedDaily() {
  console.log("Daily leaderboards and shared challenge links");
  const id = Math.random().toString(36).slice(2, 7);
  const sal = await player("Sal");
  await signUp(sal, `sal_${id}@example.com`, `sal_${id}`);
  await sal.page.goto(BASE + "/daily");
  await sal.page.click("#play-daily");
  await submitRoute(sal, 4);
  await sal.page.waitForSelector("[data-act=shareDaily]");
  await sal.page.waitForTimeout(800);
  // After finishing: score, to par, the best score, rank and how many are ranked, then the board.
  await sal.page.goto(BASE + "/daily");
  await sal.page.waitForSelector("#daily-standing:not([hidden])");
  assert.match(await text(sal, "#daily-standing"), /4\s*your score[\s\S]*vs par[\s\S]*\d+\s*best score[\s\S]*\d+\s*your rank[\s\S]*\d+\s*players? ranked/);
  await sal.page.waitForSelector(`#daily-board .lb li.me:has-text('@sal_${id}')`);
  assert.deepEqual(await sal.page.$$eval("#daily-board [data-seg=scope] [data-value]", (b) => b.map((x) => x.textContent.trim())), ["Everyone", "Friends"], "Groups only offered to members of a group");
  await sal.page.click("#daily-board [data-seg=scope] [data-value=friends]");
  await sal.page.waitForSelector("#daily-board .lb li.me");
  const n = Number((await text(sal, ".tb-title")).match(/#(\d+)/)[1]);
  // The shared link carries Sal's opaque token, never an id, username or e-mail.
  const url = await inPage(sal, async () => {
    const m = await import("/js/share.js");
    await m.loadShareToken();
    return m.dailyUrl(Number(document.querySelector(".tb-title").textContent.match(/#(\d+)/)[1]));
  });
  assert.match(url, /\/daily\/\d+\?via=share&inv=[a-z0-9]{10}$/);
  assert.ok(!url.includes(`sal_${id}`), "no username in the link");

  // Rob opens it signed in, sees the board (scores only, never Sal's route) and beats Sal.
  const rob = await player("Rob");
  await signUp(rob, `rob_${id}@example.com`, `rob_${id}`);
  await rob.page.goto(url);
  await rob.page.waitForSelector("#play-daily");
  await rob.page.waitForSelector(`#daily-board .lb li:has-text('@sal_${id}')`);
  assert.ok(!(await text(rob, "main, .screen")).includes("Sal Film"), "Sal's route is never shown to Rob before he plays");
  await rob.page.click("#play-daily");
  await submitRoute(rob, 3);
  await rob.page.waitForSelector("[data-act=shareDaily]");
  await rob.page.waitForTimeout(800);
  await rob.page.goto(BASE + "/daily");
  await rob.page.waitForSelector("#daily-standing:not([hidden])");
  // Other 3-stroke rounds on today's Daily (earlier runs) may be faster: equal scores are split by time.
  const standing = await text(rob, "#daily-standing");
  assert.match(standing, /3\s*your score[\s\S]*3\s*best score[\s\S]*\d+\s*your rank/);
  const [robRank, ranked] = [/(\d+)\s*your rank/, /(\d+)\s*players ranked/].map((re) => Number(standing.match(re)[1]));
  assert.ok(robRank >= 1 && robRank < ranked, "Rob ranks ahead of Sal (more strokes)");
  assert.equal(await count(rob, "#daily-shared .shared-results"), 0, "Rob sees nothing of Sal's other recipients");
  step("each Daily has its board (Everyone or Friends); after playing: score, to par, best score, rank and players ranked; routes never shown");

  // Sal sees Rob's verified score and is told Rob beat it.
  await sal.page.goto(BASE + "/daily");
  await sal.page.waitForSelector(`#daily-shared .shared-results li:has-text('@rob_${id}')`);
  await shot(sal, "98-daily-standing");
  assert.match(await text(sal, "#daily-shared"), /1 opened your link · 1 finished · you: 4[\s\S]*rob_[\s\S]*3 · beat you/);
  await sal.page.goto(BASE + "/clubhouse");
  await sal.page.waitForSelector(`.notes li:has-text('beat your score on the Daily #${n} you sent')`);
  await sal.page.waitForSelector(`#shared .shared-results:has-text('Daily #${n}')`);
  step("shared link attributed to the sender: Rob's verified score shown to Sal, with a 'beat your score' notification");

  // Earlier Dailies keep their boards, from the past results and the Leaderboards page.
  await sal.page.goto(BASE + `/leaderboards?board=daily&day=${n}`);
  await sal.page.waitForSelector(`.stepper :text('#${n}')`);
  await sal.page.waitForSelector(`#lb-body .lb li:has-text('@rob_${id}')`);
  await shot(sal, "99-daily-shared");
  await sal.ctx.close();
  await rob.ctx.close();
  step("any Daily's board opens from Leaderboards by number");
}

async function progression() {
  console.log("Player progression: Player Points, levels, the 6° Handicap and points history");
  const id = Math.random().toString(36).slice(2, 7);
  const pat = await player("Pat");
  await signUp(pat, `pat_${id}@example.com`, `pat_${id}`);
  await pat.page.goto(BASE + "/profile");
  await pat.page.waitForSelector("#pp-card .pp-card");
  assert.match(await text(pat, "#pp-card"), /Level 1[\s\S]*The Extra[\s\S]*0\s*Player Points[\s\S]*40 PP to Level 2, Rookie Player[\s\S]*6° Handicap/);
  assert.match(await text(pat, "#pp-card"), /0 of 5 rounds/, "no handicap until five eligible rounds");
  // A Daily: the itemised Player Points appear under the result, with the level progress.
  await pat.page.goto(BASE + "/daily");
  await pat.page.click("#play-daily");
  await submitRoute(pat, 4);
  await pat.page.waitForSelector("#pp-round .pp-round");
  const card = await text(pat, "#pp-round");
  assert.match(card, /Player Points[\s\S]*Daily Challenge\s*\+15/);
  const net = Number(card.match(/Player Points\s*\+(\d+)/)[1]);
  assert.ok([15, 20, 25].includes(net), "participation plus at most one par bonus (+5 at par, +10 under)");
  assert.match(card, new RegExp(`Level 1 · The Extra · ${net} PP[\\s\\S]*${40 - net} PP to Level 2`));
  await shot(pat, "120-round-points", false);
  step("after a round: an itemised Player Points breakdown, the net change and progress to the next level");
  // History and the rules.
  await pat.page.goto(BASE + "/points");
  await pat.page.waitForSelector(".pp-history li");
  assert.match(await text(pat, ".pp-history"), /Daily Challenge[\s\S]*Daily #\d+[\s\S]*\+15/);
  await pat.page.waitForSelector("#how .how-pp");
  assert.match(await text(pat, "#how"), /How progression works[\s\S]*10\. Screen Legend\s*15,000 PP[\s\S]*350 PP a week[\s\S]*best 8 of your latest 20/);
  assert.equal(await count(pat, "#how .lv-badge"), 10, "a badge for every level");
  await shot(pat, "121-points-history");
  step("points history (date, reason, change, balance) and 'How progression works' from the central settings");
  // The same account on another device shows the same server-held numbers.
  const pad = await player("Pad", { fresh: true });
  await signInAs(pad, `pat_${id}@example.com`, `pat_${id}`);
  await pad.page.waitForSelector("#pp-card .pp-card");
  assert.match(await text(pad, "#pp-card"), new RegExp(`${net}\\s*Player Points`));
  await shot(pad, "122-profile-progression", false);
  // Public profile and the Daily board show the level.
  await pad.page.goto(BASE + `/u/pat_${id}`);
  await pad.page.waitForSelector(".pl-level .lv-badge");
  assert.match(await text(pad, ".profile-head"), /Level 1 · The Extra/);
  await pad.page.goto(BASE + "/daily");
  await pad.page.waitForSelector("#daily-board .lb li.me .lv-badge");
  step("the same Player Points on every device; level badges on public profiles and leaderboards");
  await pat.ctx.close();
  await pad.ctx.close();
}

// Local stack only: seed the database directly (a handicap history and a verified round) through psql.
const sql = async (q) => {
  const { execFileSync } = await import("node:child_process");
  return execFileSync("psql", ["-h", process.env.PGSOCK || "/var/tmp/cinelinks-supabase", "-p", "5497", "-U", "postgres", "-d", "t", "-Atc", q]).toString().trim();
};
async function handicap() {
  console.log("Handicap scoring: Gross and Net boards, live rounds with handicaps, guides");
  const id = Math.random().toString(36).slice(2, 7);
  const hal = await player("Hal");
  await signUp(hal, `hal_${id}@example.com`, `hal_${id}`);
  await hal.page.goto(BASE + "/profile");
  await hal.page.waitForSelector("#pp-card .pp-card");
  assert.match(await text(hal, "#pp-card"), /Not yet established\s*6° Handicap\s*0 of 5 rounds/);
  // An established, active handicap of 12.4, then a verified round on an official course.
  const c = await inPage(hal, async () => (await import("/js/core.js")).meta.official.find((x) => x.holes === 9));
  const uid = await sql(`select id from public.profiles where username = 'hal_${id}'`);
  await sql(`insert into public.handicap_history (user_id, value, raw, rounds, provisional, at) values ('${uid}', 12.4, 12.4, 20, false, now() - interval '1 day')`);
  await sql(`select public.record_game('${uid}', '{"attempt_key": "hal-${id}", "mode": "course", "course_code": "${c.code}", "course_version": "${c.code}@e2e", "official": true, "timer_seconds": 180, "hole_count": 9, "strokes": ${c.par + 4}, "par": ${c.par}, "completed": true, "competitive": true, "room_code": "H${id.slice(0, 4).toUpperCase()}", "started_at": "${new Date(Date.now() - 600000).toISOString()}"}'::jsonb)`);
  assert.equal(await sql(`select playing_hcp || '/' || net_strokes from public.games where attempt_key = 'hal-${id}'`), `6/${c.par - 2}`, "half of 12.4 for 9 holes: 6 strokes");
  // The course page: Gross by default, Net on request with gross and the playing handicap.
  await hal.page.goto(BASE + `/c/${c.code}#leaderboard`);
  await hal.page.waitForSelector("#leaderboard .gn-switch [data-value=gross][aria-pressed=true]");
  await hal.page.click("#leaderboard .gn-switch [data-value=net]");
  await hal.page.waitForSelector(`#net-board .lb li:has-text('@hal_${id}')`);
  assert.match(await text(hal, "#net-board"), new RegExp(`−2[\\s\\S]*Net ${c.par - 2} · Gross ${c.par + 4} · Hcp 6`));
  assert.match(await text(hal, "#net-board"), /Gross decides the Champion/);
  await shot(hal, "130-net-board", false);
  // The Leaderboards page has the same switch for official courses, not for the Daily.
  await hal.page.goto(BASE + `/leaderboards?board=course&code=${c.code}`);
  await hal.page.waitForSelector("#lb-body .gn-switch");
  await hal.page.click("#lb-body .gn-switch [data-value=net]");
  await hal.page.waitForSelector(`#lb-body .lb-card.net li:has-text('@hal_${id}')`);
  await hal.page.goto(BASE + "/leaderboards?board=daily");
  await hal.page.waitForSelector("#lb-body .card");
  assert.equal(await count(hal, "#lb-body .gn-switch"), 0, "Daily boards are gross only");
  step("official courses: Gross (default) and Net boards; net = gross − playing handicap (half for 9 holes), locked and stored with the round");
  // Live Golf with friends: handicaps chosen before the start (stroke play only).
  await hal.page.goto(BASE + "/create");
  await hal.page.waitForSelector("#hcp-field");
  await hal.page.fill("#name", "Hal");
  await hal.page.click("#hcp-field [data-value=on]");
  await hal.page.click("#setup [data-seg=format] [data-value=match]");
  assert.ok(await hal.page.$eval("#hcp-field", (e) => e.hidden), "not offered for match play");
  await hal.page.click("#setup [data-seg=format] [data-value=stroke]");
  await hal.page.click("#setup button[type=submit]");
  await hal.page.waitForSelector(".lobby .chip:has-text('With handicaps')");
  await shot(hal, "131-lobby-handicaps", false);
  step("live rounds with friends are set up with or without handicaps before starting");
  await hal.page.goto(BASE + "/points#how");
  await hal.page.waitForSelector("#how .how-pp");
  assert.match(await text(hal, "#how"), /maximum is 28\.0[\s\S]*Gross and net scores[\s\S]*Champion[\s\S]*Handicap Winner/);
  step("the profile guide explains gross, net and the maximum handicap of 28");
  await hal.ctx.close();
}

// The Daily Screen Test: the day's solution and answer, from the engine (test/st-answer.ts).
async function stAnswer() {
  const { execFileSync } = await import("node:child_process");
  return JSON.parse(execFileSync("npx", ["vite-node", "test/st-answer.ts"], { encoding: "utf8" }).trim().split("\n").pop());
}
const OPP = { U: "D", D: "U", L: "R", R: "L" };
const undo = (moves) => [...moves].reverse().map((d) => OPP[d]).join("");
const KEY = { U: "ArrowUp", D: "ArrowDown", L: "ArrowLeft", R: "ArrowRight" };
const stMoves = async (p) => Number(await text(p, "#st-moves"));
const stSlide = async (p, moves) => {
  await p.page.focus("#st-board");
  for (const d of moves) await p.page.keyboard.press(KEY[d]);
};
// The tile at board position i (0–24, row by row), from its --c/--r.
const tileAt = (p, i) => p.page.evaluateHandle((i) => [...document.querySelectorAll(".st-tile")].find((t) => +t.style.getPropertyValue("--c") === i % 5 && +t.style.getPropertyValue("--r") === Math.floor(i / 5)), i);

async function screenTest() {
  console.log("Daily Screen Test: sliding puzzle, drag, tap, touch and keys, progress, solving and the reveal (guest)");
  const ans = await stAnswer();
  const g = await player("ST");
  await g.page.goto(BASE + "/");
  // No separate card: the Daily Challenge card shows the challenge and the bonus separately.
  await g.page.waitForSelector("#daily-tile #dp-bonus");
  assert.equal(await count(g, "#st-tile"), 0);
  assert.match(await text(g, "#daily-parts"), /Challenge\s*To play\s*Bonus\s*To play/i);
  assert.equal(await count(g, "#daily-go"), 0, "no single tick or Play button: two badges instead");
  assert.equal(await count(g, "#dp-main.done, #dp-bonus.done"), 0);
  // The Daily page: a compact, optional warm-up card above the actor cards; the challenge stays playable.
  await g.page.goto(BASE + "/daily");
  await g.page.waitForSelector("#bonus-screen-test");
  assert.ok(await g.page.$eval("#bonus", (b) => !!(b.compareDocumentPosition(document.querySelector("#matchup")) & Node.DOCUMENT_POSITION_FOLLOWING)), "the bonus card sits above the actor cards");
  assert.match(await text(g, "#bonus-screen-test"), /Daily bonus · optional warm-up[\s\S]*The Screen Test[\s\S]*Play/i);
  assert.ok((await g.page.$eval("#bonus-screen-test", (b) => b.getBoundingClientRect().height)) < 90, "the card is compact");
  assert.equal(await count(g, "#play-daily"), 1, "the main challenge is still to play, independently");
  assert.equal(await count(g, ".st-board"), 0, "the puzzle has its own screen");
  await g.page.click("#bonus-screen-test");
  await g.page.waitForURL(/\/daily\/bonus$/);
  await g.page.waitForSelector(".st-board.ready");
  assert.equal(await count(g, ".cta-bar, #play-daily"), 0, "no sticky Daily Challenge buttons over the puzzle");
  // Standard (4 × 4) by default, with a selector showing both sizes and their rewards.
  assert.equal(await count(g, ".st-tile"), 16);
  assert.equal(await count(g, '.st-size.on[data-size="4"]'), 1);
  assert.match(await text(g, "#st-sizes"), /Easy\s*3 × 3\s*\+5 PP signed in\s*Standard\s*4 × 4\s*\+10 PP signed in\s*Expert\s*5 × 5\s*\+20 PP signed in/);
  assert.match(await text(g, ".st-head h2"), new RegExp(`The Screen Test\\s*#${ans.n}`));
  // The empty square is solid mint, not the board behind it.
  assert.equal(await g.page.$eval(".st-blank", (b) => [getComputedStyle(b).backgroundColor, getComputedStyle(b).backgroundImage, getComputedStyle(b).visibility].join(" ")), "rgb(121, 198, 160) none visible");
  // Skip goes back to the main challenge.
  await g.page.click(".st-skip");
  await g.page.waitForSelector("#play-daily");
  await g.page.goto(BASE + "/daily/bonus");
  await g.page.waitForSelector(".st-board.ready");
  // Two Standard moves, then Expert: its own board, from the start.
  await stSlide(g, "DR");
  assert.equal(await stMoves(g), 2);
  // Easy (3 × 3) if it's a struggle: its own board, and Standard keeps its moves.
  await g.page.click('.st-size[data-size="3"]');
  await g.page.waitForFunction(() => document.querySelectorAll(".st-tile").length === 9 && document.querySelector(".st-board.ready"));
  assert.equal(await stMoves(g), 0);
  await stSlide(g, "D");
  await g.page.click('.st-size[data-size="4"]');
  await g.page.waitForFunction(() => document.querySelectorAll(".st-tile").length === 16 && document.querySelector(".st-board.ready"));
  assert.equal(await stMoves(g), 2, "Standard keeps its moves after trying Easy");
  await g.page.click('.st-size[data-size="5"]');
  await g.page.waitForFunction(() => document.querySelectorAll(".st-tile").length === 25 && document.querySelector(".st-board.ready"));
  assert.match(await text(g, '.st-size[data-size="4"]'), /in progress/);
  assert.equal(await stMoves(g), 0);
  const bw = await g.page.$eval("#st-board", (b) => b.getBoundingClientRect().width);
  assert.ok(bw >= 380, `the board fills the phone width (${bw}px)`);
  assert.equal(await g.page.$eval("#st-board", (b) => getComputedStyle(b).touchAction), "none");
  const src = await g.page.$eval(".st-tile", (t) => t.style.getPropertyValue("--img"));
  assert.match(src, /\/img\/st\/[0-9a-f]{12}\.webp/, "the photo address names no one");
  assert.ok(!(await g.page.innerText(".st-screen")).includes(ans.answer), "the star's name isn't shown before solving");
  await shot(g, "140-screen-test", false);
  // Tap: the tile above the gap (position 19) slides down; a tile away from the gap does nothing.
  await (await tileAt(g, 0)).click();
  assert.equal(await stMoves(g), 0, "a tile away from the gap stays put");
  await (await tileAt(g, 19)).click();
  await g.page.waitForFunction(() => document.querySelector("#st-moves").textContent === "1");
  let made = "D";
  // Keyboard: the arrow moves the tile next to the gap that way.
  await stSlide(g, "R");
  made += "R";
  assert.equal(await stMoves(g), 2);
  // Mouse drag: a short drag springs back, a long one snaps into the gap. The gap is now at 18; the tile above (13) slides down.
  const t13 = await (await tileAt(g, 13)).asElement().boundingBox();
  await g.page.mouse.move(t13.x + t13.width / 2, t13.y + t13.height / 2);
  await g.page.mouse.down();
  await g.page.mouse.move(t13.x + t13.width / 2, t13.y + t13.height / 2 + t13.height * 0.2, { steps: 4 });
  await g.page.mouse.up();
  assert.equal(await stMoves(g), 2, "a short drag springs back");
  await g.page.mouse.move(t13.x + t13.width / 2, t13.y + t13.height / 2);
  await g.page.mouse.down();
  await g.page.mouse.move(t13.x + t13.width / 2, t13.y + t13.height * 1.4, { steps: 8 });
  await g.page.mouse.up();
  assert.equal(await stMoves(g), 3, "a long drag snaps the tile into the gap");
  made += "D";
  // Touch drag (real touch events): the tile left of the gap (now at 13: tile 12) slides right, and the page doesn't scroll.
  await g.page.evaluate(() => document.querySelector(".st-board").scrollIntoView({ block: "center" }));
  const y0 = await g.page.evaluate(() => scrollY);
  const t12 = await (await tileAt(g, 12)).asElement().boundingBox();
  const cdp = await g.ctx.newCDPSession(g.page);
  const pt = (x, y) => ({ touchPoints: [{ x, y, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", ...pt(t12.x + 10, t12.y + t12.height / 2) });
  for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", ...pt(t12.x + 10 + (t12.width * i) / 6, t12.y + t12.height / 2 - i * 6) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await g.page.waitForFunction(() => document.querySelector("#st-moves").textContent === "4");
  made += "R";
  assert.equal(await g.page.evaluate(() => scrollY), y0, "dragging doesn't scroll the page");
  step("puzzle: 25 tiles filling the width; tap, arrow keys, mouse and touch drags move only tiles next to the gap, with snapping");
  // Progress survives a reload; time and moves show, with no limit.
  await g.page.reload();
  await g.page.waitForSelector(".st-board.ready");
  assert.equal(await stMoves(g), 4);
  assert.match(await text(g, "#st-time"), /^\d+:\d\d$/);
  assert.equal(await count(g, '.st-size.on[data-size="5"]'), 1, "the chosen size is remembered");
  step("unfinished progress is restored after a reload");
  // Solve with the keyboard: undo our moves, then the day's solution.
  await stSlide(g, undo(made) + ans.solution);
  await g.page.waitForSelector(".st-board.solved.celebrate .st-blank");
  assert.ok((await count(g, ".st-spark")) > 0, "a little celebration");
  assert.equal(await count(g, ".st-help"), 0);
  // No naming question: the star's name appears beneath the photo, with the time and moves.
  await g.page.waitForSelector(".st-reveal .st-name");
  assert.equal(await count(g, ".st-ask, .st-choice"), 0, "no identification question");
  assert.equal(await text(g, ".st-name"), ans.answer);
  assert.match(await text(g, ".st-reveal"), /Today's star[\s\S]*Time[\s\S]*Moves[\s\S]*Easy and Standard remain playable for fun and personal records\.[\s\S]*Sign in/i);
  assert.match(await text(g, "#st-sizes"), /Easy[\s\S]*Play for fun[\s\S]*Standard[\s\S]*Play for fun[\s\S]*Expert[\s\S]*Solved/);
  assert.match(await text(g, "#st-rule"), /only for the first difficulty you complete each day/);
  assert.match(await text(g, "#st-credit"), /Wikimedia Commons/);
  await shot(g, "141-screen-test-solved", false);
  await g.page.click("#st-share");
  await g.page.click("#sh-native");
  await g.page.waitForFunction(() => window.__shared);
  const shared = await g.page.evaluate(() => window.__shared);
  assert.match(shared, new RegExp(`The Daily Screen Test #${ans.n}[\\s\\S]*moves`));
  assert.ok(!shared.includes(ans.answer) && !shared.includes(ans.answer.split(" ").pop()), "the share never names the star");
  assert.match(await g.page.$eval(".st-blank", (b) => getComputedStyle(b).backgroundImage), /url\(/, "solved: the missing tile's photo returns");
  step("solving celebrates, restores the full photo and names the star; other sizes for fun; the share keeps it secret");
  // From Expert there's no harder size: Easy is offered for fun. Standard kept its two moves.
  assert.match(await text(g, "#st-other"), /Play Easy \(3 × 3\) for fun/);
  await g.page.click('.st-size[data-size="4"]');
  await g.page.waitForFunction(() => document.querySelectorAll(".st-tile").length === 16 && document.querySelector(".st-board.ready"));
  assert.equal(await stMoves(g), 2, "switching size loses no progress");
  await stSlide(g, undo("DR") + ans.solution4);
  await g.page.waitForSelector(".st-reveal .st-name");
  assert.equal(await count(g, ".st-ask"), 0);
  assert.match(await text(g, ".st-reveal"), /Standard\s*4 × 4[\s\S]*Time[\s\S]*Moves/);
  assert.match(await text(g, "#st-sizes"), /Easy\s*3 × 3 · in progress[\s\S]*Standard[\s\S]*Solved[\s\S]*Expert[\s\S]*Solved/);
  step("Standard and Expert keep separate progress; each solve shows the star");
  await g.page.click("#st-back");
  await g.page.waitForSelector("#bonus-screen-test.done");
  assert.match(await text(g, "#bonus-screen-test"), /Standard & Expert solved/);
  assert.equal(await count(g, "#play-daily"), 1);
  step("back on the Daily Challenge: the bonus card shows it solved, and the challenge is still to play");
  await g.page.goto(BASE + "/");
  await g.page.waitForSelector("#dp-bonus.done");
  assert.equal(await count(g, "#dp-main.done"), 0, "the challenge is still to play");
  assert.match(await text(g, "#daily-parts"), /Challenge\s*To play\s*Bonus\s*Done/i);
  assert.ok(!/streak/.test(await text(g, "#daily-sub")), "the bonus doesn't start a Daily streak");
  // Old /screen-test links open the puzzle screen.
  await g.page.goto(BASE + "/screen-test");
  await g.page.waitForSelector(".st-page .st-reveal");
  step("Home shows the bonus solved and the challenge still to play; the bonus never counts for the streak");
  await g.ctx.close();
}

async function referrals() {
  console.log("Referrals: links, attribution through sign-up and e-mail verification, rewards, Profile and Clubhouse; group milestones shown");
  const id = Date.now().toString(36);
  const ref = await player("Referrer");
  // How to play, Build your career: a guest is offered Sign up; once signed in, a link to their profile instead.
  await ref.page.goto(BASE + "/how/career/account");
  await ref.page.click("#how-signup");
  await ref.page.waitForSelector(".modal");
  await ref.page.keyboard.press("Escape");
  await signUp(ref, `ref_${id}@example.com`, `ref_${id}`);
  await ref.page.goto(BASE + "/how/career/account");
  await ref.page.waitForSelector(".slide .ex-go[href='/profile']");
  assert.equal(await count(ref, "#how-signup"), 0);
  await ref.page.goto(BASE + "/profile");
  await ref.page.waitForSelector("#refer .refer-card");
  assert.match(await text(ref, "#refer"), /Refer a friend[\s\S]*\+25 PP[\s\S]*\+10 PP[\s\S]*0\s*Friends referred/);
  const link = await text(ref, "#ref-url");
  const code = link.match(/\?ref=([A-HJ-NP-Z2-9]{8})$/)[1];
  // The player's shared links carry the code automatically.
  const shared = await ref.page.evaluate(async () => (await import("/js/core.js")).withRef(location.origin + "/daily/3?x=1"));
  assert.match(shared, new RegExp(`/daily/3\\?x=1&ref=${code}$`));
  await ref.page.goto(BASE + "/clubhouse");
  await ref.page.waitForSelector("#refer .refer-card #ref-share");
  step("every player has a referral link, in Profile and the Clubhouse; shared links carry it");

  // A friend follows a shared challenge link, then creates an account: rewarded at once (verified).
  const f1 = await player("Friend1");
  await f1.page.goto(BASE + `/daily?ref=${code}`);
  await f1.page.waitForFunction(() => !location.search.includes("ref="));
  assert.equal(await f1.page.evaluate(() => JSON.parse(localStorage.getItem("cinelinks:ref:from"))), code);
  await signUp(f1, `f1_${id}@example.com`, `f1_${id}`);
  await f1.page.goto(BASE + "/points");
  await f1.page.waitForSelector("#pp-list li");
  assert.match(await text(f1, "#pp-list"), /Joined with a friend's link[\s\S]*\+10/);
  step("a friend's sign-up keeps the attribution from the link; they get +10 PP");

  // Another friend must confirm their e-mail first: pending until then.
  const f2 = await player("Friend2");
  await f2.page.goto(BASE + `/?ref=${code}`);
  await f2.page.goto(BASE + "/profile");
  await f2.page.click("[data-act-acc=signin]");
  await f2.page.fill("#au-user", `f2_${id}`);
  await f2.page.fill("#au-email", `f2_${id}+confirm@example.com`);
  await f2.page.fill("#au-pass", "correct-horse-1");
  await f2.page.fill("#au-pass2", "correct-horse-1");
  await f2.page.check("#au-agree");
  await f2.page.click("#au-go");
  await f2.page.waitForSelector(":text('Check your e-mail')");
  await ref.page.goto(BASE + "/profile");
  await ref.page.waitForSelector("#refer .stats");
  assert.match(await text(ref, "#refer"), /1\s*Friends referred\s*\+25\s*PP from referrals\s*1\s*Awaiting verification/i);
  const confirm = (await (await fetch(`${MOCK}/auth/v1/__confirm_link?email=${encodeURIComponent(`f2_${id}+confirm@example.com`)}`, { headers: { apikey: "sb_publishable_test" } })).json()).url;
  await f2.page.goto(confirm);
  await f2.page.waitForSelector("#toast:has-text('Welcome to 6° to the pin')");
  await ref.page.goto(BASE + "/profile");
  await ref.page.waitForSelector("#refer .stats");
  assert.match(await text(ref, "#refer"), /2\s*Friends referred\s*\+50\s*PP from referrals/i);
  assert.ok(!/Awaiting/.test(await text(ref, "#refer")));
  step("attribution survives e-mail verification; rewarded once verified");

  // The referrer's own alias is refused; the points history and notifications show the rewards.
  const self = await player("SelfRef");
  await self.page.goto(BASE + `/?ref=${code}`);
  await signUp(self, `ref_${id}+alt@example.com`, `alt_${id}`);
  await ref.page.goto(BASE + "/profile");
  await ref.page.waitForSelector("#refer .stats");
  assert.match(await text(ref, "#refer"), /2\s*Friends referred/i);
  await ref.page.goto(BASE + "/points");
  await ref.page.waitForSelector("#pp-list li");
  assert.equal((await text(ref, "#pp-list")).match(/A friend joined with your link/g)?.length, 2);
  await ref.page.goto(BASE + "/clubhouse");
  await ref.page.waitForSelector(".notes");
  assert.match(await text(ref, ".notes"), /A friend joined with your referral link: \+25 PP/);
  // Signed out, no code is added to links.
  const plain = await f1.page.evaluate(async () => {
    localStorage.removeItem("cinelinks:auth");
    return (await import("/js/core.js")).withRef(location.origin + "/daily");
  });
  assert.ok(!plain.includes("ref="));
  step("self-referral refused; rewards in the points history and notifications");

  // A group shows its milestone progress.
  await ref.page.goto(BASE + "/clubhouse");
  const gid = await ref.page.evaluate(async () => {
    const { rpcCall } = await import("/js/account.js");
    const g = await rpcCall("create_league", { p_name: "Growth crew" });
    return g.id ?? g;
  });
  await ref.page.goto(BASE + `/groups/${gid}`);
  await ref.page.waitForSelector("#g-rewards .group-rewards");
  assert.match(await text(ref, "#g-rewards"), /Group milestones\s*0 active members · 3 more to the next milestone[\s\S]*3 active members\s*\+25 PP[\s\S]*5 active members\s*\+25 PP[\s\S]*10 active members\s*\+50 PP[\s\S]*You earn/);
  step("a group shows its milestone progress");
  for (const p of [ref, f1, f2, self]) await p.ctx.close();
}

async function screenTestAccount() {
  console.log("Daily Screen Test (accounts): progress across devices, the first size completed earns PP, others for fun, records per size");
  const ans = await stAnswer();
  const id = Math.random().toString(36).slice(2, 7);
  const a = await player("STa");
  await signUp(a, `st_${id}@example.com`, `st_${id}`);
  await a.page.goto(BASE + "/screen-test");
  await a.page.waitForSelector(".st-board.ready");
  assert.match(await text(a, "#st-sizes"), /Easy\s*3 × 3\s*\+5 PP\s*Standard\s*4 × 4\s*\+10 PP\s*Expert\s*5 × 5\s*\+20 PP/);
  assert.equal((await text(a, ".st-pts")).trim(), "", "no naming bonus on offer");
  await stSlide(a, "DR");
  await a.page.waitForTimeout(2600); // the account copy saves two seconds after the last move
  // A second device picks up where the first left off.
  const b = await player("STb");
  await signInAs(b, `st_${id}@example.com`, `st_${id}`);
  await b.page.goto(BASE + "/screen-test");
  await b.page.waitForSelector(".st-board.ready");
  assert.equal(await stMoves(b), 2, "progress follows the account");
  step("unfinished progress continues on another device");
  await stSlide(b, undo("DR") + ans.solution4);
  await b.page.waitForSelector(".st-reveal .st-name");
  assert.equal(await text(b, ".st-name"), ans.answer);
  assert.match(await text(b, ".st-reveal"), /Standard\s*4 × 4[\s\S]*\+10\s*PP earned[\s\S]*Easy and Expert remain playable for fun and personal records, but won't award more points today/i);
  await b.page.waitForSelector("#st-record .stats");
  assert.match(await text(b, "#st-record"), /1\s*Solved\s*1\s*Day streak/);
  assert.match(await text(b, "#st-sizes"), /Easy[\s\S]*Play for fun[\s\S]*Standard[\s\S]*Solved[\s\S]*Expert[\s\S]*Play for fun/);
  step("Standard completed first: +10 PP and the star named; the other sizes for fun; record and streak shown");
  // Expert as well, for fun and records: no more points.
  await b.page.click("#st-other");
  await b.page.waitForFunction(() => document.querySelectorAll(".st-tile").length === 25 && document.querySelector(".st-board.ready"));
  await stSlide(b, ans.solution);
  await b.page.waitForSelector(".st-reveal .st-name");
  assert.match(await text(b, ".st-reveal"), /Expert\s*5 × 5[\s\S]*\+0\s*PP earned[\s\S]*Easy remains playable/i);
  await b.page.waitForFunction(() => /Standard[\s\S]*Expert/i.test(document.querySelector("#st-record .st-bests")?.innerText || ""));
  assert.match(await text(b, "#st-record .st-bests"), /Standard\s*4 × 4\s*1\s*\d+:\d\d\s*\d+[\s\S]*Expert\s*5 × 5\s*1\s*\d+:\d\d\s*\d+/i);
  step("Expert solved for fun: no more PP, with separate times, moves and bests for each size");
  // No second award: solving or guessing again changes nothing.
  const again = await b.page.evaluate(async (s) => {
    const { api } = await import("/js/core.js");
    const r1 = await api("/api/screen-test/solve", { number: s.n, size: 5, moves: s.solution, ms: 1000 });
    const r2 = await api("/api/screen-test/solve", { number: s.n, size: 4, moves: s.solution4, ms: 1000 });
    const r3 = await api("/api/screen-test/guess", { number: s.n, size: 4, moves: s.solution4, choice: s.answer });
    const r4 = await api("/api/screen-test/solve", { number: s.n, size: 4, moves: s.solution, ms: 1000 }).then(() => "accepted", (e) => e.message);
    const r5 = await api("/api/screen-test/solve", { number: s.n, size: 3, moves: s.solution3, ms: 1000 });
    return [r1.awarded, r2.awarded, r3.bonus, r3.name === s.answer, r4, r5.awarded, r5.earned, r5.sizes?.[3]?.solved];
  }, ans);
  assert.deepEqual(again, [0, 0, 0, true, "That isn't a solved puzzle.", 0, 10, true], "one award a day; guessing earns nothing");
  const bad = await b.page.evaluate(async (n) => {
    const { api } = await import("/js/core.js");
    return api("/api/screen-test/solve", { number: n, moves: "DR", ms: 1 }).then(() => "accepted", (e) => e.message);
  }, ans.n);
  assert.match(bad, /isn't a solved puzzle/);
  step("awards are once per puzzle; unsolved rounds are refused by the server");
  // The first device sees it solved (and named); points history and profile record.
  await a.page.goto(BASE + "/screen-test");
  await a.page.waitForSelector(".st-reveal .st-name");
  assert.equal(await text(a, ".st-name"), ans.answer);
  await a.page.goto(BASE + "/");
  await a.page.waitForSelector("#dp-bonus.done");
  await a.page.goto(BASE + "/points");
  await a.page.waitForSelector("#pp-list li");
  assert.ok((await text(a, "#pp-list")).includes("Daily Screen Test solved"));
  assert.ok(!/named first time|solved too/.test(await text(a, "#pp-list")), "one Screen Test award");
  await a.page.goto(BASE + "/profile");
  await a.page.waitForSelector("#st-record .stats");
  assert.match(await text(a, "#st-record"), /Daily Screen Test[\s\S]*1\s*Solved/);
  step("the other device, Home, points history and profile all show the result");
  await a.ctx.close();
  await b.ctx.close();
}

async function dailyReveal() {
  const mt = async (p) => (await text(p, ".matchup")).replace(/\s+/g, " ");
  console.log("Daily Challenge actors: hidden until started, then revealed for good on every device");
  const id = Math.random().toString(36).slice(2, 7);
  const a = await player("DRa");
  await signUp(a, `dr_${id}@example.com`, `dr_${id}`);
  await a.page.goto(BASE + "/daily");
  await a.page.waitForSelector("#play-daily");
  const hidden = await mt(a);
  await a.page.click("#play-daily");
  await a.page.waitForSelector("#d-movie");
  const names = [await start(a), await target(a)];
  for (const n of names) assert.ok(!hidden.includes(n), "before starting, only initials and dashes");
  await submitRoute(a, 4);
  await a.page.waitForSelector("[data-act=shareDaily]");
  await a.page.waitForSelector("#bonus-invite .bonus-invite");
  assert.match(await text(a, "#bonus-invite"), /Now try the Daily bonus[\s\S]*Screen Test/);
  step("before starting: initials only; after the challenge, an invitation to the Daily bonus");
  await a.page.goto(BASE + "/daily");
  await a.page.waitForSelector(".big-score");
  for (const n of names) assert.ok((await mt(a)).includes(n), `${n} stays revealed`);
  await a.page.reload();
  await a.page.waitForSelector(".big-score");
  for (const n of names) assert.ok((await mt(a)).includes(n), "still revealed after a refresh");
  assert.match(await text(a, "#bonus-invite"), /Now try the Daily bonus/);
  // Another device, signed in: the verified result brings back the names, the score and the Home indicator.
  const b = await player("DRb");
  await signInAs(b, `dr_${id}@example.com`, `dr_${id}`);
  await b.page.goto(BASE + "/daily");
  await b.page.waitForSelector(".big-score");
  assert.equal(await text(b, ".big-score"), "4");
  for (const n of names) assert.ok((await mt(b)).includes(n), "revealed on another device");
  assert.equal(await count(b, "#play-daily"), 0);
  await b.page.goto(BASE + "/");
  await b.page.waitForSelector("#dp-main.done");
  step("after finishing: names and photos stay, after refreshing and on another signed-in device, from the verified result");
  // A player who has started but not finished sees the names on another device and can continue.
  const c = await player("DRc");
  await signUp(c, `drc_${id}@example.com`, `drc_${id}`);
  await c.page.goto(BASE + "/daily");
  await c.page.waitForSelector("#play-daily");
  for (const n of names) assert.ok(!(await mt(c)).includes(n), "players who haven't started still see initials");
  await c.page.click("#play-daily");
  await c.page.waitForSelector("#d-movie");
  const d = await player("DRd");
  await signInAs(d, `drc_${id}@example.com`, `drc_${id}`);
  await d.page.goto(BASE + "/daily");
  await d.page.waitForSelector("#play-daily");
  assert.match(await text(d, "#play-daily"), /Continue today's challenge/);
  for (const n of names) assert.ok((await mt(d)).includes(n), "started: revealed on another device");
  // And the guest who never started still sees only initials (the response is per player, never cached).
  const e = await player("DRe");
  await e.page.goto(BASE + "/daily");
  await e.page.waitForSelector("#play-daily");
  for (const n of names) assert.ok(!(await mt(e)).includes(n), "a new player still sees initials");
  step("started players see names anywhere and can continue; players who haven't started stay concealed");
  // An older local record kept without the names: the server's record of this device's room restores them.
  await a.page.evaluate(() => {
    const k = "cinelinks:daily", v = JSON.parse(localStorage.getItem(k));
    for (const r of Object.values(v.results)) delete r.start, delete r.target, delete r.room;
    localStorage.setItem(k, JSON.stringify(v));
  });
  await a.page.goto(BASE + "/daily");
  await a.page.waitForSelector(".big-score");
  for (const n of names) assert.ok((await mt(a)).includes(n), "an older record without names is revealed and repaired");
  // Played as a guest, then signed up on that device: another device signed in to the account sees the names.
  const f = await player("DRf");
  await f.page.goto(BASE + "/daily");
  await f.page.click("#play-daily");
  await submitRoute(f, 5);
  await signUp(f, `drf_${id}@example.com`, `drf_${id}`);
  const g2 = await player("DRg");
  await signInAs(g2, `drf_${id}@example.com`, `drf_${id}`);
  await g2.page.goto(BASE + "/daily");
  await g2.page.waitForSelector(".matchup:not(.concealed)");
  for (const n of names) assert.ok((await mt(g2)).includes(n), "a Daily played as a guest is revealed on the account's other devices");
  step("older records without names, and Dailies played before signing up, are revealed from the server's records");
  for (const p of [a, b, c, d, e, f, g2]) await p.ctx.close();
}

const only = process.env.ONLY?.split(",");
// The 'Dad Rules' case: one account on two devices, an unfinished first round, replays, another player.
async function courseRecords() {
  console.log("Course records: one best entry per account across devices and replays");
  const run = String(Date.now()).slice(-6);
  const d1 = await player("Dee");
  await signUp(d1, `dee${run}@example.com`, `dee${run}`);
  const code = await inPage(d1, async () => {
    const { api } = await import("/js/core.js");
    const list = Array.from({ length: 9 }, (_, i) => ({ target: `Course Star ${i + 1}`, par: 4 }));
    const r = await api("/api/courses", { kind: "custom", creator: "Dee", name: "Dad Rules", holes: 9, timer: 0, start: "Tom Hanks", holeList: list, visibility: "private" });
    return r.code;
  });
  assert.match(code, /^[A-Z0-9]{6}$/);
  // First round left unfinished after two holes.
  await startCourse(d1, code);
  for (let h = 1; h <= 2; h++) {
    await topbarHas(d1, new RegExp(`Hole ${h}\\b`));
    await submitRoute(d1, 3);
    await d1.page.click("[data-act=advance]");
  }
  await topbarHas(d1, /Hole 3\b/);
  // Abandoned: its session lapses on this device, as an old unfinished round's does.
  await inPage(d1, () => Object.keys(localStorage).filter((k) => k.startsWith("cinelinks:session:")).forEach((k) => localStorage.removeItem(k)));
  // A full replay on the same device, then a better one on a second device signed in to the same account.
  await d1.page.goto(`${BASE}/c/${code}`);
  await d1.page.click("#play-course-btn");
  await playCourse(d1, [4, 4, 4, 4, 4, 4, 4, 4, 4]);
  const d2 = await player("Dee2");
  await signInAs(d2, `dee${run}@example.com`, `dee${run}`);
  await startCourse(d2, code);
  await playCourse(d2, [3, 3, 3, 3, 3, 3, 3, 3, 3]);
  // Another player, another account.
  const rio = await player("Rio");
  await signUp(rio, `rio${run}@example.com`, `rio${run}`);
  await startCourse(rio, code);
  await playCourse(rio, [2, 4, 4, 4, 4, 4, 4, 4, 4]);
  step("Dee: unfinished first round + replay on one device, best round on another; Rio one round");

  for (const p of [d1, d2]) {
    await p.page.goto(`${BASE}/c/${code}`);
    await p.page.waitForSelector("#leaderboard table");
    const rows = await p.page.$$eval("#leaderboard tbody tr", (r) => r.map((x) => x.innerText.replace(/\s+/g, " ")));
    assert.equal(rows.length, 2, "one ranked entry per player: " + rows.join(" | "));
    assert.match(rows[0], /^1 .*Dee2.*\(you\).* 27 /, "Dee's best round, from either device");
    assert.match(rows[1], /^2 .*Rio.* 34 /);
    assert.equal(await count(p, "#leaderboard tbody .muted:has-text('(you)')"), 1);
  }
  assert.match(await text(d1, "#leaderboard"), /Other rounds[\s\S]*Dee/, "Dee's other rounds are kept");
  step("leaderboard: one best entry per account on both devices; other rounds kept");

  await d1.page.goto(`${BASE}/courses/mine`);
  const card = `.course-card[data-code="${code}"]`;
  await d1.page.waitForSelector(`${card} .cc-stats:has-text('Your best')`);
  const stats = await text(d1, `${card} .cc-stats`);
  assert.match(stats, /Finished\s*3/i, stats);
  assert.match(stats, /Record\s*27\b/i, stats);
  assert.match(stats, /Your best\s*27\b/i, stats);
  step("course card: Finished 3 (every finished round), record 27, your best 27");

  // The round breakdown on the last finished round: colour-coded counts, strokes chart, best hole.
  await rio.page.waitForSelector("#round-breakdown");
  const rb = await text(rio, "#round-breakdown");
  assert.match(rb, /Under par\s*1\s*11%[\s\S]*Par\s*8\s*89%/, rb);
  assert.equal(await count(rio, "#round-breakdown .rb-bar i"), 2);
  assert.match(await text(rio, "#rb-best"), /HOLE\s*1[\s\S]*Tom Hanks[\s\S]*Course Star 1[\s\S]*−2[\s\S]*2 strokes · par 4/);
  assert.equal(await count(rio, ".rb-hist div"), 4);
  await rio.page.$eval("#round-breakdown", (e) => e.scrollIntoView());
  await shot(rio, "90-round-breakdown", false);
  step("Your round: segmented bar, counts and percentages, strokes chart, best hole");
}

// Timed course rounds: hole 1 held behind Play; later targets hidden until Next hole; clocks never reset.
async function heldHole() {
  console.log("Timed course: actors and clock revealed together on Play");
  const p = await player("Hal");
  await p.page.goto(BASE + "/");
  const code = await inPage(p, async () => {
    const { api } = await import("/js/core.js");
    const list = Array.from({ length: 9 }, (_, i) => ({ target: `Course Star ${i + 1}`, par: 4 }));
    return (await api("/api/courses", { kind: "custom", creator: "Hal", name: "Clock Test", holes: 9, timer: 180, start: "Tom Hanks", holeList: list, visibility: "private" })).code;
  });
  await p.page.goto(BASE + `/c/${code}`);
  await p.page.waitForSelector(".course-facts");
  assert.match(await text(p, ".hero .max-time, .max-time"), /Max 27 mins/, "course page: 9 holes × 3 min");
  await startCourse(p, code);
  await p.page.waitForSelector("#play-hole");
  assert.equal(await text(p, ".max-time"), "Max 27 mins", "pre-round screen shows the maximum playing time");
  assert.equal(await count(p, ".matchup.concealed"), 1);
  assert.equal(await text(p, ".actor-card.start .avatar"), "TH");
  assert.equal(await text(p, ".actor-card.target .avatar"), "C1");
  const body = await p.page.innerText("body");
  assert.ok(!/Tom Hanks|Course Star/.test(body), "no names before Play");
  assert.equal(await count(p, "[data-timer]"), 0, "no clock before Play");
  await shot(p, "95-held-hole", false);
  await p.page.reload(); // waiting survives a refresh: still held, still no clock
  await p.page.waitForSelector("#play-hole");
  const box = await p.page.$eval(".actor-card.start", (e) => Math.round(e.getBoundingClientRect().height));
  await p.page.click("#play-hole");
  await p.page.waitForSelector("#d-movie");
  assert.equal(await start(p), "Tom Hanks");
  assert.equal(await p.page.$eval(".actor-card.start", (e) => Math.round(e.getBoundingClientRect().height)), box, "no layout shift on reveal");
  const secs = async () => {
    await p.page.waitForFunction(() => /\d+:\d\d/.test(document.querySelector("[data-timer]")?.textContent || ""));
    const [m, s2] = (await text(p, "[data-timer]")).match(/(\d+):(\d\d)/).slice(1).map(Number);
    return m * 60 + s2;
  };
  const first = await secs();
  assert.ok(first <= 180 && first >= 170, `clock started at 3:00 (${first}s)`);
  await p.page.waitForTimeout(2500);
  await p.page.reload(); // a refresh never restarts the clock
  await p.page.waitForSelector("#d-movie");
  assert.ok((await secs()) <= first - 2, "the clock kept running through the refresh");
  step("hole 1: initials and dashes, no clock, through a refresh; Play reveals both and starts 3:00; refresh keeps the clock");
  await submitRoute(p, 2);
  assert.ok(!/Course Star 2/.test(await p.page.innerText("body")), "the next target stays hidden");
  await p.page.click("[data-act=advance]");
  await topbarHas(p, /Hole 2\b/);
  await p.page.waitForSelector("#d-movie");
  assert.equal(await target(p), "Course Star 2");
  assert.ok((await secs()) >= 170, "Next hole reveals it with its own clock");
  step("later holes: target hidden until Next hole, which reveals it and starts its clock");
  await p.ctx.close();
}

const suites = {
  onboardingAndQuickPlay, firstPractice, homeAndShare, records, connectionChecks, golf9: () => soloGolf(9), multiplayer, quickWithFriends, quickDuel, matchPlay, photos, joinStates, continueGames, courseChallenge, heldHole, publicCourses, daily, screenTest, sharing, layouts, legal,
  ...(process.env.ACCOUNTS === "1" ? { accounts, accountFirstPractice, accountReveals, clubhouse, competition, sharedDaily, courseRecords, recovery, library, resume, header, tour, progression, handicap, screenTestAccount, dailyReveal, referrals } : {}),
  golf18: () => soloGolf(18), soloTimed, hostHandover,
};
const slow = new Set(["golf18", "soloTimed", "hostHandover"]);
try {
  for (const [name, fn] of Object.entries(suites)) {
    if (only ? !only.includes(name) : QUICK && slow.has(name)) continue;
    await fn();
  }
  assert.deepEqual(errors, [], "browser errors:\n" + errors.join("\n"));
  console.log("All end-to-end checks passed");
} catch (e) {
  console.error("FAILED:", e.message, process.env.STACK ? e.stack : "");
  if (SHOTS)
    for (const o of open)
      await o.page.screenshot({ path: `${SHOTS}/fail-${o.label}.png`, fullPage: true }).catch(() => {});
  if (errors.length) console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
