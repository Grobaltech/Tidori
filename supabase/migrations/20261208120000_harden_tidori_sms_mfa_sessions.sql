-- Harden Tidori-managed SMS MFA: enforce account-wide hourly challenge limits
-- and ensure the session grant is still owned by a current Super Admin profile.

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
  where c.user_id = p_user_id
    and c.created_at > now() - interval '1 hour';
  if v_count >= 5 then raise exception 'HOURLY_LIMIT'; end if;

  insert into private.admin_mfa_challenges
    (id, user_id, session_id, phone, otp_hash, otp_salt, expires_at)
  values
    (p_challenge_id, p_user_id, p_session_id, p_phone, p_otp_hash, p_otp_salt, now() + interval '5 minutes');

  return p_challenge_id;
end;
$$;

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
    join public.profiles p
      on p.id = s.user_id
     and p.role = 'super_admin'
    where s.user_id = (select auth.uid())
      and s.session_id = nullif((select auth.jwt() ->> 'session_id'), '')::uuid
      and s.revoked_at is null
      and s.expires_at > now()
  );
$$;

revoke all on function private.is_tidori_super_admin_sms_mfa() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_tidori_super_admin_sms_mfa() to authenticated;
revoke all on function public.tidori_create_admin_mfa_challenge(uuid,uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.tidori_create_admin_mfa_challenge(uuid,uuid,uuid,text,text,text) to service_role;
