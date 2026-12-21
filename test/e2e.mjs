// End-to-end test: separate browser sessions play real games against a
// running server (wrangler dev locally, or the deployed site).
//   BASE=http://127.0.0.1:8787 node test/e2e.mjs
//   BASE=https://cinelinks.example.workers.dev node test/e2e.mjs
// Set SHOTS=dir to save phone-sized screenshots of each screen.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const SHOTS = process.env.SHOTS;
const QUICK = process.env.QUICK === "1"; // skip the slow timer and host-claim checks
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch();
const phone = { ...devices["iPhone 13"], deviceScaleFactor: 1 };
const errors = [];
const open = [];

async function player(label) {
  const ctx = await browser.newContext(phone); // separate storage = separate device
  const page = await ctx.newPage();
  open.push({ page, label });
  page.on("pageerror", (e) => errors.push(`${label}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/WebSocket/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  return { ctx, page, label };
}
const shot = async (p, name) => SHOTS && p.page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const text = (p, sel) => p.page.locator(sel).first().innerText();
const target = (p) => text(p, ".actor-card.target .name");
const start = (p) => text(p, ".actor-card:not(.target) .name");
const step = (msg) => console.log("  ✓", msg);

const box = (field, i) => `input[data-field=${field}][data-i="${i}"]`;

/** Delete or add links until there are exactly n, using the on-screen buttons. */
async function setLinks(p, n) {
  let count = await p.page.locator(".conn").count();
  while (count > n) {
    await p.page.locator(".conn [data-act=removeLink]").last().click();
    count--;
  }
  while (count < n) {
    await p.page.click("[data-act=addLink]");
    count++;
  }
  assert.equal(await p.page.locator(".conn").count(), n);
}
/** Fill in a complete route of n links (the last link leads to the target). */
async function completeRoute(p, n) {
  await p.page.waitForSelector(".conn");
  await setLinks(p, n);
  for (let i = 0; i < n; i++) {
    await p.page.fill(box("movie", i), `${p.label} Film ${i + 1}`);
    if (i < n - 1) await p.page.fill(box("actor", i), `${p.label} Costar ${i + 1}`);
  }
  await p.page.waitForSelector("#submit-route:not([disabled])");
}
async function submitRoute(p, n) {
  await completeRoute(p, n);
  await p.page.click("#submit-route");
  await p.page.waitForSelector(".big-score");
}

async function multiplayer() {
  console.log("Multiplayer, 9 holes, untimed");
  const host = await player("Host");
  const bea = await player("Bea");
  const cal = await player("Cal");

  // Host creates a room.
  await host.page.goto(BASE + "/");
  await shot(host, "01-home");
  await host.page.click("text=Create a multiplayer game");
  await host.page.fill("#name", "Host");
  await host.page.click("[data-seg=mode] [data-value=nine]");
  await host.page.click("[data-seg=timer] [data-value='0']");
  await host.page.click("button[type=submit]");
  await host.page.waitForSelector(".room-code");
  const code = (await text(host, ".room-code")).trim();
  assert.match(code, /^[A-Z0-9]{5}$/);
  await host.page.waitForSelector(".qr img");
  step(`room ${code} created with QR code`);

  // Bea joins with the invite link, Cal types the code.
  await bea.page.goto(`${BASE}/join/${code}`);
  await bea.page.fill("#name", "Bea");
  await bea.page.click("button[type=submit]");
  await bea.page.waitForSelector(".room-code");
  await cal.page.goto(BASE + "/join");
  await cal.page.fill("#code", code.toLowerCase());
  await cal.page.fill("#name", "Cal");
  await cal.page.click("button[type=submit]");
  await cal.page.waitForSelector(".room-code");
  await host.page.waitForFunction(() => document.querySelectorAll(".players li").length === 3);
  await shot(host, "02-lobby-host");
  await shot(bea, "03-lobby-guest");
  step("two guests joined; host sees 3 players");

  // Only the host can start; guests see a waiting message.
  assert.equal(await bea.page.locator("[data-act=start]").count(), 0);
  await host.page.click("[data-act=start]");
  for (const p of [host, bea, cal]) await p.page.waitForSelector(".matchup");
  const h1 = { start: await start(host), target: await target(host) };
  assert.equal(await target(bea), h1.target);
  assert.equal(await target(cal), h1.target);
  step(`all players got the same hole 1: ${h1.start} → ${h1.target}`);

  // Host submits 2 strokes. Bea starts a route then reloads the page.
  await submitRoute(host, 2);
  const par1 = await bea.page.locator(".conn").count();
  assert.ok(par1 >= 4 && par1 <= 7, `boxes laid out for par (${par1})`);
  assert.equal(await bea.page.getAttribute(box("movie", 0), "placeholder"), "Add movie");
  assert.equal(await bea.page.getAttribute(box("actor", 0), "placeholder"), "Add actor");
  assert.ok(await bea.page.isDisabled("#submit-route"));
  assert.equal(await text(bea, "#stroke-count"), "0");
  await bea.page.fill(box("movie", 0), "Bea Film 1");
  assert.equal(await text(bea, "#stroke-count"), "0");
  await bea.page.fill(box("actor", 0), "Bea Costar 1");
  assert.equal(await text(bea, "#stroke-count"), "1");
  assert.equal(await bea.page.locator(".pip.on").count(), 1);
  await bea.page.reload();
  await bea.page.waitForSelector(".conn");
  assert.equal(await bea.page.inputValue(box("actor", 0)), "Bea Costar 1");
  assert.equal(await text(bea, "#stroke-count"), "1");
  step("boxes for par laid out with ghost text; stroke counter counts filled links; half-built route survived a reload");

  // Before the reveal Bea can see Host submitted, but not Host's route.
  await bea.page.waitForFunction(() => document.body.innerText.includes("1 of 3 submitted"));
  assert.ok(!(await bea.page.content()).includes("Host Film 2"));
  await shot(bea, "04-playing");
  step("other players' routes stay hidden until the hole closes");

  // Bea reaches the target early, on link 3, and uses "finish here". Cal gives up.
  const t = await target(bea);
  await bea.page.fill(box("movie", 1), "Bea Film 2");
  await bea.page.fill(box("actor", 1), "Bea Costar 2");
  await bea.page.fill(box("movie", 2), "Bea Film 3");
  await bea.page.fill(box("actor", 2), t.toLowerCase());
  await bea.page.waitForSelector('.finish-here.hit[data-i="2"]:visible');
  assert.equal(await bea.page.locator(".finish-here.hit").count(), 1);
  assert.equal(await bea.page.locator("[data-act=finishHere]:visible").count(), 3); // one per filled movie
  await shot(bea, "05-reached-early");
  await bea.page.click('[data-act=finishHere][data-i="2"]');
  assert.equal(await bea.page.locator(".conn").count(), 3);
  await bea.page.waitForSelector("#submit-route:not([disabled])");
  assert.match(await text(bea, "#submit-route"), /Submit 3 strokes/);
  await shot(bea, "05b-route-complete");
  await bea.page.click("#submit-route");
  await shot(bea, "06-waiting");
  await cal.page.click("[data-act=giveUp]");
  await cal.page.click("#m-giveup");
  for (const p of [host, bea, cal]) await p.page.waitForSelector("text=Hole 1 results");
  assert.ok((await bea.page.content()).includes("Host Film 2"));
  for (const p of [host, bea]) await p.page.waitForSelector(".golfcard");
  assert.match(await text(host, ".gc-par"), /Par/);
  assert.equal(await host.page.locator(".golfcard .gm.birdie, .golfcard .gm.eagle, .golfcard .gm.ace").count() >= 1, true);
  step("Bea reached the target early and finished there (3 strokes); hole closed; routes revealed with the golf scorecard");

  // Bea disputes Host's route; the host rejects it.
  await bea.page.click(".result:has-text('Host') [data-act=dispute]");
  await host.page.waitForSelector(".disputed");
  await shot(host, "07-reveal-dispute");
  await host.page.click(".result:has-text('Host') [data-act=reject]");
  await bea.page.waitForSelector("text=Host rejected this route");
  const lb = await text(bea, "table");
  assert.match(lb, /Bea\s+3/);
  assert.match(lb, /Host\s+11/);
  step("dispute raised by Bea and resolved by the host (route rejected → 11)");

  // Hole 2 starts from hole 1's target.
  await host.page.click("[data-act=advance]");
  for (const p of [host, bea, cal]) await p.page.waitForSelector("text=Hole 2/9");
  assert.equal(await start(host), h1.target);
  step("hole 2 starts with hole 1's target");

  // Cal's phone drops off. Host ends the hole; Cal gets the penalty.
  await cal.ctx.close();
  await submitRoute(host, 4);
  await submitRoute(bea, 5);
  await host.page.waitForSelector(".players li:has-text('Cal') .dot.off");
  await host.page.click("[data-act=endHole]");
  await host.page.click("#m-ok");
  await host.page.waitForSelector("text=Hole 2 results");
  assert.match(await text(host, ".result:has-text('Cal')"), /11/);
  step("host ended a stuck hole; disconnected Cal took the penalty");

  // Host removes Cal, then the pair play out the course.
  await host.page.click("[data-act=advance]");
  await host.page.waitForSelector("text=Hole 3/9");
  await host.page.click(".players li:has-text('Cal') [data-act=remove]");
  await host.page.click("#m-ok");
  await host.page.waitForFunction(() => !document.querySelector(".players")?.innerText.includes("Cal"));
  step("host removed Cal");
  for (let h = 3; h <= 9; h++) {
    for (const p of [host, bea]) await p.page.waitForSelector(".conn");
    for (const p of [host, bea]) await p.page.waitForSelector(`text=Hole ${h}/9`);
    if (h === 5) {
      const s = await start(bea);
      assert.ok(s.length > 0);
    }
    await submitRoute(host, 3);
    await submitRoute(bea, 6);
    await host.page.waitForSelector(`text=Hole ${h} results`);
    if (h === 9) await shot(host, "08-scorecard-before-final");
    await host.page.click("[data-act=advance]");
  }
  for (const p of [host, bea]) await p.page.waitForSelector(".winner");
  const final = await text(host, ".winner");
  // Host: 11 + 4 + 7*3 = 36. Bea: 3 + 5 + 7*6 = 50.
  assert.match(final, /Host wins!/);
  assert.match(final, /36/);
  assert.match(await text(bea, ".winner"), /50/);
  await shot(bea, "09-final");
  step("course finished: Host 36 (−14), Bea 50 (E); scorecard shown");

  await host.page.click("[data-act=playAgain]");
  await bea.page.waitForSelector(".room-code");
  step("play another round returns everyone to the lobby");
  await host.ctx.close();
  await bea.ctx.close();
}

async function quickChallenges() {
  console.log("Quick Play with friends: custom challenge, then random, then end");
  const host = await player("Qhost");
  const amy = await player("Amy");
  await host.page.goto(BASE + "/create");
  await host.page.fill("#name", "Qhost");
  await host.page.click("[data-seg=mode] [data-value=quick]");
  await host.page.click("[data-seg=timer] [data-value='0']");
  await host.page.click("button[type=submit]");
  await host.page.waitForSelector(".room-code");
  const code = (await text(host, ".room-code")).trim();
  await amy.page.goto(`${BASE}/join/${code}`);
  await amy.page.fill("#name", "Amy");
  await amy.page.click("button[type=submit]");
  await amy.page.waitForSelector(".room-code");
  await host.page.waitForSelector("text=Amy");
  assert.equal(await amy.page.locator("#challenge-card").count(), 0);

  // Host rolls a random start actor and types their own target.
  await host.page.waitForSelector("#challenge-card");
  await host.page.click("[data-act=dice][data-for=start]");
  await host.page.waitForFunction(() => document.querySelector("#c-start").value.length > 2);
  const rolled = await host.page.inputValue("#c-start");
  assert.ok(rolled.length > 2, "dice filled the start actor");
  await host.page.fill("#c-target", "Bea Arthur Testperson");
  await host.page.click("[data-seg=cpar] [data-value='5']");
  await shot(host, "20-quick-challenge");
  await host.page.click("[data-act=customChallenge]");
  for (const p of [host, amy]) await p.page.waitForSelector(".matchup");
  assert.equal(await start(amy), rolled);
  assert.equal(await target(amy), "Bea Arthur Testperson");
  assert.equal(await amy.page.locator(".conn").count(), 5);
  assert.match(await text(amy, ".topbar"), /Challenge 1/);
  step(`custom challenge set with dice + typed name: ${rolled} → Bea Arthur Testperson (par 5)`);

  await submitRoute(host, 2);
  // Amy fills three links, then realises the target was in her second movie.
  await amy.page.fill(box("movie", 0), "Amy Film 1");
  assert.equal(await amy.page.locator("[data-act=finishHere]:visible").count(), 1);
  await amy.page.fill(box("actor", 0), "Amy Costar 1");
  await amy.page.fill(box("movie", 1), "Amy Film 2");
  await amy.page.fill(box("actor", 1), "Amy Costar 2");
  await amy.page.fill(box("movie", 2), "Amy Film 3");
  await amy.page.click('[data-act=finishHere][data-i="1"]');
  await amy.page.click("#m-ok"); // confirms removing the later link
  assert.equal(await amy.page.locator(".conn").count(), 2);
  await amy.page.waitForSelector("#submit-route:not([disabled])");
  assert.match(await text(amy, "#submit-route"), /Submit 2 strokes/);
  await amy.page.click("#submit-route");
  step("Amy ended her route with 'target is in this movie too' (2 strokes)");
  for (const p of [host, amy]) await p.page.waitForSelector("text=Challenge 1 results");
  assert.equal(await host.page.locator(".golfcard").count(), 0);
  assert.equal(await amy.page.locator("[data-act=randomChallenge]").count(), 0);
  await shot(host, "21-quick-reveal");
  await host.page.click("[data-act=randomChallenge]");
  for (const p of [host, amy]) await p.page.waitForSelector("text=Challenge 2");
  await amy.page.waitForSelector(".matchup");
  step("results shown; host rolled a random next challenge");

  await submitRoute(host, 3);
  await amy.page.click("[data-act=giveUp]");
  await amy.page.click("#m-giveup");
  for (const p of [host, amy]) await p.page.waitForSelector("text=Challenge 2 results");
  await host.page.click("[data-act=endSession]");
  await host.page.click("#m-ok");
  for (const p of [host, amy]) await p.page.waitForSelector(".winner");
  assert.match(await text(amy, ".winner"), /Qhost/);
  assert.match(await amy.page.innerText("body"), /Bea Arthur Testperson/);
  await shot(amy, "22-quick-final");
  step("session ended; final standings and challenge list shown (Qhost 5 v Amy 13)");
  await host.ctx.close();
  await amy.ctx.close();
}

async function soloTimed() {
  console.log("Solo Quick Play with a 30-second timer");
  const p = await player("Solo");
  await p.page.goto(BASE + "/play");
  await p.page.fill("#name", "Solo");
  await p.page.click("[data-seg=mode] [data-value=quick]");
  await p.page.click("[data-seg=timer] [data-value='30']");
  await p.page.click("button[type=submit]");
  await p.page.waitForSelector(".matchup");
  await p.page.waitForSelector("[data-timer]");
  step("solo game skipped the lobby and started with a timer");
  await completeRoute(p, 4);
  await p.page.waitForSelector(".saved-line");
  await p.page.fill(box("movie", 0), ""); // break the route while hunting for a shorter one
  await p.page.waitForSelector("#submit-route[disabled]");
  step("completed route saved on the server; started looking for a shorter one");
  await p.page.waitForSelector("text=Challenge 1 results", { timeout: 45_000 });
  assert.match(await text(p, ".result"), /Submitted automatically/);
  assert.match(await text(p, ".big-score"), /4/);
  step("timer expired; best saved route (4) was submitted automatically");
  assert.equal(await p.page.locator(".golfcard").count(), 0);
  await p.page.click("[data-act=endSession]");
  await p.page.click("#m-ok");
  await p.page.waitForSelector(".winner");
  step("solo session ended from the challenge panel; final results shown");
  await p.ctx.close();
}

async function hostHandover() {
  console.log("Host leaves; a guest takes over");
  const host = await player("Host2");
  const guest = await player("Guest");
  await host.page.goto(BASE + "/create");
  await host.page.fill("#name", "Hosty");
  await host.page.click("button[type=submit]");
  await host.page.waitForSelector(".room-code");
  const code = (await text(host, ".room-code")).trim();
  await guest.page.goto(`${BASE}/join/${code}`);
  await guest.page.fill("#name", "Guest");
  await guest.page.click("button[type=submit]");
  await guest.page.waitForSelector(".room-code");
  await host.ctx.close();
  await guest.page.waitForSelector("[data-act=claimHost]");
  await guest.page.waitForTimeout(31_000);
  await guest.page.click("[data-act=claimHost]");
  await guest.page.waitForSelector("[data-act=start], #challenge-card");
  step("guest claimed host 30 s after the host disconnected");
  await guest.ctx.close();
}

try {
  await multiplayer();
  await quickChallenges();
  if (!QUICK) {
    await soloTimed();
    await hostHandover();
  }
  assert.deepEqual(errors, [], "browser errors:\n" + errors.join("\n"));
  console.log("All end-to-end checks passed");
} catch (e) {
  console.error("FAILED:", e.message);
  if (SHOTS)
    for (const o of open)
      await o.page.screenshot({ path: `${SHOTS}/fail-${o.label}.png`, fullPage: true }).catch(() => {});
  if (errors.length) console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
