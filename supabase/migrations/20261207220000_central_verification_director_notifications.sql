-- Central verification, invitations, bursary contact verification and Director notifications.
-- All operational writes are performed by the Tidori Cloudflare Worker using the Supabase service role.
create table if not exists public.verification_challenges (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in ('phone_verification','email_verification','login_mfa','password_recovery','invitation_acceptance')),
  subject_user_id uuid references auth.users(id) on delete cascade,
  application_id uuid references public.bursary_applications(id) on delete cascade,
  contact_role text,
  channel text not null check (channel in ('sms','email')),
  destination text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  max_attempts integer not null default 5 check (max_attempts between 1 and 5),
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  created_ip_hash text,
  metadata jsonb not null default '{}'::jsonb
);
create index if not exists verification_challenges_lookup_idx
  on public.verification_challenges (purpose, destination, created_at desc);
create index if not exists verification_challenges_application_idx
  on public.verification_challenges (application_id, contact_role, created_at desc);

create table if not exists public.verified_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  application_id uuid references public.bursary_applications(id) on delete cascade,
  contact_role text not null check (contact_role in ('profile','applicant','parent_1','parent_2','guardian')),
  phone_e164 text not null,
  challenge_id uuid references public.verification_challenges(id) on delete set null,
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check ((user_id is not null) or (application_id is not null))
);
create unique index if not exists verified_contacts_user_phone_role_uq
  on public.verified_contacts (user_id, contact_role, phone_e164) where user_id is not null;
create unique index if not exists verified_contacts_application_role_phone_uq
  on public.verified_contacts (application_id, contact_role, phone_e164) where application_id is not null;

create table if not exists public.account_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  phone_e164 text,
  role text not null check (role in ('member','leader','admin','super_admin')),
  invited_by uuid references auth.users(id) on delete set null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);
create index if not exists account_invitations_email_idx on public.account_invitations (lower(email), created_at desc);

create table if not exists public.security_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  subject_user_id uuid references auth.users(id) on delete set null,
  application_id uuid references public.bursary_applications(id) on delete set null,
  event_type text not null,
  outcome text not null default 'success' check (outcome in ('success','failure','blocked')),
  ip_hash text,
  user_agent_hash text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists security_audit_logs_created_idx on public.security_audit_logs (created_at desc);
create index if not exists security_audit_logs_subject_idx on public.security_audit_logs (subject_user_id, created_at desc);

create table if not exists public.director_notification_settings (
  id integer primary key default 1 check (id = 1),
  recipient_name text not null default '',
  recipient_phone text not null default '',
  recipient_user_id uuid references auth.users(id) on delete set null,
  application_notifications_enabled boolean not null default true,
  financial_notifications_enabled boolean not null default true,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.director_notification_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  event_type text not null check (event_type in ('application_submitted','payment_succeeded','payment_failed','payment_refunded','payment_reversed','manual_payment_recorded')),
  source_table text not null,
  source_id text not null,
  idempotency_key text not null unique,
  recipient_phone text not null,
  message text not null,
  channel text not null default 'sms' check (channel in ('sms','email')),
  status text not null default 'pending' check (status in ('pending','processing','sent','failed','disabled')),
  attempts integer not null default 0,
  provider_message_id text,
  last_error text,
  event_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists notification_outbox_status_created_idx on public.notification_outbox (status, created_at);

alter table public.bursary_applications
  add column if not exists responsible_contact_type text,
  add column if not exists parent1_name text,
  add column if not exists parent1_phone text,
  add column if not exists parent2_name text,
  add column if not exists parent2_phone text,
  add column if not exists applicant_phone_verified_at timestamptz,
  add column if not exists parent1_phone_verified_at timestamptz,
  add column if not exists parent2_phone_verified_at timestamptz,
  add column if not exists guardian_phone_verified_at timestamptz;
alter table public.bursary_applications
  drop constraint if exists bursary_applications_responsible_contact_type_check;
alter table public.bursary_applications
  add constraint bursary_applications_responsible_contact_type_check
  check (responsible_contact_type is null or responsible_contact_type in ('parents','guardian'));

-- Preserve existing records while keeping these sensitive tables inaccessible to browser roles.
alter table public.verification_challenges enable row level security;
alter table public.verified_contacts enable row level security;
alter table public.account_invitations enable row level security;
alter table public.security_audit_logs enable row level security;
alter table public.director_notification_settings enable row level security;
alter table public.notification_outbox enable row level security;
revoke all on public.verification_challenges from anon, authenticated;
revoke all on public.verified_contacts from anon, authenticated;
revoke all on public.account_invitations from anon, authenticated;
revoke all on public.security_audit_logs from anon, authenticated;
revoke all on public.director_notification_settings from anon, authenticated;
revoke all on public.notification_outbox from anon, authenticated;
