// The Clubhouse: friends, player profiles, direct challenges, head-to-head
// records and notifications. Everything here runs on database functions that
// act only as the signed-in player; challenges reuse the existing game flows
// (challenge links, courses and live rooms), never a parallel game system.
import { profileMajors, tourName, tourTrophyName } from "./tour.js";
import { $, resClass, app, esc, icon, modal, navigate, store, toast, topbar, toPar, meta , courseTitle } from "./core.js";
import { referCard } from "./referrals.js";
import { accountsEnabled, myUsername, rpcCall, signedIn } from "./account.js";
import { achievements, rank } from "./stats.js";
import { challengeUrl, shareSheet, track } from "./share.js";
import { activityCard, loadWeeklyStanding, weeklyCard, sharedCard } from "./competition.js";
import { bindGroupPick, groupPickHtml, groupsCard } from "./groups.js";
import { hcpText, levelBadge, levelName, playingText } from "./progress.js";

const nameOf = (p) => p?.display_name || p?.username || "A player";
const handle = (p) => (p?.username ? "@" + p.username : "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const profileUrl = (u) => `${location.origin}/u/${u}`;
const MODE_NAME = { quick: "Practice", daily: "Daily", golf: "Golf round", duel: "Quick Duel", live_golf: "Live golf", match: "Match play", course: "Course" };
const GROUP_NAME = { duel: "Quick Duel and challenges", stroke: "Golf stroke play", match: "Match play" };
const GROUP_SHORT = { duel: "Quick Duel", stroke: "Stroke play", match: "Match play" };
const call = (fn, args, anon) =>
  rpcCall(fn, args, anon).catch((e) => {
    toast(/sign in/i.test(e.message) ? "Please sign in again" : e.message, "error");
    throw e;
  });

// Level (and the 6° Handicap, where the player's stats are visible to you) from the server's player card.
const levelLine = (p) => (p.level ? `<span class="pl-level">${levelBadge(p.level, 18)}${esc(levelName(p.level))}${p.hcp != null ? ` · Hcp ${hcpText(p.hcp)}` : ""}</span>` : esc(rank(p.xp).name));
function playerRow(p, actions = "") {
  return `<li class="pl-row"><a class="pl-av" href="/u/${esc(p.username)}" data-link aria-label="${esc(nameOf(p))}'s profile">${icon(p.avatar || "clapperboard")}</a>
    <div class="grow pl-info"><b>${esc(nameOf(p))}</b><span class="small muted">${esc(handle(p))} · ${levelLine(p)}</span>
    ${p.finished || p.rounds ? `<span class="tiny muted">${plural(p.finished ?? 0, "challenge")} · ${plural(p.rounds ?? 0, "round")}</span>` : ""}</div>
    <div class="pl-acts">${actions}</div></li>`;
}

// ---------- Clubhouse ----------
export async function clubhouseScreen() {
  if (!accountsEnabled()) return navigate("/", true);
  if (!signedIn()) {
    app.innerHTML = `<section class="screen clubhouse">
      ${topbar({ center: '<span class="tb-title">Clubhouse</span>' })}
      <div class="card club-pitch">${icon("users")}<h2>Your clubhouse</h2>
        <p class="muted">With a free account you can:</p>
        <ul class="ticks"><li>${icon("user-plus")}Add friends by username</li><li>${icon("swords")}Challenge them to any game or course</li>
          <li>${icon("trophy")}Keep a head-to-head record against each friend</li><li>${icon("shield-check")}Keep your progress on every device</li></ul>
        <button class="primary block big" data-auth="create">Create a free account</button>
        <button class="block" data-auth="signin">I already have an account</button>
        <a class="btn ghost block" href="/" data-link>Keep playing as a guest</a>
        <p class="tiny muted center">Guest play stays exactly the same.</p></div></section>`;
    return;
  }
  app.innerHTML = `<section class="screen clubhouse">${topbar({ center: '<span class="tb-title">Clubhouse</span>' })}<div id="club"><p class="muted center">Loading…</p></div></section>`;
  let social, notes, challenges, me;
  try {
    [social, notes, challenges, me] = await Promise.all([call("my_social"), call("my_notifications"), call("my_challenges"), myUsername().catch(() => null)]);
  } catch {
    $("#club").innerHTML = `<p class="notice">The Clubhouse can't be reached right now. Please try again shortly.</p>`;
    return;
  }
  const el = $("#club");
  if (!el) return;
  const unread = notes.filter((n) => !n.read);
  const yourMove = challenges.filter((c) => c.status === "pending" && c.incoming);
  const waiting = challenges.filter((c) => c.status === "pending" && !c.incoming);
  const done = challenges.filter((c) => c.status === "completed").slice(0, 5);
  const group = (title, list) => (list.length ? `<h4 class="small-h">${title}</h4><ul class="pl-list">${list.map(challengeRow).join("")}</ul>` : "");
  const myName = me;
  el.innerHTML = `
    ${myName ? "" : `<div class="card nudge">${icon("info")}<span>Choose a username in My Profile so friends can find you.</span><a class="small-btn primary" href="/profile" data-link>Choose</a></div>`}
    ${notes.length ? `<div class="card"><div class="row between"><h3>${icon("bell")} Updates</h3>${unread.length ? `<span class="tag gold">${unread.length} new</span>` : ""}</div>
      <ul class="notes">${notes.slice(0, 6).map(noteRow).join("")}</ul></div>` : ""}
    <div class="card" id="groups"></div>
    ${weeklyCard({ compact: true })}
    ${yourMove.length || waiting.length || done.length ? `<div class="card" id="inbox"><h3>${icon("swords")} Challenges</h3>
      ${group(`Pending · your move (${yourMove.length})`, yourMove)}${group(`Active · waiting for your friend (${waiting.length})`, waiting)}${group("Completed", done)}</div>` : ""}
    ${social.incoming.length || social.outgoing.length ? `<div class="card" id="requests"><h3>${icon("inbox")} Friend requests</h3><ul class="pl-list">
      ${social.incoming.map((p) => playerRow(p, `<button class="small-btn primary" data-cl="accept" data-id="${p.id}">Accept</button><button class="small-btn" data-cl="decline" data-id="${p.id}">Decline</button>`)).join("")}
      ${social.outgoing.map((p) => playerRow(p, `<span class="tag">Requested</span><button class="small-btn ghost" data-cl="cancel" data-id="${p.id}">Cancel</button>`)).join("")}</ul></div>` : ""}
    <div class="card" id="friends"><div class="row between"><h3>${icon("users")} My Friends</h3><span class="small muted">${social.friends.length}</span></div>
      ${social.friends.length
        ? `<ul class="pl-list">${social.friends.map((p) => playerRow(p, `<button class="icon-btn small" data-cl="challenge" data-id="${p.id}" aria-label="Challenge ${esc(nameOf(p))}">${icon("swords")}</button><button class="icon-btn small" data-cl="h2h" data-id="${p.id}" aria-label="Head to head with ${esc(nameOf(p))}">${icon("chart-column")}</button>`)).join("")}</ul>`
        : `<p class="muted small">No friends yet. Find players by username below, or send your invite link.</p>`}</div>
    <div id="shared"></div>
    <div class="card" id="activity"></div>
    <div class="card" id="find"><h3>${icon("search")} Find players</h3>
      <input id="find-q" type="search" placeholder="Search by username" autocapitalize="off" autocomplete="off" maxlength="21">
      <ul class="pl-list" id="find-results"></ul></div>
    <div id="refer"></div>
    ${myName ? `<div class="card"><h3>${icon("send")} Invite friends</h3><p class="small muted">Send your link: friends who join can add you in one tap.</p>
      <button class="block" data-cl="invite">${icon("share-2")}Share my invite link</button></div>` : ""}`;
  const friends = new Map([...social.friends, ...social.incoming, ...social.outgoing].map((p) => [p.id, p]));
  el.onclick = (e) => onClubClick(e, friends, challenges);
  let t;
  $("#find-q").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => search(e.target.value, friends), 300);
  });
  if (unread.length) rpcCall("read_notifications").catch(() => {});
  track("view", "clubhouse");
  loadWeeklyStanding();
  groupsCard($("#groups"));
  sharedCards($("#shared"));
  referCard($("#refer"));
  activityCard($("#activity"), new Map(achievements().map((a) => [a.key, a])));
}

