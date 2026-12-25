-- Referrals (+25 referrer, +10 new player, four a week, abuse refused) and group milestones
-- (3, 5 and 10 active members: +25, +25, +50, once per creator ever).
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
create or replace function pg_temp.sum(u uuid, r text) returns integer language sql as $$
  select coalesce(sum(amount), 0)::integer from public.pp_events where user_id = u and reason = r $$;
create or replace function pg_temp.signup(email text, code text, confirmed boolean default true) returns uuid language sql as $$
  insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values (email, jsonb_build_object('ref', code), case when confirmed then now() end) returning id $$;
create or replace function pg_temp.status(u uuid) returns text language sql as $$ select status || coalesce(':' || note, '') from public.referrals where referee = u $$;
grant execute on all functions in schema pg_temp to public;

\set R '''00000000-0000-0000-0000-0000000fa001'''
insert into auth.users (id, email) values (:R, 'Ref.Erer+games@gmail.com');
select ref_code as code from public.profiles where id = :R \gset
select pg_temp.ok(:'code' ~ '^[A-HJ-NP-Z2-9]{8}$' and (select count(distinct ref_code) = count(*) from public.profiles), 'every player has a unique referral code');
select pg_temp.ok(public.cl_email_norm('Ref.Erer+games@GMAIL.com') = 'referer@gmail.com' and public.cl_email_norm('a.b+x@example.com') = 'a.b@example.com', 'addresses compare as one mailbox');

-- Attribution survives verification: recorded at sign-up, rewarded once the address is verified.
select pg_temp.signup('new1@example.com', :'code', false) as n1 \gset
select pg_temp.ok(pg_temp.status(:'n1') = 'pending' and pg_temp.sum(:R, 'referral') = 0, 'unverified: pending, nothing awarded');
update auth.users set email_confirmed_at = now() where id = :'n1';
select pg_temp.ok(pg_temp.status(:'n1') = 'rewarded' and pg_temp.sum(:R, 'referral') = 25 and pg_temp.sum(:'n1', 'referred') = 10, 'verified: referrer +25, new player +10');
select pg_temp.ok((select count(*) from public.notifications where kind = 'pp_reward') = 2, 'both are notified');
update auth.users set email_confirmed_at = null where id = :'n1';
update auth.users set email_confirmed_at = now() where id = :'n1';
select pg_temp.ok(pg_temp.sum(:R, 'referral') = 25 and (select count(*) from public.pp_events where reason in ('referral', 'referred')) = 2, 'no duplicate rewards');

-- Abuse refused.
select pg_temp.signup('referer+two@gmail.com', :'code') as s1 \gset
select pg_temp.ok(pg_temp.status(:'s1') = 'refused:The referrer''s own address', 'the referrer under an alias');
select pg_temp.signup('r.e.f.erer@googlemail.com', :'code') as s2 \gset
select pg_temp.ok(pg_temp.status(:'s2') like 'refused:%', 'the referrer under a dotted Gmail address');
insert into auth.users (email) values ('owner@example.com');
select pg_temp.signup('owner+alt@example.com', :'code') as s3 \gset
select pg_temp.ok(pg_temp.status(:'s3') = 'refused:Existing account', 'an address that already has an account');
delete from auth.users where id = :'n1';
select pg_temp.signup('new1@example.com', :'code') as s4 \gset
select pg_temp.ok(pg_temp.status(:'s4') = 'refused:Address already referred' and pg_temp.sum(:R, 'referral') = 25, 'a deleted and recreated account is not rewarded again');
select pg_temp.signup('bad@example.com', 'NOTACODE') as s5 \gset
select pg_temp.signup('bad2@example.com', 'ZZZZZZZZ') as s6 \gset
select pg_temp.ok(pg_temp.status(:'s5') is null and pg_temp.status(:'s6') is null and exists (select 1 from public.profiles where id = :'s5'), 'unknown codes are ignored and never block sign-up');
\set U '''00000000-0000-0000-0000-0000000fa002'''
insert into auth.users (id, email, email_confirmed_at) values (:U, 'unverified@example.com', null);
select ref_code as ucode from public.profiles where id = :U \gset
select pg_temp.signup('friend-of-u@example.com', :'ucode') as s7 \gset
select pg_temp.ok(pg_temp.status(:'s7') like 'refused:The referrer%verified', 'an unverified referrer');

