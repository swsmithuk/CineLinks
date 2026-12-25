// Play with Friends and Course Challenge: the choice between a live round
// and a saved course, the course hub (My courses), generating a course,
// the custom course builder, and each course's page with its leaderboard.
// Courses are stored on the server; this device only keeps a list of the
// ones it has created or opened, and its private player key.
import { courseUrl, markShared, shareSheet, track } from "./share.js";
import { isTourCode, tourData } from "./tour.js";
import { rpcCall, accountsEnabled, removeCourseFromAccount, saveCourseToAccount, signedIn, syncCourses } from "./account.js";
import { boardHtml, clockWords, courseByCode, editionLabel, editionOf, famCode, familyOf, isTimedCode, nextRefreshWords, setLen, clockShort, maxPlayWords } from "./competition.js";
import { openCourseRound } from "./home.js";
import { sendToFriend } from "./clubhouse.js";
import { grossNetSwitch } from "./progress.js";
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
  fixCategory,
  fixDiff,
  icon,
  meta,
  modal,
  navigate,
  norm,
  routeList,
  segmented,
  setupFields,
  store,
  timerLabel,
  toast,
  topbar,
  toPar,
  courseTitle,
  clockTime,
  maxTime,
  maxTimeTag,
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
// The player's library: courses they created, played, favourited or were sent.
// Entry: { code, name, role: created|invited|played, at, fav?, last?, plays?, from? }.
const myCourses = () => {
  const all = store.get("courses", {});
  for (const c of Object.values(all)) c.name = courseTitle(c.code, c.name); // renamed Official Courses
  return all;
};
const ROLE_RANK = { played: 0, invited: 1, created: 2 };
export function rememberCourse(code, name, role, extra = {}) {
  const all = myCourses();
  const prev = all[code];
  const keep = prev && ROLE_RANK[prev.role] >= ROLE_RANK[role] ? prev.role : role;
  all[code] = { ...prev, code, name: name || prev?.name || code, role: keep, at: prev?.at ?? Date.now(), ...extra };
  store.set("courses", all);
  saveCourseToAccount(all[code]);
  return all[code];
}
/** The library keeps an Official Course under its permanent code (one per length), so a favourite and
 *  "played" carry over from month to month; every monthly edition maps to it. */
const libCode = (code) => {
  const f = familyOf(code);
  const e = editionOf(f, code);
  return e ? f.codes[e.len] : code;
};
/** A round started on a course: it joins the library as played. */
export function markPlayed(code, name) {
  code = libCode(code);
  const prev = myCourses()[code];
  rememberCourse(code, name, "played", { last: Date.now(), plays: (prev?.plays ?? 0) + 1 });
}
function toggleFavourite(code) {
  const c = myCourses()[code];
  if (c) rememberCourse(code, c.name, c.role, { fav: !c.fav, favChanged: true });
}
/** Favourite (or not) any course by code, e.g. an Official Course from its page: this is how they join My Courses. */
export function setFavourite(code, name, on) {
  code = libCode(code);
  const c = myCourses()[code];
  rememberCourse(code, name, c?.role ?? "played", { fav: on, favChanged: true });
}
export const isFavourite = (code) => Boolean(myCourses()[libCode(code)]?.fav);
function forgetCourse(code) {
  const all = myCourses();
  delete all[code];
  store.set("courses", all);
  removeCourseFromAccount(code);
}

// ---------- Play with Friends: two ways to play ----------
export function friendsScreen() {
  app.innerHTML = `<section class="screen friends">
    ${topbar({ center: '<span class="tb-title">Play with Friends</span>' })}
    <p class="muted lead">Same actors for everyone. Different routes. Lowest score wins.</p>
    <a class="choice-card" href="/duel" data-link id="quick-duel">
      <span class="cc-icon">${icon("swords")}</span>
      <span class="cc-text"><b>Quick Duel</b><span>One challenge, head to head. Pass one phone around, play at the same time, or send a link.</span></span>
      ${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/create" data-link id="live-round">
      <span class="cc-icon">${icon("radio")}</span>
      <span class="cc-text"><b>Live Golf</b><span>A 9 or 18-hole round together, hole by hole, with stroke play or two-player match play.</span></span>
      ${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/courses" data-link id="course-challenge">
      <span class="cc-icon">${icon("map")}</span>
      <span class="cc-text"><b>Course Challenge</b><span>Save a course and send it to friends. Everyone plays it in their own time, then compares on the leaderboard.</span></span>
      ${icon("chevron-right", "chev")}</a>
    <p class="center muted small field">Got a code from a friend? <a href="/join" data-link>Join a game</a></p>
  </section>`;
}

// ---------- Course Challenge hub ----------
/** Small "back to" links so course screens never need a trip home. */
const crumbs = (...links) =>
  `<nav class="crumbs" aria-label="Courses">${links.map(([href, label]) => `<a href="${href}" data-link>${icon("chevron-left")}${esc(label)}</a>`).join("")}</nav>`;

// ---------- Visibility and sharing (shared by every course screen) ----------
export const VIS_LABEL = { private: "Private", public: "Public" };
const VIS_HINT = {
  private: "Unlisted: only people with the code or link can play.",
  public: "Listed in Explore Courses, where anyone can find and play it.",
};
/** The Private / Public picker used wherever a course is published. Private by default. */
export const visibilityField = (value = "private") =>
  `<div class="field"><label>Who can find it</label>${segmented("visibility", ["private", "public"], value, (o) => VIS_LABEL[o])}
    <p class="small muted hint-line" id="vis-hint">${VIS_HINT[value]}</p></div>`;
export const visHint = (v) => {
  const el = $("#vis-hint");
  if (el) el.textContent = VIS_HINT[v];
};
export const visTag = (v) =>
  `<span class="tag vis ${v === "public" ? "public" : ""}">${icon(v === "public" ? "globe" : "lock")}${VIS_LABEL[v] ?? "Private"}</span>`;

/** The course icon picker: a small grid of distinctive icons. */
const iconPicker = (value) =>
  `<div class="field"><label>Icon</label><div class="icon-pick" role="radiogroup" aria-label="Course icon">${(meta.courseIcons ?? ["flag"])
    .map((n) => `<button type="button" role="radio" data-icon="${n}" aria-checked="${n === value}" aria-label="${n.replace("-", " ")}">${icon(n)}</button>`)
    .join("")}</div></div>`;
function bindIconPicker(root, onPick) {
  root.querySelector(".icon-pick")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-icon]");
    if (!b) return;
    root.querySelectorAll(".icon-pick [data-icon]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    onPick(b.dataset.icon);
  });
}

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast(text);
  }
}
export const copyCourseCode = (code) => copyText(code, `Code ${code} copied`);

/** Ask the server to make a course public or private; returns the new value. */
async function changeVisibility(code, visibility) {
  const r = await api(`/api/courses/${code}/visibility`, { visibility });
  toast(r.visibility === "public" ? "Public: listed in Explore Courses" : "Private: only people with the code or link can play");
  return r.visibility;
}

export function coursesScreen() {
  app.innerHTML = `<section class="screen courses">
    ${topbar({ center: '<span class="tb-title">Course Challenge</span>' })}
    <p class="muted lead">A course is a fixed set of holes. Everyone who plays it gets exactly the same actors, pars and order.</p>
    <form class="card" id="course-code">
      <label for="cc-code">Play a friend's course</label>
      <div class="row"><input id="cc-code" class="grow" maxlength="80" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Course code or link">
        <button class="primary" type="submit">Open</button></div>
    </form>
    <a class="choice-card" href="/courses/build?new=1&auto=1" data-link id="generate-course">
      <span class="cc-icon">${icon("shuffle")}</span>
      <span class="cc-text"><b>Create automatically</b><span>Random 9 or 18 holes in one tap; change any hole before publishing.</span></span>${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/courses/build" data-link id="build-course">
      <span class="cc-icon">${icon("square-pen")}</span>
      <span class="cc-text"><b>Create a custom course</b><span>Pick every actor and par yourself.</span></span>${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/courses/explore" data-link id="explore-courses">
      <span class="cc-icon">${icon("globe")}</span>
      <span class="cc-text"><b>Explore public courses</b><span>Find and play courses other players have made public.</span></span>${icon("chevron-right", "chev")}</a>
    <a class="nav-bar field" href="/courses/mine" data-link id="to-my-courses">${icon("map")}<span>My Courses<small>Drafts, your courses and ones friends sent you</small></span>${icon("chevron-right", "chev")}</a>
  </section>`;
  $("#course-code").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = $("#cc-code").value.trim().toUpperCase();
    const code = (raw.match(/\/C\/([A-Z0-9]{6})/) || raw.match(/^([A-Z0-9]{6})$/))?.[1];
    if (!code) return toast("Course codes are 6 letters and numbers", "error");
    navigate(`/c/${code}?via=code`);
  });
}

