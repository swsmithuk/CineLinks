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

async function addLink(p, movie, actor) {
  await p.page.fill("#f-movie", movie);
  await p.page.fill("#f-actor", actor);
  await p.page.click("#step-form button[type=submit]");
}
/** Build a complete route of n links ending on the target. */
async function completeRoute(p, n) {
  const t = await target(p);
  for (let i = 1; i < n; i++) await addLink(p, `${p.label} Film ${i}`, `${p.label} Costar ${i}`);
  await addLink(p, `${p.label} Final Film`, t);
  await p.page.waitForSelector(".complete-box");
}
async function submitRoute(p, n) {
  await completeRoute(p, n);
  await p.page.click("[data-act=submitRoute]");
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
  await addLink(bea, "Bea Film 1", "Bea Costar 1");
  await bea.page.reload();
  await bea.page.waitForSelector(".chain");
  assert.match(await text(bea, ".chain"), /Bea Costar 1/);
  step("Bea's half-built route survived a page reload");

  // Before the reveal Bea can see Host submitted, but not Host's route.
  await bea.page.waitForFunction(() => document.body.innerText.includes("1 of 3 submitted"));
  assert.ok(!(await bea.page.content()).includes("Host Final Film"));
  await shot(bea, "04-playing");
  step("other players' routes stay hidden until the hole closes");

  // Bea finishes in 3 (2 more links + target). Cal gives up.
  const t = await target(bea);
  await addLink(bea, "Bea Film 2", "Bea Costar 2");
  await addLink(bea, "Bea Final Film", t);
  await shot(bea, "05-route-complete");
  await bea.page.click("[data-act=submitRoute]");
  await shot(bea, "06-waiting");
  await cal.page.click("[data-act=giveUp]");
  await cal.page.click("#m-giveup");
  for (const p of [host, bea, cal]) await p.page.waitForSelector("text=Hole 1 results");
  assert.ok((await bea.page.content()).includes("Host Final Film"));
  step("hole closed when everyone was in; all routes revealed");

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
    for (const p of [host, bea]) await p.page.waitForSelector(`#f-movie >> nth=0`, { state: "visible" });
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
  await p.page.click(".complete-box [data-act=newRoute]");
  await addLink(p, "Unfinished Film", "Someone Else");
  step("completed route saved on the server; started looking for a shorter one");
  await p.page.waitForSelector("text=Hole 1 results", { timeout: 45_000 });
  assert.match(await text(p, ".result"), /Submitted automatically/);
  assert.match(await text(p, ".big-score"), /4/);
  step("timer expired; best saved route (4) was submitted automatically");
  await p.page.click("[data-act=advance]");
  await p.page.waitForSelector(".winner");
  step("solo final results shown");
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
  await guest.page.waitForSelector("[data-act=start]");
  step("guest claimed host 30 s after the host disconnected");
  await guest.ctx.close();
}

try {
  await multiplayer();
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
