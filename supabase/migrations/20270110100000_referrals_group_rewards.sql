-- Referrals and group growth rewards, on the existing Player Points ledger (cl_pp_add: weekly cap,
-- one award per player, reason and reference) and notifications.
--
-- Referrals: every player has a persistent referral code (links carry ?ref=CODE). Sign-up keeps the
-- code in the new account's metadata, so it survives e-mail verification; a pending referral is
-- recorded when the account is created and settled when its e-mail is verified. The referrer gets
-- +25 PP (at most four rewarded referrals a week) and the new player +10 PP. Refused: self-referral,
-- the referrer's own address under an alias (dots and +tags are ignored), an address already used by
-- another account or already referred before (also after an account is deleted), an unverified
-- referrer and late claims. Every referral is kept, rewarded or refused, with the reason.
--
-- Group milestones: a group creator earns +25 PP at 3 active members, +25 at 5 and +50 at 10. Active
-- members are distinct verified addresses (aliases count once), other than the creator and anyone
-- sharing a device with them, who have completed a verified game since joining. Each milestone is
-- awarded once per creator across all their groups, ever (the ledger key), so deleting and recreating
-- groups or members leaving and rejoining earns nothing more. Creating a group earns nothing.

-- ---------- Helpers ----------
/** An address as one mailbox: lower case, no +tag, and for Gmail no dots. */
create or replace function public.cl_email_norm(p text) returns text language sql immutable set search_path = '' as $$
  select case when split_part(e, '@', 2) in ('gmail.com', 'googlemail.com')
              then replace(split_part(split_part(e, '@', 1), '+', 1), '.', '') || '@gmail.com'
              else split_part(split_part(e, '@', 1), '+', 1) || '@' || split_part(e, '@', 2) end
  from (select lower(trim(coalesce(p, ''))) e) x
$$;
/** A new referral code: 8 characters without look-alikes (no I, O, 0 or 1). */
create or replace function public.cl_ref_code() returns text language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::integer, 1), '') from generate_series(1, 8)
$$;

-- ---------- Referral codes and records ----------
alter table public.profiles add column if not exists ref_code text not null default public.cl_ref_code();
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_ref_code_key') then
    alter table public.profiles add constraint profiles_ref_code_key unique (ref_code);
  end if;
end $$;

create table if not exists public.referrals (
  referee uuid primary key references public.profiles (id) on delete cascade,
  referrer uuid references public.profiles (id) on delete set null,
  email_norm text not null,
  status text not null default 'pending' check (status in ('pending', 'rewarded', 'refused')),
  note text,
  referrer_pp integer not null default 0,
  referee_pp integer not null default 0,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists referrals_referrer on public.referrals (referrer, created_at desc);
-- Every address ever rewarded as a referral: a deleted and recreated account can't be referred again.
create table if not exists public.referral_emails (email_norm text primary key, created_at timestamptz not null default now());
alter table public.referrals enable row level security;
alter table public.referral_emails enable row level security;
revoke all on public.referrals, public.referral_emails from anon, authenticated;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join',
                  'group_invite', 'group_challenge', 'group_done', 'group_removed',
                  'tour_new', 'tour_major', 'tour_win', 'tour_award', 'share_done', 'share_beat', 'tour_hcp_win',
                  'pp_level', 'pp_warn', 'pp_bonus', 'hcp_best', 'hcp_drop', 'pp_reward'));

