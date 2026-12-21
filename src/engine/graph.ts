/**
 * The actor–movie graph built from players' routes, and the shortest known
 * route between two actors. Actors and movies are nodes; an actor is
 * joined to every movie players have placed them in. One stroke is one
 * hop from an actor, through a shared movie, to another actor.
 *
 * Because the graph is built from credits (actor in movie) rather than
 * whole routes, it can join connections from unrelated games into routes
 * nobody has played. It only knows what players have submitted, so its
 * answer is the shortest *known* route, never a proven shortest route.
 */

export interface PathStep {
  movie: number;
  actor: number;
}

export class CreditGraph {
  private actorMovies = new Map<number, Set<number>>();
  private movieActors = new Map<number, Set<number>>();

  add(actor: number, movie: number) {
    let a = this.actorMovies.get(actor);
    if (!a) this.actorMovies.set(actor, (a = new Set()));
    a.add(movie);
    let m = this.movieActors.get(movie);
    if (!m) this.movieActors.set(movie, (m = new Set()));
    m.add(actor);
  }

  remove(actor: number, movie: number) {
    this.actorMovies.get(actor)?.delete(movie);
    this.movieActors.get(movie)?.delete(actor);
  }

  has(actor: number) {
    return (this.actorMovies.get(actor)?.size ?? 0) > 0;
  }

  get size() {
    let n = 0;
    for (const s of this.actorMovies.values()) n += s.size;
    return n;
  }

  /** Movies an actor is known to be in; used for analysis. */
  degree(actor: number) {
    return this.actorMovies.get(actor)?.size ?? 0;
  }

  /**
   * Bidirectional breadth-first search, expanding the smaller side a whole
   * level at a time. The first meeting found is a shortest path, because
   * every shorter combination of levels was already checked.
   */
  shortest(from: number, to: number, maxStrokes = 10): PathStep[] | null {
    if (from === to) return [];
    if (!this.has(from) || !this.has(to)) return null;
    type Via = { prev: number; movie: number } | null;
    const fwd = new Map<number, Via>([[from, null]]);
    const back = new Map<number, Via>([[to, null]]);
    let fFront = [from];
    let bFront = [to];
    let depth = 0;
    while (fFront.length && bFront.length && depth < maxStrokes) {
      const forward = fFront.length <= bFront.length;
      const [front, seen, other] = forward ? [fFront, fwd, back] : [bFront, back, fwd];
      const next: number[] = [];
      let meet: number | null = null;
      outer: for (const x of front) {
        for (const m of this.actorMovies.get(x) ?? []) {
          for (const y of this.movieActors.get(m) ?? []) {
            if (seen.has(y)) continue;
            seen.set(y, { prev: x, movie: m });
            if (other.has(y)) {
              meet = y;
              break outer;
            }
            next.push(y);
          }
        }
      }
      depth += 1;
      if (meet !== null) return this.build(meet, fwd, back);
      if (forward) fFront = next;
      else bFront = next;
    }
    return null;
  }

  private build(
    meet: number,
    fwd: Map<number, { prev: number; movie: number } | null>,
    back: Map<number, { prev: number; movie: number } | null>,
  ): PathStep[] {
    const head: PathStep[] = [];
    for (let n = meet, v = fwd.get(n); v; n = v.prev, v = fwd.get(n)) head.unshift({ movie: v.movie, actor: n });
    const tail: PathStep[] = [];
    for (let n = meet, v = back.get(n); v; n = v.prev, v = back.get(n)) tail.push({ movie: v.movie, actor: v.prev });
    return [...head, ...tail];
  }
}
