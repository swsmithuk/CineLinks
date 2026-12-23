// The golf scorecard, portrait style: one row per hole, then hole, par and a
// column per player. Hole and par stay put while player columns scroll
// sideways. 18-hole rounds get Front 9 / Back 9 tabs (plain radio buttons,
// so no script is needed). The same card is used during play, after each
// hole, on the final screen and in the tutorial.
import { esc, parClass, toPar } from "./core.js";

let uid = 0;
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 >> 3) ^ 1 && n % 10] || "th");

const MARK_NAME = { ace: "hole in one", eagle: "eagle or better", birdie: "birdie", par: "par", bogey: "bogey", dbl: "double bogey or worse" };

/** A score drawn the golf way: circles under par, squares over. Shapes, not only colour. */
export function golfMark(n, par) {
  if (n === null || n === undefined) return "";
  if (par === null || par === undefined) return `<span class="gm">${n}</span>`;
  const d = n - par;
  const cls = n === 1 ? "ace" : d <= -2 ? "eagle" : d === -1 ? "birdie" : d === 0 ? "par" : d === 1 ? "bogey" : "dbl";
  return `<span class="gm ${cls}"><span class="sr-only">${MARK_NAME[cls]}: </span>${n}</span>`;
}

/**
 * players: [{ name, rank, holes: [strokes|null…], strokes, toPar, me }]
 * holes:   [{ number, par }] for the holes played or in play
 * pars:    every hole's par, when known, so the whole card shows par from the first hole
 */
