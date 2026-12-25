// Groups: persistent private groups in the Clubhouse (they grew out of private
// leagues: same database rows, so every league, member and /l/CODE link carried
// over). Membership, admin rights and privacy are enforced by the database
// functions; this file only draws what they return. Leaderboards are the
// existing Daily and Weekly boards scoped to the group, so members' results
// appear without separate attempts; group challenges reuse the one-to-one
// challenge payloads and the same verified results.
import { $, resClass, app, esc, icon, meta, modal, navigate, store, toast, topbar, toPar, segmented, bindSegmented , courseTitle } from "./core.js";
import { groupRewards } from "./referrals.js";
import { rpcCall, signedIn } from "./account.js";
import { rank, achievements } from "./stats.js";
import { challengeUrl, shareSheet, track } from "./share.js";
import { boardHtml, thisWeek, weekNumber, courseByCode } from "./competition.js";
import { playingText } from "./progress.js";
import { todayNumber } from "./home.js";

export const GROUP_ICONS = ["medal", "trophy", "clapperboard", "popcorn", "film", "star", "crown", "flame", "rocket", "ghost", "drama", "gem", "music", "heart", "flag", "target"];
const nameOf = (p) => p?.display_name || p?.username || "Player";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const inviteUrl = (code) => `${location.origin}/l/${code}`;
const call = (fn, args) =>
  rpcCall(fn, args).catch((e) => {
    toast(/sign in/i.test(e.message) ? "Please sign in again" : e.message, "error");
    throw e;
  });
const av = (p, cls = "sm") => `<span class="pl-av ${cls}">${icon(p?.avatar || "clapperboard")}</span>`;
function ago(at) {
  const m = Math.round((Date.now() - Date.parse(at)) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

// ---------- Clubhouse section ----------
let mine = null; // the last my_groups() answer, for pickers
export async function myGroups(fresh = false) {
  if (!signedIn()) return { groups: [], invites: [] };
  if (!mine || fresh) mine = await rpcCall("my_groups").catch(() => ({ groups: [], invites: [] }));
  return mine;
}

export async function groupsCard(el) {
  const g = await myGroups(true);
  if (!el.isConnected) return;
  el.innerHTML = `<div class="row between"><h3>${icon("users")} Groups</h3><span class="small muted">${g.groups.length}</span></div>
    ${g.invites.length ? `<h4 class="small-h">Invitations</h4><ul class="pl-list">${g.invites
      .map((i) => `<li class="pl-row"><span class="pl-av group-av">${icon(i.icon)}</span><div class="grow pl-info"><b>${esc(i.name)}</b><span class="small muted">${esc(nameOf(i.by))} invited you · ${plural(i.members, "member")}</span></div>
        <div class="pl-acts"><button class="small-btn primary" data-gi="accept" data-id="${i.id}">Join</button><button class="small-btn ghost" data-gi="decline" data-id="${i.id}">Decline</button></div></li>`)
      .join("")}</ul>` : ""}
    ${g.groups.length
      ? `<ul class="pl-list groups-list">${g.groups
          .map((x) => `<li class="pl-row"><span class="pl-av group-av">${icon(x.icon)}</span><a class="grow pl-info" href="/groups/${x.id}" data-link><b>${esc(x.name)}</b>
            <span class="small muted">${plural(x.members, "member")}${x.owner ? " · you run it" : x.admin ? " · admin" : ""}</span></a>
            ${x.open ? `<span class="tag gold" title="Group challenges waiting for you">${x.open} to play</span>` : ""}${icon("chevron-right")}</li>`)
          .join("")}</ul>`
      : `<p class="small muted">A private space for you and your friends: shared Daily and Weekly leaderboards, group challenges, records and highlights. Two players is enough to start.</p>`}
    <div class="row field"><button class="grow primary" id="gr-new">${icon("plus")}Create a group</button><button class="grow" id="gr-join">${icon("ticket")}Join with a code</button></div>`;
  $("#gr-new").addEventListener("click", createGroupModal);
  $("#gr-join").addEventListener("click", joinGroupModal);
  el.querySelectorAll("[data-gi]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const r = await call("respond_group_invite", { p_id: b.dataset.id, p_accept: b.dataset.gi === "accept" });
        if (r?.id) return navigate(`/groups/${r.id}`);
        groupsCard(el);
      } catch {
        b.disabled = false;
      }
    }),
  );
}

const iconPicker = (current = "medal") =>
  `<div class="icon-pick" role="radiogroup" aria-label="Group icon">${GROUP_ICONS.map(
    (i) => `<label><input type="radio" name="gicon" value="${i}" ${i === current ? "checked" : ""}><span aria-label="${i.replace(/-/g, " ")}">${icon(i)}</span></label>`,
  ).join("")}</div>`;