// ---------- Explore Courses: the public directory ----------
const explore = { q: "", holes: "all", sort: "popular", list: [], more: false };
let exploreTimer = 0;

export function exploreScreen() {
  app.innerHTML = `<section class="screen courses explore">
    ${topbar({ center: '<span class="tb-title">Explore Courses</span>' })}
    ${crumbs(["/golf", "Solo Round"])}
    <a class="nav-bar" href="/official" data-link id="ex-official-link">${icon("badge-check")}<span>Official Courses<small>12 permanent courses, each with 9 and 18 holes</small></span>${icon("chevron-right", "chev")}</a>
    <h3 class="section-title">${icon("users")} Community courses</h3>
    <p class="muted small">Public courses made by players. The actors stay hidden until you tee off.</p>
    <input id="ex-q" type="search" maxlength="40" autocomplete="off" placeholder="Search by course name" aria-label="Search by course name" value="${esc(explore.q)}">
    <div class="row between ex-filters">
      <div class="chips-scroll" id="ex-holes">${segmented("holes", ["all", "9", "18"], explore.holes, (o) => (o === "all" ? "All" : `${o} holes`))}</div>
      <div class="chips-scroll" id="ex-sort">${segmented("sort", ["popular", "recent"], explore.sort, (o) => (o === "popular" ? "Popular" : "Recent"))}</div>
    </div>
    <ul class="game-list" id="ex-list"><li class="loading small"><span class="spinner" aria-hidden="true"></span>Loading courses…</li></ul>
    <button class="block ghost field" id="ex-more" hidden>Show more</button>
  </section>`;
  bindSegmented(app, (k, v) => {
    explore[k] = v;
    loadExplore();
  });
  $("#ex-q").addEventListener("input", (e) => {
    explore.q = e.target.value;
    clearTimeout(exploreTimer);
    exploreTimer = setTimeout(loadExplore, 250);
  });
  $("#ex-more").addEventListener("click", () => loadExplore(true));
  $("#ex-list").addEventListener("click", onExploreClick);
  loadExplore();
}

async function loadExplore(more = false) {
  const q = new URLSearchParams({ sort: explore.sort });
  if (explore.q.trim()) q.set("q", explore.q.trim());
  if (explore.holes !== "all") q.set("holes", explore.holes);
  if (more) q.set("offset", String(explore.list.length));
  const asked = q.toString();
  let r;
  try {
    r = await api(`/api/courses/public?${asked}`);
  } catch {
    const el = $("#ex-list");
    if (el) el.innerHTML = `<li class="empty muted small">Couldn't load courses. Check your connection and try again.</li>`;
    return;
  }
  const el = $("#ex-list");
  if (!el) return;
  explore.list = more ? [...explore.list, ...r.courses] : r.courses;
  explore.more = r.more;
  $("#ex-more").hidden = !r.more;
  if (!explore.list.length) {
    const filtered = explore.q.trim() || explore.holes !== "all";
    el.innerHTML = `<li class="empty ex-empty">${icon("globe")}<b>${filtered ? "No courses match" : "No public courses yet"}</b>
      <span class="muted small">${filtered ? "Try another name or filter." : "Publish one of your courses as Public and it will appear here."}</span>
      ${filtered ? "" : `<a class="btn small-btn primary" href="/courses/build?new=1" data-link>Create a course</a>`}</li>`;
    return;
  }
  el.innerHTML = explore.list.map(exploreRow).join("");
}

function exploreRow(c) {
  return `<li class="game-row ex-row" data-code="${esc(c.code)}">
    <div class="gr-text"><b>${esc(c.name)}</b>
      <span>by ${esc(c.creator)} · ${c.holes} holes · Par ${c.par} · ${maxTime(c.timer, c.holes)}</span>
      ${c.description ? `<small class="ex-desc">${esc(c.description)}</small>` : ""}
      <small>${c.completed ? `${c.completed} finished` : "No finished rounds yet"} · published ${ago(c.publishedAt)}</small></div>
    <div class="gr-actions">
      <button class="btn small-btn primary" data-play="${esc(c.code)}">Play</button>
      <a class="icon-btn small" href="/c/${esc(c.code)}#leaderboard" data-link aria-label="Leaderboard for ${esc(c.name)}">${icon("trophy")}</a>
    </div></li>`;
}

async function onExploreClick(e) {
  const b = e.target.closest("[data-play]");
  if (!b) return;
  const code = b.dataset.play;
  const c = explore.list.find((x) => x.code === code) ?? officialCourse(code);
  startCourseAttempt(code, store.get("name"), b);
}

// ---------- My Courses ----------
const FILTERS = { all: "All", favourites: "Favourites", created: "My Creations", received: "From Friends", played: "Played", drafts: "Drafts" };
const SORTS = { recent: "Recently played", name: "Name", most: "Most played" };
const summaries = new Map();
const filterNow = () => (FILTERS[store.get("courseFilter")] ? store.get("courseFilter") : "all");
const sortNow = () => (SORTS[store.get("courseSort")] ? store.get("courseSort") : "recent");
let query = "";

