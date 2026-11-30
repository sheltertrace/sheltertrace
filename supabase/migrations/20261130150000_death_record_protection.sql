-- Death record and safety flag protection.
--
-- 1. New columns for what the Died in Care form collects.
-- 2. A trigger that rejects any direct change to a recorded death, any direct
--    status change away from Died in Care, and any blanking of is_dangerous /
--    is_cruelty_case -- whatever code, stale tab or API call sends it.
-- 3. correct_animal_record(): the only way to change those values. It verifies
--    the caller's signed session, requires an Administrator and a reason, and
--    appends the original values to an append-only history. A server route can
--    call the same function later; nothing in it depends on the browser.
--
-- Run BEFORE deploying the matching app release (it writes the new columns).
-- Requires 20260928090000_staff_session_signing.sql.

SET search_path = public, extensions;

BEGIN;

-- == 1. Columns ===============================================================
ALTER TABLE animals
  ADD COLUMN IF NOT EXISTS death_time_unknown   BOOLEAN,
  ADD COLUMN IF NOT EXISTS cause_of_death_other TEXT,
  ADD COLUMN IF NOT EXISTS death_vet_contacted  BOOLEAN,
  ADD COLUMN IF NOT EXISTS death_vet_name       TEXT,
  ADD COLUMN IF NOT EXISTS death_attending_staff TEXT;

-- == 2. Append-only history ===================================================
CREATE TABLE IF NOT EXISTS animal_record_corrections (
  id                BIGSERIAL PRIMARY KEY,
  animal_id         TEXT NOT NULL,   -- no FK: history outlives the animal row
  corrected_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  corrected_by_id   TEXT NOT NULL,
  corrected_by_name TEXT NOT NULL,
  reason            TEXT NOT NULL,
  original_values   JSONB NOT NULL,
  new_values        JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_animal_record_corrections_animal ON animal_record_corrections (animal_id);
ALTER TABLE animal_record_corrections ENABLE ROW LEVEL SECURITY;   -- and deliberately NO policies
REVOKE ALL ON TABLE animal_record_corrections FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION animal_record_corrections_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Correction history is append-only.';
END $$;
DROP TRIGGER IF EXISTS animal_record_corrections_append_only ON animal_record_corrections;
CREATE TRIGGER animal_record_corrections_append_only
  BEFORE UPDATE OR DELETE ON animal_record_corrections
  FOR EACH ROW EXECUTE FUNCTION animal_record_corrections_append_only();

-- == 3. Protection trigger ====================================================
CREATE OR REPLACE FUNCTION animal__death_fields(a animals) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'death_date', a.death_date, 'death_time', a.death_time, 'death_time_unknown', a.death_time_unknown,
    'cause_of_death', a.cause_of_death, 'cause_of_death_other', a.cause_of_death_other,
    'death_location', a.death_location, 'death_notes', a.death_notes, 'body_disposition', a.body_disposition,
    'death_attending_staff', a.death_attending_staff,
    'death_vet_contacted', a.death_vet_contacted, 'death_vet_name', a.death_vet_name,
    'death_recorded_by', a.death_recorded_by, 'death_recorded_at', a.death_recorded_at)
$$;

CREATE OR REPLACE FUNCTION animals_protect_records() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_setting('app.animal_correction', true) = 'on' THEN RETURN NEW; END IF;

  IF OLD.is_dangerous IS TRUE AND NEW.is_dangerous IS NULL THEN
    RAISE EXCEPTION 'The dangerous-animal flag cannot be blanked. Use a logged correction.' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.is_cruelty_case IS TRUE AND NEW.is_cruelty_case IS NULL THEN
    RAISE EXCEPTION 'The cruelty-case flag cannot be blanked. Use a logged correction.' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'Died in Care' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'This animal is recorded as Died in Care. Its status can only be changed by a logged correction.' USING ERRCODE = 'P0001';
  END IF;
  IF (OLD.status = 'Died in Care' OR OLD.death_recorded_at IS NOT NULL)
     AND animal__death_fields(NEW) IS DISTINCT FROM animal__death_fields(OLD) THEN
    RAISE EXCEPTION 'A recorded death can only be changed by a logged correction.' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'Died in Care' AND NEW.kennel IS NOT NULL AND NEW.kennel IS DISTINCT FROM OLD.kennel THEN
    RAISE EXCEPTION 'A deceased animal cannot be assigned to a kennel.' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status = 'Died in Care' AND OLD.status IS DISTINCT FROM 'Died in Care'
     AND (NEW.death_date IS NULL OR NEW.cause_of_death IS NULL) THEN
    RAISE EXCEPTION 'Died in Care requires a date and cause of death.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS animals_protect_records ON animals;
