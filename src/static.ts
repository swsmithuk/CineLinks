/**
 * Serves the web app from files bundled into the Worker
 * (see scripts/embed-static.mjs). Unknown paths without a file extension
 * get index.html, so links like /room/ABCDE work in a single-page app.
 */
import { FILES } from "./static.generated";

/** The page may also call Supabase (sign-in and the player's own records) when accounts are on. */
export const csp = (extraConnect = "") =>
  `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'${extraConnect ? " " + extraConnect : ""}; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
const PAGE_HEADERS: Record<string, string> = {
  "content-security-policy": csp(),
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

const decoded = new Map<string, Uint8Array>();
function bodyOf(path: string): string | Uint8Array {
  const f = FILES[path];
  if (!f.base64) return f.body;
  let bytes = decoded.get(path);
  if (!bytes) {
    const bin = atob(f.body);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    decoded.set(path, bytes);
  }
  return bytes;
}

/** Link preview text for a shared page; worked out by the Worker from checked data only. */
export interface Preview {
  title: string;
  description: string;
}
const escAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** index.html with this link's preview: title, description and an absolute image URL for social apps. */
function withPreview(html: string, url: URL, p: Preview | null): string {
  const img = `${url.origin}/img/og.jpg`;
  let out = html.replace(/content="\/img\/og\.jpg(\?v=[0-9a-f]+)?"/, (_m, v = "") => `content="${img}${v}"`);
  out = out.replace("</head>", `  <meta property="og:url" content="${escAttr(url.origin + url.pathname)}">\n  <meta name="twitter:card" content="summary_large_image">\n</head>`);
  if (!p) return out;
  return out
    .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escAttr(p.title)}">`)
    .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escAttr(p.description)}">`);
}

export function serveStatic(req: Request, url: URL, preview: Preview | null = null, connect = ""): Response {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  let path = url.pathname === "/" ? "/index.html" : url.pathname;
  let file = FILES[path];
  if (!file && !/\.[a-z0-9]+$/i.test(path)) {
    path = "/index.html";
    file = FILES[path];
  }
  if (!file) return new Response("Not found", { status: 404, headers: PAGE_HEADERS });

  const headers = new Headers(PAGE_HEADERS);
  if (connect) headers.set("content-security-policy", csp(connect));
  headers.set("content-type", file.type);
  headers.set("etag", file.etag);
  // The page, scripts and styles are always revalidated (cheap, thanks to
  // the ETag) so a deploy never mixes old and new script modules. Images
  // and fonts may be cached for a day.
  headers.set("cache-control", file.base64 ? "public, max-age=86400" : "no-cache");
  if (path === "/index.html") {
    // The page carries this link's preview, so its ETag depends on the preview too.
    // So do its headers: turning accounts on changes the page's security policy.
    const extra = (preview ? preview.title + preview.description : "") + connect;
    const tag = extra ? `${file.etag.slice(0, -1)}-${hashOf(extra)}"` : file.etag;
    headers.set("etag", tag);
    if (req.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers });
    return new Response(req.method === "HEAD" ? null : withPreview(String(bodyOf(path)), url, preview), { headers });
  }
  if (req.headers.get("if-none-match") === file.etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : bodyOf(path), { headers });
}

function hashOf(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