function createGroupModal() {
  modal(`<h2>Create a group</h2><form id="gr-f" class="stack">
    <label class="au-field">Group name<input id="gr-name" maxlength="40" minlength="3" required placeholder="e.g. Friday Film Club"></label>
    <div><span class="label-like">Icon</span>${iconPicker()}</div>
    <p class="small muted">Private: only people you invite, or who have your link, can see it.</p>
    <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Create</button></div></form>`);
  $("#gr-f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    try {
      const g = await call("create_group", { p_name: $("#gr-name").value, p_icon: document.querySelector("[name=gicon]:checked")?.value });
      track("invite", "league");
      modal(null);
      navigate(`/groups/${g.id}`);
      setTimeout(() => inviteModal({ ...g, members: [] }), 400);
    } catch {
      btn.disabled = false;
    }
  });
}

function joinGroupModal() {
  modal(`<h2>Join a group</h2><form id="gj-f" class="stack">
    <label class="au-field">Group code<input id="gj-code" maxlength="80" required autocapitalize="characters" placeholder="6-letter code or invite link"></label>
    <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Join</button></div></form>`);
  $("#gj-f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = ($("#gj-code").value.trim().toUpperCase().match(/([A-HJ-NP-Z2-9]{6})\/?$/) ?? [])[1];
    if (!code) return toast("Group codes are 6 letters and numbers", "error");
    try {
      const g = await call("join_league", { p_code: code });
      modal(null);
      navigate(`/groups/${g.id}`);
    } catch {}
  });
}

// ---------- /l/CODE (and /g/CODE): an invitation link ----------
// Without an account: create one (or sign in), then come straight back here and join.
export async function groupInviteScreen(code) {
  app.innerHTML = `<section class="screen">${topbar({ center: '<span class="tb-title">Group invite</span>' })}<div id="gi"><p class="muted center">Loading…</p></div></section>`;
  let p = null;
  try {
    p = await rpcCall("league_preview", { p_code: code }, true);
  } catch {}
  const el = $("#gi");
  if (!el) return;
  if (!p) return (el.innerHTML = `<div class="card center state-card">${icon("ticket")}<h2>Invitation not found</h2><p class="muted">The code may be wrong, or the group may have replaced its link. Ask for a new one.</p><a class="btn primary block" href="/clubhouse" data-link>Clubhouse</a></div>`);
  if (p.member) return navigate(`/groups/${p.id}`, true);
  const pending = store.get("groupJoin", null) === code;
  el.innerHTML = `<div class="card center state-card">${icon(p.icon || "medal")}<h2>${esc(p.name)}</h2><p class="muted">A private 6° to the pin group · ${plural(p.members, "member")}</p>
    <ul class="ticks left"><li>${icon("calendar-days")}Daily and Weekly leaderboards for the group</li><li>${icon("swords")}Group challenges on any course</li><li>${icon("sparkles")}Shared results, records and highlights</li></ul>
    ${signedIn() ? `<button class="primary block big" id="gi-join">Join the group</button>`
      : `<button class="primary block big" data-auth="create" id="gi-create">Create a free account to join</button><button class="block" data-auth="signin" id="gi-signin">I already have an account</button>
         <p class="tiny muted">You'll come straight back here and join.</p>`}</div>`;
  const join = async (btn) => {
    if (btn) btn.disabled = true;
    try {
      const g = await call("join_league", { p_code: code });
      store.del("groupJoin");
      toast(`Welcome to ${g.name}`, "good");
      navigate(`/groups/${g.id}`, true);
    } catch {
      if (btn) btn.disabled = false;
    }
  };
  ["#gi-create", "#gi-signin"].forEach((s) => $(s)?.addEventListener("click", () => store.set("groupJoin", code), true));
  $("#gi-join")?.addEventListener("click", (e) => join(e.currentTarget));
  // Back from signing up or in with this invitation: join without another tap.
  if (signedIn() && pending) join($("#gi-join"));
}