CREATE TRIGGER animals_protect_records
  BEFORE UPDATE ON animals
  FOR EACH ROW EXECUTE FUNCTION animals_protect_records();

-- == 4. Corrections ===========================================================
-- Internal: applies one correction and its history row in one transaction.
-- Callers must already have established who the actor is.
-- p_changes keys: any death_* / cause / disposition field, is_dangerous,
-- is_cruelty_case, status, and euthanasia_reason (required for Euthanized).
CREATE OR REPLACE FUNCTION animal__apply_correction(
  p_animal_id text, p_changes jsonb, p_reason text, p_actor_id text, p_actor_name text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  death_keys text[] := ARRAY['death_date','death_time','death_time_unknown','cause_of_death','cause_of_death_other',
    'death_location','death_notes','body_disposition','death_attending_staff','death_vet_contacted','death_vet_name',
    'death_recorded_by'];
  flag_keys text[] := ARRAY['is_dangerous','is_cruelty_case'];
  -- Statuses a death record may be corrected to. Euthanized keeps the death
  -- record; any other means the death was recorded in error and clears it.
  live_statuses text[] := ARRAY['Available','Adopted','Foster','Hold','Medical Hold','Quarantine','Pending','Transferred','Redeemed'];
  o animals; n animals; r animals;
  has_death boolean; new_status text; k text; originals jsonb; news jsonb;
BEGIN
  IF length(trim(coalesce(p_reason, ''))) < 10 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  SELECT * INTO o FROM animals WHERE id = p_animal_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  has_death := o.status = 'Died in Care' OR o.death_recorded_at IS NOT NULL;

  FOR k IN SELECT jsonb_object_keys(p_changes) LOOP
    IF k = ANY (flag_keys) THEN CONTINUE; END IF;
    IF NOT (k = ANY (death_keys) OR k IN ('status', 'euthanasia_reason')) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'field_not_correctable', 'field', k);
    END IF;
    IF NOT has_death THEN
      RETURN jsonb_build_object('ok', false, 'error', 'no_death_record');
    END IF;
  END LOOP;

  -- Keys that are absent keep their stored value.
  r := jsonb_populate_record(o, p_changes - 'status' - 'euthanasia_reason');
  new_status := coalesce(p_changes->>'status', o.status);

  IF new_status IS DISTINCT FROM o.status THEN
    IF o.status <> 'Died in Care' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'status_not_correctable');
    END IF;
    IF new_status = 'Euthanized' THEN
      IF trim(coalesce(p_changes->>'euthanasia_reason', '')) = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'euthanasia_reason_required');
      END IF;
      r.euthanasia := coalesce(nullif(o.euthanasia, 'null'::jsonb), '{}'::jsonb)
        || jsonb_build_object('date', r.death_date, 'reason', p_changes->>'euthanasia_reason');
    ELSIF new_status = ANY (live_statuses) THEN
      r.death_date := NULL; r.death_time := NULL; r.death_time_unknown := NULL; r.cause_of_death := NULL;
      r.cause_of_death_other := NULL; r.death_location := NULL; r.death_notes := NULL; r.body_disposition := NULL;
      r.death_attending_staff := NULL; r.death_vet_contacted := NULL; r.death_vet_name := NULL;
      r.death_recorded_by := NULL; r.death_recorded_at := NULL;
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'status_not_correctable');
    END IF;
    r.status := new_status;
    r.sub_status := NULL;
  END IF;

  IF has_death AND r.death_recorded_at IS NOT NULL AND (
       r.death_date IS NULL OR coalesce(trim(r.cause_of_death), '') = '' OR coalesce(trim(r.death_location), '') = ''
       OR coalesce(trim(r.death_notes), '') = '' OR coalesce(trim(r.body_disposition), '') = ''
       OR coalesce(trim(r.death_recorded_by), '') = '') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'required_field_blank');
  END IF;
  IF r.death_time_unknown IS TRUE THEN r.death_time := NULL; END IF;
  IF r.cause_of_death IS DISTINCT FROM 'Other' THEN r.cause_of_death_other := NULL; END IF;
  IF p_changes ? 'cause_of_death' AND r.cause_of_death = 'Other' AND coalesce(trim(r.cause_of_death_other), '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cause_other_required');
  END IF;
  IF r.death_vet_contacted IS NOT TRUE THEN r.death_vet_name := NULL; END IF;

  PERFORM set_config('app.animal_correction', 'on', true);
  UPDATE animals SET
    death_date = r.death_date, death_time = r.death_time, death_time_unknown = r.death_time_unknown,
    cause_of_death = r.cause_of_death, cause_of_death_other = r.cause_of_death_other,
    death_location = r.death_location, death_notes = r.death_notes, body_disposition = r.body_disposition,
    death_attending_staff = r.death_attending_staff, death_vet_contacted = r.death_vet_contacted,
    death_vet_name = r.death_vet_name, death_recorded_by = r.death_recorded_by, death_recorded_at = r.death_recorded_at,
    is_dangerous = r.is_dangerous, is_cruelty_case = r.is_cruelty_case,
    status = r.status, sub_status = r.sub_status, euthanasia = r.euthanasia,
    updated_by = p_actor_name
  WHERE id = o.id RETURNING * INTO n;
  PERFORM set_config('app.animal_correction', 'off', true);

  SELECT jsonb_object_agg(a.key, a.value), jsonb_object_agg(a.key, b.value) INTO originals, news
    FROM jsonb_each(to_jsonb(o)) a JOIN jsonb_each(to_jsonb(n)) b USING (key)
   WHERE a.value IS DISTINCT FROM b.value AND a.key NOT IN ('updated_at', 'updated_by');
  IF originals IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_change');
  END IF;

  INSERT INTO animal_record_corrections (animal_id, corrected_by_id, corrected_by_name, reason, original_values, new_values)
  VALUES (o.id, p_actor_id, p_actor_name, trim(p_reason), originals, news);

  RETURN jsonb_build_object('ok', true, 'animal', to_jsonb(n));
