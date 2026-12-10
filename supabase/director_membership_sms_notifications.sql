-- Tidori Ministries: link operational SMS alerts to the Director membership position.
-- Applied to the active Tidori Supabase project.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS membership_position text;

CREATE INDEX IF NOT EXISTS profiles_membership_position_idx
  ON public.profiles (lower(membership_position))
  WHERE membership_position IS NOT NULL;

ALTER TABLE public.director_notification_settings
  ADD COLUMN IF NOT EXISTS appointment_notifications_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.notification_outbox
  DROP CONSTRAINT IF EXISTS notification_outbox_event_type_check;

ALTER TABLE public.notification_outbox
  ADD CONSTRAINT notification_outbox_event_type_check
  CHECK (event_type = ANY (ARRAY[
    'application_submitted',
    'appointment_requested',
    'payment_succeeded',
    'payment_failed',
    'payment_refunded',
    'payment_reversed',
    'manual_payment_recorded',
    'expense_recorded'
  ]::text[]));

UPDATE public.profiles
SET membership_position = 'Director',
    updated_at = now()
WHERE id = '7302c7e3-b62b-43ca-9318-913d17567cc7'
  AND lower(btrim(full_name)) = 'ssemanda richard';

UPDATE public.director_notification_settings s
SET recipient_user_id = p.id,
    recipient_name = p.full_name,
    recipient_phone = p.phone,
    appointment_notifications_enabled = true,
    updated_at = now()
FROM public.profiles p
WHERE s.id = 1
  AND p.id = '7302c7e3-b62b-43ca-9318-913d17567cc7'
  AND lower(btrim(p.membership_position)) = 'director';
