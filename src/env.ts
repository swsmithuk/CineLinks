import type { GameRoom } from "./room";
import type { Limiter } from "./limiter";
import type { CourseBook } from "./coursebook";

export interface Env {
  ROOMS: DurableObjectNamespace<GameRoom>;
  LIMITER: DurableObjectNamespace<Limiter>;
  COURSES: DurableObjectNamespace<CourseBook>;
}