END $$;
REVOKE EXECUTE ON FUNCTION animal__apply_correction(text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;

-- The only entry point: identity and role come from the database, not the caller.
CREATE OR REPLACE FUNCTION correct_animal_record(p_token text, p_animal_id text, p_changes jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE v jsonb; a jsonb;
BEGIN
  v := staff_verify_session(p_token);
  IF NOT (v->>'ok')::boolean THEN RETURN jsonb_build_object('ok', false, 'error', 'session'); END IF;
  a := v->'account';
  IF a->>'role' IS DISTINCT FROM 'Administrator' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  RETURN animal__apply_correction(p_animal_id, p_changes, p_reason, a->>'id',
    coalesce(nullif(trim(concat_ws(' ', a->>'first_name', a->>'last_name')), ''), a->>'username'));
END $$;
REVOKE EXECUTE ON FUNCTION correct_animal_record(text, text, jsonb, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION correct_animal_record(text, text, jsonb, text) TO anon, authenticated;

-- History is readable by signed-in shelter staff only.
CREATE OR REPLACE FUNCTION get_animal_record_corrections(p_token text, p_animal_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  v := staff_verify_session(p_token);
  IF NOT (v->>'ok')::boolean THEN RETURN jsonb_build_object('ok', false, 'error', 'session'); END IF;
  IF coalesce(v->'account'->>'account_type', 'shelter') <> 'shelter' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  RETURN jsonb_build_object('ok', true, 'corrections', coalesce(
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id DESC) FROM animal_record_corrections c WHERE c.animal_id = p_animal_id),
    '[]'::jsonb));
END $$;
REVOKE EXECUTE ON FUNCTION get_animal_record_corrections(text, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION get_animal_record_corrections(text, text) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