// ---------- /groups/:id: the dashboard ----------
const TABS = { board: "Boards", challenges: "Challenges", activity: "Activity", members: "Members" };
export async function groupScreen(id) {
  if (!signedIn()) return navigate("/clubhouse", true);
  track("view", "league");
  app.innerHTML = `<section class="screen group">${topbar({ center: '<span class="tb-title">Group</span>' })}<div id="grp"><p class="muted center">Loading…</p></div></section>`;
  let d;
  try {
    d = await rpcCall("group_detail", { p_id: id });
  } catch (err) {
    const el = $("#grp");
    if (el) el.innerHTML = `<div class="card center state-card">${icon("lock")}<h2>Group not available</h2><p class="muted">${esc(/not in this group/i.test(err.message) ? "This group is private to its members." : err.message)}</p><a class="btn primary block" href="/clubhouse" data-link>Clubhouse</a></div>`;
    return;
  }
  const el = $("#grp");
  if (!el) return;
  const tab = TABS[store.get("groupTab")] ? store.get("groupTab") : "board";
  const open = d.challenges.filter((c) => c.status === "open");
  const myTurn = open.filter((c) => c.entries.some((e) => e.me && !e.result)).length;
  el.innerHTML = `<div class="card group-head"><span class="pl-av group-av lg">${icon(d.icon)}</span>
      <div class="grow"><p class="eyebrow">${icon("lock")}Private group</p><h2>${esc(d.name)}</h2>
      <p class="small muted">${plural(d.members.length, "member")}${d.owner ? " · you run it" : d.admin ? " · you're an admin" : ""}</p></div>
      ${d.admin ? `<button class="icon-btn" id="g-edit" aria-label="Edit group">${icon("pencil")}</button>` : ""}</div>
    <div class="share-row"><button class="primary" id="g-challenge">${icon("swords")}<span class="two-line"><span>Challenge</span> <span>the group</span></span></button>
      <button id="g-invite">${icon("user-plus")}<span class="two-line"><span>Invite</span> <span>friends</span></span></button></div>
    ${d.members.length <= 2 ? `<p class="notice small">${icon("info")}<span>Groups work with two: you'll share Daily and Weekly leaderboards, challenges and records. Invite more friends any time.</span></p>` : ""}
    <div id="g-rewards"></div>
    <div class="chips-scroll" id="g-tabs">${segmented("gtab", Object.keys(TABS), tab, (t) => (t === "challenges" && myTurn ? `${TABS[t]} (${myTurn})` : TABS[t]))}</div>
    <div id="g-body"></div>`;
  bindSegmented($("#g-tabs"), (_, v) => (store.set("groupTab", v), drawTab(d, v)));
  $("#g-challenge").addEventListener("click", () => groupChallengeModal(d));
  $("#g-invite").addEventListener("click", () => inviteModal(d));
  $("#g-edit")?.addEventListener("click", () => editModal(d));
  groupRewards($("#g-rewards"), d.id);
  drawTab(d, tab);
}

function drawTab(d, tab) {
  const el = $("#g-body");
  if (!el) return;
  el.onclick = (e) => onGroupClick(e, d);
  if (tab === "board") return drawBoards(d, el);
  if (tab === "challenges") return (el.innerHTML = challengesHtml(d));
  if (tab === "members") return (el.innerHTML = membersHtml(d));
  return drawActivity(d, el);
}

/** Today's Daily and this week's Weekly for the group's members, with who has still to play. */
async function drawBoards(d, el) {
  const day = todayNumber();
  const w = thisWeek();
  el.innerHTML = `<p class="muted center">Loading…</p>`;
  const board = (b, k) => rpcCall("leaderboard", { p_board: b, p_key: String(k), p_scope: `league:${d.id}`, p_period: "all", p_limit: 50 }).catch(() => null);
  const [daily, weekly] = await Promise.all([board("daily", day), board("weekly", weekNumber())]);
  if (!el.isConnected) return;
  const waiting = (b) => {
    const done = new Set((b?.rows ?? []).map((r) => r.username));
    const left = d.members.filter((m) => !done.has(m.username) && !(m.me && b?.me));
    return left.length ? `<p class="small muted waiting-for">${icon("hourglass")}Still to play: ${left.map((m) => esc(m.me ? "you" : nameOf(m))).join(", ")}</p>` : `<p class="small muted waiting-for">${icon("circle-check")}Everyone has played</p>`;
  };
  el.innerHTML = `<h3 class="section-title">${icon("calendar-days")} Daily #${day}</h3>
    ${daily ? boardHtml(daily, { empty: "No one in the group has played today's Daily yet." }) : ""}${daily ? waiting(daily) : ""}
    ${daily?.me ? "" : `<a class="btn block" href="/daily" data-link>${icon("play")}Play today's Daily</a>`}
    <h3 class="section-title">${icon("trophy")} Weekly Challenge${w ? ` · ${esc(w.name.replace(/^Weekly Challenge:\s*/i, ""))}` : ""}</h3>
    ${weekly ? boardHtml(weekly, { empty: "No one in the group has played this week's Weekly Challenge yet." }) : ""}${weekly && w ? waiting(weekly) : ""}
    ${w && !weekly?.me ? `<a class="btn block" href="/c/${esc(w.code)}" data-link>${icon("play")}Play this week</a>` : ""}
    <h3 class="section-title">${icon("list-ordered")} Weekly standings</h3>
    <div class="card"><p class="small muted">Each week, a point for every member who finished at or below you in the Weekly Challenge.</p><ol class="lb league-table">${d.table
      .map((m, i) => `<li class="${m.me ? "me" : ""}"><span class="lb-rank">${i + 1}</span><a class="lb-who" href="/u/${esc(m.username ?? "")}" data-link>${av(m)}
        <span class="grow"><b>${esc(nameOf(m))}${m.me ? " (you)" : ""}</b><small class="muted">${plural(m.played, "week")}${m.wins ? ` · ${plural(m.wins, "win")}` : ""}</small></span></a>
        <span class="lb-score"><b>${m.points}</b><small>pts</small></span></li>`)
      .join("")}</ol></div>`;
}

const challengeName = (c) => (c.kind === "quick" ? `${c.payload.s} → ${c.payload.t} · par ${c.payload.p}` : (c.kind === "course" ? courseTitle(c.payload.code, c.payload.name) : `${c.payload.mode || "Live game"} · room ${c.payload.code}`) + (c.payload.hcp ? " · with handicaps" : ""));
// With handicaps: net results first (by net, then time), then players without an eligible handicap.
const byNet = (a, b) => (a.result?.net == null) - (b.result?.net == null) || (b.result?.completed ?? false) - (a.result?.completed ?? false) || (a.result?.net ?? 0) - (b.result?.net ?? 0) || (a.result?.secs ?? 1e9) - (b.result?.secs ?? 1e9);
function challengesHtml(d) {
  if (!d.challenges.length)
    return `<div class="card center empty-card">${icon("swords")}<p class="muted">No group challenges yet. Challenge everyone to a course, a practice pair or a live game.</p><button class="primary" data-g="challenge">Challenge the group</button></div>`;
  const entry = (e, c) => {
    const r = e.result;
    const res = !r ? `<span class="tag">${c.status === "open" ? "To play" : "No entry"}</span>`
      : c.payload.hcp && r.net != null ? `<b class="${resClass(r.net, r.par, r.completed)}">${r.completed ? toPar(r.net - r.par) : "DNF"}</b><small>Net ${r.net} · Gross ${r.strokes} · Hcp ${playingText(r.hcp)}</small>`
      : `<b class="${resClass(r.strokes, r.par, r.completed)}">${r.completed ? toPar(r.strokes - r.par) : "DNF"}</b><small>${c.payload.hcp ? `Gross ${r.strokes} · no handicap` : r.strokes}</small>`;
    return `<li class="${e.me ? "me" : ""}">${av(e)}<span class="grow">${esc(nameOf(e))}${e.me ? " (you)" : ""}</span><span class="lb-score">${res}</span></li>`;
  };
  return d.challenges
    .map((c) => {
      const done = c.entries.filter((e) => e.result).length;
      const me = c.entries.find((e) => e.me);
      const canPlay = c.status === "open" && me && !me.result;
      const state = c.status === "completed" ? `<span class="tag gold">Complete</span>` : c.status === "closed" ? `<span class="tag">Closed</span>` : `<span class="tag">${done} of ${c.entries.length} played</span>`;
      return `<div class="card gch"><div class="row between"><span class="small muted">${icon(c.kind === "room" ? "radio" : c.kind === "course" ? "map" : "zap")}${esc(nameOf(c.from))} · ${esc(ago(c.at))}</span>${state}</div>
        <h3>${esc(challengeName(c))}</h3>
        <ol class="gch-entries">${(c.payload.hcp ? [...c.entries].sort(byNet) : c.entries).map((e) => entry(e, c)).join("")}</ol>
        <div class="row">${canPlay ? `<button class="grow primary" data-g="play" data-ch="${c.id}">${icon("play")}${c.kind === "room" ? "Join the game" : "Play"}</button>` : ""}
          ${c.status === "open" && (c.mine || d.admin) ? `<button class="ghost small-btn" data-g="cancel-ch" data-ch="${c.id}">Cancel</button>` : ""}</div></div>`;
    })
    .join("");
}

const ACT = {
  join: () => "joined the group",
  share: (e) => `shared a result: <b>${esc(resultLabel(e.data))}</b>`,
  challenge: (e) => `challenged the group${e.data.name ? ` to <b>${esc(e.data.name)}</b>` : ""}`,
  challenge_done: (e) => `Group challenge complete${e.data.name ? `: <b>${esc(e.data.name)}</b>` : ""}`,
  achievement: (e, a) => `earned the <b>${esc(a?.name ?? e.data.key.replace(/_/g, " "))}</b> trophy`,
  weekly_win: (e) => `won Weekly Challenge ${e.data.week} (${toPar(e.data.strokes - e.data.par)})`,
};
const MODE = { quick: "Practice", daily: "Daily", golf: "Solo Round", duel: "Quick Duel", live_golf: "Live golf", match: "Match play", course: "Course" };
function resultLabel(r) {
  const what = r.mode === "daily" ? `Daily #${r.daily}` : r.code?.startsWith("WEEK") ? "Weekly Challenge" : r.code ? courseByCode(r.code)?.name ?? `Course ${r.code}` : MODE[r.mode] ?? "Round";
  const score = r.completed ? `${r.strokes} (${toPar(r.strokes - r.par)})` : `${r.strokes}, unfinished`;
  return `${what} · ${score}${r.players > 1 && r.rank ? ` · ${r.rank === 1 ? "won" : `placed ${r.rank} of ${r.players}`}` : ""}`;
}

