/**
 * The Daily Screen Test API. Today's puzzle (photo address, scrambled board and four names), checked
 * solutions and the identification question. The actor's name never leaves the Worker until the
 * player has sent a solved round and named them (or asked for the answer). Photo files have random
 * ids, so their addresses say nothing. Player Points are awarded in Supabase, once per player and day (Easy 5, Standard 10, Expert 20, a harder
 * size earning only the difference, and 5 for naming the actor first time: at most 25).
 */
import data from "../data/screen-test.json";
import { accountsOn, authUser, rpc } from "./accounts";
import type { Env } from "./env";
import { isStSize, ST_POINTS, stChoices, stNextAt, stNumber, stPhotoIndex, stReplay, stScramble } from "./engine/screentest";

type Photo = { id: string; name: string; g?: string; photographer: string; licence: string; licenceUrl: string; source: string; attribution: string };
const POOL = (data as { photos: Photo[] }).photos;
/** The schedule's pool size: fixed once published, so earlier days never change. */
const SIZE = (data as { schedule?: { size: number } }).schedule?.size ?? POOL.length;

export function stPuzzle(n: number) {
  const i = stPhotoIndex(n, SIZE);
  return { photo: POOL[i], index: i, choices: stChoices(n, POOL.slice(0, SIZE), i) };
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });
const credit = (p: Photo, full: boolean) => ({
  photographer: p.photographer, licence: p.licence, licenceUrl: p.licenceUrl, ...(full ? { source: p.source, attribution: p.attribution } : {}),
});

export async function screenTestApi(req: Request, env: Env, sub: string | undefined): Promise<Response> {
  const now = Date.now();
  const today = stNumber(now);
  if (!sub && req.method === "GET") {
    const { photo, choices } = stPuzzle(today);
    return json(
      // One actor, three boards: Easy (3 × 3), Standard (4 × 4) and Expert (5 × 5). `board` stays the 5 × 5 one for older pages.
      { number: today, nextAt: stNextAt(now), photo: `/img/st/${photo.id}.webp`, boards: { 3: stScramble(today, 3), 4: stScramble(today, 4), 5: stScramble(today, 5) }, board: stScramble(today, 5), choices, credit: credit(photo, false), points: ST_POINTS },
      200,
      { "cache-control": "public, max-age=60" },
    );
  }
  if (req.method !== "POST" || (sub !== "solve" && sub !== "guess")) return json({ error: "Not found" }, 404);
  const body = (await req.json().catch(() => null)) as { number?: number; size?: number; moves?: string; ms?: number; choice?: string; reveal?: boolean } | null;
  const size = body?.size === undefined ? 5 : Number(body.size); // older pages sent 5 × 5 rounds without a size
  if (!isStSize(size)) return json({ error: "Choose Easy, Standard or Expert." }, 400);
  const n = Number(body?.number);
  // Today's puzzle, or yesterday's for a round that ran past midnight.
  if (!Number.isInteger(n) || n < Math.max(1, today - 1) || n > today) return json({ error: "That Screen Test is closed." }, 400);
  const moves = String(body?.moves ?? "");
  if (moves.length > 20000) return json({ error: "Too many moves." }, 400);
  const r = stReplay(n, moves, size);
  if (!r.valid || !r.solved) return json({ error: "That isn't a solved puzzle." }, 400);
  const user = accountsOn(env) ? await authUser(env, req).catch(() => null) : null;
  const { photo, choices } = stPuzzle(n);

  if (sub === "solve") {
    // Active solving time is measured on the device: kept within plausible bounds.
    const ms = Math.min(Math.max(Math.round(Number(body?.ms) || 0), r.count * 80), 86_400_000);
    if (!user) return json({ solved: true, size, moves: r.count, ms, guest: true });
    const res = await rpc<Record<string, unknown>>(env, "cl_st_complete", { p_user: user.id, p_number: n, p_moves: r.count, p_ms: ms, p_progress: moves, p_size: size }).catch(() => null);
    return json({ solved: true, size, moves: r.count, ms, ...(res ?? { unsaved: true }) });
  }

  // guess: one of the four names, or reveal the answer.
  const reveal = body?.reveal === true;
  const choice = String(body?.choice ?? "");
  if (!reveal && !choices.includes(choice)) return json({ error: "Choose one of the four names." }, 400);
  const correct = !reveal && choice === photo.name;
  let res: Record<string, unknown> | null = null;
  if (user) res = await rpc<Record<string, unknown>>(env, "cl_st_guess", { p_user: user.id, p_number: n, p_correct: correct, p_reveal: reveal }).catch(() => null);
  return json({ correct, ...(correct || reveal ? { name: photo.name, credit: credit(photo, true) } : {}), ...(res ?? {}) });
}