export function scorecard({ total, coursePar, holes, pars = null, players, current = null, showPositions = true }) {
  const par = new Map(pars ? pars.map((p, i) => [i + 1, p]) : holes.map((h) => [h.number, h.par]));
  const solo = players.length === 1;
  const id = `sc${++uid}`;
  const split = total > 9;
  const backFirst = split && current > 9;

  const has = (v) => v !== null && v !== undefined;
  const diff = (d) => `<span class="${parClass(d)}">${toPar(d)}</span>`;

  // Each player has two columns: strokes, and the difference from par.
  const head = `<thead><tr><th scope="col" rowspan="2" class="c-hole">Hole</th><th scope="col" rowspan="2" class="c-par">Par</th>${players
    .map(
      (p) => `<th scope="colgroup" colspan="2" class="c-pl${p.me ? " me" : ""}">${
        solo ? "You" : `${showPositions ? `<span class="pos">${ordinal(p.rank)}</span>` : ""}<span class="pl-name">${esc(p.name)}</span>`
      }</th>`,
    )
    .join("")}</tr><tr class="sc-sub-head">${players
    .map((p) => `<th scope="col" class="c-st${p.me ? " me" : ""}">Score</th><th scope="col" class="c-vs${p.me ? " me" : ""}">+/−</th>`)
    .join("")}</tr></thead>`;

  const cells = (p, strokes, vsPar, mark = false) =>
    `<td class="c-st${p.me ? " me" : ""}">${has(strokes) ? (mark ? golfMark(strokes, mark) : strokes) : ""}</td>` +
    `<td class="c-vs${p.me ? " me" : ""}">${has(vsPar) ? diff(vsPar) : ""}</td>`;

  const rows = (a, b) =>
    range(a, b)
      .map((n) => {
        const hp = par.get(n);
        // Holes nobody has reached are dimmed: par shown, score cells blank.
        const reached = n === current || players.some((p) => has(p.holes[n - 1]));
        return `<tr class="${n === current ? "cur" : ""}${reached ? "" : " future"}">
          <th scope="row" class="c-hole">${n}${n === current ? '<span class="sr-only"> (current hole)</span>' : ""}</th>
          <td class="c-par">${hp ?? ""}</td>
          ${players
            .map((p) => {
              const st = p.holes[n - 1];
              return cells(p, st, has(st) && has(hp) ? st - hp : null, has(hp) ? hp : null);
            })
            .join("")}</tr>`;
      })
      .join("");

  /** Strokes and difference from par over the holes a player has played in a stretch. */
  const sums = (p, a, b) => {
    const played = range(a, b).filter((n) => has(p.holes[n - 1]));
    if (!played.length) return [null, null];
    return [played.reduce((t, n) => t + p.holes[n - 1], 0), played.reduce((t, n) => t + p.holes[n - 1] - (par.get(n) || 0), 0)];
  };

  const subtotal = (a, b, label) => {
    const parSum = range(a, b).reduce((t, n) => t + (par.get(n) || 0), 0);
    return `<tr class="sub"><th scope="row" class="c-hole">${label}</th><td class="c-par">${parSum || ""}</td>${players
      .map((p) => cells(p, ...sums(p, a, b)))
      .join("")}</tr>`;
  };

  const body = split
    ? `<tbody class="nine front">${rows(1, 9)}${subtotal(1, 9, "Out")}</tbody><tbody class="nine back">${rows(10, total)}${subtotal(10, total, "In")}</tbody>`
    : `<tbody>${rows(1, total)}</tbody>`;

  // Total: the whole course's par, and a player's total only once they've played every hole.
  // Until then a "Played" row gives strokes and score against the par of the holes completed.
  const complete = (p) => range(1, total).every((n) => has(p.holes[n - 1]));
  const allDone = players.every(complete);
  const anyPlayed = players.some((p) => p.holes.some(has));
  const me = players.find((p) => p.me) ?? players[0];
  const playedPar = range(1, total).filter((n) => has(me?.holes[n - 1])).reduce((t, n) => t + (par.get(n) || 0), 0);
  const playedRow =
    !allDone && anyPlayed
      ? `<tr class="played"><th scope="row" class="c-hole">Played</th><td class="c-par">${playedPar || ""}</td>${players.map((p) => cells(p, ...sums(p, 1, total))).join("")}</tr>`
      : "";
  const foot = `<tfoot>${playedRow}
    <tr class="tot"><th scope="row" class="c-hole">Total</th><td class="c-par">${coursePar}</td>${players
      .map((p) => (complete(p) ? cells(p, ...sums(p, 1, total)) : cells(p, null, null)))
      .join("")}</tr></tfoot>`;

  const tabs = split
    ? `<input type="radio" class="sc-tab f" name="${id}" id="${id}-f" ${backFirst ? "" : "checked"}>
       <input type="radio" class="sc-tab b" name="${id}" id="${id}-b" ${backFirst ? "checked" : ""}>
       <div class="sc-tabs" role="presentation"><label for="${id}-f" class="f">Front 9</label><label for="${id}-b" class="b">Back 9</label></div>`
    : "";

  return `<div class="scorecard${solo ? " solo" : ""}">
    <div class="sc-head"><img src="/img/mark.webp" alt="" width="24" height="24"><span>Scorecard</span><span class="sc-meta">${total} holes · Par ${coursePar}</span></div>
    ${tabs}
    <div class="sc-wrap"><table class="sc-table">${head}${body}${foot}</table></div>
    <div class="sc-legend" aria-hidden="true"><span><span class="gm ace">1</span>Hole in one</span><span><span class="gm eagle">3</span>Eagle+</span><span><span class="gm birdie">4</span>Birdie</span><span><span class="gm bogey">6</span>Bogey</span><span><span class="gm dbl">7</span>Double+</span></div>
  </div>`;
}

/** The scorecard for a game room's current state. */
export function roomScorecard(v) {
  return scorecard({
    total: v.room.totalHoles,
    coursePar: v.room.coursePar,
    holes: v.holes,
    pars: v.room.pars ?? null,
    current: v.room.phase === "finished" ? null : v.current?.number,
    showPositions: !v.room.solo,
    players: v.leaderboard.map((r) => ({ ...r, me: r.id === v.you.id })),
  });
}
