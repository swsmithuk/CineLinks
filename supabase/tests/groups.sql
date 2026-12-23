-- Groups tests: creating, inviting, admin rights, privacy, bans, links,
-- group challenges completed by verified results, shares, activity and records.
-- A owns the group; B and C are A's friends; D is a stranger; E is blocked by A.
\set ON_ERROR_STOP on
\set QUIET on
create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; raise notice 'ok  %', what; end $$;
create or replace function pg_temp.refused(stmt text, what text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then raise notice 'ok  refused: %', what; return; end;
  raise exception 'FAILED: not refused: %', what;
end $$;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', u, false); end $$;
-- Counts notifications across users (the tests read others' rows, which RLS rightly hides).
create or replace function pg_temp.notes(k text, u uuid default null, g uuid default null) returns bigint language sql security definer as $$
  select count(*) from public.notifications where kind = k and (u is null or user_id = u) and (g is null or group_id = g) $$;
grant execute on all functions in schema pg_temp to public;

\set A '''00000000-0000-0000-0000-00000000aaa1'''
\set B '''00000000-0000-0000-0000-00000000bbb1'''
\set C '''00000000-0000-0000-0000-00000000ccc1'''
\set D '''00000000-0000-0000-0000-00000000ddd1'''
\set E '''00000000-0000-0000-0000-00000000eee1'''
insert into auth.users (id, email) values (:A, 'a@example.com'), (:B, 'b@example.com'), (:C, 'c@example.com'), (:D, 'd@example.com'), (:E, 'e@example.com');
update public.profiles set username = 'ann', display_name = 'Ann' where id = :A;
update public.profiles set username = 'ben', display_name = 'Ben' where id = :B;
update public.profiles set username = 'cat', display_name = 'Cat', stats_visibility = 'private' where id = :C;
update public.profiles set username = 'dan', display_name = 'Dan' where id = :D;
update public.profiles set username = 'eve', display_name = 'Eve' where id = :E;
insert into public.friendships (requester, addressee, status) values (:A, :B, 'accepted'), (:A, :C, 'accepted'), (:A, :E, 'accepted');

set role authenticated;
-- ---------- Creating ----------
select pg_temp.as_user(:A);
select public.create_group('  Friday   Film Club ', 'popcorn') ->> 'id' as gid \gset
select pg_temp.ok((select name = 'Friday Film Club' and icon = 'popcorn' from public.leagues where id = :'gid'), 'a group has a tidied name and an icon');
select pg_temp.ok((select (g -> 0 ->> 'owner')::boolean and (g -> 0 ->> 'admin')::boolean from (select public.my_groups() -> 'groups' g) x), 'the creator owns and administers it');
select pg_temp.ok(public.create_group('Second', 'not-an-icon') ->> 'icon' = 'medal', 'unknown icons fall back to the medal');
select pg_temp.refused($$select public.create_group('ab', 'star')$$, 'names under 3 characters');
select code from public.leagues where id = :'gid' \gset

-- ---------- Privacy ----------
select pg_temp.as_user(:D);
select pg_temp.ok((select count(*) from public.leagues where id = :'gid') = 0, 'outsiders cannot read the group');
select pg_temp.refused(format('select public.group_detail(%L)', :'gid'), 'outsiders cannot open the dashboard');
select pg_temp.refused(format('select public.group_activity(%L)', :'gid'), 'outsiders cannot read the activity');
select pg_temp.ok(public.league_preview(:'code') ->> 'name' = 'Friday Film Club' and public.league_preview(:'code') -> 'id' = 'null', 'the invite link previews name and size only');
select pg_temp.refused(format('select public.invite_to_group(%L, %L)', :'gid', :B), 'only members can invite');
select pg_temp.refused(format('insert into public.league_members (league_id, user_id) values (%L, %L)', :'gid', :D), 'no direct writes');

-- ---------- Inviting friends ----------
select pg_temp.as_user(:A);
select public.invite_to_group(:'gid', :B);
select pg_temp.refused(format('select public.invite_to_group(%L, %L)', :'gid', :D), 'only friends can be invited');
select pg_temp.as_user(:B);
select pg_temp.ok(public.my_groups() -> 'invites' -> 0 ->> 'name' = 'Friday Film Club', 'the friend sees the invitation');
select pg_temp.ok(pg_temp.notes('group_invite', :B, :'gid') = 1, 'and is notified');
select pg_temp.ok(public.respond_group_invite(:'gid', true) ->> 'id' = :'gid', 'accepting joins the group');
select pg_temp.ok(public.cl_in_league(:'gid', :B) and not exists (select 1 from public.group_invites where user_id = :B), 'the invitation is used up');
select pg_temp.ok(pg_temp.notes('league_join', :A) = 1, 'the owner hears about the join');

select pg_temp.as_user(:A);
select public.invite_to_group(:'gid', :C);
select public.cancel_group_invite(:'gid', :C);
select pg_temp.ok(not exists (select 1 from public.group_invites where user_id = :C) and pg_temp.notes('group_invite', :C) = 0, 'a cancelled invitation disappears');
select public.invite_to_group(:'gid', :C);
select pg_temp.as_user(:C);
select public.respond_group_invite(:'gid', true);

-- ---------- Admin rights ----------
select pg_temp.as_user(:B);
select pg_temp.refused(format('select public.update_group(%L, %L, %L)', :'gid', 'Hijacked', 'ghost'), 'members cannot rename');
select pg_temp.refused(format('select public.remove_group_member(%L, %L)', :'gid', :C), 'members cannot remove members');
select pg_temp.refused(format('select public.reset_group_link(%L)', :'gid'), 'members cannot replace the link');
select pg_temp.refused(format('select public.set_group_admin(%L, %L, true)', :'gid', :B), 'members cannot make themselves admin');
select pg_temp.as_user(:A);
select public.set_group_admin(:'gid', :B, true);
select pg_temp.as_user(:B);
select public.update_group(:'gid', 'Film Club', 'star');
select pg_temp.ok((select name = 'Film Club' and icon = 'star' from public.leagues where id = :'gid'), 'an admin edits the group');
select pg_temp.refused(format('select public.remove_group_member(%L, %L)', :'gid', :A), 'nobody removes the owner');

-- ---------- Link replacement, removal and bans ----------
select public.reset_group_link(:'gid') as code2 \gset
select pg_temp.as_user(:D);
select pg_temp.refused(format('select public.join_league(%L)', :'code'), 'the replaced link stops working');
select pg_temp.ok(public.join_league(:'code2') ->> 'id' = :'gid', 'the new link works');
select pg_temp.as_user(:B);
select public.remove_group_member(:'gid', :D, true);
select pg_temp.ok(not public.cl_in_league(:'gid', :D) and pg_temp.notes('group_removed', :D) = 1, 'an admin removes a member, who is told');
select pg_temp.as_user(:D);
select pg_temp.refused(format('select public.join_league(%L)', :'code2'), 'a banned player cannot rejoin');
select pg_temp.as_user(:A);
select pg_temp.ok(jsonb_array_length(public.group_detail(:'gid') -> 'banned') = 1, 'admins see who is banned');
select public.unban_group_member(:'gid', :D);
select pg_temp.as_user(:B);
select pg_temp.ok(jsonb_array_length(public.group_detail(:'gid') -> 'banned') = 0, 'and can allow them back');
select pg_temp.as_user(:A);
reset role;
insert into public.blocks (blocker, blocked) values (:E, :A);
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.refused(format('select public.invite_to_group(%L, %L)', :'gid', :E), 'a player who blocked the owner cannot be invited');

-- ---------- Group challenges ----------
select pg_temp.as_user(:B);
select public.challenge_group(:'gid', 'course', '{"code":"HLLYW9","name":"Hollywood 9"}') as ch \gset
select pg_temp.ok((select count(*) from public.group_challenge_entries where challenge_id = :'ch') = 3, 'every member gets an entry');
select pg_temp.ok(pg_temp.notes('group_challenge', null, :'gid') = 2, 'the other members are notified');
select pg_temp.refused(format('select public.challenge_group(%L, %L, %L)', :'gid', 'course', '{"code":"bad"}'), 'payloads are validated');
reset role;
select public.record_game(:A, '{"attempt_key":"g-a1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":41,"par":45,"completed":true,"competitive":true}');
select public.record_game(:B, '{"attempt_key":"g-b1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":39,"par":45,"completed":true,"competitive":true}');
select public.record_game(:D, '{"attempt_key":"g-d1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":30,"par":45,"completed":true,"competitive":true}');
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok((select status from public.group_challenges where id = :'ch') = 'open'
  and (select count(*) from public.group_challenge_entries where challenge_id = :'ch' and game_id is not null) = 2, 'verified results fill entries; outsiders never count');
select pg_temp.ok((select count(*) from jsonb_array_elements(public.group_detail(:'gid') -> 'challenges' -> 0 -> 'entries') e where e -> 'result' = 'null') = 1, 'the dashboard shows who is still to play');
reset role;
select public.record_game(:C, '{"attempt_key":"g-c1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":44,"par":45,"completed":true,"competitive":true}');
set role authenticated;
select pg_temp.ok((select status from public.group_challenges where id = :'ch') = 'completed', 'the last entry completes the challenge');
select pg_temp.ok(pg_temp.notes('group_done', null, :'gid') = 3, 'everyone hears it is complete');
select pg_temp.ok((public.group_detail(:'gid') -> 'stats' -> 'challenge_wins' -> 'who' ->> 'username') = 'ben', 'records: the best entry wins the challenge');
select pg_temp.as_user(:C);
select pg_temp.refused(format('select public.cancel_group_challenge(%L)', :'ch'), 'only the sender or an admin cancels, and only open challenges');

-- ---------- Shares and activity ----------
select pg_temp.as_user(:A);
select public.share_to_group(:'gid', 'course', 'HLLYW9');
select pg_temp.refused(format('select public.share_to_group(%L, %L, %L)', :'gid', 'course', 'ZZZZZZ'), 'only a result the player really has');
select pg_temp.as_user(:B);
select pg_temp.ok((select count(*) from jsonb_array_elements(public.group_activity(:'gid')) e where e ->> 'kind' = 'share' and (e -> 'data' ->> 'strokes')::int = 41) = 1,
  'a shared result shows its verified score');
select pg_temp.ok(not (public.group_activity(:'gid')::text ~ 'route'), 'never a route');
reset role;
insert into public.player_achievements (user_id, achievement, source) values (:C, 'first_round', 'server'), (:A, 'first_round', 'server') on conflict do nothing;
set role authenticated;
select pg_temp.as_user(:B);
select pg_temp.ok((select count(*) from jsonb_array_elements(public.group_activity(:'gid')) e where e ->> 'kind' = 'achievement' and e -> 'who' ->> 'username' = 'cat') = 0
  and (select count(*) from jsonb_array_elements(public.group_activity(:'gid')) e where e ->> 'kind' = 'achievement' and e -> 'who' ->> 'username' = 'ann') > 0,
  'trophies follow each player''s stats privacy');
select pg_temp.ok(public.leaderboard('course', 'HLLYW9', 'league:' || :'gid') -> 'rows' -> 0 ->> 'username' = 'ben', 'group-scoped boards rank members only');
select pg_temp.ok(not (public.group_detail(:'gid')::text ~ '@example'), 'no email addresses anywhere');

-- ---------- Reports and leaving ----------
select public.report_group(:'gid', 'name', 'test');
select pg_temp.refused('select * from public.reports', 'reports stay private');
reset role;
select pg_temp.ok(exists (select 1 from public.reports where group_id = :'gid'), 'members can report a group');
set role authenticated;
select pg_temp.as_user(:A);
select public.leave_league(:'gid');
select pg_temp.ok((select count(*) from public.leagues where id = :'gid') = 0, 'after leaving, the group is private again');
select pg_temp.as_user(:B);
select pg_temp.ok((select owner from public.leagues where id = :'gid') = :B, 'the owner leaving hands the group to an admin');
select pg_temp.as_user(:B);
select public.leave_league(:'gid');
select pg_temp.as_user(:C);
select public.leave_league(:'gid');
select pg_temp.ok(not exists (select 1 from public.leagues where id = :'gid'), 'the last member out closes the group');
\echo groups: all passed
