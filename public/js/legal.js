// About, Support, Credits and the legal pages (Privacy Policy, Terms of Use,
// Community Guidelines), the site footer, and policy acceptance. The text lives
// in public/legal/*.md (one source to review and edit); this file renders it.
// Operator and contact details come from the Worker's variables (/api/meta),
// so nothing is invented: unset details show as "to be confirmed".
import { $, app, avatar, allPhotoCredits, esc, icon, meta, modal, photosReady, toast, topbar } from "./core.js";
import { rest, rpcCall, signedIn } from "./account.js";

/** The current policy versions. Change them when a policy changes; players accept again. */
export const POLICY = { version: "2026-12-beta", updated: "24 December 2026", draft: false };

export const PAGES = {
  about: "About",
  how: "How to Play",
  privacy: "Privacy Policy",
  terms: "Terms of Use",
  guidelines: "Community Guidelines",
  support: "Contact & Support",
  credits: "Credits",
};
const LEGAL = new Set(["privacy", "terms", "guidelines"]);
const RELATED = { privacy: ["terms", "guidelines", "support"], terms: ["privacy", "guidelines", "support"], guidelines: ["terms", "privacy", "support"], about: ["support", "credits"], support: ["privacy", "guidelines", "about"], credits: ["about"] };

const tbc = (what) => `<mark class="tbc" title="Still to be confirmed">[${esc(what)}: to be confirmed]</mark>`;
const mail = (a) => `<a href="mailto:${esc(a)}">${esc(a)}</a>`;
function vars() {
  const l = meta.legal ?? {};
  return {
    version: esc(POLICY.version),
    updated: esc(POLICY.updated),
    operator: l.operator ? esc(l.operator) : tbc("operator"),
    support: l.support ? mail(l.support) : tbc("support e-mail"),
    privacy: l.privacy ? mail(l.privacy) : tbc("privacy contact"),
    dbRegion: l.region ? esc(l.region) : tbc("database region"),
    jurisdiction: l.jurisdiction ? esc(l.jurisdiction) : tbc("governing law"),
  };
}

/** A small Markdown subset: headings, paragraphs, "- " lists, **bold**, [links](url) and {{variables}}. */
export function md(src, v = vars()) {
  const inline = (t) =>
    esc(t)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, a, h) => `<a href="${h}"${h.startsWith("/") ? " data-link" : ' target="_blank" rel="noopener"'}>${a}</a>`)
      .replace(/\{\{(\w+)\}\}/g, (_, k) => v[k] ?? "");
  return src
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n");
      if (lines.every((l) => l.startsWith("- "))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>`;
      const h = block.match(/^(#{1,3}) (.+)$/);
      if (h && lines.length === 1) return `<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`;
      return `<p>${inline(lines.join(" "))}</p>`;
    })
    .join("");
}

const cache = new Map();
async function load(doc) {
  if (!cache.has(doc)) cache.set(doc, fetch(`/legal/${doc}.md`).then((r) => (r.ok ? r.text() : Promise.reject(new Error("Not found")))));
  return cache.get(doc).catch((e) => (cache.delete(doc), Promise.reject(e)));
}

/** /about, /support, /privacy, /terms, /guidelines and /credits. Open to everyone, signed in or not. */
export async function legalScreen(doc) {
  app.innerHTML = `<section class="screen legal">${topbar({ center: `<span class="tb-title">${esc(PAGES[doc])}</span>` })}
    <article class="card legal-doc" id="legal-doc"><p class="muted center">Loading…</p></article></section>`;
  let text;
  try {
    text = await load(doc);
  } catch {
    const el = $("#legal-doc");
    if (el) el.innerHTML = `<p class="muted center">This page couldn't be loaded. Check your connection and try again.</p>`;
    return;
  }
  const el = $("#legal-doc");
  if (!el) return;
  document.title = `${PAGES[doc]} · 6° to the pin`;
  el.innerHTML = `${POLICY.draft && LEGAL.has(doc) ? `<p class="notice small draft-note">${icon("info")}<span><b>Draft for review.</b> This policy is being finalised for the public beta and may change before it is final.</span></p>` : ""}
    ${md(text)}
    ${(RELATED[doc] ?? []).length ? `<nav class="legal-related" aria-label="Related pages">${RELATED[doc].map((d) => `<a href="/${d}" data-link>${esc(PAGES[d])}${icon("chevron-right")}</a>`).join("")}</nav>` : ""}`;
  if (doc === "credits") await photoCredits(el);
}

