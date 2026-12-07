-- Tidori SMS operational settings. Provider credentials remain Cloudflare Worker secrets.
create table if not exists public.sms_settings (
  id integer primary key default 1 check (id = 1),
  is_enabled boolean not null default false,
  test_phone text not null default '+25673111740',
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.sms_settings (id, is_enabled, test_phone) values (1, false, '+25673111740') on conflict (id) do nothing;
alter table public.sms_settings enable row level security;
revoke all on public.sms_settings from anon, authenticated;


-- Persist the selected Africa's Talking environment. Live production is the default.
alter table public.sms_settings
  add column if not exists environment text not null default 'production'
  check (environment in ('production', 'sandbox'));
update public.sms_settings set environment = 'production' where environment is null;
