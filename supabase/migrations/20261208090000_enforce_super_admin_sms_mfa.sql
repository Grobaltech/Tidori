CREATE OR REPLACE FUNCTION private.is_tidori_super_admin_sms_mfa()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role = 'super_admin'
      AND (SELECT auth.jwt() ->> 'aal') = 'aal2'
      AND EXISTS (
        SELECT 1
        FROM auth.mfa_factors f
        WHERE f.user_id = (SELECT auth.uid())
          AND f.factor_type = 'phone'
          AND f.status = 'verified'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM auth.mfa_factors f
        WHERE f.user_id = (SELECT auth.uid())
          AND f.factor_type = 'totp'
          AND f.status = 'verified'
      )
  );
$function$;

CREATE OR REPLACE FUNCTION private.is_tidori_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role = 'admin'
  ) OR (SELECT private.is_tidori_super_admin_sms_mfa());
$function$;

GRANT EXECUTE ON FUNCTION private.is_tidori_super_admin_sms_mfa() TO authenticated;

ALTER POLICY "Tidori administrators can update appointments"
ON public.appointments
USING ((SELECT private.is_tidori_admin()))
WITH CHECK ((SELECT private.is_tidori_admin()));

ALTER POLICY "Members view prayer requests allowed for them"
ON public.prayer_requests
USING (
  user_id = (SELECT auth.uid())
  OR visibility = 'church'
  OR (
    visibility = 'leaders'
    AND (
      EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = (SELECT auth.uid())
          AND p.role = 'leader'
      )
      OR (SELECT private.is_tidori_admin())
    )
  )
);