/** Settle a pending referral once the new account's e-mail is verified. Idempotent. */
create or replace function public.cl_ref_settle(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.referrals; ref_email text; why text; n integer; a1 integer; a2 integer;
begin
  select * into r from public.referrals where referee = p_user and status = 'pending' for update;
  if not found then return; end if;
  if r.referrer is not null then perform 1 from public.profiles where id = r.referrer for update; end if; -- one at a time per referrer
  select public.cl_email_norm(email) into ref_email from auth.users where id = r.referrer and email_confirmed_at is not null;
  why := case
    when r.referrer is null or ref_email is null then 'The referrer''s account isn''t verified'
    when r.referrer = p_user then 'Self-referral'
    when r.email_norm = ref_email then 'The referrer''s own address'
    when exists (select 1 from public.referral_emails where email_norm = r.email_norm) then 'Address already referred'
    when exists (select 1 from auth.users u where u.id <> p_user and public.cl_email_norm(u.email) = r.email_norm) then 'Existing account'
    when r.created_at < now() - interval '30 days' then 'Verified too late'
  end;
  if why is not null then
    update public.referrals set status = 'refused', note = why, settled_at = now() where referee = p_user;
    return;
  end if;
  insert into public.referral_emails (email_norm) values (r.email_norm) on conflict do nothing;
  select count(*) into n from public.pp_events where user_id = r.referrer and reason = 'referral' and week = public.cl_week(now());
  if n < 4 then
    a1 := public.cl_pp_add(r.referrer, 'participation', 'referral', p_user::text, 25, null, now(), true, null);
    if coalesce(a1, 0) > 0 then perform public.cl_pp_note(r.referrer, 'pp_reward', 'referral:' || a1 || ':' || p_user, 3650); end if;
  end if;
  a2 := public.cl_pp_add(p_user, 'participation', 'referred', p_user::text, 10, null, now(), true, null);
  if coalesce(a2, 0) > 0 then perform public.cl_pp_note(p_user, 'pp_reward', 'referred:' || a2 || ':' || p_user, 3650); end if;
  update public.referrals set status = 'rewarded', referrer_pp = coalesce(a1, 0), referee_pp = coalesce(a2, 0),
         note = case when n >= 4 then 'Weekly referral limit reached' end, settled_at = now()
   where referee = p_user;
end $$;

/** New account: record the referral from the sign-up metadata (settled now if already verified). Never blocks a sign-up. */
create or replace function public.cl_ref_on_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_code text := upper(left(coalesce(new.raw_user_meta_data ->> 'ref', ''), 16)); v_ref uuid;
begin
  if v_code ~ '^[A-HJ-NP-Z2-9]{8}$' then
    select id into v_ref from public.profiles where ref_code = v_code;
    if v_ref is not null and v_ref <> new.id then
      insert into public.referrals (referee, referrer, email_norm) values (new.id, v_ref, public.cl_email_norm(new.email)) on conflict do nothing;
      if new.email_confirmed_at is not null then perform public.cl_ref_settle(new.id); end if;
    end if;
  end if;
  return new;
exception when others then
  return new;
end $$;
create or replace function public.cl_ref_on_confirm() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.cl_ref_settle(new.id);
  return new;
exception when others then
  return new;
end $$;
-- After on_auth_user_created (triggers run in name order), so the profile exists.
drop trigger if exists on_auth_user_referral on auth.users;
create trigger on_auth_user_referral after insert on auth.users for each row execute function public.cl_ref_on_signup();
drop trigger if exists on_auth_user_referral_confirmed on auth.users;
create trigger on_auth_user_referral_confirmed after update of email_confirmed_at on auth.users for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null) execute function public.cl_ref_on_confirm();

/** The signed-in player's referral link code and record. */
create or replace function public.my_referrals() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', (select ref_code from public.profiles where id = auth.uid()),
    'rewarded', (select count(*) from public.pp_events where user_id = auth.uid() and reason = 'referral'),
    'points', (select coalesce(sum(amount), 0) from public.pp_events where user_id = auth.uid() and reason = 'referral'),
    'pending', (select count(*) from public.referrals where referrer = auth.uid() and status = 'pending'),
    'week_left', greatest(0, 4 - (select count(*) from public.pp_events where user_id = auth.uid() and reason = 'referral' and week = public.cl_week(now()))),
    'welcome', (select coalesce(sum(amount), 0) from public.pp_events where user_id = auth.uid() and reason = 'referred'))
  where auth.uid() is not null
