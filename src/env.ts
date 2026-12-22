import type { GameRoom } from "./room";
import type { Limiter } from "./limiter";
import type { CourseBook } from "./coursebook";
import type { ConnectionAtlas } from "./atlas";
import type { CourseDirectory } from "./directory";

export interface Env {
  ROOMS: DurableObjectNamespace<GameRoom>;
  LIMITER: DurableObjectNamespace<Limiter>;
  COURSES: DurableObjectNamespace<CourseBook>;
  ATLAS: DurableObjectNamespace<ConnectionAtlas>;
  DIRECTORY: DurableObjectNamespace<CourseDirectory>;
  /** Optional secret (wrangler secret put ADMIN_TOKEN) for database maintenance. Unset = maintenance API off. */
  ADMIN_TOKEN?: string;
  /** Supabase project URL and publishable key (public; wrangler.jsonc vars). */
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  /** Supabase secret key: a Worker secret, never in code. Unset = accounts off (guest play only). */
  SUPABASE_SECRET_KEY?: string;
  /** Sign-in providers configured in Supabase, besides e-mail: "google", "apple" (comma-separated). */
  AUTH_PROVIDERS?: string;
}
