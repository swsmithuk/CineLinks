import type { GameRoom } from "./room";
import type { Limiter } from "./limiter";
import type { CourseBook } from "./coursebook";
import type { ConnectionAtlas } from "./atlas";

export interface Env {
  ROOMS: DurableObjectNamespace<GameRoom>;
  LIMITER: DurableObjectNamespace<Limiter>;
  COURSES: DurableObjectNamespace<CourseBook>;
  ATLAS: DurableObjectNamespace<ConnectionAtlas>;
  /** Optional secret (wrangler secret put ADMIN_TOKEN) for database maintenance. Unset = maintenance API off. */
  ADMIN_TOKEN?: string;
}