$$;

-- ---------- Group milestones ----------
create or replace function public.cl_group_active(p_group uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(distinct public.cl_email_norm(u.email))::integer
  from public.leagues l
  join public.league_members m on m.league_id = l.id
  join auth.users u on u.id = m.user_id
  left join auth.users o on o.id = l.owner
  where l.id = p_group and m.user_id is distinct from l.owner and u.email_confirmed_at is not null
    and public.cl_email_norm(u.email) is distinct from public.cl_email_norm(o.email)
    and not exists (select 1 from public.player_devices a join public.player_devices b on b.device_hash = a.device_hash
                    where a.user_id = m.user_id and b.user_id = l.owner)
    and exists (select 1 from public.games g where g.user_id = m.user_id and g.verification = 'server' and g.finished_at > m.joined_at)
$$;
create or replace function public.cl_group_milestones() returns table (n integer, pp integer) language sql immutable set search_path = '' as $$
  values (3, 25), (5, 25), (10, 50)
$$;

/** Award a creator the milestones their best group has reached, once each, ever. */
create or replace function public.cl_group_reward(p_owner uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare best integer; m record; amt integer;
begin
  if p_owner is null then return; end if;
  select coalesce(max(public.cl_group_active(id)), 0) into best from public.leagues where owner = p_owner;
  for m in select * from public.cl_group_milestones() where n <= best order by n loop
    if not exists (select 1 from public.pp_events where user_id = p_owner and reason = 'group_milestone' and ref = m.n::text) then
      amt := public.cl_pp_add(p_owner, 'participation', 'group_milestone', m.n::text, m.pp, null, now(), true, null);
      if coalesce(amt, 0) > 0 then perform public.cl_pp_note(p_owner, 'pp_reward', 'group:' || amt || ':' || m.n, 3650); end if;
    end if;
  end loop;
end $$;

/** A verified game may make its player an active member of groups: check their creators' milestones. Never blocks a game. */
create or replace function public.cl_group_on_game() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o uuid;
begin
  for o in select distinct l.owner from public.league_members m join public.leagues l on l.id = m.league_id
           where m.user_id = new.user_id and l.owner is not null and l.owner <> new.user_id and m.joined_at < new.finished_at loop
    perform public.cl_group_reward(o);
  end loop;
  return new;
exception when others then
  return new;
end $$;
drop trigger if exists cl_group_on_game on public.games;
create trigger cl_group_on_game after insert on public.games for each row when (new.verification = 'server') execute function public.cl_group_on_game();

/** A group's milestone progress, for its members. */
create or replace function public.group_rewards(p_group uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o uuid;
begin
  if not exists (select 1 from public.league_members where league_id = p_group and user_id = auth.uid()) then
    raise exception 'Not a member of this group' using errcode = '42501';
  end if;
  select owner into o from public.leagues where id = p_group;
  return jsonb_build_object('active', public.cl_group_active(p_group), 'mine', o = auth.uid(),
    'milestones', (select jsonb_agg(jsonb_build_object('n', m.n, 'pp', m.pp,
                     'done', exists (select 1 from public.pp_events e where e.user_id = o and e.reason = 'group_milestone' and e.ref = m.n::text)) order by m.n)
                   from public.cl_group_milestones() m));
end $$;

revoke all on function public.cl_email_norm(text), public.cl_ref_code(), public.cl_ref_settle(uuid), public.cl_ref_on_signup(), public.cl_ref_on_confirm(),
  public.my_referrals(), public.cl_group_active(uuid), public.cl_group_milestones(), public.cl_group_reward(uuid), public.cl_group_on_game(),
  public.group_rewards(uuid) from public, anon, authenticated;
grant execute on function public.my_referrals(), public.group_rewards(uuid) to authenticated;
grant execute on function public.cl_ref_code() to service_role;
