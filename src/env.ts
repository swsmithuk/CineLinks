import type { GameRoom } from "./room";
import type { Limiter } from "./limiter";

export interface Env {
  ROOMS: DurableObjectNamespace<GameRoom>;
  LIMITER: DurableObjectNamespace<Limiter>;
  ASSETS: Fetcher;
}