-- Four rewarded referrals a week; the fifth new player still gets their welcome.
select pg_temp.signup('new' || i || '@example.org', :'code') from generate_series(2, 5) i;
select pg_temp.ok(pg_temp.sum(:R, 'referral') = 100 and (select count(*) from public.pp_events where user_id = :R and reason = 'referral') = 4, 'four a week: +100');
select pg_temp.signup('new6@example.org', :'code') as n6 \gset
select pg_temp.ok(pg_temp.status(:'n6') = 'rewarded:Weekly referral limit reached' and pg_temp.sum(:R, 'referral') = 100 and pg_temp.sum(:'n6', 'referred') = 10, 'a fifth that week: no referrer reward');

-- The player's own record; nothing writable directly.
set role authenticated;
select pg_temp.as_user(:R);
select public.my_referrals() as me \gset
select pg_temp.ok((:'me'::jsonb ->> 'code') = :'code' and (:'me'::jsonb ->> 'rewarded')::integer = 4 and (:'me'::jsonb ->> 'points')::integer = 100 and (:'me'::jsonb ->> 'week_left')::integer = 0, 'Profile record: count and points');
select pg_temp.refused($$select * from public.referrals$$, 'reading referrals directly');
select pg_temp.refused($$update public.profiles set ref_code = 'AAAAAAAA' where id = auth.uid()$$, 'changing a referral code');
select pg_temp.refused(format($$select public.cl_ref_settle(%L)$$, :'n6'), 'settling a referral');
select pg_temp.refused(format($$select public.cl_group_reward(%L)$$, :R), 'awarding a milestone');
reset role;

-- ---------- Group milestones ----------
\set O '''00000000-0000-0000-0000-0000000fb001'''
insert into auth.users (id, email) values (:O, 'creator@example.com');
insert into public.leagues (id, name, code, owner) values ('00000000-0000-0000-0000-0000000fc001', 'Milestones', 'MSTXNE', :O);
insert into public.league_members (league_id, user_id, joined_at) values ('00000000-0000-0000-0000-0000000fc001', :O, now() - interval '1 day');
create or replace function pg_temp.member(p_email text, p_group uuid, p_play boolean default true, p_confirmed boolean default true) returns uuid language plpgsql as $$
declare u uuid;
begin
  select id into u from auth.users where email = p_email;
  if u is null then insert into auth.users (email, email_confirmed_at) values (p_email, case when p_confirmed then now() end) returning id into u; end if;
  insert into public.league_members (league_id, user_id, joined_at) values (p_group, u, now() - interval '1 hour') on conflict do nothing;
  if p_play then
    insert into public.games (user_id, attempt_key, mode, hole_count, strokes, par, completed, verification, finished_at)
    values (u, 'g' || gen_random_uuid(), 'quick', 1, 4, 6, true, 'server', now());
  end if;
  return u;
end $$;
\set G '''00000000-0000-0000-0000-0000000fc001'''
select pg_temp.ok(pg_temp.sum(:O, 'group_milestone') = 0, 'creating a group earns nothing');
select pg_temp.member('m1@example.com', :G), pg_temp.member('m2@example.com', :G);
select pg_temp.member('m3@example.com', :G, false);                       -- joined, never played
select pg_temp.member('m.1+alt@example.com', :G);                         -- not the same as m1: different mailbox
select pg_temp.member('creator+alt@example.com', :G);                     -- the creator's alias
select pg_temp.member('unverified-m@example.com', :G, true, false);       -- unverified
select pg_temp.ok(public.cl_group_active(:G) = 3 and pg_temp.sum(:O, 'group_milestone') = 25, '3 active members: +25 (not counting the creator''s alias, the unverified or those yet to play)');
-- A game before joining doesn't count.
insert into auth.users (email) values ('early@example.com');
insert into public.games (user_id, attempt_key, mode, hole_count, strokes, par, completed, verification, finished_at)
  select id, 'early', 'quick', 1, 4, 6, true, 'server', now() - interval '2 days' from auth.users where email = 'early@example.com';
