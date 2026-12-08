-- Run right after 20261208150000_animal_intake_completed_at.sql (before the deploy).
-- Read-only. Every ok should be true; rows that say "shown" are counts for you to read.
SELECT 'column animals.intake_completed_at: timestamptz, nullable, no default' AS check,
       EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'animals' AND column_name = 'intake_completed_at'
                  AND data_type = 'timestamp with time zone' AND is_nullable = 'YES' AND column_default IS NULL) AS ok
UNION ALL
SELECT 'triggers animals_updated_at and animals_protect_records both present and ENABLED',
       (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.animals'::regclass AND NOT tgisinternal
          AND tgenabled = 'O' AND tgname IN ('animals_updated_at', 'animals_protect_records')) = 2
UNION ALL
SELECT 'no other trigger on animals',
       NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.animals'::regclass AND NOT tgisinternal
                     AND tgname NOT IN ('animals_updated_at', 'animals_protect_records'))
UNION ALL
SELECT 'every animal with a created_at has intake_completed_at = created_at',
       NOT EXISTS (SELECT 1 FROM animals WHERE created_at IS NOT NULL AND intake_completed_at IS DISTINCT FROM created_at)
UNION ALL
SELECT 'every animal without created_at but with intake_date has it from intake_date',
       NOT EXISTS (SELECT 1 FROM animals WHERE created_at IS NULL AND intake_date IS NOT NULL
                     AND intake_completed_at IS DISTINCT FROM intake_date::timestamptz)
UNION ALL
SELECT 'shown: animals left NULL (no created_at and no intake_date): '
       || (SELECT count(*) FROM animals WHERE intake_completed_at IS NULL), true
UNION ALL
SELECT 'shown: animals backfilled: ' || (SELECT count(*) FROM animals WHERE intake_completed_at IS NOT NULL), true
UNION ALL
-- The backfill touched every row. If it had moved updated_at, nearly all of them
-- would now show an updated_at from the last few minutes.
SELECT 'shown: animals with updated_at in the last 15 minutes (expect only real edits, not ~all): '
       || (SELECT count(*) FROM animals WHERE updated_at > now() - interval '15 minutes')
       || ' of ' || (SELECT count(*) FROM animals), true;