/** Challenges you shared by link (Daily, course or Quick Play) and how those players did: scores only. */
async function sharedCards(el) {
  const list = await rpcCall("my_shared_results").catch(() => []);
  if (!el?.isConnected || !list.length) return;
  const title = (s) => (s.kind === "daily" ? `Daily #${s.ref}` : s.kind === "course" ? `Course ${s.ref}` : `${s.ref.split("|")[0]} to ${s.ref.split("|")[1]}`);
  const href = (s) => (s.kind === "daily" ? `/daily/${s.ref}` : s.kind === "course" ? `/c/${s.ref}` : null);
  el.innerHTML = list.slice(0, 5).map((s) => sharedCard(s, title(s)).replace("</h3>", `</h3>${href(s) ? `<a class="small-btn ghost" href="${href(s)}" data-link>Open</a>` : ""}`)).join("");
}

const NOTE = {
  friend_request: (n) => `<b>${esc(nameOf(n))}</b> sent you a friend request`,
  friend_accepted: (n) => `<b>${esc(nameOf(n))}</b> accepted your friend request`,
  challenge: (n) => `<b>${esc(nameOf(n))}</b> challenged you`,
  challenge_done: (n) => `Your challenge with <b>${esc(nameOf(n))}</b> is complete`,
  weekly_win: (_, n) => `You won Weekly Challenge ${esc(n.ref)}! The Weekly Champion trophy is yours`,
  league_join: (a, n) => `<b>${esc(nameOf(a))}</b> joined <b>${esc(n.ref)}</b>`,
  group_invite: (a, n) => `<b>${esc(nameOf(a))}</b> invited you to <b>${esc(n.ref)}</b>`,
  group_challenge: (a, n) => `<b>${esc(nameOf(a))}</b> challenged <b>${esc(n.ref)}</b>`,
  group_done: (_, n) => `A group challenge in <b>${esc(n.ref)}</b> is complete`,
  group_removed: (_, n) => `You're no longer in <b>${esc(n.ref)}</b>`,
  tour_new: (_, n) => `A new championship is live on The 6° Tour: <b>${esc(tourName(n.ref).replace(/ \(18 holes\)$/, ""))}</b>`,
  tour_major: (_, n) => `A Major starts soon on The 6° Tour: <b>${esc(tourName(n.ref).replace(/ \(18 holes\)$/, ""))}</b>`,
  tour_win: (_, n) => `You're the Champion of <b>${esc(tourName(n.ref))}</b> on The 6° Tour!`,
  tour_hcp_win: (_, n) => `You're the Handicap Winner of <b>${esc(tourName(n.ref))}</b> on The 6° Tour: the best net score`,
  tour_award: (_, n) => `New Tour trophy: <b>${esc(tourTrophyName(n.ref))}</b>`,
  share_done: (a, n) => `<b>${esc(nameOf(a))}</b> finished the ${esc(sharedName(n.ref))} you sent`,
  share_beat: (a, n) => `<b>${esc(nameOf(a))}</b> beat your score on the ${esc(sharedName(n.ref))} you sent`,
  pp_level: (_, n) => {
    const [dir, lv] = n.ref.split(":");
    return dir === "up" ? `Promoted to Level ${lv}: <b>${esc(levelName(+lv))}</b>` : `You've moved to Level ${lv}, ${esc(levelName(+lv))}. Keep playing to climb back`;
  },
  pp_warn: (_, n) => `You're close to dropping below Level ${esc(n.ref)}. A Daily Challenge or a round this week helps keep your place`,
  pp_bonus: (_, n) => {
    const [k, v, pts] = n.ref.split(":");
    return k === "streak" ? `${esc(v)}-day Daily streak bonus: <b>+${esc(pts)} PP</b>` : `All four Majors in ${esc(v)}: <b>+${esc(pts)} PP</b>`;
  },
  pp_reward: (_, n) => {
    const [k, pts, x] = n.ref.split(":");
    return k === "referral" ? `A friend joined with your referral link: <b>+${esc(pts)} PP</b>` : k === "referred" ? `Welcome bonus for joining with a friend's link: <b>+${esc(pts)} PP</b>` : `Your group reached ${esc(x)} active members: <b>+${esc(pts)} PP</b>`;
  },
  hcp_best: (_, n) => `New career-best 6° Handicap: <b>${esc(hcpText(+n.ref))}</b>`,
  hcp_drop: (_, n) => `Your 6° Handicap improved from ${esc(hcpText(+n.ref.split(":")[0]))} to <b>${esc(hcpText(+n.ref.split(":")[1]))}</b>`,
};
// What a shared challenge was: "Daily #24", "course HLLYW9", "challenge".
const sharedName = (ref = "") => {
  const [k, v] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  return k === "daily" ? `Daily #${v}` : k === "course" ? `course ${v}` : "challenge";
};
const sharedHref = (ref = "") => (ref.startsWith("daily:") ? `/daily/${ref.slice(6)}` : ref.startsWith("course:") ? `/c/${ref.slice(7)}` : "/clubhouse#shared");
// Group updates open the group (invitations open the Clubhouse, where they're answered).
const noteHref = (n) => (n.kind.startsWith("pp_") ? "/points" : n.kind.startsWith("hcp_") ? "/profile" : n.kind.startsWith("share_") ? sharedHref(n.ref) : n.kind.startsWith("tour_") ? (["tour_award", "tour_win", "tour_hcp_win"].includes(n.kind) ? "/tour?tab=history" : "/tour") : n.group && n.kind !== "group_invite" ? `/groups/${n.group}` : n.kind === "group_invite" ? "/clubhouse#groups" : n.actor?.username ? `/u/${n.actor.username}` : null);
const noteRow = (n) =>
  `<li class="${n.read ? "" : "unread"}">${noteHref(n) ? `<a href="${esc(noteHref(n))}" data-link>` : "<span>"}${NOTE[n.kind]?.(n.actor, n) ?? ""}${noteHref(n) ? "</a>" : "</span>"}
   <span class="tiny muted">${esc(ago(n.at))}</span></li>`;
