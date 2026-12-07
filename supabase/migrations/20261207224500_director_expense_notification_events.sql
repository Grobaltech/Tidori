alter table public.notification_outbox drop constraint if exists notification_outbox_event_type_check;
alter table public.notification_outbox add constraint notification_outbox_event_type_check
  check (event_type in ('application_submitted','payment_succeeded','payment_failed','payment_refunded','payment_reversed','manual_payment_recorded','expense_recorded'));
