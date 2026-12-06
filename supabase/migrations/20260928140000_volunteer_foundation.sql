-- VOLUNTEER PWA — Phase 1 foundation: data model only. No RPCs, no public
-- entry points. Every table below is created locked: RLS on, no policies,
-- REVOKE ALL FROM anon/authenticated. Only the server (service-role key, used
-- by app/api/volunteer/*) can reach them.
--
-- Tenancy: platform_customer_id, the same column staff_accounts and the
-- clinic/super-admin code already use, pointing at platform_customers.
-- There is no organization_id column anywhere.
--
-- Morgan County Animal Services is platform_customers.id
-- cdd3410d-f112-4be8-acb6-15b1e103815d (account_type 'shelter'), read from
-- production 2026-12-06. The script aborts unless that row is still the
-- MCAS shelter row.
--
-- Run once. It aborts, changing nothing, if any object it creates already
-- exists. It never UPDATEs animals: the new animals columns are filled by a
-- column default, so no row trigger fires and updated_at is untouched.
--
-- `volunteers` is a separate identity from people with role Volunteer (the
-- roster) and from staff_accounts role Volunteer. `volunteer_login_sessions`
-- is not the kiosk hours table `volunteer_sessions`.

BEGIN;
SET LOCAL search_path = public, extensions;

-- == 0. Preconditions =========================================================
DO $$
DECLARE
  mcas constant uuid := 'cdd3410d-f112-4be8-acb6-15b1e103815d';
  found_objects text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform_customers
                  WHERE id = mcas AND account_type = 'shelter' AND account_name = 'Morgan County Animal Services') THEN
    RAISE EXCEPTION 'platform_customers % is not the Morgan County Animal Services shelter row. Nothing changed.', mcas;
  END IF;

  SELECT string_agg(n, ', ') INTO found_objects
    FROM unnest(ARRAY[
      'volunteer_settings', 'volunteers', 'volunteer_handling_levels', 'volunteer_programs',
      'volunteer_onboarding_progress', 'waiver_versions', 'waiver_signatures', 'volunteer_shifts',
      'animal_volunteer_activities', 'animal_volunteer_photos',
      'volunteer_login_codes', 'volunteer_login_sessions', 'animals_with_org']) n
   WHERE to_regclass('public.' || n) IS NOT NULL;
  IF found_objects IS NOT NULL THEN
    RAISE EXCEPTION 'Already exists: %. Nothing changed.', found_objects;
  END IF;

  SELECT string_agg(column_name, ', ') INTO found_objects
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'animals'
     AND column_name IN ('platform_customer_id', 'organization_id', 'volunteer_level_required', 'volunteer_notes');
  IF found_objects IS NOT NULL THEN
    RAISE EXCEPTION 'animals already has: %. Nothing changed.', found_objects;
  END IF;
END $$;

-- == 1. animals: tenancy + volunteer gating ===================================
-- A constant default fills existing rows without an UPDATE (no triggers fire).
-- The default is then dropped, so new animals are NULL until the insert paths
-- set it, as before; it becomes NOT NULL once they do.
ALTER TABLE animals
  ADD COLUMN platform_customer_id uuid DEFAULT 'cdd3410d-f112-4be8-acb6-15b1e103815d'
    CONSTRAINT animals_platform_customer_id_fkey REFERENCES platform_customers(id);
ALTER TABLE animals ALTER COLUMN platform_customer_id DROP DEFAULT;
ALTER TABLE animals ADD COLUMN volunteer_level_required integer NOT NULL DEFAULT 1;
ALTER TABLE animals ADD COLUMN volunteer_notes text;
CREATE INDEX idx_animals_platform_customer_id ON animals(platform_customer_id);

-- == 2. Per-customer volunteer program settings ===============================
CREATE TABLE volunteer_settings (
  platform_customer_id                 uuid PRIMARY KEY REFERENCES platform_customers(id),
  geofence_lat                         numeric(10, 7),
  geofence_lng                         numeric(10, 7),
  geofence_radius_meters               integer NOT NULL DEFAULT 200,
  min_age                              integer NOT NULL DEFAULT 16,
  require_guardian_signature_under_age integer NOT NULL DEFAULT 18,
  auto_close_shift_after_hours         numeric NOT NULL DEFAULT 8,
  config                               jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at                           timestamptz NOT NULL DEFAULT now()
);

-- == 3. Volunteers (community members — not staff_accounts, not people) =======
CREATE TABLE volunteers (
  id                   text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', ''),
  platform_customer_id uuid NOT NULL REFERENCES platform_customers(id),
  email                text NOT NULL,
  first_name           text NOT NULL,
  last_name            text NOT NULL,
  phone                text,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'inactive', 'rejected')),
  handling_level       integer NOT NULL DEFAULT 1,
  volunteer_since      date,
  staff_notes          text,   -- internal only; never shown to the volunteer
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform_customer_id, email)
);
CREATE INDEX idx_volunteers_customer_status ON volunteers(platform_customer_id, status);

CREATE TABLE volunteer_handling_levels (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_customer_id uuid NOT NULL REFERENCES platform_customers(id),
  level                integer NOT NULL,
  label                text NOT NULL,
  description          text,
  UNIQUE (platform_customer_id, level)
);

CREATE TABLE volunteer_programs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_customer_id uuid NOT NULL REFERENCES platform_customers(id),
  name                 text NOT NULL,
  description          text,
  active               boolean NOT NULL DEFAULT true
);

CREATE TABLE volunteer_onboarding_progress (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  volunteer_id text NOT NULL REFERENCES volunteers(id) ON DELETE CASCADE,
  step         text NOT NULL,   -- 'application' | 'orientation' | 'waiver' | 'shadow_shift' | ...
  completed_at timestamptz,
  completed_by text REFERENCES staff_accounts(id),
  notes        text,
  UNIQUE (volunteer_id, step)
);

-- == 4. Waivers — immutable once signed =======================================
CREATE TABLE waiver_versions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_customer_id uuid NOT NULL REFERENCES platform_customers(id),
  version_label        text NOT NULL,
  body_html            text NOT NULL,
  effective_at         timestamptz NOT NULL DEFAULT now(),
  created_by           text REFERENCES staff_accounts(id),
  created_at           timestamptz NOT NULL DEFAULT now()
);

-- No UPDATE/DELETE grant to anyone: a signed waiver is a legal record.
CREATE TABLE waiver_signatures (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  volunteer_id            text NOT NULL REFERENCES volunteers(id),
  waiver_version_id       uuid NOT NULL REFERENCES waiver_versions(id),
  signed_name             text NOT NULL,
  signature_data          text NOT NULL,
  guardian_name           text,
  guardian_signature_data text,
  signed_at               timestamptz NOT NULL DEFAULT now(),
  ip_address              text
);

-- == 5. Hours ledger ==========================================================
-- `verified`, not `source`, is what makes a shift count toward a letter.
CREATE TABLE volunteer_shifts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  volunteer_id         text NOT NULL REFERENCES volunteers(id),
  platform_customer_id uuid NOT NULL REFERENCES platform_customers(id),
  clock_in             timestamptz NOT NULL,
  clock_out            timestamptz,
  duration_minutes     integer GENERATED ALWAYS AS (
                         CASE WHEN clock_out IS NOT NULL
                              THEN round(extract(epoch FROM (clock_out - clock_in)) / 60)::int
                              ELSE NULL END
                       ) STORED,
  source               text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'kiosk')),
  verified             boolean NOT NULL DEFAULT false,
  verified_by          text REFERENCES staff_accounts(id),
  verified_at          timestamptz,
  clock_in_lat         numeric(10, 7),
  clock_in_lng         numeric(10, 7),
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_volunteer_shifts_volunteer ON volunteer_shifts(volunteer_id);
CREATE INDEX idx_volunteer_shifts_open ON volunteer_shifts(volunteer_id) WHERE clock_out IS NULL;

-- == 6. Animal activity logging ===============================================
CREATE TABLE animal_volunteer_activities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  animal_id     text NOT NULL REFERENCES animals(id),
  volunteer_id  text NOT NULL REFERENCES volunteers(id),
  shift_id      uuid REFERENCES volunteer_shifts(id),
  activity_type text NOT NULL,
  notes         text,
  logged_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_animal_volunteer_activities_animal ON animal_volunteer_activities(animal_id);

CREATE TABLE animal_volunteer_photos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  animal_id    text NOT NULL REFERENCES animals(id),
  volunteer_id text NOT NULL REFERENCES volunteers(id),
  activity_id  uuid REFERENCES animal_volunteer_activities(id),
  photo_url    text NOT NULL,
  caption      text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- == 7. Volunteer login (server-side only: lib/volunteerAuth.ts) ==============
CREATE TABLE volunteer_login_codes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        text NOT NULL,
  code_hash    text NOT NULL,
  salt         text NOT NULL,
  expires_at   timestamptz NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  consumed_at  timestamptz,
  request_ip   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_volunteer_login_codes_email ON volunteer_login_codes(email, created_at DESC);

CREATE TABLE volunteer_login_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  volunteer_id text NOT NULL REFERENCES volunteers(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at   timestamptz
);

-- == 8. Lock every new table ==================================================
-- Plain statements, one per table: RLS on, no policies, no anon/authenticated
-- access. Only the service role (server routes) can reach these tables.
ALTER TABLE volunteer_settings            ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteers                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteer_handling_levels     ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteer_programs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteer_onboarding_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE waiver_versions               ENABLE ROW LEVEL SECURITY;
ALTER TABLE waiver_signatures             ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteer_shifts              ENABLE ROW LEVEL SECURITY;
ALTER TABLE animal_volunteer_activities   ENABLE ROW LEVEL SECURITY;
ALTER TABLE animal_volunteer_photos       ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteer_login_codes         ENABLE ROW LEVEL SECURITY;
ALTER TABLE volunteer_login_sessions      ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  volunteer_settings, volunteers, volunteer_handling_levels, volunteer_programs,
  volunteer_onboarding_progress, waiver_versions, waiver_signatures, volunteer_shifts,
  animal_volunteer_activities, animal_volunteer_photos,
  volunteer_login_codes, volunteer_login_sessions
FROM PUBLIC, anon, authenticated;

-- == 9. Prove the lock before committing ======================================
-- If any of the 12 tables is missing, has RLS off, has a policy, or is
-- reachable by anon/authenticated, everything above is rolled back.
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(t, ', ') INTO bad
    FROM unnest(ARRAY['volunteer_settings', 'volunteers', 'volunteer_handling_levels', 'volunteer_programs', 'volunteer_onboarding_progress', 'waiver_versions', 'waiver_signatures', 'volunteer_shifts', 'animal_volunteer_activities', 'animal_volunteer_photos', 'volunteer_login_codes', 'volunteer_login_sessions']) t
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