insert into public.league_members (league_id, user_id, joined_at) select :G, id, now() - interval '1 hour' from auth.users where email = 'early@example.com';
select pg_temp.ok(public.cl_group_active(:G) = 3, 'a game from before joining does not count');
-- A member sharing a device with the creator doesn't count.
insert into public.player_devices (user_id, device_hash) values (:O, repeat('a', 64));
select pg_temp.member('samedevice@example.com', :G, false) as sd \gset
insert into public.player_devices (user_id, device_hash) values (:'sd', repeat('a', 64));
select pg_temp.member('samedevice@example.com', :G);
select pg_temp.ok(public.cl_group_active(:G) = 3, 'an account on the creator''s device does not count');
select pg_temp.member('m' || i || '@example.com', :G) from generate_series(4, 5) i;
select pg_temp.ok(pg_temp.sum(:O, 'group_milestone') = 50, '5 active members: +25 more');
-- Farming: delete the group, recreate it, rejoin the same members: nothing more.
delete from public.leagues where id = :G;
insert into public.leagues (id, name, code, owner) values ('00000000-0000-0000-0000-0000000fc002', 'Again', 'AGAXNN', :O);
insert into public.league_members (league_id, user_id) values ('00000000-0000-0000-0000-0000000fc002', :O);
select pg_temp.member('m' || i || '@example.com', '00000000-0000-0000-0000-0000000fc002') from generate_series(1, 5) i;
select pg_temp.ok(pg_temp.sum(:O, 'group_milestone') = 50 and (select count(*) from public.pp_events where user_id = :O and reason = 'group_milestone') = 2,
  'deleting and recreating a group earns nothing more');
select pg_temp.member('m' || i || '@example.com', '00000000-0000-0000-0000-0000000fc002') from generate_series(6, 10) i;
select pg_temp.ok(pg_temp.sum(:O, 'group_milestone') = 100 and public.cl_group_active('00000000-0000-0000-0000-0000000fc002') = 10, '10 active members: +50');
select pg_temp.member('m' || i || '@example.com', '00000000-0000-0000-0000-0000000fc002') from generate_series(11, 12) i;
select pg_temp.ok((select count(*) from public.pp_events where user_id = :O and reason = 'group_milestone') = 3
  and (select count(*) from public.notifications where user_id = :O and kind = 'pp_reward') = 3, 'each milestone once, each notified');

-- Progress for members; not for others.
set role authenticated;
select pg_temp.as_user(:O);
select public.group_rewards('00000000-0000-0000-0000-0000000fc002') as gr \gset
select pg_temp.ok((:'gr'::jsonb ->> 'active')::integer = 12 and (:'gr'::jsonb ->> 'mine')::boolean
  and (select bool_and((x ->> 'done')::boolean) from jsonb_array_elements(:'gr'::jsonb -> 'milestones') x), 'the group shows its milestone progress');
select pg_temp.as_user(:R);
select pg_temp.refused($$select public.group_rewards('00000000-0000-0000-0000-0000000fc002')$$, 'a non-member reading a group''s progress');
reset role;

-- The weekly cap applies.
select pg_temp.ok(not exists (select 1 from public.pp_events e where e.kind = 'participation' group by e.user_id, e.week having sum(e.amount) > (public.cl_pp_cfg() ->> 'weekly_cap')::integer), 'within the weekly cap');
select 'referrals: all passed';
