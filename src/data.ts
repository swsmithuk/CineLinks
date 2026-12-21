import actorsCsv from "../data/actors.csv";
import categoryTags from "../data/actor-categories.json";
import { parseActorsCsv } from "./engine/actors";
import { categoryOptions, withTags } from "./engine/categories";

const parsed = parseActorsCsv(actorsCsv);
if (parsed.errors.length) console.warn(`actors.csv: skipped ${parsed.errors.length} bad rows`, parsed.errors.slice(0, 5));

/** The curated actor list used to build courses. Edit data/actors.csv to change it. */
export const ACTORS = withTags(parsed.actors, categoryTags as Record<string, string[]>);

/** Actor categories with enough actors to play. */
export const CATEGORY_OPTIONS = categoryOptions(ACTORS);

/** Names only, for autocomplete in the browser. */
export const ACTOR_NAMES = ACTORS.map((a) => a.name).sort((a, b) => a.localeCompare(b));
