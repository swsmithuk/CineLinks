/**
 * Golf Match Play for two players. Each hole is won by the lower stroke
 * count (1 point) or halved (½ point each). Strokes are exactly those of
 * stroke play, so an incomplete hole counts as the incomplete penalty:
 * any completed route beats it, and two incomplete holes are halved.
 *
 * The match is decided once the leader is more holes up than there are
 * holes left ("3 & 2": three up with two to play). The remaining holes are
 * still played, for the scorecard and records, but cannot change the
 * result. All square after the last hole: the match is halved (a draw).
 */
export interface MatchPlayer {
  id: string;
  name: string;
}
export interface MatchHole {
  number: number;
  /** Who won the hole, or "halved". */
  winner: string | "halved";
  strokes: Record<string, number>;
}
export interface MatchState {
  players: [MatchPlayer, MatchPlayer];
  holes: MatchHole[];
  points: Record<string, number>;
  won: Record<string, number>;
  halved: number;
  played: number;
  remaining: number;
  /** The player ahead and by how many holes, or null when all square. */
  lead: { id: string; by: number } | null;
  /** "2 up", "All square", "Dormie 2". */
  status: string;
  /** Set once the result can no longer change. winner null: the match is halved. */
  result: { winner: string | null; text: string; decidedAt: number } | null;
}

/** One hole's strokes per player, or null for a hole not yet closed. */
export type HoleStrokes = Record<string, number> | null;

export function matchState(players: [MatchPlayer, MatchPlayer], byHole: HoleStrokes[], total: number): MatchState {
  const [a, b] = players;
  const points = { [a.id]: 0, [b.id]: 0 };
  const won = { [a.id]: 0, [b.id]: 0 };
  const holes: MatchHole[] = [];
  let halved = 0;
  let result: MatchState["result"] = null;
  byHole.forEach((strokes, i) => {
    if (!strokes || strokes[a.id] === undefined || strokes[b.id] === undefined) return;
    const sa = strokes[a.id];
    const sb = strokes[b.id];
    const winner = sa === sb ? "halved" : sa < sb ? a.id : b.id;
    if (winner === "halved") {
      halved++;
      points[a.id] += 0.5;
      points[b.id] += 0.5;
    } else {
      won[winner]++;
      points[winner] += 1;
    }
    holes.push({ number: i + 1, winner, strokes: { [a.id]: sa, [b.id]: sb } });
    // The first moment the lead exceeds the holes left decides the match.
    const played = holes.length;
    const diff = won[a.id] - won[b.id];
    const left = total - played;
    if (!result && Math.abs(diff) > left) {
      const w = diff > 0 ? a : b;
      result = { winner: w.id, text: left ? `${w.name} wins ${Math.abs(diff)} & ${left}` : `${w.name} wins ${Math.abs(diff)} up`, decidedAt: i + 1 };
    }
  });
  const played = holes.length;
  const remaining = Math.max(0, total - played);
  const diff = won[a.id] - won[b.id];
  const lead = diff === 0 ? null : { id: diff > 0 ? a.id : b.id, by: Math.abs(diff) };
  if (!result && played >= total && diff === 0) result = { winner: null, text: "Match halved", decidedAt: played };
  const leaderName = lead ? (lead.id === a.id ? a.name : b.name) : "";
  const status = !lead
    ? "All square"
    : remaining > 0 && lead.by === remaining && !result
      ? `${leaderName} dormie ${lead.by}`
      : `${leaderName} ${lead.by} up`;
  return { players, holes, points, won, halved, played, remaining, lead, status, result };
}