export function myCoursesScreen() {
  app.innerHTML = `<section class="screen courses my-courses">
    ${topbar({ center: '<span class="tb-title">My Courses</span>' })}
    <div class="mc-actions">
      <button class="primary grow" id="mc-create">${icon("square-pen")}Create a Course</button>
      <button class="grow" id="mc-find">${icon("search")}Find a Course</button>
    </div>
    <div class="mc-tools">
      <div class="mc-search"><label for="mc-q">Search</label><span class="search-box">${icon("search")}<input id="mc-q" type="search" placeholder="Name, code or creator" value="${esc(query)}"></span></div>
      <div class="mc-sort"><label for="mc-sort">Sort by</label><select id="mc-sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === sortNow() ? "selected" : ""}>${v}</option>`).join("")}</select></div>
    </div>
    <div class="chips-scroll" id="my-filter">${segmented("show", Object.keys(FILTERS), filterNow(), (o) => FILTERS[o])}</div>
    <ul class="course-cards" id="my-courses"></ul>
    <p class="muted small center">${signedIn() ? "Your library is saved to your account and kept in step on all your devices." : "Your library is kept on this device. Create a free account to have it on every device."}
      Removing a course here never deletes it, or anyone's results.</p>
  </section>`;
  bindSegmented($("#my-filter"), (_, v) => {
    store.set("courseFilter", v);
    drawMyCourses();
  });
  $("#mc-q").addEventListener("input", (e) => ((query = e.target.value), drawMyCourses()));
  $("#mc-sort").addEventListener("change", (e) => (store.set("courseSort", e.target.value), drawMyCourses()));
  $("#mc-create").addEventListener("click", createChooser);
  $("#mc-find").addEventListener("click", findChooser);
  $("#my-courses").addEventListener("click", onMyCoursesClick);
  drawMyCourses();
  // Signed in: bring in changes made on other devices first.
  (signedIn() ? syncCourses().catch(() => {}) : Promise.resolve()).then(() => ($("#my-courses") ? (drawMyCourses(), loadSummaries()) : null));
}

/** Create a Course: automatic (then optionally edited) or fully custom. Both end in the same editor. */
export function createChooser() {
  modal(`<div class="row between"><h2>Create a Course</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <a class="choice-card" href="/courses/build?new=1&auto=1" data-link id="cc-auto">
      <span class="cc-icon">${icon("shuffle")}</span>
      <span class="cc-text"><b>Automatic</b><span>Generate 9 or 18 holes in one tap, then change any actor or par before you publish.</span></span>${icon("chevron-right", "chev")}</a>
    <a class="choice-card" href="/courses/build?new=1" data-link id="cc-custom">
      <span class="cc-icon">${icon("square-pen")}</span>
      <span class="cc-text"><b>Custom</b><span>Pick every actor and par yourself.</span></span>${icon("chevron-right", "chev")}</a>`);
}

/** Find a Course: the public directory, or a code or link from a friend. */
export function findChooser() {
  modal(`<div class="row between"><h2>Find a Course</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <a class="choice-card" href="/courses/explore" data-link id="fc-explore">
      <span class="cc-icon">${icon("globe")}</span>
      <span class="cc-text"><b>Explore public courses</b><span>Search courses other players have made public.</span></span>${icon("chevron-right", "chev")}</a>
    <form class="card field" id="fc-form">
      <label for="fc-input">Have an invitation?</label>
      <div class="row"><input id="fc-input" class="grow caps" maxlength="80" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Course code or link">
        <button class="primary" type="submit">Open</button></div>
    </form>`);
  $("#fc-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = $("#fc-input").value.trim().toUpperCase();
    const code = (raw.match(/\/C\/([A-Z0-9]{6})/) || raw.match(/^([A-Z0-9]{6})$/))?.[1];
    if (!code) return toast("Course codes are 6 letters and numbers", "error");
    modal(null);
    navigate(`/c/${code}`);
  });
}

async function loadSummaries() {
  const codes = Object.keys(myCourses());
  if (!codes.length) return;
  try {
    for (let i = 0; i < codes.length; i += 40) {
      const r = await api(`/api/courses/summary?codes=${codes.slice(i, i + 40).join(",")}`);
      for (const [code, info] of Object.entries(r.courses)) summaries.set(code, info);
    }
  } catch {
    return; // the list still shows what this device knows
  }
  drawMyCourses();
}

const isOfficial = (code) => Boolean(officialCourse(code) || (meta.weekly ?? []).some((w) => w.code === code));
function courseStatus(c, info) {
  const created = c.role === "created" || Boolean(info?.isCreator);
  const official = isOfficial(c.code);
  const plays = Math.max(c.plays ?? 0, info?.mine?.rounds ?? 0, info?.mine ? 1 : 0);
  const cats = [];
  if (created) cats.push("created");
  if (plays) cats.push("played");
  if (c.fav) cats.push("favourites");
  if (official) cats.push("official");
  else if (!created && (c.role === "invited" || c.from)) cats.push("received");
  const live = Boolean(info && !info.missing && info.resume && store.get("session:" + info.resume));
  // Official courses join the library only when the player favourites them (playing one keeps
  // its history and records, but doesn't add it); older lists that added them on play hide them.
  const listed = !official || c.fav || created;
  return { cats, created, live, plays, listed };
}

function draftCard(d) {
  const filled = d.list.filter((h) => h.target.trim()).length;
  const par = d.list.reduce((t, h) => t + h.par, 0);
  return `<li class="course-card draft" data-draft="${esc(d.id)}">
    <div class="cc-top"><span class="course-ico">${icon("file-pen-line")}</span>
      <div class="cc-main"><b>${esc(d.name || "Untitled course")}</b>
        <span class="cc-meta">${d.holes} holes · Par ${par} · ${maxTime(d.timer, d.holes)} <span class="tag wait">Draft · not published</span></span></div>
      <button class="icon-btn small quiet" data-more-draft="${esc(d.id)}" aria-label="More actions for draft ${esc(d.name || "Untitled course")}">${icon("ellipsis")}</button></div>
    <p class="cc-note">${filled} of ${d.holes} targets set · saved ${ago(d.updatedAt || Date.now())}</p>
    <div class="cc-actions"><a class="btn primary grow" href="/courses/build?draft=${esc(d.id)}" data-link>${icon("pencil")}Continue editing</a></div></li>`;
}

const statCell = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
const dash = '<span class="muted">—</span>';

function courseCard(c, info, st) {
  const ok = info && !info.missing;
  const name = info?.name || c.name;
  if (!ok)
    return `<li class="course-card" data-code="${esc(c.code)}">
      <div class="cc-top"><span class="course-ico">${icon("map")}</span>
        <div class="cc-main"><b>${esc(name)}</b><span class="cc-meta">${info?.missing ? "No longer available" : "Loading…"}</span></div>
        <button class="icon-btn small quiet" data-more="${esc(c.code)}" aria-label="More actions for ${esc(name)}">${icon("ellipsis")}</button></div></li>`;
  const record = info.leader ? `${info.leader.strokes} <small>${toPar(info.leader.toPar)}</small>` : dash;
  const best = info.mine?.finished
    ? `${info.mine.strokes} <small>${toPar(info.mine.toPar)}${info.mine.rank ? ` · ${ordinal(info.mine.rank)}` : ""}</small>`
    : info.mine
      ? `<small>${info.mine.holesDone} of ${info.holeCount} played</small>`
      : dash;
  const play = st.live
    ? `<a class="btn primary grow" href="/room/${esc(info.resume)}" data-link data-resume>${icon("circle-play")}Resume</a>`
    : info.archived
      ? `<span class="tag wait grow center">Archived</span>`
      : `<button class="primary grow" data-play="${esc(c.code)}">${icon("flag")}${info.mine ? "Play Again" : "Play"}</button>`;
  return `<li class="course-card${st.live ? " live" : ""}" data-code="${esc(c.code)}">
    <div class="cc-top"><span class="course-ico">${icon(info.icon || "flag")}</span>
      <div class="cc-main"><b>${esc(name)}</b>
        <span class="cc-meta">${info.holeCount} holes · Par ${info.par} · ${maxTime(info.settings?.timer, info.holeCount)} ${st.cats.includes("official") ? `<span class="tag mint">Official</span>` : visTag(info.visibility)}${st.created ? "" : ` <span class="muted">by ${esc(info.creator)}</span>`}${c.from ? ` <span class="muted">· from @${esc(c.from)}</span>` : ""}${st.plays ? ` <span class="muted">· you played ${st.plays}×</span>` : ""}</span></div>
      <button class="icon-btn small quiet${c.fav ? " fav-on" : ""}" data-fav="${esc(c.code)}" aria-pressed="${Boolean(c.fav)}" aria-label="${c.fav ? "Remove from favourites" : "Add to favourites"}">${icon("star")}</button>
      <button class="icon-btn small quiet" data-more="${esc(c.code)}" aria-label="More actions for ${esc(name)}">${icon("ellipsis")}</button></div>
    <dl class="cc-stats">
      ${statCell("Finished", `${info.completed}`)}
      ${statCell(`${icon("trophy")}Record`, record)}
      ${statCell("Your best", best)}
    </dl>
    <div class="cc-actions">
      ${play}
      <a class="btn grow" href="/c/${esc(c.code)}#leaderboard" data-link aria-label="Leaderboard for ${esc(name)}">${icon("list-ordered")}<span class="lb-label"><span class="lb-view">View </span>Leaderboard</span></a>
      ${info.archived && !st.created ? "" : `<button class="icon-btn" data-share="${esc(c.code)}" aria-label="Share ${esc(name)}">${icon("share-2")}</button>`}
    </div></li>`;
}

function emptyState(show) {
  const msg = {
    drafts: ["No drafts", "Courses you start building are saved here automatically until you publish them."],
    created: ["You haven't created a course yet", "Make one automatically in a tap, or pick every actor yourself."],
    received: ["No courses from friends yet", "Open an invitation link or enter a course code to add one."],
    played: ["Nothing played yet", "Courses you play are added here, with your best score."],
    favourites: ["No favourites yet", "Tap the star on any course, including Official Courses, to keep it here."],
    search: ["No matches", "Try a different name or code."],
    all: ["No courses yet", "Create your own, or find one to play."],
  }[show];
  const act =
    show === "search"
      ? ""
      : show === "official"
      ? `<a class="btn primary small-btn" href="/official" data-link>${icon("badge-check")}Official Courses</a>`
      : show === "received" || show === "played" || show === "favourites"
      ? `<button class="primary small-btn" data-empty="find">${icon("search")}Find a Course</button>`
      : `<button class="primary small-btn" data-empty="create">${icon("square-pen")}Create a Course</button>`;
  return `<li class="empty ex-empty">${icon(show === "drafts" ? "file-pen-line" : "map")}<b>${msg[0]}</b><span class="muted small">${msg[1]}</span>${act}</li>`;
}

function drawMyCourses() {
  const el = $("#my-courses");
  if (!el) return;
  const show = filterNow();
  const q = norm(query);
  const hit = (...texts) => !q || texts.some((t) => norm(t).includes(q));
  const drafts = show === "all" || show === "drafts" ? allDrafts().filter((d) => hit(d.name)) : [];
  const sort = sortNow();
  const nameOf = (r) => r.info?.name || r.c.name || r.c.code;
  const rows =
    show === "drafts"
      ? []
      : Object.values(myCourses())
          .map((c) => ({ c, info: summaries.get(c.code), st: courseStatus(c, summaries.get(c.code)) }))
          .filter((r) => r.st.listed && (show === "all" || r.st.cats.includes(show)) && hit(nameOf(r), r.c.code, r.info?.creator, r.c.from))
          // Rounds in progress first, so Resume is always at hand.
          .sort(
            (a, b) =>
              Number(b.st.live) - Number(a.st.live) ||
              (sort === "name" ? nameOf(a).localeCompare(nameOf(b)) : sort === "most" ? b.st.plays - a.st.plays : 0) ||
              (b.c.last ?? b.c.at) - (a.c.last ?? a.c.at),
          );
  if (!drafts.length && !rows.length) {
    el.innerHTML = emptyState(q ? "search" : show);
    return;
  }
  el.innerHTML = rows.map(({ c, info, st }) => courseCard(c, info, st)).join("") + drafts.map(draftCard).join("");
}

/** Start (or practise) a course straight away; without a saved name, the course page asks for one. */
/** An official course's listing (name, icon, holes, par), or null. */
export const officialCourse = (code) => (meta.official ?? []).find((c) => c.code === code) ?? null;
/** Where a course round came from, for the anonymous counters: an official course or a shared link. */
const courseSource = (code) => (officialCourse(code) ? `official:${code}` : sessionStorage.getItem("via:c:" + code) ? "course" : null);

export async function startCourseAttempt(code, name, btn) {
  if (!name) return navigate(`/c/${code}`);
  if (btn) btn.disabled = true;
  try {
    const r = await api(`/api/courses/${code}/attempts`, { name });
    saveSession(r.code, r);
    markPlayed(code, r.courseName ?? summaries.get(code)?.name ?? officialCourse(code)?.name ?? myCourses()[code]?.name ?? code);
    const src = courseSource(code);
    if (src) (markShared(code, src), track("start", src));
    const ed = editionOf(familyOf(code), code);
    if (ed && !ed.ranked) toast("Casual round: it counts towards your stats, XP and trophies, not the leaderboard");
    else if (ed && !r.competitive) toast("This edition has ended: a practice round, off its leaderboard");
    else if (!r.competitive && !ed) toast(code.startsWith("WEEK") || isTourCode(code) ? "Practice round: your first result stays on the leaderboard" : "Your best round on this course counts on the leaderboard");
    navigate(`/room/${r.code}`);
  } catch (err) {
    toast(err.message, "error");
    if (btn) btn.disabled = false;
  }
}

function onMyCoursesClick(e) {
  const t = (sel) => e.target.closest(sel);
  let b;
  if ((b = t("[data-empty]"))) return b.dataset.empty === "find" ? findChooser() : createChooser();
  if ((b = t("[data-fav]"))) return toggleFavourite(b.dataset.fav), drawMyCourses();
  if ((b = t("[data-play]"))) return startCourseAttempt(b.dataset.play, store.get("name"), b);
  if ((b = t("[data-share]"))) {
    const info = summaries.get(b.dataset.share);
    return shareCourse(b.dataset.share, info?.name ?? "my course", info?.holeCount, info?.par);
  }
  if ((b = t("[data-more]"))) return courseMenu(b.dataset.more);
  if ((b = t("[data-more-draft]"))) return draftMenu(b.dataset.moreDraft);
}

/** The overflow menu: management actions, as a sheet that works the same on phone and desktop. */
function courseMenu(code) {
  const c = myCourses()[code];
  const info = summaries.get(code);
  const ok = info && !info.missing;
  const created = c?.role === "created" || info?.isCreator;
  const item = (id, ic, label, cls = "") => `<button class="sheet-item ${cls}" data-menu="${id}">${icon(ic)}${label}</button>`;
  modal(
    `<div class="row between"><h2>${esc(info?.name || c?.name || code)}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <p class="muted small">Course code <b class="gold">${esc(code)}</b></p>
    <div class="sheet">
      ${ok ? item("open", "map", "Open course page") : ""}
      ${ok ? item("copy", "copy", "Copy code") : ""}
      ${ok && created ? item("vis", info.visibility === "public" ? "lock" : "globe", info.visibility === "public" ? "Make private" : "Make public") : ""}
      ${ok && created ? item("rename", "pencil", "Rename or change icon") : ""}
      ${ok && created ? item("duplicate", "copy-plus", "Duplicate as a draft") : ""}
      ${ok && created ? item("version", "copy", "Publish a new version") : ""}
      ${ok && created ? item("archive", info.archived ? "archive-restore" : "archive", info.archived ? "Share again" : "Archive", info.archived ? "" : "danger") : ""}
      ${item("forget", "trash-2", "Remove from my list", "danger")}
    </div>`,
    "sheet-modal",
  );
  $("#modal .sheet").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-menu]");
    if (!b) return;
    const act = b.dataset.menu;
    if (act === "open") return navigate(`/c/${code}`);
    if (act === "copy") return (modal(null), copyCourseCode(code));
    if (act === "duplicate") return navigate(`/courses/build?from=${code}&copy=1`);
    if (act === "version") return navigate(`/courses/build?from=${code}`);
    if (act === "vis") {
      try {
        info.visibility = await changeVisibility(code, info.visibility === "public" ? "private" : "public");
        modal(null);
        drawMyCourses();
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }
    if (act === "rename")
      return renameModal(info, code, (r) => {
        Object.assign(info, r);
        drawMyCourses();
      });
    if (act === "archive") return archiveCourse(code, !info.archived, () => ((info.archived = !info.archived), drawMyCourses()));
    if (act === "forget")
      return confirmModal(
        "Remove from your list?",
        `It's removed from your list${signedIn() ? " on all your devices" : ""}. The course, and everyone's results on it (including yours), stay as they are.`,
        "Remove",
        () => {
          forgetCourse(code);
          drawMyCourses();
        },
        true,
      );
  });
}

function draftMenu(id) {
  const d = allDrafts().find((x) => x.id === id);
  if (!d) return;
  modal(
    `<div class="row between"><h2>${esc(d.name || "Untitled course")}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="sheet">
      <a class="sheet-item" href="/courses/build?draft=${esc(id)}" data-link>${icon("pencil")}Continue editing</a>
      <button class="sheet-item danger" id="drop-draft">${icon("trash-2")}Delete draft</button>
    </div>`,
    "sheet-modal",
  );
  $("#drop-draft").addEventListener("click", () =>
    confirmModal("Delete this draft?", "The unpublished course design is deleted from this device.", "Delete draft", () => {
      deleteDraft(id);
      drawMyCourses();
    }, true),
  );
}

/** Archive (stop new rounds) or share again; results are always kept. */
function archiveCourse(code, archiving, done) {
  confirmModal(
    archiving ? "Stop sharing this course?" : "Share this course again?",
    archiving ? "Nobody can start a new round on it. Rounds already played, and the leaderboard, are kept." : "Anyone with the link or code can play it again.",
    archiving ? "Archive" : "Share again",
    async () => {
      try {
        await api(`/api/courses/${code}/archive`, { archived: archiving });
        done();
      } catch (err) {
        toast(err.message, "error");
      }
    },
  );
}

/** Change visibility after publishing: code, holes, attempts and leaderboard stay exactly as they are. */
function visibilityModal(code, now, done) {
  let pick = now === "public" ? "public" : "private";
  modal(`<h2>Who can find this course?</h2>
    <p class="small muted">The code, link, holes and leaderboard stay exactly the same.</p>
    ${visibilityField(pick)}
    <div class="row field"><button type="button" class="grow" data-close>Cancel</button><button class="grow primary" id="vis-go">Save</button></div>`);
  bindSegmented($("#modal"), (k, v) => {
    if (k === "visibility") ((pick = v), visHint(v));
  });
  $("#vis-go").addEventListener("click", async () => {
    $("#vis-go").disabled = true;
    try {
      const v = await changeVisibility(code, pick);
      modal(null);
      done(v);
    } catch (err) {
      toast(err.message, "error");
      $("#vis-go").disabled = false;
    }
  });
}

/** The invitation: course name, code and direct link. Native share where available, otherwise copy the link. */
export function shareCourse(code, name, holes, par) {
  const official = officialCourse(code);
  shareSheet({
    title: "Share this course",
    text: `${official ? "Play" : "Play my"} 6° to the pin course "${name}"${holes ? ` (${holes} holes, par ${par})` : ""}. Course code: ${code}`,
    url: courseUrl(code),
    card: { kind: "badge", eyebrow: official ? "OFFICIAL COURSE" : `COURSE ${code}`, icon: official?.icon ?? "flag", title: name, subtitle: holes ? `${holes} holes · par ${par}` : "", chips: [{ text: `Code ${code}` }], cta: "Same holes. One leaderboard." },
    note: "Friends see the name, holes and par. The actors stay hidden until they tee off.",
  });
}

// ---------- Custom course builder ----------
/**
 * Drafts live on this device until published, and every change is saved as
 * it is made, so leaving the builder (or closing the app) never loses work.
 */
const DRAFTS_KEY = "courseDrafts";
const balancedPars = (n) => [...(meta.coursePars?.[n === 18 ? "eighteen" : "nine"] ?? Array(n).fill(6))].sort(() => Math.random() - 0.5);
const newDraftId = () => Math.random().toString(36).slice(2, 10);
const blankDraft = (n = 9) => ({
  id: newDraftId(),
  name: "",
  description: "",
  holes: n,
  timer: 0,
  start: "",
  // A balanced mix: mostly par 6, others from 4 to 7.
  list: balancedPars(n).map((par) => ({ target: "", par })),
  basedOn: null,
  updatedAt: Date.now(),
});
const hasContent = (d) => Boolean(d.name.trim() || d.start.trim() || d.description.trim() || d.list.some((h) => h.target.trim()));

function draftStore() {
  const all = store.get(DRAFTS_KEY, {});
  // Drafts from before several were allowed.
  const old = store.get("courseDraft");
  if (old) {
    const id = newDraftId();
    if (hasContent({ description: "", ...old })) all[id] = { ...old, id, updatedAt: Date.now() };
    store.del("courseDraft");
    store.set(DRAFTS_KEY, all);
  }
  return all;
}
export const allDrafts = () => Object.values(draftStore()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
function saveDraft(d) {
  const all = draftStore();
  if (hasContent(d)) all[d.id] = { ...d, updatedAt: Date.now() };
  else delete all[d.id];
  store.set(DRAFTS_KEY, all);
}
function deleteDraft(id) {
  const all = draftStore();
  delete all[id];
  store.set(DRAFTS_KEY, all);
}

export async function builderScreen() {
  const q = new URLSearchParams(location.search);
  const from = q.get("from")?.toUpperCase();
  const copy = q.get("copy") === "1";
  const drafts = draftStore();
  let restored = false;
  let d;
  if (q.get("draft") && drafts[q.get("draft")]) d = drafts[q.get("draft")];
  else if (from && CODE_RE.test(from)) {
    // Duplicate, or "edit as a new version": start from a published course. The original never changes.
    loading("Loading the course…");
    try {
      const c = await api(`/api/courses/${from}`);
      if (!c.holes) throw new Error("Finish the course before copying it");
      d = {
        ...blankDraft(c.holeCount),
        name: (copy ? `Copy of ${c.name}` : `${c.name} v2`).slice(0, 40),
        description: c.description,
        timer: c.settings.timer,
        start: c.holes[0].start,
        list: c.holes.map((h) => ({ target: h.target, par: h.par })),
        basedOn: copy ? null : from,
      };
    } catch (err) {
      toast(err.message, "error");
      d = blankDraft();
    }
    history.replaceState({}, "", `/courses/build?draft=${d.id}`);
  } else if (!q.get("new") && allDrafts().length) {
    // Unfinished work comes back automatically.
    d = allDrafts()[0];
    restored = true;
  } else d = blankDraft();
  if (!d.list || d.list.length !== d.holes) d.list = blankDraft(d.holes).list;
  d.id ??= newDraftId();
  const auto = q.get("auto") === "1";
  const gen = { difficulty: d.generated || fixDiff(store.get("prefs", {}).difficulty), category: fixCategory(d.category ?? store.get("prefs", {}).category) };
  const save = () => {
    saveDraft(d);
    const st = $("#cb-saved");
    if (st) st.textContent = hasContent(d) ? "Draft saved on this device" : "";
  };
  save();

  const parSeg = (i, par) =>
    `<div class="segmented mini cb-par" data-i="${i}" role="group" aria-label="Par for hole ${i + 1}">${[4, 5, 6, 7]
      .map((p) => `<button type="button" data-par="${p}" aria-pressed="${p === par}">${p}</button>`)
      .join("")}</div>`;

  const draw = () => {
    app.innerHTML = `<section class="screen builder-course">
      ${topbar({ center: `<span class="tb-title">${d.basedOn ? "New version" : "Create a course"}</span>` })}
      ${crumbs(["/courses/mine", "My Courses"], ["/courses", "Course Challenge"])}
      ${restored ? `<p class="notice small row between">${icon("file-pen-line")}<span class="grow">Your unfinished draft is back.</span><a href="/courses/build?new=1" data-link>Start a new one</a></p>` : ""}
      ${d.basedOn ? `<p class="notice small">A copy of course ${esc(d.basedOn)}. Publishing makes a new course; the original and its results stay as they are.</p>` : ""}
      <details class="card cb-auto" id="cb-auto" ${auto || d.generated ? "open" : ""}>
        <summary><h3>${icon("shuffle")} Generate automatically</h3></summary>
        <p class="muted small">Fills every hole with actors and a balanced set of pars. Change anything you like before publishing.</p>
        ${setupFields(gen, { timer: false })}
        <button type="button" class="block field ${d.generated ? "" : "primary"}" id="cb-generate">${icon("shuffle")}${d.generated ? "Generate again" : `Generate ${d.holes} holes`}</button>
      </details>
      <div class="card">
        <div class="field"><label for="cb-name">Course name</label><input id="cb-name" maxlength="40" value="${esc(d.name)}" placeholder="For example: Friday Night Links" autocomplete="off"></div>
        <div class="field"><label for="cb-desc">Description <span class="muted small">(optional)</span></label><input id="cb-desc" maxlength="200" value="${esc(d.description)}" placeholder="A note for players" autocomplete="off"></div>
        <div class="field"><label for="cb-creator">Your name</label><input id="cb-creator" maxlength="20" value="${esc(d.creator ?? store.get("name", ""))}" placeholder="Shown as the course creator" autocomplete="nickname"></div>
        <div class="field"><label>Holes</label>${segmented("holes", [9, 18], d.holes, (o) => `${o} holes`)}</div>
        <div class="field"><label>Timer per hole</label>${segmented("timer", meta.rules.timerOptions, d.timer, timerLabel)}</div>
        ${visibilityField(d.visibility === "public" ? "public" : "private")}
        ${iconPicker(d.icon)}
      </div>
      <div class="route-head"><h3>Holes</h3><span class="row"><button type="button" class="small-btn ghost" id="cb-pars">${icon("dices")}Shuffle pars</button><button type="button" class="small-btn ghost" id="cb-fill">${icon("shuffle")}Randomise the rest</button></span></div>
      <p class="muted small">Each hole finishes on its target, and the next hole starts from there. Most holes are par 6; shuffle pars for the usual mix of 4 to 7.</p>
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
      <p class="muted small center" id="cb-saved" aria-live="polite"></p>
      <div class="cta-bar cb-bar">
        <div class="cb-total"><b id="cb-par">0</b><span>course par</span></div>
        <button type="button" class="icon-btn" id="cb-draft" aria-label="Save as draft">${icon("save")}</button>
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
      if (k === "visibility") return ((d.visibility = v), visHint(v), save());
      if (k === "difficulty") return ((gen.difficulty = v), ($("#diff-hint").textContent = DIFF_HINT[v]));
      if (k === "holes") {
        const n = Number(v);
        d.holes = n;
        const extra = balancedPars(n);
        d.list = Array.from({ length: n }, (_, i) => d.list[i] ?? { target: "", par: extra[i] });
        save();
        draw();
      }
    });
    $$("[data-dice]").forEach((b) => b.addEventListener("click", () => randomise(b.dataset.dice, b)));
    $("#cb-fill").addEventListener("click", fillRest);
    $("#cb-generate").addEventListener("click", () =>
      d.start.trim() || d.list.some((h) => h.target.trim())
        ? confirmModal("Replace the holes?", "Every actor and par on this course is replaced with a new random set.", "Generate", generate)
        : generate(),
    );
    bindIconPicker(app, (n) => ((d.icon = n), save()));
    $("#setup-category")?.addEventListener("change", (e) => (gen.category = e.target.value));
    $("#cb-pars").addEventListener("click", () => {
      balancedPars(d.holes).forEach((par, i) => (d.list[i].par = par));
      save();
      draw();
      toast(`Pars shuffled · course par ${d.list.reduce((t, h) => t + h.par, 0)}`);
    });
    $("#cb-draft").addEventListener("click", () => {
      if (!hasContent(d)) return toast("Add a name or an actor first", "error");
      save();
      toast("Draft saved. Pick it up any time from My Courses.");
      store.set("courseFilter", "drafts");
      navigate("/courses/mine");
    });
    $("#cb-preview").addEventListener("click", preview);
    $("#cb-publish").addEventListener("click", publish);
  };

  /** Automatic creation: a whole random course in one go, ready to edit. */
  const generate = async () => {
    const b = $("#cb-generate");
    if (b) b.disabled = true;
    try {
      const r = await api(`/api/courses/generate?holes=${d.holes}&difficulty=${gen.difficulty}&category=${encodeURIComponent(gen.category)}`);
      d.start = r.holes[0].start;
      d.list = r.holes.map((h) => ({ target: h.target, par: h.par }));
      d.generated = r.difficulty;
      d.category = r.category;
      save();
      draw();
      toast(`${d.holes} holes generated · par ${d.list.reduce((t, h) => t + h.par, 0)}. Edit any hole, or publish.`);
    } catch (err) {
      toast(err.message, "error");
      if (b) b.disabled = false;
    }
  };

  const randomActor = async (not) => {
    const r = await api(`/api/random-actor?difficulty=medium&category=${gen.category}&not=${encodeURIComponent(not || "")}`);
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
      const pars = balancedPars(d.holes);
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
      <p class="muted small">${d.holes} holes · Par ${total} · Timer ${timerLabel(d.timer).toLowerCase()} · ${maxTime(d.timer, d.holes)} · ${VIS_LABEL[d.visibility === "public" ? "public" : "private"]}</p>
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
        visibility: d.visibility === "public" ? "public" : "private",
        generatedDifficulty: d.generated || undefined,
        icon: d.icon || undefined,
      });
      modal(null);
      deleteDraft(d.id);
      rememberCourse(r.code, r.name, "created");
      toast("Course published. It can't be changed now, so every player gets the same course.");
      navigate(`/c/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btns.forEach((b) => (b.disabled = false));
    }
  };

  draw();
  save();
  if (auto && !d.start.trim() && !d.list.some((h) => h.target.trim())) generate();
}

// ---------- A course's page: invitation, play, share, leaderboard ----------
export async function coursePage(code) {
  loading("Loading course…");
  // A Tour course opens the Tour (its rules, ranked entry and board). Tour codes start with T.
  if (code.startsWith("T") && (await tourData().then(() => isTourCode(code)).catch(() => false))) return navigate("/tour", true);
  let c;
  try {
    c = await api(`/api/courses/${code}`);
  } catch (err) {
    if (err.status === 404 || err.status === 400)
      return messageScreen("Course not found", `There's no course with the code ${code}. Check the code or link.`, `<a class="btn block" href="/courses/mine" data-link>My Courses</a><a class="btn block ghost" href="/" data-link>Back to home</a>`, "search");
    return messageScreen("Can't reach 6° to the pin", "Check your connection and try again.", `<a class="btn block" href="/c/${esc(code)}" data-link>${icon("rotate-cw")}Try again</a>`, "wifi-off");
  }
  // Only courses that are the player's own, or came from a friend, join My Courses on sight; others when played.
  const via = new URLSearchParams(location.search);
  if (c.isCreator) rememberCourse(code, c.name, "created");
  else if (myCourses()[code]) rememberCourse(code, c.name, myCourses()[code].role);
  // A private course can only be opened with its code or link, so someone shared it.
  else if (!isOfficial(code) && (via.get("via") || c.visibility !== "public")) rememberCourse(code, c.name, "invited", /^[a-z0-9_]{3,20}$/.test(via.get("from") ?? "") ? { from: via.get("from") } : {});
  if (via.get("via")) (sessionStorage.setItem("via:c:" + code, "1"), track("open", officialCourse(code) ? `official:${code}` : "course"));
  const weekly = (meta.weekly ?? []).find((w) => w.code === code) ?? null;
  const official = officialCourse(code) ?? weekly;
  const fam = familyOf(code);
  const timedPage = isTimedCode(fam, code);
  const ed = editionOf(fam, code); // a monthly edition of an Official Course
  if (fam && !weekly) setLen(c.holeCount === 18 ? "18" : "9");
  const bestCounts = Boolean(c.bestCounts);
  const open = c.mine.find((a) => !a.finishedAt && store.get("session:" + a.roomCode));
  const played = c.mine.length > 0;
  const s = c.settings;
  const link = `${location.origin}/c/${code}`;

  let play;
  if (open) {
    play = `<a class="btn primary block big" href="/room/${esc(open.roomCode)}" data-link id="resume-course">${icon("circle-play")}Continue your round · ${open.holesDone} of ${c.holeCount} played</a>
      <p class="muted small center">Carries on exactly where you left off.</p>`;
  } else if (fam && !weekly) {
    // An official course: Untimed or Timed (untimed by default), then one clear action per length,
    // each with its par. Every length and clock is its own course and leaderboard, so results under
    // different clocks never mix. An unfinished round of either is offered first, so it is never lost.
    play = `<form id="play-course" class="stack len-actions">
      ${store.get("name") ? "" : `<div><label for="pc-name">Your name</label><input id="pc-name" maxlength="20" autocomplete="nickname" placeholder="Shown on the leaderboard"></div>`}
      ${editionIntro(fam, code, ed)}
      <div class="clock-pick"><span class="small muted">How to play</span>${segmented("clock", ["off", "on"], timedPage && (!ed || ed.current) ? "on" : "off", (o) => (o === "off" ? "Casual · untimed" : `Competitive · ${clockShort(secsOf(fam))} a hole`))}
        <p class="small mode-note" id="mode-note">${modeNote(fam, timedPage && (!ed || ed.current))}</p></div>
      <div id="len-btns">${lenButtons(fam, timedPage && (!ed || ed.current), code, c, open)}</div>
    </form>`;
  } else if (c.archived) {
    play = `<p class="notice small">${esc(c.creator)} has stopped sharing this course. The leaderboard stays.</p>`;
  } else {
    play = `<form id="play-course" class="stack">
      ${store.get("name") ? "" : `<div><label for="pc-name">Your name</label><input id="pc-name" maxlength="20" autocomplete="nickname" placeholder="Shown on the leaderboard"></div>`}
      <button class="${played ? "" : "primary "}block big" type="submit" id="play-course-btn">${icon("flag")}${played ? (bestCounts ? "Play again" : "Play again (practice)") : "Play this course"}</button>
      ${played ? `<p class="muted small center">${bestCounts ? "Your best round counts on the leaderboard." : "Only your first round counts on the leaderboard."}</p>` : ""}
    </form>`;
  }

  const justShared = new URLSearchParams(location.search).get("shared") === "1";
  app.innerHTML = `<section class="screen course-page">
    ${topbar({ center: '<span class="tb-title">Course</span>' })}
    ${crumbs(official || weekly ? ["/official", "Official Courses"] : ["/courses/mine", "My Courses"])}
    ${justShared ? `<p class="notice small good">${icon("circle-check")}Your course is published, with your round as the first score. Send it to friends.</p>` : ""}
    <div class="card course-hero">
      ${official ? `<button class="icon-btn hero-fav${isFavourite(code) ? " fav-on" : ""}" id="fav-course" aria-pressed="${isFavourite(code)}" aria-label="${isFavourite(code) ? "Remove from My Courses favourites" : "Add to My Courses favourites"}">${icon("star")}</button>` : ""}
      <span class="course-ico big">${icon(c.icon || "flag")}</span>
      <p class="eyebrow">${weekly ? `${icon("calendar-check")}Weekly Challenge · Week ${weekly.week}` : official ? `${icon("badge-check")}Official course` : "Course challenge"} · ${esc(code)}</p>
      <h2>${esc(c.name)}</h2>
      ${official && !weekly ? `<p><span class="anytime">${icon(ed ? (ed.ranked ? "timer" : "calendar-days") : "infinity")}${ed ? `${esc(editionLabel(fam, code) ?? "")} · ${ed.ranked ? "Competitive" : "Casual"}` : fam?.edition ? "Launch edition" : "Play anytime"}</span></p>` : ""}
      <p class="muted">${official ? "Curated by <b>6° to the pin</b>" : `by <b>${esc(c.creator)}</b>`}${c.isCreator ? " (you)" : ""}${c.archived ? ' · <span class="tag wait">Archived</span>' : ""}</p>
      ${official ? "" : `<p class="hero-vis">${visTag(c.visibility)}</p>`}
      ${c.description ? `<p>${esc(c.description)}</p>` : ""}
      <div class="course-facts">
        <div><b>${c.holeCount}</b><span>holes</span></div>
        <div><b class="gold">${c.par}</b><span>par</span></div>
        <div><b>${s.timer ? timerLabel(s.timer) : "Off"}</b><span>timer</span></div>
        <div><b>${c.completed}</b><span>finished</span></div>
      </div>
      <p class="center">${maxTimeTag(s.timer, c.holeCount)}</p>
      <p class="muted small center">${s.difficulty ? `${DIFF_LABEL[s.difficulty]} · generated` : "Custom course"} · created ${ago(c.createdAt)}${c.basedOn ? ` · new version of ${esc(c.basedOn)}` : ""}</p>
    </div>
    ${weekly ? `<p class="notice small">${icon("info")}Your first finished round this week counts in the Weekly Challenge. The week closes on Monday at 00:00 UTC.</p>` : ""}
    ${s.timer ? `<p class="notice small timed-note" id="timed-note">${icon("timer")}<span><b>Timed course: ${clockWords(s.timer)} a hole.</b> The clock starts as each hole opens and is the same for everyone, so the leaderboard stays fair.</span></p>` : ""}
    ${play}
    ${c.archived ? "" : `<a class="btn block field" href="/create?course=${esc(code)}" data-link id="live-course">${icon("radio")}Play it live with friends</a>`}
    ${c.archived || !signedIn() ? "" : `<button class="block field" id="challenge-course">${icon("swords")}Challenge a friend</button>`}
    <div class="card share-card">
      <div class="row between"><span class="muted small">Invite friends with the link or code</span>
        <button class="code-chip big" id="copy-code" aria-label="Copy course code ${esc(code)}">${esc(code)}${icon("copy")}</button></div>
      <div class="row field">
        <button class="grow" id="share-course">${icon("share-2")}Share</button>
        <button class="grow" id="copy-course">${icon("link")}Copy link</button>
      </div>
      ${
        c.isCreator
          ? `<div class="row between vis-row"><span>${visTag(c.visibility)}<span class="muted small"> ${c.visibility === "public" ? "Listed in Explore Courses" : "Only people with the code or link"}</span></span>
              <button class="small-btn" id="change-vis">Change</button></div>`
          : ""
      }
      <p class="muted small">Friends see the name, creator, holes, par and settings. The actors stay hidden until they tee off.</p>
    </div>
    ${c.isCreator ? creatorPanel(c, code) : ""}
    <div class="card" id="leaderboard"><h3>${icon("trophy", "gold")} Leaderboard${fam && !weekly ? ` <span class="muted small">· ${esc(ed ? editionLabel(fam, code) ?? "" : "Launch edition")} · ${c.holeCount} holes</span>` : ""}</h3>
      ${fam && !weekly ? officialBoardNav(fam, code, c, ed, timedPage) : ""}
      ${ed && !ed.ranked ? `<p class="muted small">Casual rounds count towards your stats, XP and trophies, not the leaderboard.</p><a class="btn block" href="/c/R${esc(code.slice(1))}#leaderboard" data-link>${icon("list-ordered")}${esc(editionLabel(fam, code) ?? "")} Ranked leaderboard</a>`
        : official && !weekly && accountsEnabled() ? `${grossNetSwitch(false)}<div id="gross-board">${boardTable(c)}</div><div id="net-board" hidden></div>` : boardTable(c)}
      ${(official || weekly) && accountsEnabled() ? `<a class="btn block field" href="/leaderboards?${weekly ? `board=weekly` : `board=course&code=${esc(code)}`}" data-link>${icon("list-ordered")}Verified rankings: everyone and friends</a>` : ""}</div>
    ${c.finished ? compareSection(c) : `<p class="muted small center">${played ? "Finish the course" : "Play the course"} to compare scorecards and see everyone's routes.</p>`}
  </section>`;

  $("#copy-course")?.addEventListener("click", () => copyText(link, "Link copied"));
  $("#fav-course")?.addEventListener("click", (e) => {
    const on = !isFavourite(code);
    setFavourite(code, c.name, on);
    const b = e.currentTarget;
    b.classList.toggle("fav-on", on);
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", on ? "Remove from My Courses favourites" : "Add to My Courses favourites");
    toast(on ? "Added to My Courses" : "Removed from My Courses favourites");
  });
  $("#copy-code")?.addEventListener("click", () => copyCourseCode(code));
  $("#change-vis")?.addEventListener("click", () => visibilityModal(code, c.visibility, () => coursePage(code)));
  $("#share-course")?.addEventListener("click", () => shareCourse(code, c.name, c.holeCount, c.par));
  $("#rename-course")?.addEventListener("click", () => renameModal(c, code));
  if (fam && !weekly)
    bindSegmented($("#play-course") ?? document.createElement("div"), (k, v) => {
      if (k !== "clock") return;
      $("#len-btns").innerHTML = lenButtons(fam, v === "on", code, c, open);
      $("#mode-note").innerHTML = modeNote(fam, v === "on");
    });
  $("#ed-pick")?.addEventListener("change", (e) => navigate(`/c/${e.target.value}#leaderboard`));
  // Official courses: Gross (the course board) or Net (verified rounds with an established handicap).
  const gn = $("#leaderboard .gn-switch");
  if (gn)
    bindSegmented(gn, async (k, v) => {
      if (k !== "score") return;
      const net = v === "net", el = $("#net-board");
      $("#gross-board").hidden = net;
      el.hidden = !net;
      if (!net) return;
      el.innerHTML = `<p class="muted center small">Loading…</p>`;
      try {
        el.innerHTML = boardHtml(await rpcCall("leaderboard", { p_board: "course", p_key: code, p_scope: "global", p_period: "all", p_limit: 50, p_net: true }, true));
      } catch (err) {
        el.innerHTML = `<p class="notice">${esc(err.message || "Couldn't load the net leaderboard.")}</p>`;
      }
    });
  $("#play-course")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = $("#pc-name");
    const name = nameInput ? nameInput.value.trim() : store.get("name");
    if (!name) return toast("Add your name for the leaderboard", "error");
    store.set("name", name);
    // Official pages have a button per length; other courses have one.
    const btn = e.submitter?.dataset.playLen ? e.submitter : $("#play-course-btn");
    startCourseAttempt(btn?.dataset.code || code, name, btn);
  });
  $("#archive-course")?.addEventListener("click", () => archiveCourse(code, !c.archived, () => coursePage(code)));
  $("#challenge-course")?.addEventListener("click", () => sendToFriend("course", { code, name: c.name }));
  if (location.hash === "#leaderboard") $("#leaderboard")?.scrollIntoView({ block: "start" });
  $("#route-hole")?.addEventListener("change", (e) => ($("#route-list").innerHTML = holeRoutes(c, Number(e.target.value))));
}

