-- Run after 20261208120000_volunteer_hours_audit.sql. One row per check; every ok should be true.
-- Read-only.
SELECT 'review freeze trigger removed' AS object,
       NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'volunteer_shifts_freeze_reviewed') AS ok
UNION ALL
SELECT 'review freeze function removed', to_regprocedure('public.volunteer_shifts_freeze_reviewed()') IS NULL
UNION ALL
SELECT 'review constraint removed: ' || n,
       NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.volunteer_shifts'::regclass AND conname = n)
  FROM unnest(ARRAY['volunteer_shifts_verified_is_stamped', 'volunteer_shifts_not_verified_and_rejected',
                    'volunteer_shifts_rejection_is_stamped']) n
UNION ALL
SELECT 'constraint kept: ' || n,
       EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.volunteer_shifts'::regclass AND conname = n)
  FROM unnest(ARRAY['volunteer_shifts_out_after_in', 'volunteer_shifts_auto_close_is_stamped',
                    'volunteer_shifts_location_check_values']) n
UNION ALL
SELECT 'unique index kept: one open shift per volunteer', to_regclass('public.volunteer_shifts_one_open') IS NOT NULL
UNION ALL
SELECT 'old unreviewed-queue index removed', to_regclass('public.idx_volunteer_shifts_unreviewed') IS NULL
UNION ALL
SELECT 'review columns still present (the live deploy reads them until this one ships)',
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'volunteer_shifts'
          AND column_name IN ('verified', 'verified_by', 'verified_at', 'rejected_by', 'rejected_at', 'review_note')) = 6
UNION ALL
SELECT 'no rejected shift remains', NOT EXISTS (SELECT 1 FROM volunteer_shifts WHERE rejected_at IS NOT NULL)
UNION ALL
SELECT 'rejected shifts removed by this migration, each recorded: '
       || (SELECT count(*) FROM volunteer_shift_audit WHERE action = 'delete' AND reason LIKE '%Removed by migration 20261208120000%'),
       true
UNION ALL
SELECT 'table volunteer_shift_audit: RLS on, no policy, no anon/authenticated access',
       coalesce((SELECT c.relrowsecurity
                   AND NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'volunteer_shift_audit')
                  FROM pg_class c WHERE c.oid = to_regclass('public.volunteer_shift_audit')), false)
UNION ALL
SELECT 'volunteer_shift_audit: the app (service_role) can read but not write',
       has_table_privilege('service_role', 'public.volunteer_shift_audit', 'SELECT')
       AND NOT has_table_privilege('service_role', 'public.volunteer_shift_audit', 'INSERT, UPDATE, DELETE, TRUNCATE')
UNION ALL
SELECT 'volunteer_shift_audit: append-only triggers (update/delete, truncate)',
       (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.volunteer_shift_audit'::regclass AND NOT tgisinternal
          AND tgname IN ('volunteer_shift_audit_no_update_delete', 'volunteer_shift_audit_no_truncate')) = 2
UNION ALL
SELECT 'audit trigger on volunteer_shifts (after update or delete)',
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'volunteer_shifts_audit'
                 AND tgrelid = 'public.volunteer_shifts'::regclass AND NOT tgisinternal)
UNION ALL
SELECT 'staff functions: service_role may call, anon/authenticated may not',
       has_function_privilege('service_role', 'public.volunteer_shift_staff_edit(uuid, uuid, text, timestamptz, timestamptz, boolean, text)', 'EXECUTE')
       AND has_function_privilege('service_role', 'public.volunteer_shift_staff_delete(uuid, uuid, text, text)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.volunteer_shift_staff_edit(uuid, uuid, text, timestamptz, timestamptz, boolean, text)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.volunteer_shift_staff_edit(uuid, uuid, text, timestamptz, timestamptz, boolean, text)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.volunteer_shift_staff_delete(uuid, uuid, text, text)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.volunteer_shift_staff_delete(uuid, uuid, text, text)', 'EXECUTE')
UNION ALL
SELECT 'table ' || t || ': still RLS on, no policy, no anon/authenticated access',
       coalesce((SELECT c.relrowsecurity
                   AND NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t)
                  FROM pg_class c WHERE c.oid = to_regclass('public.' || t)), false)
  FROM unnest(ARRAY['volunteer_shifts', 'volunteer_settings']) t;
