/**
 * Serves the web app from files bundled into the Worker
 * (see scripts/embed-static.mjs). Unknown paths without a file extension
 * get index.html, so links like /room/ABCDE work in a single-page app.
 */
import { FILES } from "./static.generated";

const PAGE_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export function serveStatic(req: Request, url: URL): Response {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  let path = url.pathname === "/" ? "/index.html" : url.pathname;
  let file = FILES[path];
  if (!file && !/\.[a-z0-9]+$/i.test(path)) {
    path = "/index.html";
    file = FILES[path];
  }
  if (!file) return new Response("Not found", { status: 404, headers: PAGE_HEADERS });

  const headers = new Headers(PAGE_HEADERS);
  headers.set("content-type", file.type);
  headers.set("etag", file.etag);
  // The page itself is always revalidated so a deploy shows up straight
  // away; scripts and styles may be cached briefly.
  headers.set("cache-control", path === "/index.html" ? "no-cache" : "public, max-age=300, must-revalidate");
  if (req.headers.get("if-none-match") === file.etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : file.body, { headers });
}
