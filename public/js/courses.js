// Play with Friends and Course Challenge: the choice between a live round
// and a saved course, the course hub (My courses), generating a course,
// the custom course builder, and each course's page with its leaderboard.
// Courses are stored on the server; this device only keeps a list of the
// ones it has created or opened, and its private player key.
import {
  $,
  $$,
  api,
  app,
  avatar,
  bindSegmented,
  confirmModal,
  DIFF_HINT,
  DIFF_LABEL,
  esc,
  fixDiff,
  icon,
  meta,
  modal,
  navigate,
  norm,
  routeList,
  segmented,
  store,
  timerLabel,
  toast,
  topbar,
  toPar,
} from "./core.js";
import { messageScreen, saveSession } from "./conn.js";
import { scorecard } from "./scorecard.js";

const CODE_RE = /^[A-Z0-9]{6}$/;
const parClassOf = (n) => (n < 0 ? "under" : n > 0 ? "over" : "even");
const loading = (text) => (app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>${esc(text)}</div>`);
const ago = (t) => {
  const d = Math.round((Date.now() - t) / 86400000);
  return d < 1 ? "today" : d === 1 ? "yesterday" : d < 30 ? `${d} days ago` : new Date(t).toLocaleDateString();
};
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 >> 3) ^ 1 && n % 10] || "th");

// ---------- This device's course list ----------
const myCourses = () => store.get("courses", {});
export function rememberCourse(code, name, role) {
  const all = myCourses();
  const prev = all[code];
  all[code] = { code, name, role: prev?.role === "created" ? "created" : role, at: Date.now() };
  store.set("courses", all);
}
function forgetCourse(code) {
  const all = myCourses();
  delete all[code];
  store.set("courses", all);
}

// ---------- Play with Friends: two ways to play ----------
export function friendsScreen() {
  app.innerHTML = `<section class="screen friends">
    ${topbar({ center: '<span class="tb-title">Play with Friends</span>' })}
    <p class="muted lead">Same actors for everyone. Different routes. Lowest score wins.</p>
    <a class="choice-card" href="/create" data-link id="live-round">
      <span class="cc-icon">${icon("radio")}</span>
      <span class="cc-text"><b>Live Round</b><span>Play together right now: the same hole at the same time. Quick Play, 9 or 18 holes, timed or untimed.</span></span>
      ${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/courses" data-link id="course-challenge">
      <span class="cc-icon">${icon("map")}</span>
      <span class="cc-text"><b>Course Challenge</b><span>Save a course and send it to friends. Everyone plays it in their own time, then compares on the leaderboard.</span></span>
      ${icon("chevron-right", "chev")}</a>
    <p class="center muted small field">Got a code from a friend? <a href="/join" data-link>Join a game</a></p>
  </section>`;
}

// ---------- Course Challenge hub and My courses ----------
export function coursesScreen() {
  app.innerHTML = `<section class="screen courses">
    ${topbar({ center: '<span class="tb-title">Course Challenge</span>' })}
    <p class="muted lead">A course is a fixed set of holes. Everyone who plays it gets exactly the same actors, pars and order.</p>
    <form class="card" id="course-code">
      <label for="cc-code">Play a friend's course</label>
      <div class="row"><input id="cc-code" class="grow" maxlength="80" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Course code or link">
        <button class="primary" type="submit">Open</button></div>
    </form>
    <a class="choice-card" href="/courses/new" data-link id="generate-course">
      <span class="cc-icon">${icon("shuffle")}</span>
      <span class="cc-text"><b>Generate a course</b><span>Random 9 or 18 holes, chosen now and fixed for everyone.</span></span>${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/courses/build" data-link id="build-course">
      <span class="cc-icon">${icon("square-pen")}</span>
      <span class="cc-text"><b>Create a custom course</b><span>Pick every actor and par yourself.</span></span>${icon("chevron-right", "chev")}</a>
    <div class="route-head field"><h3>My courses</h3></div>
    <div id="my-filter">${segmented("show", ["all", "created", "playing", "done"], store.get("courseFilter", "all"), (o) => ({ all: "All", created: "Created", playing: "In progress", done: "Completed" })[o])}</div>
    <ul class="game-list field" id="my-courses"></ul>
  </section>`;
  $("#course-code").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = $("#cc-code").value.trim().toUpperCase();
    const code = (raw.match(/\/C\/([A-Z0-9]{6})/) || raw.match(/^([A-Z0-9]{6})$/))?.[1];
    if (!code) return toast("Course codes are 6 letters and numbers", "error");
    navigate(`/c/${code}`);
  });
  bindSegmented($("#my-filter"), (_, v) => {
    store.set("courseFilter", v);
    drawMyCourses();
  });
  loadMyCourses();
}

const courseInfo = new Map();
async function loadMyCourses() {
  drawMyCourses();
  await Promise.all(
    Object.keys(myCourses()).map(async (code) => {
      try {
        courseInfo.set(code, await api(`/api/courses/${code}`));
      } catch (err) {
        if (err.status === 404) courseInfo.set(code, { missing: true });
      }
    }),
  );
  drawMyCourses();
}

function courseStatus(c, info) {
  if (!info) return { cats: [c.role === "created" ? "created" : ""], text: "" };
  if (info.missing) return { cats: [], text: "No longer available" };
  const mine = info.mine || [];
  const open = mine.find((a) => !a.finishedAt);
  const best = info.board.ranked.find((r) => r.you);
  const cats = [];
  if (c.role === "created" || info.isCreator) cats.push("created");
  let text;
  if (open) {
    cats.push("playing");
    text = `In progress · ${open.holesDone} of ${info.holeCount} holes`;
  } else if (best) {
    cats.push("done");
    text = `Completed · ${best.strokes} (${toPar(best.toPar)}) · ${ordinal(best.rank)} of ${info.board.ranked.length}`;
  } else text = c.role === "created" || info.isCreator ? "Created by you · not played yet" : "Invited · not started";
  return { cats, text };
}

function drawMyCourses() {
  const el = $("#my-courses");
  if (!el) return;
  const show = store.get("courseFilter", "all");
  const rows = Object.values(myCourses())
    .sort((a, b) => b.at - a.at)
    .map((c) => ({ c, info: courseInfo.get(c.code), st: courseStatus(c, courseInfo.get(c.code)) }))
    .filter((r) => show === "all" || r.st.cats.includes(show));
  if (!rows.length) {
    el.innerHTML = `<li class="empty muted small">${show === "all" ? "Courses you create or open appear here." : "Nothing here yet."}</li>`;
    return;
  }
  el.innerHTML = rows
    .map(({ c, info, st }) => {
      const sub = info && !info.missing ? `${info.holeCount} holes · Par ${info.par} · by ${esc(info.creator)}` : "";
      return `<li class="game-row" data-code="${esc(c.code)}">
        <span class="gr-icon">${icon(st.cats.includes("created") ? "square-pen" : "map")}</span>
        <div class="gr-text"><b>${esc(info?.name || c.name)}${info?.archived ? ' <span class="tag wait">Archived</span>' : ""}</b>
          <span>${sub}</span><small>${esc(st.text)}</small></div>
        <div class="gr-actions">
          <a class="btn small-btn secondary" href="/c/${esc(c.code)}" data-link>Open</a>
          <button class="icon-btn small quiet" data-forget="${esc(c.code)}" aria-label="Remove ${esc(info?.name || c.name)} from my list">${icon("trash-2")}</button>
        </div></li>`;
    })
    .join("");
  $$("[data-forget]", el).forEach((b) =>
    b.addEventListener("click", () =>
      confirmModal(
        "Remove from your list?",
        "It's removed from this device only. The course, and everyone's results on it, stay as they are.",
        "Remove",
        () => {
          forgetCourse(b.dataset.forget);
          drawMyCourses();
        },
        true,
      ),
    ),
  );
}

// ---------- Generate a course ----------
export function generateScreen() {
  const prefs = store.get("prefs", {});
  const s = { holes: 9, difficulty: fixDiff(prefs.difficulty), timer: 0 };
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Generate a course</span>' })}
    <p class="muted lead">Every actor and par is chosen now and saved, so all your friends play the identical course. Each hole starts where the last one finished.</p>
    <form id="gen">
      <div class="hole-pick" data-seg="holes" role="group">
        <button type="button" data-value="9" aria-pressed="true"><b>9</b><span>holes</span><small>Par 50</small></button>
        <button type="button" data-value="18" aria-pressed="false"><b>18</b><span>holes</span><small>Par 100</small></button>
      </div>
      <div class="card">
        <div class="field"><label for="g-creator">Your name</label>
          <input id="g-creator" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="Shown as the course creator"></div>
        <div class="field"><label for="g-name">Course name <span class="muted small">(optional)</span></label>
          <input id="g-name" maxlength="40" autocomplete="off" placeholder="For example: Friday Night Links"></div>
        <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], s.difficulty, (o) => DIFF_LABEL[o])}
          <p class="small muted hint-line" id="diff-hint">${DIFF_HINT[s.difficulty]}</p></div>
        <div class="field"><label>Timer per hole</label>${segmented("timer", meta.rules.timerOptions, s.timer, timerLabel)}</div>
      </div>
      <div class="cta-bar"><button class="primary block big" type="submit" id="gen-go">${icon("shuffle")}Generate course</button></div>
    </form>
  </section>`;
  bindSegmented(app, (k, v) => {
    s[k] = k === "difficulty" ? v : Number(v);
    if (k === "difficulty") $("#diff-hint").textContent = DIFF_HINT[v];
  });
  $("#gen").addEventListener("submit", async (e) => {
    e.preventDefault();
    const creator = $("#g-creator").value.trim();
    if (!creator) return toast("Add your name so friends know whose course it is", "error");
    const btn = $("#gen-go");
    btn.disabled = true;
    try {
      store.set("name", creator);
      const r = await api("/api/courses", { kind: "generated", creator, name: $("#g-name").value, ...s });
      rememberCourse(r.code, r.name, "created");
      toast("Course saved. Share it, or play it yourself.");
      navigate(`/c/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

// ---------- Custom course builder ----------
const DRAFT_KEY = "courseDraft";
const blankDraft = (n = 9) => ({
  name: "",
  description: "",
  holes: n,
  timer: 0,
  start: "",
  list: Array.from({ length: n }, () => ({ target: "", par: 6 })),
  basedOn: null,
});

export async function builderScreen() {
  const from = new URLSearchParams(location.search).get("from")?.toUpperCase();
  let d = store.get(DRAFT_KEY) || blankDraft();
  if (from && CODE_RE.test(from) && d.basedOn !== from) {
    // "Edit as a new version": start from a published course. The original never changes.
    loading("Loading the course…");
    try {
      const c = await api(`/api/courses/${from}`);
      if (!c.holes) throw new Error("Only the creator can copy this course");
      d = {
        name: `${c.name} v2`.slice(0, 40),
        description: c.description,
        holes: c.holeCount,
        timer: c.settings.timer,
        start: c.holes[0].start,
        list: c.holes.map((h) => ({ target: h.target, par: h.par })),
        basedOn: from,
      };
    } catch (err) {
      toast(err.message, "error");
    }
  }
  const save = () => store.set(DRAFT_KEY, d);
  save();

  const parSeg = (i, par) =>
    `<div class="segmented mini cb-par" data-i="${i}" role="group" aria-label="Par for hole ${i + 1}">${[4, 5, 6, 7]
      .map((p) => `<button type="button" data-par="${p}" aria-pressed="${p === par}">${p}</button>`)
      .join("")}</div>`;

  const draw = () => {
    app.innerHTML = `<section class="screen builder-course">
      ${topbar({ center: `<span class="tb-title">${d.basedOn ? "New version" : "Custom course"}</span>` })}
      ${d.basedOn ? `<p class="notice small">A copy of course ${esc(d.basedOn)}. Publishing makes a new course; the original and its results stay as they are.</p>` : ""}
      <div class="card">
        <div class="field"><label for="cb-name">Course name</label><input id="cb-name" maxlength="40" value="${esc(d.name)}" placeholder="For example: Friday Night Links" autocomplete="off"></div>
        <div class="field"><label for="cb-desc">Description <span class="muted small">(optional)</span></label><input id="cb-desc" maxlength="200" value="${esc(d.description)}" placeholder="A note for players" autocomplete="off"></div>
        <div class="field"><label for="cb-creator">Your name</label><input id="cb-creator" maxlength="20" value="${esc(d.creator ?? store.get("name", ""))}" placeholder="Shown as the course creator" autocomplete="nickname"></div>
        <div class="field"><label>Holes</label>${segmented("holes", [9, 18], d.holes, (o) => `${o} holes`)}</div>
        <div class="field"><label>Timer per hole</label>${segmented("timer", meta.rules.timerOptions, d.timer, timerLabel)}</div>
      </div>
      <div class="route-head"><h3>Holes</h3><button type="button" class="small-btn ghost" id="cb-fill">${icon("shuffle")}Randomise the rest</button></div>
      <p class="muted small">Each hole finishes on its target, and the next hole starts from there.</p>
      <ol class="cb-chain">
        <li class="cb-start">
          <span class="r-num">${icon("user")}</span>
          <div class="cb-body"><label for="cb-start">Starting actor</label>
            <div class="row"><div class="slot grow">${icon("user", "ico")}<input id="cb-start" maxlength="80" list="actor-list" value="${esc(d.start)}" placeholder="Who the course starts from" autocomplete="off" autocapitalize="words"></div>
              <button type="button" class="dice icon-btn" data-dice="start" aria-label="Random starting actor">${icon("dices")}</button></div></div>
        </li>
        ${d.list
          .map(
            (h, i) => `<li class="cb-hole" data-i="${i}">
          <span class="r-num">${i + 1}</span>
          <div class="cb-body">
            <div class="cb-head"><span class="cb-from">From <b>${esc((i ? d.list[i - 1].target : d.start) || "…")}</b></span>${parSeg(i, h.par)}</div>
            <div class="row"><div class="slot grow">${icon("flag", "ico")}<input class="cb-target" data-i="${i}" maxlength="80" list="actor-list" value="${esc(h.target)}" placeholder="Target for hole ${i + 1}" aria-label="Target for hole ${i + 1}" autocomplete="off" autocapitalize="words"></div>
              <button type="button" class="dice icon-btn" data-dice="${i}" aria-label="Random target for hole ${i + 1}">${icon("dices")}</button></div>
            <p class="cb-err small" data-err="${i}" hidden></p>
          </div></li>`,
          )
          .join("")}
      </ol>
      <div class="cta-bar cb-bar">
        <div class="cb-total"><b id="cb-par">0</b><span>course par</span></div>
        <button type="button" class="grow" id="cb-preview">${icon("eye")}Preview</button>
        <button type="button" class="primary grow" id="cb-publish">Publish</button>
      </div>
    </section>`;
    bind();
    refresh();
  };

  const refresh = () => {
    $("#cb-par").textContent = String(d.list.reduce((t, h) => t + h.par, 0));
    let prev = d.start;
    d.list.forEach((h, i) => {
      const li = $(`.cb-hole[data-i="${i}"]`);
      if (!li) return;
      $(".cb-from b", li).textContent = prev || "…";
      const err = $(`[data-err="${i}"]`);
      const dup = h.target && prev && norm(h.target) === norm(prev);
      err.hidden = !dup;
      err.textContent = dup ? "The target can't be the actor this hole starts from." : "";
      li.classList.toggle("bad", Boolean(dup));
      prev = h.target;
    });
  };

  const bind = () => {
    $("#cb-name").addEventListener("input", (e) => ((d.name = e.target.value), save()));
    $("#cb-desc").addEventListener("input", (e) => ((d.description = e.target.value), save()));
    $("#cb-creator").addEventListener("input", (e) => ((d.creator = e.target.value), save()));
    $("#cb-start").addEventListener("input", (e) => ((d.start = e.target.value), save(), refresh()));
    $$(".cb-target").forEach((inp) =>
      inp.addEventListener("input", (e) => {
        d.list[Number(inp.dataset.i)].target = e.target.value;
        save();
        refresh();
      }),
    );
    $$(".cb-par").forEach((seg) =>
      seg.addEventListener("click", (e) => {
        const b = e.target.closest("[data-par]");
        if (!b) return;
        d.list[Number(seg.dataset.i)].par = Number(b.dataset.par);
        $$("button", seg).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        save();
        refresh();
      }),
    );
    bindSegmented(app, (k, v) => {
      if (k === "timer") return ((d.timer = Number(v)), save());
      if (k === "holes") {
        const n = Number(v);
        d.holes = n;
        d.list = Array.from({ length: n }, (_, i) => d.list[i] ?? { target: "", par: 6 });
        save();
        draw();
      }
    });
    $$("[data-dice]").forEach((b) => b.addEventListener("click", () => randomise(b.dataset.dice, b)));
    $("#cb-fill").addEventListener("click", fillRest);
    $("#cb-preview").addEventListener("click", preview);
    $("#cb-publish").addEventListener("click", publish);
  };

  const randomActor = async (not) => {
    const r = await api(`/api/random-actor?difficulty=medium&not=${encodeURIComponent(not || "")}`);
    return r.name;
  };

  const randomise = async (which, btn) => {
    btn.disabled = true;
    try {
      if (which === "start") {
        d.start = await randomActor(d.list[0]?.target);
        $("#cb-start").value = d.start;
      } else {
        const i = Number(which);
        const prev = i ? d.list[i - 1].target : d.start;
        let name = await randomActor(prev);
        if (d.list[i + 1] && norm(name) === norm(d.list[i + 1].target)) name = await randomActor(prev);
        d.list[i].target = name;
        $(`.cb-target[data-i="${i}"]`).value = name;
      }
      save();
      refresh();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  };

  /** Fill every empty hole (and the start, if empty) with random actors and the usual par mix. */
  const fillRest = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const empty = d.list.map((h, i) => (h.target.trim() ? -1 : i)).filter((i) => i >= 0);
      const pars = [...(meta.coursePars?.[d.holes === 18 ? "eighteen" : "nine"] ?? [])].sort(() => Math.random() - 0.5);
      if (!d.start.trim()) d.start = await randomActor();
      for (const [k, i] of empty.entries()) {
        const prev = i ? d.list[i - 1].target : d.start;
        d.list[i].target = await randomActor(prev);
        if (pars.length) d.list[i].par = pars[k % pars.length];
      }
      save();
      draw();
      toast(empty.length ? `Filled ${empty.length} hole${empty.length === 1 ? "" : "s"}` : "Every hole already has a target");
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  };

  const problems = () => {
    const out = [];
    if (!d.name.trim()) out.push("Give your course a name.");
    if (!$("#cb-creator").value.trim()) out.push("Add your name.");
    if (!d.start.trim()) out.push("Choose the starting actor.");
    let prev = d.start;
    d.list.forEach((h, i) => {
      if (!h.target.trim()) out.push(`Hole ${i + 1} needs a target.`);
      else if (prev && norm(prev) === norm(h.target)) out.push(`Hole ${i + 1} starts and ends with the same actor.`);
      prev = h.target;
    });
    return out;
  };

  const preview = () => {
    const total = d.list.reduce((t, h) => t + h.par, 0);
    const list = d.list
      .map(
        (h, i) =>
          `<li><span class="r-num">${i + 1}</span><span class="pv-text"><span>${esc((i ? d.list[i - 1].target : d.start) || "…")}</span>${icon("arrow-right")}<b>${esc(h.target || "…")}</b></span><span class="par-chip">Par ${h.par}</span></li>`,
      )
      .join("");
    const issues = problems();
    modal(
      `<div class="row between"><h2>${esc(d.name || "Untitled course")}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
      <p class="muted small">${d.holes} holes · Par ${total} · Timer ${timerLabel(d.timer).toLowerCase()}</p>
      ${d.description ? `<p>${esc(d.description)}</p>` : ""}
      <ol class="preview-list">${list}</ol>
      ${issues.length ? `<div class="notice small">${issues.map(esc).join("<br>")}</div>` : ""}
      <div class="row field"><button class="grow" data-close>Keep editing</button><button class="grow primary" id="pv-publish" ${issues.length ? "disabled" : ""}>Publish</button></div>`,
    );
    $("#pv-publish").addEventListener("click", publish);
  };

  const publish = async () => {
    const issues = problems();
    if (issues.length) return toast(issues[0], "error");
    const creator = $("#cb-creator").value.trim();
    store.set("name", creator);
    const btns = $$("#cb-publish, #pv-publish");
    btns.forEach((b) => (b.disabled = true));
    try {
      const r = await api("/api/courses", {
        kind: "custom",
        creator,
        name: d.name,
        description: d.description,
        holes: d.holes,
        timer: d.timer,
        start: d.start,
        holeList: d.list,
        basedOn: d.basedOn || undefined,
      });
      modal(null);
      store.del(DRAFT_KEY);
      rememberCourse(r.code, r.name, "created");
      toast("Course published. It can't be changed now, so every player gets the same course.");
      navigate(`/c/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btns.forEach((b) => (b.disabled = false));
    }
  };

  draw();
}

// ---------- A course's page: invitation, play, share, leaderboard ----------
export async function coursePage(code) {
  loading("Loading course…");
  let c;
  try {
    c = await api(`/api/courses/${code}`);
  } catch (err) {
    if (err.status === 404 || err.status === 400)
      return messageScreen("Course not found", `There's no course with the code ${code}. Check the code or link.`, `<a class="btn block" href="/courses" data-link>Course Challenge</a><a class="btn block ghost" href="/" data-link>Back to home</a>`, "search");
    return messageScreen("Can't reach CineLinks", "Check your connection and try again.", `<a class="btn block" href="/c/${esc(code)}" data-link>${icon("rotate-cw")}Try again</a>`, "wifi-off");
  }
  rememberCourse(code, c.name, c.isCreator ? "created" : "invited");
  const open = c.mine.find((a) => !a.finishedAt && store.get("session:" + a.roomCode));
  const played = c.mine.length > 0;
  const s = c.settings;
  const link = `${location.origin}/c/${code}`;

  let play;
  if (open) {
    play = `<a class="btn primary block big" href="/room/${esc(open.roomCode)}" data-link id="resume-course">${icon("circle-play")}Continue your round · ${open.holesDone} of ${c.holeCount} played</a>`;
  } else if (c.archived) {
    play = `<p class="notice small">${esc(c.creator)} has stopped sharing this course. The leaderboard stays.</p>`;
  } else {
    play = `<form id="play-course" class="stack">
      ${store.get("name") ? "" : `<div><label for="pc-name">Your name</label><input id="pc-name" maxlength="20" autocomplete="nickname" placeholder="Shown on the leaderboard"></div>`}
      <button class="${played ? "" : "primary "}block big" type="submit" id="play-course-btn">${icon("flag")}${played ? "Play again (practice)" : "Play this course"}</button>
      ${played ? `<p class="muted small center">Only your first round counts on the leaderboard.</p>` : ""}
    </form>`;
  }

  app.innerHTML = `<section class="screen course-page">
    ${topbar({ center: '<span class="tb-title">Course</span>' })}
    <div class="card course-hero">
      <p class="eyebrow">${icon("map")}Course challenge · ${esc(code)}</p>
      <h2>${esc(c.name)}</h2>
      <p class="muted">by <b>${esc(c.creator)}</b>${c.isCreator ? " (you)" : ""}${c.archived ? ' · <span class="tag wait">Archived</span>' : ""}</p>
      ${c.description ? `<p>${esc(c.description)}</p>` : ""}
      <div class="course-facts">
        <div><b>${c.holeCount}</b><span>holes</span></div>
        <div><b class="gold">${c.par}</b><span>par</span></div>
        <div><b>${s.timer ? timerLabel(s.timer) : "Off"}</b><span>timer</span></div>
        <div><b>${c.completed}</b><span>finished</span></div>
      </div>
      <p class="muted small center">${s.difficulty ? `${DIFF_LABEL[s.difficulty]} · generated` : "Custom course"} · created ${ago(c.createdAt)}${c.basedOn ? ` · new version of ${esc(c.basedOn)}` : ""}</p>
    </div>
    ${play}
    <div class="card share-card">
      <div class="row between"><span class="muted small">Invite friends with the link or code</span><b class="course-code">${esc(code)}</b></div>
      <div class="row field">
        ${navigator.share ? `<button class="grow" id="share-course">${icon("share-2")}Share</button>` : ""}
        <button class="grow" id="copy-course">${icon("link")}Copy link</button>
      </div>
      <p class="muted small">Friends see the name, creator, holes, par and settings. The actors stay hidden until they tee off.</p>
    </div>
    ${c.isCreator ? creatorPanel(c, code) : ""}
    <div class="card" id="leaderboard"><h3>${icon("trophy", "gold")} Leaderboard</h3>${boardTable(c)}</div>
    ${c.finished ? compareSection(c) : `<p class="muted small center">${played ? "Finish the course" : "Play the course"} to compare scorecards and see everyone's routes.</p>`}
  </section>`;

  $("#copy-course")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast("Link copied");
    } catch {
      toast(link);
    }
  });
  $("#share-course")?.addEventListener("click", () =>
    navigator.share({ title: `CineLinks course: ${c.name}`, text: `Can you beat my score on "${c.name}"? ${c.holeCount} holes, par ${c.par}.`, url: link }).catch(() => {}),
  );
  $("#play-course")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = $("#pc-name");
    const name = nameInput ? nameInput.value.trim() : store.get("name");
    if (!name) return toast("Add your name for the leaderboard", "error");
    store.set("name", name);
    const btn = $("#play-course-btn");
    btn.disabled = true;
    try {
      const r = await api(`/api/courses/${code}/attempts`, { name });
      saveSession(r.code, r);
      if (!r.competitive) toast("Practice round: your first result stays on the leaderboard");
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
  $("#archive-course")?.addEventListener("click", () => {
    const archiving = !c.archived;
    confirmModal(
      archiving ? "Stop sharing this course?" : "Share this course again?",
      archiving
        ? "Nobody can start a new round on it. Rounds already played, and the leaderboard, are kept."
        : "Anyone with the link or code can play it again.",
      archiving ? "Archive" : "Share again",
      async () => {
        try {
          await api(`/api/courses/${code}/archive`, { archived: archiving });
          coursePage(code);
        } catch (err) {
          toast(err.message, "error");
        }
      },
    );
  });
  $("#route-hole")?.addEventListener("change", (e) => ($("#route-list").innerHTML = holeRoutes(c, Number(e.target.value))));
}

function creatorPanel(c, code) {
  return `<details class="card creator-card"><summary><h3>${icon("square-pen")} Your course</h3></summary>
    <p class="muted small">Published courses never change, so everyone plays the same holes. To make changes, publish a new version.</p>
    ${
      c.holes
        ? `<ol class="preview-list">${c.holes
            .map((h) => `<li><span class="r-num">${h.number}</span><span class="pv-text"><span>${esc(h.start)}</span>${icon("arrow-right")}<b>${esc(h.target)}</b></span><span class="par-chip">Par ${h.par}</span></li>`)
            .join("")}</ol>`
        : ""
    }
    <div class="row field">
      <a class="btn grow" href="/courses/build?from=${esc(code)}" data-link id="edit-version">${icon("copy")}Edit as new version</a>
      <button class="grow ${c.archived ? "" : "danger"}" id="archive-course">${icon(c.archived ? "archive-restore" : "archive")}${c.archived ? "Share again" : "Archive"}</button>
    </div>
  </details>`;
}

function boardTable(c) {
  const { ranked, inProgress, practice } = c.board;
  if (!ranked.length && !inProgress.length && !practice.length) return `<p class="muted small">No rounds yet. Be the first to set a score.</p>`;
  const tags = (r) =>
    `${r.leader ? `<span class="tag">${icon("trophy")}Leader</span>` : ""}${r.creator ? `<span class="tag wait">${icon("square-pen")}Creator</span>` : ""}`;
  const main = ranked.length
    ? `<table class="board"><thead><tr><th>#</th><th class="name">Player</th><th>Strokes</th><th>To par</th><th>Finished</th></tr></thead><tbody>${ranked
        .map(
          (r) => `<tr class="${r.you ? "me" : ""}${r.leader ? " leader" : ""}"><td>${r.rank}</td>
          <td class="name"><span class="pl">${avatar(r.name, "sm")}<span><b>${esc(r.name)}</b>${r.you ? ' <span class="muted">(you)</span>' : ""}<span class="tags">${tags(r)}</span></span></span></td>
          <td><b>${r.strokes}</b></td><td class="${parClassOf(r.toPar)}">${toPar(r.toPar)}</td><td class="muted small">${ago(r.finishedAt)}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : "";
  const playing = inProgress.length
    ? `<h4 class="board-sub">Still playing</h4><ul class="board-list">${inProgress
        .map((r) => `<li><span>${esc(r.name)}${r.you ? " (you)" : ""}${r.creator ? " · creator" : ""}</span><span class="muted small">${r.holesDone} of ${c.holeCount} holes · <span class="${parClassOf(r.toPar)}">${r.holesDone ? toPar(r.toPar) : "–"}</span></span></li>`)
        .join("")}</ul>`
    : "";
  const extra = practice.length
    ? `<h4 class="board-sub">Practice rounds <span class="muted small">(not ranked)</span></h4><ul class="board-list">${practice
        .map((r) => `<li><span>${esc(r.name)}${r.you ? " (you)" : ""}</span><span class="muted small">${r.finishedAt ? `${r.strokes} · ${toPar(r.toPar)}` : `${r.holesDone} of ${c.holeCount} holes`}</span></li>`)
        .join("")}</ul>`
    : "";
  return main + playing + extra;
}

/** After finishing: everyone's scorecards side by side, then the routes hole by hole. */
function compareSection(c) {
  const ranked = c.board.ranked;
  const card = scorecard({
    total: c.holeCount,
    coursePar: c.par,
    holes: c.holes.map((h) => ({ number: h.number, par: h.par })),
    current: null,
    showPositions: true,
    players: ranked.map((r) => ({
      name: r.name,
      rank: r.rank,
      holes: c.cards[r.attemptId]?.scores ?? [],
      strokes: r.strokes,
      toPar: r.toPar,
      me: r.you,
    })),
  });
  return `<h3 class="section-title">Compare scorecards</h3>${card}
    <div class="card"><div class="row between"><h3>Routes</h3>
      <label class="row small muted hole-select">Hole <select id="route-hole">${c.holes.map((h) => `<option value="${h.number}">${h.number}</option>`).join("")}</select></label></div>
      <div id="route-list">${holeRoutes(c, 1)}</div></div>`;
}

function holeRoutes(c, n) {
  const h = c.holes[n - 1];
  const rows = [...c.board.ranked, ...c.board.practice.filter((r) => r.finishedAt)];
  return `<p class="muted small">${esc(h.start)} ${icon("arrow-right")} <b class="gold">${esc(h.target)}</b> · Par ${h.par}</p>${rows
    .map((r) => {
      const card = c.cards[r.attemptId];
      const route = card?.routes?.[n - 1];
      const st = card?.statuses?.[n - 1];
      const score = card?.scores?.[n - 1];
      return `<div class="route-entry"><div class="row between"><b>${esc(r.name)}${r.you ? ' <span class="muted">(you)</span>' : ""}${c.board.practice.includes(r) ? ' <span class="muted small">practice</span>' : ""}</b>
        <span class="${score == null ? "" : parClassOf(score - h.par)}">${score ?? "–"}</span></div>
        ${route ? routeList(h.start, route) : `<p class="muted small">${st === "gave-up" ? "Gave up" : "No route (penalty)"}</p>`}</div>`;
    })
    .join("")}`;
}