function ago(at) {
  const m = Math.round((Date.now() - Date.parse(at)) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

function challengeLabel(c) {
  const p = c.payload;
  if (c.kind === "quick") return `${p.s} → ${p.t} · par ${p.p}`;
  if (c.kind === "course") return `${courseTitle(p.code, p.name)}${p.hcp ? " · with handicaps" : ""}`;
  return `${p.mode || "Live game"} · room ${p.code}${p.hcp ? " · with handicaps" : ""}`;
}
function challengeRow(c) {
  const who = nameOf(c.other);
  let act = "";
  if (c.status === "pending" && c.incoming) act = `<button class="small-btn primary" data-cl="play" data-ch="${c.id}">Play</button><button class="small-btn ghost" data-cl="decline-ch" data-ch="${c.id}">Decline</button>`;
  else if (c.status === "pending") act = c.kind === "room" ? `<button class="small-btn" data-cl="play" data-ch="${c.id}">Lobby</button>` : `<span class="tag">Waiting</span><button class="small-btn ghost" data-cl="cancel-ch" data-ch="${c.id}">Cancel</button>`;
  else if (c.status === "completed" && c.mine && c.theirs) {
    // With handicaps, net scores decide (when both players had an eligible handicap); otherwise gross.
    const net = c.payload?.hcp && c.mine.net != null && c.theirs.net != null;
    const [a, b] = net ? [c.mine.net, c.theirs.net] : [c.mine.strokes, c.theirs.strokes];
    const r = a < b ? "Won" : a > b ? "Lost" : "Tied";
    act = `<span class="tag ${r === "Won" ? "gold" : ""}">${r} ${a}–${b}${net ? " net" : c.payload?.hcp ? " gross" : ""}</span>`;
  }
  // A finished challenge with a friend: one tap to play them again.
  if (c.status === "completed" && c.other?.id)
    act += `<button class="small-btn" data-cl="rematch" data-ch="${c.id}" aria-label="Rematch ${esc(who)}">${icon("swords")}Rematch</button>`;
  return `<li class="pl-row ch-row"><span class="pl-av">${icon(c.other?.avatar || "clapperboard")}</span>
    <div class="grow pl-info"><b>${c.incoming ? `${esc(who)} challenged you` : `You challenged ${esc(who)}`}</b><span class="small muted">${esc(challengeLabel(c))}</span></div>
    <div class="pl-acts">${act}</div></li>`;
}

async function search(q, known) {
  const box = $("#find-results");
  if (!box) return;
  q = q.trim().replace(/^@/, "").toLowerCase();
  if (q.length < 2) return (box.innerHTML = "");
  const res = await call("search_players", { p_query: q }).catch(() => []);
  if (!$("#find-results")) return;
  res.forEach((p) => known.set(p.id, p));
  box.innerHTML = res.length ? res.map((p) => playerRow(p, relationButton(p))).join("") : `<li class="muted small">No players found for “${esc(q)}”.</li>`;
}
const relationButton = (p) =>
  ({
    friends: `<span class="tag">Friend</span>`,
    pending_out: `<span class="tag">Requested</span>`,
    pending_in: `<button class="small-btn primary" data-cl="accept" data-id="${p.id}">Accept</button>`,
  })[p.relation] ?? `<button class="small-btn primary" data-cl="add" data-id="${p.id}">${icon("user-plus")}Add</button>`;

async function onClubClick(e, people, challenges) {
  const b = e.target.closest("[data-cl]");
  if (!b) return;
  const p = people.get(b.dataset.id);
  const c = challenges.find((x) => x.id === b.dataset.ch);
  const act = b.dataset.cl;
  const again = () => clubhouseScreen();
  try {
    if (act === "add") {
      b.disabled = true;
      const r = await call("request_friend", { p_user: b.dataset.id });
      toast(r === "friends" ? `You and ${nameOf(p)} are now friends` : `Friend request sent to ${nameOf(p)}`, "good");
      return again();
    }
    if (act === "accept" || act === "decline") {
      await call("respond_friend", { p_user: b.dataset.id, p_accept: act === "accept" });
      if (act === "accept") toast(`You and ${nameOf(p)} are now friends`, "good");
      return again();
    }
    if (act === "cancel") return (await call("remove_friend", { p_user: b.dataset.id }), again());
    if (act === "challenge") return challengeModal(p);
    if (act === "h2h") return headToHeadModal(p);
    if (act === "invite") return shareInvite();
    if (act === "play" && c) return openChallenge(c);
    // The server only accepts challenges between friends.
    if (act === "rematch" && c) return challengeModal(people.get(c.other.id) ?? c.other);
    if (act === "decline-ch" || act === "cancel-ch") return (await call("respond_challenge", { p_id: c.id, p_action: act === "decline-ch" ? "decline" : "cancel" }), again());
  } catch {
    b.disabled = false;
  }
}

/** Open a received challenge in the game flow it came from. */
function openChallenge(c) {
  const p = c.payload;
  if (c.kind === "quick") {
    const u = new URL(challengeUrl({ start: p.s, target: p.t, par: p.p, difficulty: p.d, timer: p.tm }));
    u.searchParams.set("via", "friend");
    return navigate(u.pathname + u.search);
  }
  if (c.kind === "course") return navigate(`/c/${p.code}?via=friend${c.from?.username ? `&from=${encodeURIComponent(c.from.username)}` : ""}`);
  return navigate(`/join/${p.code}`);
}

function shareInvite() {
  const u = store.get("account:username", null);
  if (!u) return navigate("/profile");
  shareSheet({ title: "Invite a friend", text: "Join me on 6° to the pin: connect the stars, beat the par. Add me as a friend and challenge me!", url: profileUrl(u) + "?invite=1", note: "Opens your profile." });
}

// ---------- Challenges ----------
/** Choose how to challenge a friend: a live game (set up as usual) or a course. */
export function challengeModal(friend) {
  const mine = Object.values(store.get("courses", {})).filter((c) => /^[A-HJ-NP-Z2-9]{6}$/.test(c.code));
  const courses = [...(meta.official ?? []).map((c) => ({ code: c.code, name: c.name, tag: `Official · ${c.holes}` })), ...mine.map((c) => ({ code: c.code, name: c.name, tag: "My course" }))];
  modal(`<h2>Challenge ${esc(nameOf(friend))}</h2>
    <button class="block big primary" id="ch-live">${icon("radio")}Live game<small>Quick Duel, golf or match play. ${esc(nameOf(friend))} gets an invite when your lobby opens.</small></button>
    <h3 class="small-h field">${icon("map")} Or a course, played whenever you like</h3>
    <label class="check field hcp-check"><input type="checkbox" id="ch-hcp"> <span>Play with handicaps: net scores (gross minus each player's handicap) are shown and decide the result</span></label>
    <ul class="pick-list">${courses.map((c) => `<li><button data-code="${esc(c.code)}" data-name="${esc(c.name)}"><span class="grow">${esc(c.name)}</span><span class="tag">${esc(c.tag)}</span></button></li>`).join("")}</ul>
    <button class="ghost block" data-close>Cancel</button>`);
  $("#ch-live").addEventListener("click", () => {
    store.set("inviteTo", { id: friend.id, name: nameOf(friend), at: Date.now() });
    modal(null);
    toast(`Set up your game: ${nameOf(friend)} is invited as soon as the lobby opens`);
    navigate("/friends");
  });
  document.querySelectorAll(".pick-list [data-code]").forEach((b) =>
    b.addEventListener("click", () => sendChallenge(friend, "course", { code: b.dataset.code, name: b.dataset.name, hcp: $("#ch-hcp").checked })),
  );
}

async function sendChallenge(friend, kind, payload) {
  try {
    await call("send_challenge", { p_user: friend.id, p_kind: kind, p_payload: payload });
    track("invite", kind);
    modal(null);
    toast(`Challenge sent to ${nameOf(friend)}`, "good");
  } catch {}
}

/** Pick a friend for a challenge that is already set (a Quick Play result, a course). */
export async function sendToFriend(kind, payload, fallback) {
  let social;
  try {
    social = await call("my_social");
  } catch {
    return fallback?.();
  }
  const groups = await groupPickHtml().catch(() => "");
  modal(`<h2>Challenge a friend</h2>
    ${social.friends.length ? `<ul class="pl-list">${social.friends.map((p) => playerRow(p, `<button class="small-btn primary" data-to="${p.id}">Send</button>`)).join("")}</ul>` : groups ? "" : `<p class="muted">Add friends in the Clubhouse to challenge them here.</p>`}
    ${groups}
    ${fallback ? `<button class="block field" id="as-link">${icon("share-2")}Share a link instead</button>` : ""}
    <button class="ghost block" data-close>Cancel</button>`);
  $("#as-link")?.addEventListener("click", () => (modal(null), fallback()));
  document.querySelectorAll("[data-to]").forEach((b) =>
    b.addEventListener("click", () => sendChallenge(social.friends.find((f) => f.id === b.dataset.to), kind, payload)),
  );
  bindGroupPick(kind, payload);
}

/** In a lobby I host: send the invite I set up from the Clubhouse, and offer more. */
export function lobbyInvites(code, mode, hcp = false) {
  if (!signedIn()) return;
  const pending = store.get("inviteTo", null);
  if (pending && Date.now() - pending.at < 30 * 60_000) {
    store.del("inviteTo");
    // A whole group: one group challenge to the live room (members are notified).
    if (pending.group)
      return rpcCall("challenge_group", { p_id: pending.group, p_kind: "room", p_payload: { code, mode, hcp } })
        .then(() => (toast(`${pending.name} has been invited`, "good"), track("invite", "room")))
        .catch((e) => toast(e.message, "error"));
    rpcCall("send_challenge", { p_user: pending.id, p_kind: "room", p_payload: { code, mode, hcp } })
      .then(() => (toast(`${pending.name} has been invited`, "good"), track("invite", "room")))
      .catch((e) => toast(e.message, "error"));
  }
}
export const inviteFriendsToRoom = (code, mode) => sendToFriend("room", { code, mode });

// ---------- Head to head ----------
export async function headToHeadModal(friend) {
  let h;
  try {
    h = await call("head_to_head", { p_user: friend.id });
  } catch {
    return;
  }
  if (!h) return;
  const pct = h.played ? Math.round(((h.wins + h.draws / 2) / h.played) * 100) : 0;
  const streak = h.streak ? (h.streak.who === "me" ? `You've won the last ${plural(h.streak.n, "game")}` : `${nameOf(friend)} has won the last ${plural(h.streak.n, "game")}`) : "";
  modal(`<h2>You v ${esc(nameOf(friend))}</h2>
    ${h.played
      ? `<div class="h2h-score"><div><b>${h.wins}</b><span>Won</span></div><div><b>${h.draws}</b><span>Tied</span></div><div><b>${h.losses}</b><span>Lost</span></div></div>
        <p class="center small muted">${plural(h.played, "result")} · ${pct}% win rate${streak ? ` · ${esc(streak)}` : ""}</p>
        ${Object.entries(h.by_mode).map(([g, m]) => `<div class="row between small h2h-mode"><span>${esc(GROUP_NAME[g] ?? g)}</span><span>${m.wins} won · ${m.draws} tied · ${m.losses} lost</span></div>`).join("")}
        <h3 class="small-h field">Recent</h3><ul class="history">${h.recent
          .map((r) => `<li><span>${esc(GROUP_SHORT[r.mode] ?? r.mode)} · ${esc(new Date(r.at).toLocaleDateString())}</span><b class="${r.result === "W" ? "under" : r.result === "D" ? "even" : "over"}">${r.result === "W" ? "Won" : r.result === "L" ? "Lost" : "Tied"} ${r.me}–${r.them}</b></li>`)
          .join("")}</ul>`
      : `<p class="muted">No results between you yet. Results count once you've both finished a game together or a challenge.</p>`}
    <div class="row field"><button class="grow ghost" data-close>Close</button><button class="grow primary" id="rematch">${icon("swords")}${h.played ? "Rematch" : "Challenge"}</button></div>`);
  $("#rematch").addEventListener("click", () => challengeModal(friend));
}

// ---------- Player profiles ----------
export async function playerScreen(username) {
  app.innerHTML = `<section class="screen profile">${topbar({ center: '<span class="tb-title">Player</span>' })}<div id="pl"><p class="muted center">Loading…</p></div></section>`;
  if (!accountsEnabled()) return ($("#pl").innerHTML = `<p class="notice">Player profiles aren't available yet.</p>`);
  let p;
  try {
    p = await rpcCall("player_profile", { p_username: username }, true);
  } catch {
    p = undefined;
  }
  const el = $("#pl");
  if (!el) return;
  if (!p) {
    el.innerHTML = `<div class="card center state-card"><h2>Profile not available</h2><p class="muted">This player doesn't exist or keeps their profile private.</p><a class="btn primary block" href="/" data-link>Home</a></div>`;
    return;
  }
  const r = rank(p.xp);
  const invited = new URLSearchParams(location.search).has("invite");
  const known = new Map(achievements().map((a) => [a.key, a]));
  const trophies = p.achievements.map((a) => known.get(a.key)).filter(Boolean);
  const s = p.stats;
  const tile = (n, label) => `<div class="stat"><b>${esc(n ?? "–")}</b>${esc(label)}</div>`;
  const best = (g) => (g ? `${g.strokes} (${toPar(g.strokes - g.par)})` : "–");
  el.innerHTML = `
    ${invited && p.relation === "guest" ? `<div class="card nudge">${icon("send")}<span><b>${esc(nameOf(p))}</b> invited you to 6° to the pin. Create a free account to add them as a friend.</span></div>` : ""}
    <div class="card profile-head"><span class="profile-avatar">${icon(p.avatar || "clapperboard")}</span>
      <div class="grow"><h2 class="profile-name">${esc(nameOf(p))}</h2><p class="small muted">${esc(handle(p))}${p.country ? ` · ${esc(countryName(p.country))}` : ""}</p>
      ${p.progress ? `<p class="rank-line pl-level">${levelBadge(p.progress.level, 22)}<b>Level ${p.progress.level} · ${esc(p.progress.name)}</b></p>
        <p class="small muted">${r.points.toLocaleString()} XP${p.progress.handicap?.value != null ? ` · 6° Handicap <b>${hcpText(p.progress.handicap.value)}</b>${p.progress.handicap.provisional ? " (provisional)" : p.progress.handicap.inactive ? " (inactive)" : ""}` : ""}${p.progress.highest > p.progress.level ? ` · Highest: Level ${p.progress.highest}` : ""}</p>
        ${p.progress.hcp_wins ? `<p class="small hcp-honour">${icon("award")} Handicap Winner${p.progress.hcp_wins > 1 ? ` ×${p.progress.hcp_wins}` : ""} on The 6° Tour</p>` : ""}`
        : `<p class="rank-line"><b>${esc(r.name)}</b> · ${r.points.toLocaleString()} XP</p>`}
      <p class="tiny muted">Member since ${esc(new Date(p.member_since).toLocaleDateString(undefined, { month: "long", year: "numeric" }))}</p></div></div>
    <div class="row wrap pl-main-acts">${relationActions(p)}</div>
    ${s
      ? `<div class="card"><h3 class="small-h">Stats</h3><div class="stats">
          ${tile(s.finished, "Challenges finished")}${tile(s.finished ? (s.strokes / s.finished).toFixed(1) : "–", "Average strokes")}
          ${tile(best(p.best?.nine), "Best 9-hole round")}${tile(best(p.best?.eighteen), "Best 18-hole round")}
          ${tile(s.daily_streak, "Daily streak")}${tile(s.best_streak, "Best streak")}
          ${tile(s.multiplayer_wins, "Multiplayer wins")}${tile(s.multiplayer_games, "Multiplayer games")}</div></div>
        ${p.form.length ? `<div class="card"><h3 class="small-h">Recent form</h3><ol class="form-strip">${p.form.map((x) => `<li class="${x < 0 ? "under" : x === 0 ? "even" : "over"}">${toPar(x)}</li>`).join("")}</ol></div>` : ""}
        ${p.recent.length ? `<div class="card"><h3 class="small-h">${icon("history")} Recent games</h3><ul class="history">${p.recent
          .map((g) => `<li><span>${esc(MODE_NAME[g.mode] ?? g.mode)}${g.daily ? ` #${g.daily}` : ""}${g.outcome ? ` · ${esc(g.outcome)}` : ""}</span><b class="${resClass(g.strokes, g.par, g.completed)}">${g.completed ? `${g.strokes} (${toPar(g.strokes - g.par)})` : "DNF"}</b></li>`)
          .join("")}</ul></div>` : ""}`
      : `<div class="card"><p class="muted small">${icon("lock")} ${esc(nameOf(p))} keeps their stats private.</p></div>`}
    <div id="pl-majors"></div>
    <div class="card"><div class="row between"><h3>Trophies</h3><span class="small muted">${trophies.length} earned</span></div>
      ${trophies.length ? `<ul class="badges">${trophies.map((a) => `<li class="got">${icon(a.icon)}<b>${esc(a.name)}</b><small>${esc(a.how)}</small></li>`).join("")}</ul>` : `<p class="muted small">No trophies yet.</p>`}</div>`;
  el.onclick = (e) => onPlayerClick(e, p);
  profileMajors($("#pl-majors"), p.username);
}

function relationActions(p) {
  const share = `<button class="grow" data-pl="share">${icon("share-2")}Share</button>`;
  switch (p.relation) {
    case "self":
      return `<a class="btn grow" href="/profile" data-link>${icon("pencil")}Edit in My Profile</a>${share}`;
    case "guest":
      return `<button class="grow primary" data-auth>${icon("user-plus")}Sign in to add ${esc(nameOf(p))}</button>${share}`;
    case "friends":
      return `<button class="grow primary" data-pl="challenge">${icon("swords")}Challenge</button><button class="grow" data-pl="h2h">${icon("chart-column")}Head to head</button><button class="icon-btn" data-pl="more" aria-label="More">${icon("ellipsis")}</button>`;
    case "pending_out":
      return `<button class="grow" data-pl="cancel">Cancel request</button>${share}<button class="icon-btn" data-pl="more" aria-label="More">${icon("ellipsis")}</button>`;
    case "pending_in":
      return `<button class="grow primary" data-pl="accept">Accept request</button><button class="grow" data-pl="decline">Decline</button><button class="icon-btn" data-pl="more" aria-label="More">${icon("ellipsis")}</button>`;
    default:
      return `<button class="grow primary" data-pl="add">${icon("user-plus")}Add friend</button>${share}<button class="icon-btn" data-pl="more" aria-label="More">${icon("ellipsis")}</button>`;
  }
}

async function onPlayerClick(e, p) {
  const b = e.target.closest("[data-pl]");
  if (!b) return;
  const act = b.dataset.pl;
  const again = () => playerScreen(p.username);
  try {
    if (act === "share") return shareSheet({ title: `${nameOf(p)} on 6° to the pin`, text: `${nameOf(p)} on 6° to the pin`, url: profileUrl(p.username), note: "Shows only what this player has chosen to share." });
    if (act === "add") return (await call("request_friend", { p_user: p.id }), toast(`Friend request sent to ${nameOf(p)}`, "good"), again());
    if (act === "accept" || act === "decline") return (await call("respond_friend", { p_user: p.id, p_accept: act === "accept" }), again());
    if (act === "cancel") return (await call("remove_friend", { p_user: p.id }), again());
    if (act === "challenge") return challengeModal(p);
    if (act === "h2h") return headToHeadModal(p);
    if (act === "more") return moreModal(p, again);
  } catch {}
}

function moreModal(p, again) {
  modal(`<h2>${esc(nameOf(p))}</h2>
    ${p.relation === "friends" ? `<button class="block" id="pm-remove">${icon("user")}Remove friend</button>` : ""}
    <button class="block" id="pm-block">${icon("ban")}Block</button>
    <button class="block" id="pm-report">${icon("triangle-alert")}Report</button>
    <button class="ghost block" data-close>Cancel</button>`);
  $("#pm-remove")?.addEventListener("click", async () => {
    await call("remove_friend", { p_user: p.id }).catch(() => {});
    modal(null);
    toast(`${nameOf(p)} removed from your friends`);
    again();
  });
  $("#pm-block").addEventListener("click", async () => {
    await call("block_player", { p_user: p.id, p_block: true }).catch(() => {});
    modal(null);
    toast(`${nameOf(p)} is blocked. They can't find you, add you or challenge you.`);
    navigate("/clubhouse");
  });
  $("#pm-report").addEventListener("click", () => reportModal(p));
}

function reportModal(p) {
  modal(`<h2>Report ${esc(nameOf(p))}</h2>
    <form id="rp" class="stack">
      <select id="rp-reason" class="select" required><option value="">Choose a reason</option><option value="name">Offensive name or avatar</option>
        <option value="cheating">Cheating</option><option value="harassment">Harassment</option><option value="other">Something else</option></select>
      <textarea id="rp-details" maxlength="500" rows="3" placeholder="Anything we should know (optional)"></textarea>
      <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Send report</button></div>
    </form>`);
  $("#rp").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await call("report_player", { p_user: p.id, p_reason: $("#rp-reason").value, p_details: $("#rp-details").value });
      modal(null);
      toast("Thank you. Our moderators will review it.", "good");
    } catch {}
  });
}

let regionNames;
function countryName(c) {
  try {
    regionNames ??= new Intl.DisplayNames(undefined, { type: "region" });
    return regionNames.of(c) ?? c;
  } catch {
    return c;
  }
}

/** Unread updates and waiting challenges, for the Home screen's Clubhouse badge. */
export async function clubBadge() {
  if (!signedIn()) return 0;
  try {
    const s = await rpcCall("my_social");
    return s.unread;
  } catch {
    return 0;
  }
}
