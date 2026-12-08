-- VOLUNTEER HOURS: NO REVIEW STEP. HOURS COUNT WHEN LOGGED; STAFF EDITS ARE AUDITED.
--
-- Replaces 20261207120000's review model (verify / reject, frozen once
-- reviewed). A closed shift now counts as soon as it is logged. Staff look at
-- exceptions (outside the geofence, no location, auto-closed) and may correct
-- the times, add a note, or delete a shift that should not exist.
--
-- The control is no longer a freeze but an append-only audit trail,
-- volunteer_shift_audit, written by a trigger on volunteer_shifts. Every edit
-- of a finished shift and every deletion is recorded with who, when, and the
-- old and new values; a deleted shift's whole row is kept, so it can be put
-- back. The trigger fires whatever makes the change: the app (which names the
-- staff account through volunteer_shift_staff_edit / _delete), the SQL editor
-- (recorded with the database role, no staff account), anything. A volunteer
-- clocking out, or the app auto-closing a forgotten shift, finishes a shift
-- and is not an edit, so it is not recorded.
--
-- The review columns (verified, verified_by, verified_at, rejected_by,
-- rejected_at, review_note) are KEPT, unused: the version deployed when this
-- runs still reads them, and dropping them first would break every volunteer
-- request until the new version is live. Drop them in a follow-up migration
-- once this deploy is live.
--
-- Shifts staff had REJECTED are deleted here, through the audit trail (the
-- whole row kept, the rejecting staff account named), because under the new
-- model a shift that exists counts.
--
-- Run once, after 20261207120000. It aborts, changing nothing, if that has
-- not run or this already has.

BEGIN;
SET LOCAL search_path = public, extensions;

-- == 0. Preconditions =========================================================
DO $$
BEGIN
  IF to_regclass('public.volunteer_shifts') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'volunteer_shifts_freeze_reviewed'
                     AND tgrelid = 'public.volunteer_shifts'::regclass) THEN
    RAISE EXCEPTION 'volunteer_shifts_freeze_reviewed not found: run 20261207120000_volunteer_hours.sql first, or this migration already ran. Nothing changed.';
  END IF;
  IF to_regclass('public.volunteer_shift_audit') IS NOT NULL THEN
    RAISE EXCEPTION 'volunteer_shift_audit already exists. Nothing changed.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE EXCEPTION 'role service_role not found. Nothing changed.';
  END IF;
END $$;

-- == 1. Remove the review controls ============================================
DROP TRIGGER volunteer_shifts_freeze_reviewed ON volunteer_shifts;
DROP FUNCTION volunteer_shifts_freeze_reviewed();
ALTER TABLE volunteer_shifts DROP CONSTRAINT volunteer_shifts_verified_is_stamped;
ALTER TABLE volunteer_shifts DROP CONSTRAINT volunteer_shifts_not_verified_and_rejected;
ALTER TABLE volunteer_shifts DROP CONSTRAINT volunteer_shifts_rejection_is_stamped;
DROP INDEX idx_volunteer_shifts_unreviewed;
-- Kept: volunteer_shifts_out_after_in, volunteer_shifts_auto_close_is_stamped,
-- volunteer_shifts_location_check_values, and the one-open-shift unique index.

-- The staff hours list: a customer's shifts by date.
CREATE INDEX idx_volunteer_shifts_customer_clock_in ON volunteer_shifts(platform_customer_id, clock_in DESC);

COMMENT ON COLUMN volunteer_shifts.notes IS 'Staff note on the shift. Staff only; never shown to the volunteer.';
COMMENT ON COLUMN volunteer_shifts.verified    IS 'UNUSED since 20261208120000 (hours count when logged). Drop in a follow-up.';
COMMENT ON COLUMN volunteer_shifts.verified_by IS 'UNUSED since 20261208120000. Drop in a follow-up.';
COMMENT ON COLUMN volunteer_shifts.verified_at IS 'UNUSED since 20261208120000. Drop in a follow-up.';
COMMENT ON COLUMN volunteer_shifts.rejected_by IS 'UNUSED since 20261208120000. Drop in a follow-up.';
COMMENT ON COLUMN volunteer_shifts.rejected_at IS 'UNUSED since 20261208120000. Drop in a follow-up.';
COMMENT ON COLUMN volunteer_shifts.review_note IS 'UNUSED since 20261208120000. Drop in a follow-up.';

