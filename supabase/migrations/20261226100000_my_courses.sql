-- My Courses as a personal library, kept in step across a player's devices.
-- Adds favourites, last played and who sent a course to saved_courses, and a
-- "played" role for courses the player played without being sent them.
-- Removing a course from My Courses deletes only this row: never the course
-- or anyone's results. Row-level security is unchanged (own rows only).
alter table public.saved_courses add column if not exists favourite boolean not null default false;
alter table public.saved_courses add column if not exists last_played_at timestamptz;
alter table public.saved_courses add column if not exists plays integer not null default 0 check (plays between 0 and 100000);
alter table public.saved_courses add column if not exists from_username text check (from_username ~ '^[a-z0-9_]{3,20}$');
alter table public.saved_courses drop constraint if exists saved_courses_role_check;
alter table public.saved_courses add constraint saved_courses_role_check check (role in ('created', 'invited', 'played'));