async function drawActivity(d, el) {
  const s = d.stats;
  const rec = (label, v, who) => `<div><span class="small muted">${label}</span><b>${v}</b>${who ? `<small class="muted">${esc(nameOf(who))}</small>` : ""}</div>`;
  el.innerHTML = `<div class="card"><h3>${icon("award")} Group records</h3><div class="g-records">
      ${rec("Best Daily", s.best_daily ? `${toPar(s.best_daily.strokes - s.best_daily.par)} <small>#${s.best_daily.number}</small>` : "–", s.best_daily?.who)}
      ${rec("Best Weekly round", s.best_weekly ? toPar(s.best_weekly.strokes - s.best_weekly.par) : "–", s.best_weekly?.who)}
      ${rec("Most challenge wins", s.challenge_wins ? s.challenge_wins.n : "–", s.challenge_wins?.who)}
      ${rec("Dailies played", s.dailies)}${rec("Challenges completed", s.challenges)}${rec("Members", s.members)}</div></div>
    <div class="card" id="g-activity"><h3>${icon("sparkles")} Recent activity</h3><p class="muted small">Loading…</p></div>`;
  let list = [];
  try {
    list = await rpcCall("group_activity", { p_id: d.id, p_limit: 30 });
  } catch {}
  const box = $("#g-activity");
  if (!box) return;
  const ach = new Map(achievements().map((a) => [a.key, a]));
  // A player's trophies from the same day become one line, so one good round doesn't fill the feed.
  const rows = [];
  for (const e of list) {
    const prev = e.kind === "achievement" && rows.find((r) => r.kind === "achievement" && r.who?.username === e.who?.username && r.at.slice(0, 10) === e.at.slice(0, 10));
    if (prev) prev.keys.push(e.data.key);
    else rows.push({ ...e, keys: e.kind === "achievement" ? [e.data.key] : [] });
  }
  const line = (e) => {
    if (e.kind !== "achievement" || e.keys.length === 1) return ACT[e.kind]?.(e, ach.get(e.data.key)) ?? "";
    const names = e.keys.map((k) => ach.get(k)?.name ?? k.replace(/_/g, " "));
    return `earned ${names.length} trophies: <b>${esc(names.slice(0, 3).join(", "))}</b>${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
  };
  box.innerHTML = `<h3>${icon("sparkles")} Recent activity</h3>${rows.length
    ? `<ul class="notes">${rows
        .slice(0, 15)
        .map((e) => `<li>${e.who ? `<a href="/u/${esc(e.who.username ?? "")}" data-link><b>${esc(nameOf(e.who))}</b> ` : "<span>"}${line(e)}${e.who ? "</a>" : "</span>"}<span class="tiny muted">${esc(ago(e.at))}</span></li>`)
        .join("")}</ul>`
    : `<p class="small muted">Nothing yet. Results shared with the group, challenges and trophies appear here.</p>`}`;
}

