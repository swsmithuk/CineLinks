// The live connection to a game room. The server is the authority on game
// state: this module keeps the latest view it sent and forwards actions.
import { $, api, app, banner, esc, navigate, store, toast } from "./core.js";

export const room = {
  code: null,
  session: null,
  ws: null,
  view: null,
  offset: 0,
  retries: 0,
  everOpened: false,
  closing: false,
  removed: false,
  reconnectTimer: null,
  pingTimer: null,
  screenKey: null,
  autoStarted: false,
};

/** Set by room.js: draws the screen for the latest state. */
const hooks = { render: () => {}, gone: () => {} };
export const setRoomHooks = (h) => Object.assign(hooks, h);

export const now = () => Date.now() + room.offset;
export const nameOf = (id) => room.view?.players.find((p) => p.id === id)?.name ?? "Former player";

export function saveSession(code, r) {
  store.set("session:" + code, { code, pid: r.playerId, token: r.token, name: r.name, at: Date.now() });
}

export function leaveRoom() {
  if (!room.code) return;
  room.closing = true;
  clearTimeout(room.reconnectTimer);
  clearInterval(room.pingTimer);
  try {
    room.ws?.close(1000, "Left");
  } catch {}
  Object.assign(room, { code: null, session: null, ws: null, view: null, screenKey: null, retries: 0, everOpened: false, removed: false });
  banner(null);
}

export function enterRoom(code) {
  const session = store.get("session:" + code);
  if (!session) return navigate(`/join/${code}`, true);
  if (room.code === code && room.view) return hooks.render(true);
  leaveRoom();
  Object.assign(room, { code, session, closing: false, autoStarted: false });
  store.set("session:" + code, { ...session, at: Date.now() });
  app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Rejoining room ${esc(code)}…</div>`;
  connect();
}

function connect() {
  if (!room.code) return;
  const { pid, token } = room.session;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(
    `${proto}://${location.host}/api/rooms/${room.code}/ws?pid=${encodeURIComponent(pid)}&token=${encodeURIComponent(token)}`,
  );
  room.ws = ws;
  room.closing = false;
  ws.onopen = () => {
    room.retries = 0;
    room.everOpened = true;
    banner(null);
    clearInterval(room.pingTimer);
    room.pingTimer = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25_000);
  };
  ws.onmessage = (e) => {
    if (e.data === "pong") return;
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (msg.type === "state") {
      room.view = msg;
      room.offset = msg.serverNow - Date.now();
      hooks.render(false);
    } else if (msg.type === "error") toast(msg.message, "error");
    else if (msg.type === "removed") room.removed = true;
  };
  ws.onclose = (e) => {
    clearInterval(room.pingTimer);
    if (room.closing || room.ws !== ws) return;
    const code = room.code;
    if (e.code === 4003 || room.removed) {
      store.del("session:" + code);
      leaveRoom();
      return hooks.gone("removed", code);
    }
    if (e.code === 4004) {
      store.del("session:" + code);
      leaveRoom();
      return hooks.gone("expired", code);
    }
    room.retries++;
    if (!room.everOpened && room.retries >= 3) return checkRoomAfterFailure();
    banner("Connection lost. Reconnecting…");
    room.reconnectTimer = setTimeout(connect, Math.min(10_000, 500 * 2 ** room.retries));
  };
}

async function checkRoomAfterFailure() {
  const code = room.code;
  try {
    await api(`/api/rooms/${code}`);
    room.reconnectTimer = setTimeout(connect, 5000);
    banner("Can't reach the game. Still trying…");
  } catch (err) {
    if (err.status === 404) {
      store.del("session:" + code);
      leaveRoom();
      hooks.gone("missing", code);
    } else {
      room.reconnectTimer = setTimeout(connect, 5000);
      banner("You appear to be offline. Retrying…");
    }
  }
}

// Phones drop sockets when the screen locks: reconnect as soon as we're back.
function revive() {
  if (room.code && room.ws && room.ws.readyState > 1) {
    clearTimeout(room.reconnectTimer);
    connect();
  }
}
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && revive());
window.addEventListener("online", revive);

export function send(msg) {
  if (room.ws?.readyState === 1) room.ws.send(JSON.stringify(msg));
  else toast("Reconnecting… try again in a moment", "error");
}

export function messageScreen(title, text, actions = `<a class="btn primary block" href="/" data-link>Back to home</a>`, icon = "🎬") {
  app.innerHTML = `<section class="screen">
    <header class="topbar"><a href="/" data-link class="brand"><img src="/img/mark.webp" alt="" width="36" height="36"><span class="wordmark"><span class="cine">Cine</span><span class="links">Links</span></span></a></header>
    <div class="card center state-card"><div class="state-icon" aria-hidden="true">${icon}</div><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
    <div class="stack">${actions}</div></div></section>`;
}
export { $ };
