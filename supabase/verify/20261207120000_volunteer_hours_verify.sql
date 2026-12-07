-- Run after 20261207120000_volunteer_hours.sql. One row per check; every ok should be true.
-- Read-only.
WITH cols AS (
  SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'volunteer_shifts'
),
cons AS (
  SELECT conname FROM pg_constraint WHERE conrelid = 'public.volunteer_shifts'::regclass
)
SELECT 'volunteer_shifts: new columns present' AS object,
       (SELECT count(*) FROM cols WHERE column_name IN ('location_check', 'clock_in_accuracy_m', 'clock_in_distance_m',
          'auto_closed', 'auto_closed_at', 'rejected_by', 'rejected_at', 'review_note')) = 8 AS ok
UNION ALL
SELECT 'volunteer_shifts.auto_closed: boolean, NOT NULL, default false',
       EXISTS (SELECT 1 FROM cols WHERE column_name = 'auto_closed' AND data_type = 'boolean'
                 AND is_nullable = 'NO' AND column_default = 'false')
UNION ALL
SELECT 'volunteer_shifts.verified: still NOT NULL default false',
       EXISTS (SELECT 1 FROM cols WHERE column_name = 'verified' AND is_nullable = 'NO' AND column_default = 'false')
UNION ALL
SELECT 'constraint ' || n, EXISTS (SELECT 1 FROM cons WHERE conname = n)
  FROM unnest(ARRAY['volunteer_shifts_location_check_values', 'volunteer_shifts_out_after_in',
                    'volunteer_shifts_verified_is_stamped', 'volunteer_shifts_not_verified_and_rejected',
                    'volunteer_shifts_rejection_is_stamped', 'volunteer_shifts_auto_close_is_stamped']) n
UNION ALL
SELECT 'trigger volunteer_shifts_freeze_reviewed on UPDATE',
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'volunteer_shifts_freeze_reviewed'
                 AND tgrelid = 'public.volunteer_shifts'::regclass AND NOT tgisinternal)
UNION ALL
SELECT 'unique index: one open shift per volunteer',
       EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'volunteer_shifts'
                 AND indexname = 'volunteer_shifts_one_open' AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%clock_out IS NULL%')
UNION ALL
SELECT 'old non-unique open-shift index removed', to_regclass('public.idx_volunteer_shifts_open') IS NULL
UNION ALL
SELECT 'no volunteer has two open shifts', NOT EXISTS (
  SELECT 1 FROM volunteer_shifts WHERE clock_out IS NULL GROUP BY volunteer_id HAVING count(*) > 1)
UNION ALL
SELECT 'MCAS volunteer_settings row exists (radius ' || coalesce((SELECT geofence_radius_meters::text FROM volunteer_settings
          WHERE platform_customer_id = 'cdd3410d-f112-4be8-acb6-15b1e103815d'), '?') || ' m, auto-close '
       || coalesce((SELECT auto_close_shift_after_hours::text FROM volunteer_settings
          WHERE platform_customer_id = 'cdd3410d-f112-4be8-acb6-15b1e103815d'), '?') || ' h)',
       EXISTS (SELECT 1 FROM volunteer_settings WHERE platform_customer_id = 'cdd3410d-f112-4be8-acb6-15b1e103815d')
UNION ALL
SELECT 'MCAS geofence point set (false until you run the geofence UPDATE)',
       EXISTS (SELECT 1 FROM volunteer_settings WHERE platform_customer_id = 'cdd3410d-f112-4be8-acb6-15b1e103815d'
                 AND geofence_lat IS NOT NULL AND geofence_lng IS NOT NULL)
UNION ALL
SELECT 'table ' || t || ': RLS on, no policy, no anon/authenticated access',
       coalesce((SELECT c.relrowsecurity
                   AND NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t)
                  FROM pg_class c WHERE c.oid = to_regclass('public.' || t)), false)
  FROM unnest(ARRAY['volunteer_shifts', 'volunteer_settings']) t
UNION ALL
SELECT 'kiosk table volunteer_sessions untouched (still exists)', to_regclass('public.volunteer_sessions') IS NOT NULL;