-- == 2. The audit trail: append-only ==========================================
CREATE TABLE volunteer_shift_audit (
  id                   bigserial PRIMARY KEY,
  shift_id             uuid NOT NULL,          -- no foreign key: the shift may be gone
  volunteer_id         text NOT NULL,
  platform_customer_id uuid NOT NULL,
  action               text NOT NULL CHECK (action IN ('edit', 'delete')),
  changed_at           timestamptz NOT NULL DEFAULT now(),
  -- The staff account that made the change through the app. NULL: not made
  -- through the app (e.g. the SQL editor); db_role says which database role.
  changed_by           text,
  changed_by_username  text,                   -- as it was at the time
  changed_by_role      text,
  db_role              text NOT NULL,
  reason               text,
  -- edit: the changed columns, before and after. delete: the whole row, and NULL.
  old_values           jsonb NOT NULL,
  new_values           jsonb,
  CONSTRAINT volunteer_shift_audit_values_match_action CHECK ((action = 'edit') = (new_values IS NOT NULL))
);
CREATE INDEX idx_volunteer_shift_audit_shift ON volunteer_shift_audit(shift_id, changed_at);
CREATE INDEX idx_volunteer_shift_audit_customer ON volunteer_shift_audit(platform_customer_id, changed_at DESC);

ALTER TABLE volunteer_shift_audit ENABLE ROW LEVEL SECURITY;
-- Supabase grants new tables to anon, authenticated and service_role by default. Take it all back:
-- the app (service_role) may only read. Rows are written by the trigger below, as the table owner.
REVOKE ALL ON TABLE volunteer_shift_audit FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE volunteer_shift_audit_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE volunteer_shift_audit TO service_role;

CREATE FUNCTION volunteer_shift_audit_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'volunteer_shift_audit is append-only: % is not allowed', TG_OP;
END $$;
REVOKE EXECUTE ON FUNCTION volunteer_shift_audit_append_only() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER volunteer_shift_audit_no_update_delete BEFORE UPDATE OR DELETE ON volunteer_shift_audit
  FOR EACH ROW EXECUTE FUNCTION volunteer_shift_audit_append_only();
CREATE TRIGGER volunteer_shift_audit_no_truncate BEFORE TRUNCATE ON volunteer_shift_audit
  FOR EACH STATEMENT EXECUTE FUNCTION volunteer_shift_audit_append_only();

-- == 3. Every edit of a finished shift, and every deletion, is recorded =======
-- The acting staff account comes from the transaction-local setting
-- sheltertrace.shift_actor, which only the two staff functions below set.
CREATE FUNCTION volunteer_shifts_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  actor  text := nullif(current_setting('sheltertrace.shift_actor', true), '');
  why    text := nullif(current_setting('sheltertrace.shift_reason', true), '');
  -- SET ROLE (how PostgREST runs a request as service_role) survives SECURITY DEFINER; session_user otherwise.
  dbrole text := coalesce(nullif(current_setting('role', true), 'none'), session_user);
  who_username text; who_role text;
  o jsonb; n jsonb; old_changed jsonb; new_changed jsonb;
BEGIN
  IF actor IS NOT NULL THEN
    SELECT s.username, s.role INTO who_username, who_role FROM staff_accounts s WHERE s.id = actor;
  END IF;

  IF TG_OP = 'DELETE' THEN
    INSERT INTO volunteer_shift_audit (shift_id, volunteer_id, platform_customer_id, action,
      changed_by, changed_by_username, changed_by_role, db_role, reason, old_values, new_values)
    VALUES (OLD.id, OLD.volunteer_id, OLD.platform_customer_id, 'delete',
      actor, who_username, who_role, dbrole, why, to_jsonb(OLD), NULL);
    RETURN OLD;
  END IF;

  o := to_jsonb(OLD);
  n := to_jsonb(NEW);
  SELECT jsonb_object_agg(k, o -> k), jsonb_object_agg(k, n -> k)
    INTO old_changed, new_changed
    FROM jsonb_object_keys(o) AS k
   WHERE (o -> k) IS DISTINCT FROM (n -> k);
  IF old_changed IS NULL THEN
    RETURN NEW; -- nothing changed
  END IF;

  -- Finishing an open shift (the volunteer clocking out, or the app auto-closing
  -- it) is not an edit. Anything a staff function does, and any other change to
  -- a shift, is.
  IF actor IS NULL AND OLD.clock_out IS NULL
     AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(old_changed) AS k
                      WHERE k NOT IN ('clock_out', 'auto_closed', 'auto_closed_at', 'duration_minutes')) THEN
    RETURN NEW;
  END IF;

  INSERT INTO volunteer_shift_audit (shift_id, volunteer_id, platform_customer_id, action,
    changed_by, changed_by_username, changed_by_role, db_role, reason, old_values, new_values)
  VALUES (NEW.id, OLD.volunteer_id, OLD.platform_customer_id, 'edit',
    actor, who_username, who_role, dbrole, why, old_changed, new_changed);
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION volunteer_shifts_audit() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER volunteer_shifts_audit AFTER UPDATE OR DELETE ON volunteer_shifts
  FOR EACH ROW EXECUTE FUNCTION volunteer_shifts_audit();