function membersHtml(d) {
  const roleTag = (m) => (m.role === "owner" ? `<span class="tag gold">Owner</span>` : m.role === "admin" ? `<span class="tag">Admin</span>` : "");
  const manage = (m) => (d.admin && !m.me && m.role !== "owner" && (d.owner || m.role !== "admin") ? `<button class="icon-btn small" data-g="member" data-id="${m.id}" aria-label="Manage ${esc(nameOf(m))}">${icon("ellipsis")}</button>` : "");
  return `<div class="card"><h3>${icon("users")} Members (${d.members.length})</h3><ul class="pl-list">${d.members
      .map((m) => `<li class="pl-row"><a class="pl-av" href="/u/${esc(m.username ?? "")}" data-link aria-label="${esc(nameOf(m))}'s profile">${icon(m.avatar || "clapperboard")}</a>
        <div class="grow pl-info"><b>${esc(nameOf(m))}${m.me ? " (you)" : ""}</b><span class="small muted">${m.username ? "@" + esc(m.username) + " · " : ""}${esc(rank(m.xp).name)}</span></div>
        <div class="pl-acts">${roleTag(m)}${manage(m)}</div></li>`)
      .join("")}</ul></div>
    ${d.invites.length ? `<div class="card"><h3>${icon("send")} Invited</h3><ul class="pl-list">${d.invites
      .map((i) => `<li class="pl-row">${av(i, "")}<div class="grow pl-info"><b>${esc(nameOf(i))}</b><span class="small muted">invited by ${esc(nameOf(i.by))}</span></div>
        <div class="pl-acts">${d.admin || i.mine ? `<button class="small-btn ghost" data-g="uninvite" data-id="${i.id}">Cancel</button>` : `<span class="tag">Invited</span>`}</div></li>`)
      .join("")}</ul></div>` : ""}
    ${d.banned.length ? `<div class="card"><h3>${icon("ban")} Removed and blocked from rejoining</h3><ul class="pl-list">${d.banned
      .map((b) => `<li class="pl-row">${av(b, "")}<div class="grow pl-info"><b>${esc(nameOf(b))}</b></div><div class="pl-acts"><button class="small-btn ghost" data-g="unban" data-id="${b.id}">Allow back</button></div></li>`)
      .join("")}</ul></div>` : ""}
    <div class="card"><h3>${icon("link")} Invitation link</h3><p class="small muted">Anyone with the link or code <b class="league-code">${esc(d.code)}</b> can join.${d.admin ? " Replace it to stop the old one working." : ""}</p>
      <div class="row"><button class="grow" data-g="link">${icon("share-2")}Share link</button>${d.admin ? `<button class="grow ghost" data-g="reset">${icon("rotate-cw")}Replace link</button>` : ""}</div></div>
    <div class="row field"><button class="grow ghost" data-g="report">${icon("triangle-alert")}Report group</button><button class="grow danger" data-g="leave">Leave group</button></div>`;
}

