-- Keep Supabase Auth as the invitation authority while recording invitation lifecycle metadata.
alter table public.account_invitations alter column token_hash drop not null;
alter table public.account_invitations add column if not exists invited_user_id uuid references auth.users(id) on delete set null;
alter table public.account_invitations add column if not exists status text not null default 'sent'
  check (status in ('sent','accepted','revoked','expired'));
create index if not exists account_invitations_user_idx on public.account_invitations (invited_user_id, created_at desc);