-- == 4. Staff edit and delete, naming the staff account =======================
-- Called by the app on the service role, after it has checked the signed staff
-- session and an exact role. p_staff_id is that session's account, never a
-- value from the request. Scoped to the staff account's customer.
CREATE FUNCTION volunteer_shift_staff_edit(
  p_customer_id uuid, p_shift_id uuid, p_staff_id text,
  p_clock_in timestamptz, p_clock_out timestamptz, p_set_note boolean, p_note text
) RETURNS SETOF volunteer_shifts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM staff_accounts WHERE id = p_staff_id AND coalesce(active, true)) THEN
    RAISE EXCEPTION 'volunteer_shift_staff_edit: unknown or inactive staff account' USING ERRCODE = '42501';
  END IF;
  IF p_clock_in > now() + interval '5 minutes' OR p_clock_out > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'volunteer_shift_staff_edit: a shift cannot be in the future' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('sheltertrace.shift_actor', p_staff_id, true);
  PERFORM set_config('sheltertrace.shift_reason', '', true);
  RETURN QUERY
    UPDATE volunteer_shifts
       SET clock_in  = coalesce(p_clock_in, clock_in),
           clock_out = coalesce(p_clock_out, clock_out),
           notes     = CASE WHEN p_set_note THEN nullif(btrim(coalesce(p_note, '')), '') ELSE notes END
     WHERE id = p_shift_id AND platform_customer_id = p_customer_id
    RETURNING *;
  PERFORM set_config('sheltertrace.shift_actor', '', true);
END $$;

CREATE FUNCTION volunteer_shift_staff_delete(
  p_customer_id uuid, p_shift_id uuid, p_staff_id text, p_reason text
) RETURNS SETOF volunteer_shifts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM staff_accounts WHERE id = p_staff_id AND coalesce(active, true)) THEN
    RAISE EXCEPTION 'volunteer_shift_staff_delete: unknown or inactive staff account' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('sheltertrace.shift_actor', p_staff_id, true);
  PERFORM set_config('sheltertrace.shift_reason', coalesce(btrim(p_reason), ''), true);
  RETURN QUERY
    DELETE FROM volunteer_shifts
     WHERE id = p_shift_id AND platform_customer_id = p_customer_id
    RETURNING *;
  PERFORM set_config('sheltertrace.shift_actor', '', true);
  PERFORM set_config('sheltertrace.shift_reason', '', true);
END $$;

REVOKE EXECUTE ON FUNCTION volunteer_shift_staff_edit(uuid, uuid, text, timestamptz, timestamptz, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION volunteer_shift_staff_delete(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION volunteer_shift_staff_edit(uuid, uuid, text, timestamptz, timestamptz, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION volunteer_shift_staff_delete(uuid, uuid, text, text) TO service_role;

-- == 5. Rejected shifts become audited deletions ==============================
-- Under the new model a shift that exists counts, so a shift staff rejected is
-- removed, with the rejecting account and the rejection in the audit record.
DO $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT id, rejected_by, rejected_at, review_note FROM volunteer_shifts WHERE rejected_at IS NOT NULL LOOP
    PERFORM set_config('sheltertrace.shift_actor', coalesce(r.rejected_by, ''), true);
    PERFORM set_config('sheltertrace.shift_reason',
      'Rejected by staff on ' || to_char(r.rejected_at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD')
      || ' under the old review step' || coalesce(': ' || nullif(btrim(r.review_note), ''), '')
      || '. Removed by migration 20261208120000: hours now count when logged.', true);
    DELETE FROM volunteer_shifts WHERE id = r.id;
    n := n + 1;
  END LOOP;
  PERFORM set_config('sheltertrace.shift_actor', '', true);
  PERFORM set_config('sheltertrace.shift_reason', '', true);
  RAISE NOTICE '% rejected shift(s) removed, each recorded in volunteer_shift_audit', n;
END $$;

-- == 6. Prove the locks hold before committing ================================
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(t, ', ') INTO bad
    FROM unnest(ARRAY['volunteer_shifts', 'volunteer_settings', 'volunteer_shift_audit']) t
    LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || t)
   WHERE c.oid IS NULL
      OR NOT c.relrowsecurity
      OR EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t)
      OR has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
      OR has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Not locked: %. Nothing changed.', bad;
  END IF;
  IF has_table_privilege('service_role', 'public.volunteer_shift_audit', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'service_role can write volunteer_shift_audit. Nothing changed.';
  END IF;
  IF has_function_privilege('anon', 'public.volunteer_shift_staff_edit(uuid, uuid, text, timestamptz, timestamptz, boolean, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.volunteer_shift_staff_delete(uuid, uuid, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Staff shift functions are callable by anon/authenticated. Nothing changed.';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