async function onGroupClick(e, d) {
  const b = e.target.closest("[data-g]");
  if (!b) return;
  const act = b.dataset.g;
  const again = () => groupScreen(d.id);
  const c = d.challenges.find((x) => x.id === b.dataset.ch);
  try {
    if (act === "challenge") return groupChallengeModal(d);
    if (act === "play" && c) return openGroupChallenge(c);
    if (act === "cancel-ch") return (await call("cancel_group_challenge", { p_id: c.id }), again());
    if (act === "link") return shareGroupLink(d);
    if (act === "uninvite") return (await call("cancel_group_invite", { p_id: d.id, p_user: b.dataset.id }), again());
    if (act === "unban") return (await call("unban_group_member", { p_id: d.id, p_user: b.dataset.id }), again());
    if (act === "member") return memberModal(d, d.members.find((m) => m.id === b.dataset.id));
    if (act === "reset") return confirmModal("Replace the invitation link?", "The current link and code stop working straight away. Members stay in the group.", "Replace", async () => {
      await call("reset_group_link", { p_id: d.id });
      toast("New link ready", "good");
      again();
    });
    if (act === "leave") return confirmModal(`Leave ${d.name}?`, d.owner && d.members.length > 1 ? "The group passes to an admin, or the longest-standing member. You can rejoin with the link." : "You can rejoin with the link.", "Leave", async () => {
      await call("leave_league", { p_id: d.id });
      navigate("/clubhouse", true);
    });
    if (act === "report") return reportModal(d);
  } catch {}
}

function confirmModal(title, text, ok, run) {
  modal(`<h2>${esc(title)}</h2><p class="muted">${esc(text)}</p><div class="row"><button class="grow ghost" data-close>Cancel</button><button class="grow danger" id="cf-ok">${esc(ok)}</button></div>`);
  const btn = $("#cf-ok");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await run();
      modal(null);
    } catch {
      btn.disabled = false;
    }
  });
}

function memberModal(d, m) {
  if (!m) return;
  modal(`<h2>${esc(nameOf(m))}</h2>
    <div class="stack">${d.owner ? `<button class="block" id="mm-admin">${icon("shield-check")}${m.role === "admin" ? "Remove admin role" : "Make admin"}</button>` : ""}
      <button class="block" id="mm-remove">${icon("x")}Remove from group</button>
      <button class="block danger" id="mm-ban">${icon("ban")}Remove and block from rejoining</button>
      <button class="ghost block" data-close>Cancel</button></div>`);
  const run = (fn, args, msg) => async () => {
    try {
      await call(fn, args);
      modal(null);
      toast(msg, "good");
      groupScreen(d.id);
    } catch {}
  };
  $("#mm-admin")?.addEventListener("click", run("set_group_admin", { p_id: d.id, p_user: m.id, p_admin: m.role !== "admin" }, m.role === "admin" ? "Admin role removed" : `${nameOf(m)} is now an admin`));
  $("#mm-remove").addEventListener("click", run("remove_group_member", { p_id: d.id, p_user: m.id, p_ban: false }, `${nameOf(m)} was removed`));
  $("#mm-ban").addEventListener("click", run("remove_group_member", { p_id: d.id, p_user: m.id, p_ban: true }, `${nameOf(m)} was removed and can't rejoin`));
}

