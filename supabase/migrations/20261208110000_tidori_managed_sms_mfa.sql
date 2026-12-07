-- Tidori application-managed SMS second factor for Supabase Free.
-- OTP material and verified session grants remain in the private schema.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.admin_mfa_challenges (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  phone text not null,
  otp_hash text not null,
  otp_salt text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index if not exists admin_mfa_challenges_user_session_created_idx
  on private.admin_mfa_challenges(user_id, session_id, created_at desc);

create table if not exists private.admin_mfa_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  phone text not null,
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  primary key (user_id, session_id)
);

alter table private.admin_mfa_challenges enable row level security;
alter table private.admin_mfa_sessions enable row level security;
revoke all on private.admin_mfa_challenges from public, anon, authenticated, service_role;
revoke all on private.admin_mfa_sessions from public, anon, authenticated, service_role;

create or replace function public.tidori_create_admin_mfa_challenge(
  p_challenge_id uuid,
  p_user_id uuid,
  p_session_id uuid,
  p_phone text,
  p_otp_hash text,
  p_otp_salt text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last timestamptz;
  v_count integer;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_user_id and p.role = 'super_admin'
  ) then
    raise exception 'NOT_SUPER_ADMIN';
  end if;

  select max(c.created_at) into v_last
  from private.admin_mfa_challenges c
  where c.user_id = p_user_id and c.session_id = p_session_id
    and c.created_at > now() - interval '1 hour';
  if v_last is not null and v_last > now() - interval '60 seconds' then
    raise exception 'RESEND_WAIT';
  end if;

  select count(*) into v_count
  from private.admin_mfa_challenges c
  where c.user_id = p_user_id and c.session_id = p_session_id
    and c.created_at > now() - interval '1 hour';
  if v_count >= 5 then raise exception 'HOURLY_LIMIT'; end if;

  insert into private.admin_mfa_challenges
    (id, user_id, session_id, phone, otp_hash, otp_salt, expires_at)
  values
    (p_challenge_id, p_user_id, p_session_id, p_phone, p_otp_hash, p_otp_salt, now() + interval '5 minutes');

  return p_challenge_id;
end;
$$;

create or replace function public.tidori_get_admin_mfa_challenge_salt(
  p_challenge_id uuid, p_user_id uuid, p_session_id uuid
) returns text
language sql
security definer
set search_path = ''
as $$
  select c.otp_salt
  from private.admin_mfa_challenges c
  where c.id = p_challenge_id
    and c.user_id = p_user_id
    and c.session_id = p_session_id
    and c.used_at is null
    and c.expires_at > now()
    and c.attempts < 5;
$$;

create or replace function public.tidori_verify_admin_mfa_challenge(
  p_challenge_id uuid, p_user_id uuid, p_session_id uuid, p_otp_hash text
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_challenge private.admin_mfa_challenges%rowtype;
begin
  select * into v_challenge
  from private.admin_mfa_challenges c
  where c.id = p_challenge_id
    and c.user_id = p_user_id
    and c.session_id = p_session_id
  for update;

  if not found or v_challenge.used_at is not null
    or v_challenge.expires_at <= now() or v_challenge.attempts >= 5 then
    return null;
  end if;

  update private.admin_mfa_challenges
  set attempts = attempts + 1
  where id = p_challenge_id;

  if v_challenge.otp_hash <> p_otp_hash then return null; end if;

  update private.admin_mfa_challenges
  set used_at = now()
  where id = p_challenge_id;

  return v_challenge.phone;
end;
$$;

create or replace function public.tidori_invalidate_admin_mfa_challenge(
  p_challenge_id uuid, p_user_id uuid, p_session_id uuid
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.admin_mfa_challenges
  set used_at = now()
  where id = p_challenge_id and user_id = p_user_id
    and session_id = p_session_id and used_at is null;
  return found;
end;
$$;

create or replace function public.tidori_create_admin_mfa_session(
  p_user_id uuid, p_session_id uuid, p_phone text
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_user_id and p.role = 'super_admin' and p.phone = p_phone
  ) then
    raise exception 'VERIFIED_PHONE_NOT_SAVED';
  end if;

  insert into private.admin_mfa_sessions(user_id, session_id, phone, verified_at, expires_at, revoked_at)
  values (p_user_id, p_session_id, p_phone, now(), now() + interval '8 hours', null)
  on conflict (user_id, session_id) do update
    set phone = excluded.phone,
        verified_at = excluded.verified_at,
        expires_at = excluded.expires_at,
        revoked_at = null;
  return true;
end;
$$;

create or replace function public.tidori_is_admin_session_verified(
  p_user_id uuid, p_session_id uuid
) returns boolean
language sql
security definer
stable
set search_path = ''
as $$
  select exists (
    select 1
    from private.admin_mfa_sessions s
    join public.profiles p on p.id = s.user_id and p.role = 'super_admin'
    where s.user_id = p_user_id
      and s.session_id = p_session_id
      and s.revoked_at is null
      and s.expires_at > now()
  );
$$;

revoke all on function public.tidori_create_admin_mfa_challenge(uuid,uuid,uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.tidori_get_admin_mfa_challenge_salt(uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function public.tidori_verify_admin_mfa_challenge(uuid,uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.tidori_invalidate_admin_mfa_challenge(uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function public.tidori_create_admin_mfa_session(uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.tidori_is_admin_session_verified(uuid,uuid) from public, anon, authenticated;
grant execute on function public.tidori_create_admin_mfa_challenge(uuid,uuid,uuid,text,text,text) to service_role;
grant execute on function public.tidori_get_admin_mfa_challenge_salt(uuid,uuid,uuid) to service_role;
grant execute on function public.tidori_verify_admin_mfa_challenge(uuid,uuid,uuid,text) to service_role;
grant execute on function public.tidori_invalidate_admin_mfa_challenge(uuid,uuid,uuid) to service_role;
grant execute on function public.tidori_create_admin_mfa_session(uuid,uuid,text) to service_role;
grant execute on function public.tidori_is_admin_session_verified(uuid,uuid) to service_role;

create or replace function private.is_tidori_super_admin_sms_mfa()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.admin_mfa_sessions s
    where s.user_id = (select auth.uid())
      and s.session_id = nullif((select auth.jwt() ->> 'session_id'), '')::uuid
      and s.revoked_at is null
      and s.expires_at > now()
  );
$$;

create or replace function private.is_tidori_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
  ) or (select private.is_tidori_super_admin_sms_mfa());
$$;

revoke all on function private.is_tidori_super_admin_sms_mfa() from public, anon;
revoke all on function private.is_tidori_admin() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_tidori_super_admin_sms_mfa() to authenticated;
grant execute on function private.is_tidori_admin() to authenticated;
