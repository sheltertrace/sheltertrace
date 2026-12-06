-- Run after 20260928140000_volunteer_foundation.sql. One row per object; every ok should be true.
-- Read-only.
WITH new_tables(t) AS (
  SELECT unnest(ARRAY[
    'volunteer_settings', 'volunteers', 'volunteer_handling_levels', 'volunteer_programs',
    'volunteer_onboarding_progress', 'waiver_versions', 'waiver_signatures', 'volunteer_shifts',
    'animal_volunteer_activities', 'animal_volunteer_photos',
    'volunteer_login_codes', 'volunteer_login_sessions'])
),
animal_cols AS (
  SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'animals'
)
SELECT 'table ' || t || ': exists, RLS on, no anon/authenticated access' AS object,
       coalesce((SELECT c.relrowsecurity
                   AND NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                   AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t)
                  FROM pg_class c WHERE c.oid = to_regclass('public.' || t)), false) AS ok
  FROM new_tables
UNION ALL
SELECT 'animals.platform_customer_id: uuid, nullable, no default',
       EXISTS (SELECT 1 FROM animal_cols WHERE column_name = 'platform_customer_id' AND data_type = 'uuid'
                 AND is_nullable = 'YES' AND column_default IS NULL)
UNION ALL
SELECT 'animals.platform_customer_id: foreign key to platform_customers',
       EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'animals_platform_customer_id_fkey'
                 AND conrelid = 'public.animals'::regclass AND confrelid = 'public.platform_customers'::regclass)
UNION ALL
-- Only animals that already existed when the migration ran: their row version is older than the
-- transaction that created the new tables. Animals inserted or edited afterwards are not judged here.
SELECT 'animals.platform_customer_id: every animal that existed at migration time is MCAS',
       (SELECT max(age(c.xmin)) FROM new_tables JOIN pg_class c ON c.oid = to_regclass('public.' || t)) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM animals a
                        WHERE age(a.xmin) > (SELECT max(age(c.xmin)) FROM new_tables JOIN pg_class c ON c.oid = to_regclass('public.' || t))
                          AND to_jsonb(a)->>'platform_customer_id' IS DISTINCT FROM 'cdd3410d-f112-4be8-acb6-15b1e103815d')
UNION ALL
SELECT 'animals.volunteer_level_required: integer, not null, default 1',
       EXISTS (SELECT 1 FROM animal_cols WHERE column_name = 'volunteer_level_required' AND data_type = 'integer'
                 AND is_nullable = 'NO' AND column_default = '1')
UNION ALL
SELECT 'animals.volunteer_notes: text',
       EXISTS (SELECT 1 FROM animal_cols WHERE column_name = 'volunteer_notes' AND data_type = 'text')
UNION ALL
SELECT 'index idx_animals_platform_customer_id', to_regclass('public.idx_animals_platform_customer_id') IS NOT NULL
UNION ALL
SELECT 'no organization_id column anywhere in public',
       NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'organization_id')
UNION ALL
SELECT 'no animals_with_org view', to_regclass('public.animals_with_org') IS NULL
UNION ALL
SELECT 'volunteer_settings keyed by platform_customer_id',
       EXISTS (SELECT 1 FROM information_schema.key_column_usage k JOIN information_schema.table_constraints c USING (constraint_schema, constraint_name)
                WHERE c.table_schema = 'public' AND c.table_name = 'volunteer_settings' AND c.constraint_type = 'PRIMARY KEY' AND k.column_name = 'platform_customer_id')
UNION ALL
SELECT 'MCAS platform_customers row unchanged',
       EXISTS (SELECT 1 FROM platform_customers WHERE id = 'cdd3410d-f112-4be8-acb6-15b1e103815d'
                 AND account_type = 'shelter' AND account_name = 'Morgan County Animal Services');