function editModal(d) {
  modal(`<h2>Edit group</h2><form id="ge-f" class="stack">
    <label class="au-field">Group name<input id="ge-name" maxlength="40" minlength="3" required value="${esc(d.name)}"></label>
    <div><span class="label-like">Icon</span>${iconPicker(d.icon)}</div>
    <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Save</button></div></form>`);
  $("#ge-f").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await call("update_group", { p_id: d.id, p_name: $("#ge-name").value, p_icon: document.querySelector("[name=gicon]:checked")?.value });
      modal(null);
      groupScreen(d.id);
    } catch {}
  });
}

function reportModal(d) {
  modal(`<h2>Report ${esc(d.name)}</h2><form id="gr-rep" class="stack">
    <label class="au-field">Reason<select id="rep-reason"><option value="name">Offensive name</option><option value="harassment">Harassment</option><option value="cheating">Cheating</option><option value="other">Something else</option></select></label>
    <label class="au-field">Details (optional)<textarea id="rep-details" maxlength="500" rows="3"></textarea></label>
    <p class="small muted">Reports are private. You can also block any player from their profile.</p>
    <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Send report</button></div></form>`);
  $("#gr-rep").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await call("report_group", { p_id: d.id, p_reason: $("#rep-reason").value, p_details: $("#rep-details").value || null });
      modal(null);
      toast("Thanks. We'll take a look.", "good");
    } catch {}
  });
}

// ---------- Inviting ----------
async function inviteModal(d) {
  let social;
  try {
    social = await call("my_social");
  } catch {
    return shareGroupLink(d);
  }
  const inGroup = new Set([...(d.members ?? []).map((m) => m.id), ...(d.invites ?? []).map((i) => i.id)]);
  const friends = social.friends.filter((f) => !inGroup.has(f.id));
  modal(`<h2>Invite to ${esc(d.name)}</h2>
    ${friends.length ? `<ul class="pl-list">${friends.map((p) => `<li class="pl-row">${av(p, "")}<div class="grow pl-info"><b>${esc(nameOf(p))}</b><span class="small muted">@${esc(p.username ?? "")}</span></div>
      <div class="pl-acts"><button class="small-btn primary" data-inv="${p.id}">Invite</button></div></li>`).join("")}</ul>`
      : `<p class="muted small">${social.friends.length ? "All your friends are already in or invited." : "Add friends in the Clubhouse to invite them here, or share the link."}</p>`}
    <button class="block field" id="inv-link">${icon("share-2")}Share an invitation link</button>
    <button class="ghost block" data-close>Done</button>`);
  $("#inv-link").addEventListener("click", () => shareGroupLink(d));
  document.querySelectorAll("[data-inv]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await call("invite_to_group", { p_id: d.id, p_user: b.dataset.inv });
        b.textContent = "Invited";
        track("invite", "league");
      } catch {
        b.disabled = false;
      }
    }),
  );
}

function shareGroupLink(d) {
  track("invite", "league");
  shareSheet({ title: `Invite to ${d.name}`, text: `Join my private 6° to the pin group "${d.name}": shared Daily and Weekly leaderboards and group challenges.`, url: inviteUrl(d.code), note: `Group code ${d.code}. Anyone with the link can join.` });
}