const secsOf = (fam) => fam.edition?.seconds ?? fam.timed?.seconds ?? 180;
/** Untimed or Ranked, said before the player starts. */
function modeNote(fam, ranked) {
  return ranked
    ? `<b>Competitive: ${clockWords(secsOf(fam))} a hole.</b> ${maxPlayWords(secsOf(fam))} Your best verified round${fam.edition ? ` this month` : ""} goes on the ${esc(fam.edition?.label ?? "")} leaderboard (9 and 18 holes separately). Replay to improve it.`
    : `<b>Casual: no clock.</b> Counts towards your stats, XP and trophies, but not the leaderboard.`;
}
/** Which edition is live, when the next one comes, and (on an earlier edition) that new rounds use the live one. */
function editionIntro(fam, code, ed) {
  if (!fam.edition) return "";
  const live = `<p class="small edition-line">${icon("calendar-days")}<span><b>${esc(fam.edition.label)} edition.</b> Next refresh ${esc(nextRefreshWords())}.</span></p>`;
  if (ed?.current) return live;
  return `${live}<p class="notice small">${icon("archive")}<span>You're viewing the ${esc(ed ? editionLabel(fam, code) ?? "earlier" : "launch")} edition. Its results are kept; new rounds are played on the ${esc(fam.edition.label)} edition.</span></p>`;
}
/** Leaderboard navigation for an Official Course: length, then edition (monthly winners in the archive). */
function officialBoardNav(fam, code, c, ed, timedPage) {
  const link = (cc, label) => `<a class="btn" href="/c/${cc}#leaderboard" data-link aria-pressed="${cc === code}">${label}</a>`;
  if (!ed) {
    // The launch courses keep their boards as they were: 9 or 18 holes, untimed or timed.
    const legacy = (n, t) => (t && fam.timed?.codes?.[n]) || fam.codes[n];
    return `<div class="segmented len-switch" role="group" aria-label="Leaderboard length">${["9", "18"].map((n) => link(legacy(n, timedPage), `${n} holes`)).join("")}</div>
      ${fam.timed ? `<div class="segmented len-switch" role="group" aria-label="Leaderboard clock">${[[false, "Untimed"], [true, `Timed · ${fam.timed.seconds}s`]].map(([t, label]) => link(legacy(c.holeCount === 18 ? "18" : "9", t), label)).join("")}</div>` : ""}
      ${fam.edition ? `<a class="small-btn ghost" href="/c/${esc(fam.edition.ranked[c.holeCount === 18 ? "18" : "9"])}#leaderboard" data-link>${icon("list-ordered")}${esc(fam.edition.label)} leaderboard</a>` : ""}`;
  }
  const base = code.slice(0, 5);
  const len = c.holeCount === 18 ? "18" : "9";
  const months = [{ label: `${fam.edition.label} (this month)`, code: fam.edition.ranked[len] }, ...fam.edition.past.map((p) => ({ label: p.label, code: p.ranked[len] })), { label: "Launch edition", code: fam.codes[len] }];
  const winner = ed.ranked && !ed.current && c.board.ranked[0];
  return `<div class="segmented len-switch" role="group" aria-label="Leaderboard length">${link(base + "9", "9 holes")}${link(base + "X", "18 holes")}</div>
    ${ed.ranked ? `<select id="ed-pick" class="select field" aria-label="Edition">${months.map((m) => `<option value="${esc(m.code)}" ${m.code === code ? "selected" : ""}>${esc(m.label)}</option>`).join("")}</select>` : ""}
    ${winner ? `<p class="notice small monthly-winner">${icon("trophy", "gold")}<span>Monthly winner: <b>${esc(winner.name)}</b> · ${winner.strokes} strokes</span></p>` : ""}`;
}
/** The two length buttons of an Official Course for one clock (Continue first when a round is unfinished). */
function lenButtons(fam, timed, code, c, open) {
  return ["9", "18"].map((n) => {
    const cc = famCode(fam, n, timed);
    const info = cc === code ? { par: c.par } : courseByCode(cc);
    if (!info) return "";
    const round = cc === code && open ? { code: open.roomCode } : openCourseRound(cc);
    const clock = timed ? `<em>Competitive · ${clockWords(secsOf(fam))} a hole</em>` : "";
    if (round)
      return `<a class="btn primary block big len-play" href="/room/${esc(round.code)}" data-link data-resume-len="${n}">${icon("circle-play")}<span>Continue ${n}-hole${timed ? " ranked" : ""} round${clock}</span><small>Par ${info.par} · ${maxTime(timed ? secsOf(fam) : 0, Number(n))}</small></a>`;
    return `<button class="${n === "9" ? "primary " : ""}block big len-play${timed ? " timed" : ""}" type="submit" data-play-len="${n}" data-code="${esc(cc)}">${icon(timed ? "timer" : "flag")}<span>Play ${n}-hole course${clock}</span><small>Par ${info.par} · ${maxTime(timed ? secsOf(fam) : 0, Number(n))}</small></button>`;
  }).join("");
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
    <div class="creator-actions field">
      <button id="rename-course">${icon("pencil")}Rename or icon</button>
      <a class="btn" href="/courses/build?from=${esc(code)}&copy=1" data-link id="duplicate-course">${icon("copy-plus")}Duplicate</a>
      <a class="btn" href="/courses/build?from=${esc(code)}" data-link id="edit-version">${icon("copy")}New version</a>
      <button class="${c.archived ? "" : "danger"}" id="archive-course">${icon(c.archived ? "archive-restore" : "archive")}${c.archived ? "Share again" : "Archive"}</button>
    </div>
    <p class="muted small">Renaming changes only the name and description. Archiving stops new rounds but keeps every result.</p>
  </details>`;
}

function renameModal(c, code, done) {
  let chosen = c.icon;
  modal(`<h2>Rename course</h2>
    <p class="small muted">Holes, pars and settings stay exactly the same, so the leaderboard is unaffected.</p>
    <form id="rn-form">
      <div class="field"><label for="rn-name">Course name</label><input id="rn-name" maxlength="40" required value="${esc(c.name)}"></div>
      <div class="field"><label for="rn-desc">Description <span class="muted">(optional)</span></label><input id="rn-desc" maxlength="200" value="${esc(c.description ?? "")}"></div>
      ${iconPicker(chosen)}
      <div class="row field"><button type="button" class="grow" data-close>Cancel</button><button class="grow primary" id="rn-go">Save</button></div>
    </form>`);
  bindIconPicker($("#modal"), (n) => (chosen = n));
  $("#rn-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#rn-go").disabled = true;
    try {
      const r = await api(`/api/courses/${code}/rename`, { name: $("#rn-name").value.trim(), description: $("#rn-desc").value.trim(), icon: chosen });
      rememberCourse(code, r.name, "created");
      modal(null);
      toast("Course updated");
      if (done) done({ name: r.name, description: r.description, icon: chosen });
      else coursePage(code);
    } catch (err) {
      toast(err.message, "error");
      $("#rn-go").disabled = false;
    }
  });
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
          <td><b>${r.strokes}</b></td><td class="${parClassOf(r.toPar)}">${toPar(r.toPar)}</td><td class="muted small">${r.secs != null ? `<span class="play-time" title="Active playing time">${clockTime(r.secs)}</span><br>` : ""}${ago(r.finishedAt)}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : "";
  const playing = inProgress.length
    ? `<h4 class="board-sub">Still playing</h4><ul class="board-list">${inProgress
        .map((r) => `<li><span>${esc(r.name)}${r.you ? " (you)" : ""}${r.creator ? " · creator" : ""}</span><span class="muted small">${r.holesDone} of ${c.holeCount} holes · <span class="${parClassOf(r.toPar)}">${r.holesDone ? toPar(r.toPar) : "–"}</span></span></li>`)
        .join("")}</ul>`
    : "";
  const extra = practice.length
    ? `<h4 class="board-sub">${c.bestCounts ? "Other rounds" : "Practice rounds"} <span class="muted small">(${c.bestCounts ? "your best round is the one ranked" : "not ranked"})</span></h4><ul class="board-list">${practice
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
    pars: c.holes.map((h) => h.par),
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
