-- VOLUNTEER PORTAL PHASE 2, STAGE 1 — hours.
--
-- Adds to volunteer_shifts what the portal and the staff verification queue
-- need: where a phone clock-in happened relative to the shelter, whether a
-- forgotten shift was closed automatically, and staff rejection. Nothing here
-- touches the kiosk table volunteer_sessions.
--
-- What counts as banked hours is `verified = true` and nothing else. The
-- constraints below make a verified shift always closed and always stamped
-- with who verified it and when, never also rejected; the trigger freezes a
-- shift's times once staff have verified or rejected it.
--
-- Two things for later stages ride along, cheaper now than a second migration:
-- volunteers.date_of_birth (the waiver's guardian-signature rule needs it) and
-- a 'waiver' onboarding step for every volunteer already active, who signed on
-- paper. waiver_signatures is left alone: it is the immutable record of an
-- online signature, and none of these volunteers made one.
--
-- volunteer_shifts stays locked: RLS on, no policies, no anon/authenticated
-- access. The script proves that again before committing.
--
-- Run once. It aborts, changing nothing, if volunteer_shifts is missing or
-- already has these columns, or volunteers already has date_of_birth.

BEGIN;
SET LOCAL search_path = public, extensions;

-- == 0. Preconditions =========================================================
DO $$
DECLARE found_cols text;
BEGIN
  IF to_regclass('public.volunteer_shifts') IS NULL OR to_regclass('public.volunteer_settings') IS NULL THEN
    RAISE EXCEPTION 'volunteer_shifts / volunteer_settings not found: run 20260928140000_volunteer_foundation.sql first. Nothing changed.';
  END IF;
  SELECT string_agg(column_name, ', ') INTO found_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'volunteer_shifts'
     AND column_name IN ('location_check', 'clock_in_accuracy_m', 'clock_in_distance_m', 'auto_closed',
                         'auto_closed_at', 'rejected_by', 'rejected_at', 'review_note');
  IF found_cols IS NOT NULL THEN
    RAISE EXCEPTION 'volunteer_shifts already has: %. Nothing changed.', found_cols;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'volunteers' AND column_name = 'date_of_birth') THEN
    RAISE EXCEPTION 'volunteers already has date_of_birth. Nothing changed.';
  END IF;
END $$;

-- == 1. Clock-in location, as checked by the server ===========================
-- inside / outside: coordinates compared with volunteer_settings' geofence.
-- denied: the volunteer refused location permission. unavailable: the phone
-- could not get a fix. no_geofence: coordinates captured, but the shelter's
-- geofence point is not set, so there was nothing to compare against.
-- NULL for kiosk shifts. outside/denied/unavailable are shown to staff as flags.
ALTER TABLE volunteer_shifts ADD COLUMN location_check text
  CONSTRAINT volunteer_shifts_location_check_values
  CHECK (location_check IN ('inside', 'outside', 'denied', 'unavailable', 'no_geofence'));
ALTER TABLE volunteer_shifts ADD COLUMN clock_in_accuracy_m numeric;
ALTER TABLE volunteer_shifts ADD COLUMN clock_in_distance_m integer;

-- == 2. Auto-close ============================================================
-- A shift still open after volunteer_settings.auto_close_shift_after_hours is
-- closed at clock_in + that many hours, the next time the app reads or writes
-- it (no cron). auto_closed marks it for the volunteer and for staff.
ALTER TABLE volunteer_shifts ADD COLUMN auto_closed boolean NOT NULL DEFAULT false;
ALTER TABLE volunteer_shifts ADD COLUMN auto_closed_at timestamptz;

-- == 3. Staff rejection =======================================================
ALTER TABLE volunteer_shifts ADD COLUMN rejected_by text REFERENCES staff_accounts(id);
ALTER TABLE volunteer_shifts ADD COLUMN rejected_at timestamptz;
ALTER TABLE volunteer_shifts ADD COLUMN review_note text;

-- == 4. What counts is verified, and verified means reviewed ==================
ALTER TABLE volunteer_shifts ADD CONSTRAINT volunteer_shifts_out_after_in
  CHECK (clock_out IS NULL OR clock_out >= clock_in);
ALTER TABLE volunteer_shifts ADD CONSTRAINT volunteer_shifts_verified_is_stamped
  CHECK (NOT verified OR (clock_out IS NOT NULL AND verified_by IS NOT NULL AND verified_at IS NOT NULL));
ALTER TABLE volunteer_shifts ADD CONSTRAINT volunteer_shifts_not_verified_and_rejected
  CHECK (NOT (verified AND rejected_at IS NOT NULL));