// ---------- Group challenges ----------
/** Challenge the whole group: a live game (invited when the lobby opens) or a course. */
export function groupChallengeModal(d) {
  const lib = Object.values(store.get("courses", {})).filter((c) => /^[A-HJ-NP-Z2-9]{6}$/.test(c.code));
  const courses = [
    ...(meta.official ?? []).map((c) => ({ code: c.code, name: c.name, tag: c.timer ? `Timed · ${c.holes}` : `Official · ${c.holes}` })),
    ...lib.filter((c) => !courseByCode(c.code)).map((c) => ({ code: c.code, name: c.name, tag: "My course" })),
  ];
  modal(`<h2>Challenge ${esc(d.name)}</h2>
    <button class="block big primary" id="gc-live">${icon("radio")}Live game<small>Quick Duel, golf or match play. Everyone gets an invite when your lobby opens.</small></button>
    <h3 class="small-h field">${icon("map")} Or a course, played whenever each member likes</h3>
    <form class="row" id="gc-code-f"><input id="gc-code" class="grow" maxlength="6" autocapitalize="characters" placeholder="Course code" aria-label="Course code"><button class="primary">Send</button></form>
    <p class="tiny muted"><a href="/create" data-link>Create a custom course</a>, then challenge the group from its page.</p>
    <label class="check field hcp-check"><input type="checkbox" id="gc-hcp"> <span>Play with handicaps: net scores (gross minus each player's handicap) are shown and decide the result</span></label>
    <ul class="pick-list">${courses.map((c) => `<li><button data-code="${esc(c.code)}" data-name="${esc(c.name)}"><span class="grow">${esc(c.name)}</span><span class="tag">${esc(c.tag)}</span></button></li>`).join("")}</ul>
    <button class="ghost block" data-close>Cancel</button>`);
  $("#gc-live").addEventListener("click", () => {
    store.set("inviteTo", { group: d.id, name: d.name, at: Date.now() });
    modal(null);
    toast(`Set up your game: ${d.name} is invited as soon as the lobby opens`);
    navigate("/friends");
  });
  $("#gc-code-f").addEventListener("submit", (e) => {
    e.preventDefault();
    const code = $("#gc-code").value.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return toast("Course codes are 6 letters and numbers", "error");
    sendGroupChallenge(d, "course", { code, name: courseByCode(code)?.name ?? code, hcp: $("#gc-hcp").checked });
  });
  document.querySelectorAll(".pick-list [data-code]").forEach((b) => b.addEventListener("click", () => sendGroupChallenge(d, "course", { code: b.dataset.code, name: b.dataset.name, hcp: $("#gc-hcp").checked })));
}

export async function sendGroupChallenge(g, kind, payload) {
  try {
    await call("challenge_group", { p_id: g.id, p_kind: kind, p_payload: payload });
    track("invite", kind);
    modal(null);
    toast(`Challenge sent to ${g.name}`, "good");
    if (location.pathname === `/groups/${g.id}`) (store.set("groupTab", "challenges"), groupScreen(g.id));
  } catch {}
}

function openGroupChallenge(c) {
  const p = c.payload;
  if (c.kind === "quick") {
    const u = new URL(challengeUrl({ start: p.s, target: p.t, par: p.p, difficulty: p.d, timer: p.tm }));
    u.searchParams.set("via", "friend");
    return navigate(u.pathname + u.search);
  }
  if (c.kind === "course") return navigate(`/c/${p.code}?via=friend`);
  return navigate(`/join/${p.code}`);
}

/** Group rows for the existing "Challenge a friend" picker: send the same challenge to a whole group. */
export async function groupPickHtml() {
  const g = await myGroups();
  if (!g.groups.length) return "";
  return `<h3 class="small-h field">${icon("users")} Or the whole group</h3><ul class="pl-list">${g.groups
    .map((x) => `<li class="pl-row"><span class="pl-av group-av">${icon(x.icon)}</span><div class="grow pl-info"><b>${esc(x.name)}</b><span class="small muted">${plural(x.members, "member")}</span></div>
      <div class="pl-acts"><button class="small-btn primary" data-to-group="${x.id}">Send</button></div></li>`)
    .join("")}</ul>`;
}
export function bindGroupPick(kind, payload) {
  document.querySelectorAll("[data-to-group]").forEach((b) =>
    b.addEventListener("click", () => {
      const g = mine?.groups.find((x) => x.id === b.dataset.toGroup);
      if (g) sendGroupChallenge(g, kind, payload);
    }),
  );
}

// ---------- Sharing a result with a group ----------
/** Share a verified result (kind/ref as share_to_group takes them) with one of the player's groups. */
export async function shareToGroup(kind, ref) {
  const g = await myGroups(true);
  if (!g.groups.length) {
    modal(`<h2>Share with a group</h2><p class="muted">Create a private group in the Clubhouse to share results with your friends.</p>
      <div class="row"><button class="grow ghost" data-close>Close</button><a class="btn grow primary" href="/clubhouse" data-link data-close>Clubhouse</a></div>`);
    return;
  }
  modal(`<h2>Share with a group</h2><p class="small muted">Your score and par, never your route.</p>
    <ul class="pl-list">${g.groups.map((x) => `<li class="pl-row"><span class="pl-av group-av">${icon(x.icon)}</span><div class="grow pl-info"><b>${esc(x.name)}</b></div>
      <div class="pl-acts"><button class="small-btn primary" data-share-group="${x.id}">Share</button></div></li>`).join("")}</ul>
    <button class="ghost block" data-close>Done</button>`, "sheet");
  document.querySelectorAll("[data-share-group]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await call("share_to_group", { p_id: b.dataset.shareGroup, p_kind: kind, p_ref: String(ref) });
        b.textContent = "Shared";
        track("invite", "league");
      } catch {
        b.disabled = false;
      }
    }),
  );
}
