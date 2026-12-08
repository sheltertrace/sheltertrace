-- ANIMALS: intake_completed_at
--
-- When staff finished this animal's intake. NULL means nobody did: the kennel
-- page shows an "IN!" tag for it, and staff can mark it done on the animal.
-- The app sets it at "Complete Intake" in the staff wizard and when a field
-- intake syncs with nothing left over. ShelterBuddy imports and anything
-- created another way start NULL.
--
-- BACKFILL: every EXISTING animal gets its created_at. The animals already in
-- the database were taken in long ago and cared for since; their intakes were
-- finished in every sense that matters. Leaving them NULL would put an "intake
-- not complete" tag on about 1,800 historical records on day one, and a tag
-- that is always on is a tag nobody reads. The value is "when the record was
-- created", not a claim about when paperwork was signed.
--
-- updated_at IS NOT TOUCHED. updated_at is evidence (the sanitizer
-- investigation reads it), and the animals_updated_at trigger sets it to now()
-- on every UPDATE. A column DEFAULT cannot be used to fill this column (the
-- 20260928140000 technique): Postgres does not allow a DEFAULT to refer to
-- another column, so DEFAULT cannot copy each row's own created_at. So the fill
-- is one UPDATE with that one trigger switched off inside this transaction
-- (other sessions never see it off: DDL is transactional and the table is
-- locked until COMMIT). The migration proves before committing that no row's
-- updated_at changed, and that the trigger is back on.
--
-- Run once. It aborts, changing nothing, if the column exists or if animals has
-- triggers other than the two this was written against.

BEGIN;
SET LOCAL search_path = public, extensions;
SET LOCAL lock_timeout = '10s';

-- == 0. Preconditions =========================================================
DO $$
DECLARE found text;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'animals' AND column_name = 'intake_completed_at') THEN
    RAISE EXCEPTION 'animals.intake_completed_at already exists. Nothing changed.';
  END IF;
  SELECT string_agg(tgname, ', ' ORDER BY tgname) INTO found
    FROM pg_trigger WHERE tgrelid = 'public.animals'::regclass AND NOT tgisinternal;
  IF found IS DISTINCT FROM 'animals_protect_records, animals_updated_at' THEN
    RAISE EXCEPTION 'animals has triggers this migration was not written for: %. Nothing changed.', found;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.animals'::regclass AND NOT tgisinternal AND tgenabled <> 'O') THEN
    RAISE EXCEPTION 'An animals trigger is already disabled. Nothing changed.';
  END IF;
END $$;

LOCK TABLE animals IN SHARE ROW EXCLUSIVE MODE;   -- no writes until COMMIT

CREATE TEMP TABLE _animals_before ON COMMIT DROP AS
  SELECT count(*) AS n,
         md5(coalesce(string_agg(id || '|' || coalesce(updated_at::text, '-'), ',' ORDER BY id COLLATE "C"), '')) AS fp
    FROM animals;

-- == 1. The column ============================================================
ALTER TABLE animals ADD COLUMN intake_completed_at timestamptz;
COMMENT ON COLUMN animals.intake_completed_at IS
  'When staff finished the intake (staff wizard Complete Intake, a clean field-intake sync, or marked by staff). NULL: not finished. Animals existing on 2026-12-08 were backfilled with created_at.';

-- == 2. Backfill existing animals, updated_at untouched =======================
ALTER TABLE animals DISABLE TRIGGER animals_updated_at;
UPDATE animals SET intake_completed_at = coalesce(created_at, intake_date::timestamptz);
ALTER TABLE animals ENABLE TRIGGER animals_updated_at;

-- == 3. Prove it before committing ============================================
DO $$
DECLARE b record; n bigint; fp text;
BEGIN
  SELECT * INTO b FROM _animals_before;
  SELECT count(*), md5(coalesce(string_agg(id || '|' || coalesce(updated_at::text, '-'), ',' ORDER BY id COLLATE "C"), ''))
    INTO n, fp FROM animals;
  IF n <> b.n OR fp <> b.fp THEN
    RAISE EXCEPTION 'updated_at changed on some animal (or the row count changed). Nothing kept.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.animals'::regclass AND NOT tgisinternal AND tgenabled <> 'O') THEN
    RAISE EXCEPTION 'An animals trigger is not enabled. Nothing kept.';
  END IF;
  IF EXISTS (SELECT 1 FROM animals WHERE intake_completed_at IS NULL AND (created_at IS NOT NULL OR intake_date IS NOT NULL)) THEN
    RAISE EXCEPTION 'An existing animal was not backfilled. Nothing kept.';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