ALTER TABLE volunteer_shifts ADD CONSTRAINT volunteer_shifts_rejection_is_stamped
  CHECK ((rejected_at IS NULL) = (rejected_by IS NULL) AND (rejected_at IS NULL OR clock_out IS NOT NULL));
ALTER TABLE volunteer_shifts ADD CONSTRAINT volunteer_shifts_auto_close_is_stamped
  CHECK (NOT auto_closed OR (clock_out IS NOT NULL AND auto_closed_at IS NOT NULL));

-- Once staff have verified or rejected a shift, it is final: its times, owner,
-- source and the review itself (who, when, which way) cannot change. Banked
-- hours cannot be un-banked, nor rejected hours quietly banked. A genuine
-- correction is a deliberate act by whoever runs SQL as the table owner.
CREATE FUNCTION volunteer_shifts_freeze_reviewed() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (OLD.verified OR OLD.rejected_at IS NOT NULL)
     AND (NEW.clock_in IS DISTINCT FROM OLD.clock_in
       OR NEW.clock_out IS DISTINCT FROM OLD.clock_out
       OR NEW.volunteer_id IS DISTINCT FROM OLD.volunteer_id
       OR NEW.platform_customer_id IS DISTINCT FROM OLD.platform_customer_id
       OR NEW.source IS DISTINCT FROM OLD.source
       OR NEW.auto_closed IS DISTINCT FROM OLD.auto_closed
       OR NEW.verified IS DISTINCT FROM OLD.verified
       OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
       OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
       OR NEW.rejected_by IS DISTINCT FROM OLD.rejected_by
       OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at) THEN
    RAISE EXCEPTION 'volunteer shift % has been reviewed; it cannot change', OLD.id;
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION volunteer_shifts_freeze_reviewed() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER volunteer_shifts_freeze_reviewed BEFORE UPDATE ON volunteer_shifts
  FOR EACH ROW EXECUTE FUNCTION volunteer_shifts_freeze_reviewed();

-- == 5. One open shift per volunteer, enforced by the database ================
-- A double tap on a bad connection cannot start a second shift.
DROP INDEX IF EXISTS idx_volunteer_shifts_open;
CREATE UNIQUE INDEX volunteer_shifts_one_open ON volunteer_shifts(volunteer_id) WHERE clock_out IS NULL;

-- The staff queue: closed shifts nobody has reviewed yet.
CREATE INDEX idx_volunteer_shifts_unreviewed ON volunteer_shifts(platform_customer_id, clock_in)
  WHERE NOT verified AND rejected_at IS NULL;

-- == 6. MCAS settings row with the defaults (200 m, 8 h) ======================
-- The geofence point itself is left unset; see the separate UPDATE you fill in.
INSERT INTO volunteer_settings (platform_customer_id)
VALUES ('cdd3410d-f112-4be8-acb6-15b1e103815d')
ON CONFLICT (platform_customer_id) DO NOTHING;

-- == 7. Volunteers: date of birth (for later stages) ==========================
-- Nullable: no current volunteer has one recorded. The waiver stage will
-- require it before an online signature, to decide whether a guardian signs.
ALTER TABLE volunteers ADD COLUMN date_of_birth date
  CONSTRAINT volunteers_date_of_birth_plausible CHECK (date_of_birth >= DATE '1900-01-01');

-- == 8. Paper waivers already on file =========================================
-- Every MCAS volunteer active when this runs signed a paper waiver. Record that
-- as their completed 'waiver' onboarding step, so the online waiver stage does
-- not ask them to sign again. Volunteers added afterwards get no such row.
-- completed_at is when this was recorded, not when the paper was signed.
INSERT INTO volunteer_onboarding_progress (volunteer_id, step, completed_at, completed_by, notes)
SELECT id, 'waiver', now(), NULL,
       'Paper waiver on file at the shelter, signed before the online waiver existed. Recorded by migration 20261207120000.'
  FROM volunteers
 WHERE platform_customer_id = 'cdd3410d-f112-4be8-acb6-15b1e103815d'
   AND status = 'active'
ON CONFLICT (volunteer_id, step) DO NOTHING;

-- == 9. Prove the lock still holds before committing ==========================
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(t, ', ') INTO bad
    FROM unnest(ARRAY['volunteer_shifts', 'volunteer_settings', 'volunteers', 'volunteer_onboarding_progress']) t
    LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || t)
   WHERE c.oid IS NULL
      OR NOT c.relrowsecurity
      OR EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t)
      OR has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
      OR has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Not locked: %. Nothing changed.', bad;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