/** Every actor photo: who took it, under which licence, linking to its Commons page. */
async function photoCredits(el) {
  await photosReady;
  const rows = Object.entries(allPhotoCredits()).sort(([a], [b]) => a.localeCompare(b));
  if (!el.isConnected) return;
  el.insertAdjacentHTML(
    "beforeend",
    `<h3 id="photo-credits">Photo credits (${rows.length})</h3><ul class="credits-list" id="credits-list">${
      rows
        .map(
          ([name, c]) => `<li>${avatar(name, "", true)}<span><b>${esc(name)}</b>
          <small>${esc(c.photographer || "Unknown author")} · <a href="${esc(c.licenceUrl)}" target="_blank" rel="noopener">${esc(c.licence)}</a> · <a href="${esc(c.source)}" target="_blank" rel="noopener">Source</a>${c.licence.startsWith("CC") ? " · cropped" : ""}</small></span></li>`,
        )
        .join("") || '<li class="muted">No photos yet.</li>'
    }</ul>`,
  );
}

// ---------- Footer ----------
// Shown on browsing pages (Home, the Clubhouse, profiles, courses, leaderboards, these pages),
// never during a game.
const FOOTER_ON = /^\/($|clubhouse|official|leaderboards|tour|courses(\/mine|\/explore)?\/?$|profile|stats|u\/|groups\/|leagues\/|about|support|privacy|terms|guidelines|credits)/;
export function updateFooter(path) {
  let f = $("#site-footer");
  if (!f) {
    f = document.createElement("footer");
    f.id = "site-footer";
    f.className = "site-footer";
    f.innerHTML = `<nav aria-label="About and policies">${Object.entries(PAGES)
      .map(([k, label]) => `<a href="/${k}" data-link>${esc(label)}</a>`)
      .join("")}</nav><p>© ${new Date().getFullYear()} ${esc(meta.legal?.operator || "6° to the pin")}. All rights reserved.</p>`;
    $("#app").after(f);
  }
  f.hidden = !FOOTER_ON.test(path);
}

// ---------- Policy acceptance ----------
/** Links for forms: the Terms of Use and Privacy Policy, opening in a new tab so the form keeps its place. */
export const policyLinks = () =>
  `<a href="/terms" target="_blank" rel="noopener">Terms of Use</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>`;
export const acceptanceData = () => ({ terms_version: POLICY.version, privacy_version: POLICY.version });

let checked = false;
/** Signed-in players who haven't accepted the current versions (accounts made earlier, or after a change) are asked once. */
export async function checkPolicies(force = false) {
  if (!signedIn() || (checked && !force)) return;
  checked = true;
  let rows;
  try {
    rows = await rest(`policy_acceptances?select=document,version&version=eq.${encodeURIComponent(POLICY.version)}`);
  } catch {
    return;
  }
  if (new Set(rows.map((r) => r.document)).size >= 2 || document.querySelector("#modal:not([hidden])")) return;
  modal(`<h2>${icon("shield-check")} Our terms and privacy</h2>
    <p class="muted">To keep using your account, please review and accept our ${policyLinks()}. They explain how your account and data are handled, and the rules for fair play.</p>
    <p class="small muted">You can also read our <a href="/guidelines" target="_blank" rel="noopener">Community Guidelines</a>. Prefer not to accept? You can still play as a guest, or delete your account from Settings.</p>
    <div class="row"><button class="grow ghost" data-close>Not now</button><button class="grow primary" id="pol-ok">I accept</button></div>`);
  $("#pol-ok").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try {
      await rpcCall("accept_policies", { p_terms: POLICY.version, p_privacy: POLICY.version });
      modal(null);
      toast("Thanks", "good");
    } catch (err) {
      toast(err.message, "error");
      e.currentTarget.disabled = false;
    }
  });
}
