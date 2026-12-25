// Refer a friend (Profile and Clubhouse) and group milestones (a group's page). Rewards are decided
// and recorded by the database (supabase/migrations/20270110100000_referrals_group_rewards.sql);
// this file only shows them.
import { esc, icon, store } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { shareSheet, track } from "./share.js";

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The Refer a friend card: the player's link, how it works, and (on the Profile) their referral record. */
export async function referCard(el, { record = false } = {}) {
  if (!el || !accountsEnabled() || !signedIn()) return;
  const r = await rpcCall("my_referrals").catch(() => null);
  if (!r?.code || !el.isConnected) return;
  store.set("ref:mine", r.code);
  const link = `${location.origin}/?ref=${r.code}`;
  el.innerHTML = `<div class="card refer-card"><h3>${icon("gift")}Refer a friend</h3>
    <p class="small">Share your link. When a friend creates an account with it and verifies their email, you get <b>+25 PP</b> and they get <b>+10 PP</b>.</p>
    ${record ? `<div class="stats"><div class="stat"><b>${r.rewarded}</b><span>Friends referred</span></div><div class="stat"><b>+${r.points}</b><span>PP from referrals</span></div>${r.pending ? `<div class="stat"><b>${r.pending}</b><span>Awaiting verification</span></div>` : ""}</div>` : r.rewarded ? `<p class="small muted">${plural(r.rewarded, "friend")} referred · +${r.points} PP</p>` : ""}
    <p class="ref-link"><code id="ref-url">${esc(link)}</code></p>
    <button class="block primary" id="ref-share">${icon("share-2")}Share my referral link</button>
    <p class="tiny muted">Challenges, results and invitations you share carry your link too. Up to four rewarded referrals a week${r.week_left ? "" : " (reached this week: friends still get their +10 PP)"}; only genuinely new accounts count.</p></div>`;
  el.querySelector("#ref-share").addEventListener("click", () => {
    track("share", "referral");
    shareSheet({ title: "Refer a friend", text: "Play 6° to the pin with me: connect any two actors through their films, in as few strokes as you can.", url: link, note: "Your friend gets +10 PP when they join with this link." });
  });
}

/** A group's milestones: the creator earns PP as it gains active members. */
export async function groupRewards(el, groupId) {
  if (!el) return;
  const g = await rpcCall("group_rewards", { p_group: groupId }).catch(() => null);
  if (!g || !el.isConnected) return;
  const next = g.milestones.find((m) => !m.done && m.n > g.active);
  el.innerHTML = `<div class="card group-rewards"><h3>${icon("trophy")}Group milestones</h3>
    <p class="small">${plural(g.active, "active member")}${next ? ` · ${next.n - g.active} more to the next milestone` : ""}</p>
    <ul class="pp-rules">${g.milestones.map((m) => `<li class="${m.done ? "done" : ""}"><span>${m.n} active members</span><b>${m.done ? `${icon("check")}Earned` : `+${m.pp} PP`}</b></li>`).join("")}</ul>
    <p class="tiny muted">${g.mine ? "You earn" : "The group's creator earns"} these Player Points as the group grows. Active members are verified accounts that have played a game since joining. Each milestone is awarded once per creator, across all their groups${g.mine ? "" : ", and may already have been earned elsewhere"}.</p></div>`;
}
