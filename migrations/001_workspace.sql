-- Domaine privé uniquement. Le rôle exécutant la migration doit pouvoir créer/attribuer cadence_scope.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cadence_scope') THEN
    CREATE ROLE cadence_scope NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF current_user = 'cadence_scope' OR EXISTS (
    SELECT 1 FROM pg_roles r WHERE r.rolname = 'cadence_scope' AND (
      r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
    )
  ) THEN RAISE EXCEPTION 'cadence_scope doit être un rôle de domaine non privilégié'; END IF;
  EXECUTE format('GRANT cadence_scope TO %I', current_user);
END $$;

GRANT USAGE ON SCHEMA public TO cadence_scope;

CREATE TABLE public.cadence_households (
  owner_id text PRIMARY KEY CHECK (char_length(owner_id) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  self_created boolean NOT NULL DEFAULT false,
  demo_loaded boolean NOT NULL DEFAULT false
);

CREATE TABLE public.cadence_profiles (
  owner_id text NOT NULL REFERENCES public.cadence_households ON DELETE CASCADE,
  id uuid NOT NULL,
  origin text NOT NULL CHECK (origin IN ('self', 'consent', 'demo')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  color text NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  timezone text NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id)
);
CREATE UNIQUE INDEX cadence_profiles_one_self ON public.cadence_profiles (owner_id) WHERE origin = 'self';

CREATE TABLE public.cadence_profile_consents (
  owner_id text NOT NULL REFERENCES public.cadence_households ON DELETE CASCADE,
  id uuid NOT NULL,
  profile_id uuid,
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose = 'household_nutrition_training'),
  notice_version text NOT NULL,
  color text NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  timezone text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, profile_id),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE,
  CHECK (expires_at > created_at),
  CHECK ((profile_id IS NULL) = (accepted_at IS NULL)),
  CHECK (accepted_at IS NULL OR (revoked_at IS NULL AND accepted_at >= created_at AND accepted_at < expires_at))
);

CREATE TABLE public.cadence_profile_settings (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  date date NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  targets jsonb NOT NULL CHECK (jsonb_typeof(targets) = 'object'),
  restrictions jsonb NOT NULL CHECK (jsonb_typeof(restrictions) = 'array'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, profile_id, date, version),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);

-- Les identifiants de bibliothèque désignent des versions immuables. Pas de modification en place.
CREATE TABLE public.cadence_foods (
  owner_id text NOT NULL REFERENCES public.cadence_households ON DELETE CASCADE,
  id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version = 1),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE public.cadence_recipes (LIKE public.cadence_foods INCLUDING ALL);
ALTER TABLE public.cadence_recipes ADD FOREIGN KEY (owner_id) REFERENCES public.cadence_households ON DELETE CASCADE;
CREATE TABLE public.cadence_favorites (
  owner_id text NOT NULL REFERENCES public.cadence_households ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL,
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE public.cadence_favorite_presets (
  owner_id text NOT NULL,
  favorite_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  PRIMARY KEY (owner_id, favorite_id, profile_id),
  FOREIGN KEY (owner_id, favorite_id) REFERENCES public.cadence_favorites ON DELETE CASCADE,
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);
CREATE INDEX cadence_favorite_presets_profile ON public.cadence_favorite_presets (owner_id, profile_id);

CREATE TABLE public.cadence_meal_groups (
  owner_id text NOT NULL REFERENCES public.cadence_households ON DELETE CASCADE,
  id uuid NOT NULL,
  occurrence_count integer NOT NULL CHECK (occurrence_count BETWEEN 1 AND 1664),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at timestamptz,
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE public.cadence_plan_keys (
  owner_id text NOT NULL,
  key_digest text NOT NULL CHECK (key_digest ~ '^[0-9a-f]{64}$'),
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  group_id uuid NOT NULL,
  PRIMARY KEY (owner_id, key_digest),
  FOREIGN KEY (owner_id, group_id) REFERENCES public.cadence_meal_groups ON DELETE CASCADE
);
CREATE TABLE public.cadence_meals (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  profile_id uuid NOT NULL,
  group_id uuid NOT NULL,
  occurrence_date date NOT NULL,
  date date NOT NULL,
  time time(0) NOT NULL,
  name text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('planned', 'done', 'partial', 'skipped')),
  deleted boolean NOT NULL DEFAULT false,
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'array'),
  actual jsonb NOT NULL CHECK (jsonb_typeof(actual) = 'array'),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, group_id, profile_id, occurrence_date),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE,
  FOREIGN KEY (owner_id, group_id) REFERENCES public.cadence_meal_groups ON DELETE CASCADE,
  CHECK ((status IN ('done', 'partial')) = (jsonb_array_length(actual) > 0))
);
CREATE INDEX cadence_meals_window ON public.cadence_meals (owner_id, profile_id, date, time) WHERE NOT deleted;
CREATE INDEX cadence_meals_profile ON public.cadence_meals (owner_id, profile_id);
CREATE TABLE public.cadence_meal_history (
  owner_id text NOT NULL,
  meal_id uuid NOT NULL,
  version integer NOT NULL,
  date date NOT NULL,
  time time(0) NOT NULL,
  status text NOT NULL,
  actual jsonb NOT NULL,
  deleted boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, meal_id, version),
  FOREIGN KEY (owner_id, meal_id) REFERENCES public.cadence_meals ON DELETE CASCADE
);
CREATE FUNCTION public.cadence_record_meal_revision() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'Version de repas non successive';
  END IF;
  INSERT INTO public.cadence_meal_history (owner_id, meal_id, version, date, time, status, actual, deleted)
    VALUES (NEW.owner_id, NEW.id, NEW.version, NEW.date, NEW.time, NEW.status, NEW.actual, NEW.deleted);
  RETURN NEW;
END $$;
CREATE TRIGGER cadence_meal_revision AFTER INSERT OR UPDATE ON public.cadence_meals
  FOR EACH ROW EXECUTE FUNCTION public.cadence_record_meal_revision();

CREATE TABLE public.cadence_water (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  profile_id uuid NOT NULL,
  date date NOT NULL,
  ml integer NOT NULL CHECK (ml BETWEEN -10000 AND 10000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);
CREATE INDEX cadence_water_window ON public.cadence_water (owner_id, profile_id, date);
CREATE TABLE public.cadence_day_revisions (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  date date NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  closed boolean NOT NULL,
  summary jsonb,
  score_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, profile_id, date, version),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE,
  CHECK (closed = (summary IS NOT NULL))
);

CREATE TABLE public.cadence_training (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  profile_id uuid NOT NULL,
  date date NOT NULL,
  time time(0) NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);
CREATE INDEX cadence_training_window ON public.cadence_training (owner_id, profile_id, date, time);
CREATE TABLE public.cadence_training_history (
  owner_id text NOT NULL,
  training_id uuid NOT NULL,
  version integer NOT NULL,
  date date NOT NULL,
  time time(0) NOT NULL,
  detail jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, training_id, version),
  FOREIGN KEY (owner_id, training_id) REFERENCES public.cadence_training ON DELETE CASCADE
);
CREATE FUNCTION public.cadence_record_training_revision() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'Version de séance non successive';
  END IF;
  INSERT INTO public.cadence_training_history (owner_id, training_id, version, date, time, detail)
    VALUES (NEW.owner_id, NEW.id, NEW.version, NEW.date, NEW.time, NEW.detail);
  RETURN NEW;
END $$;
CREATE TRIGGER cadence_training_revision AFTER INSERT OR UPDATE ON public.cadence_training
  FOR EACH ROW EXECUTE FUNCTION public.cadence_record_training_revision();

-- L'état est attaché à l'aliment immuable (état, marque éventuelle et unité compris).
CREATE TABLE public.cadence_shopping (
  owner_id text NOT NULL,
  food_id uuid NOT NULL,
  checked boolean NOT NULL,
  stock numeric(21,9) NOT NULL CHECK (stock >= 0),
  PRIMARY KEY (owner_id, food_id),
  FOREIGN KEY (owner_id, food_id) REFERENCES public.cadence_foods ON DELETE CASCADE
);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY[
    'households', 'profiles', 'profile_consents', 'profile_settings', 'foods', 'recipes',
    'favorites', 'favorite_presets', 'meal_groups', 'plan_keys', 'meals', 'meal_history',
    'water', 'day_revisions', 'training', 'training_history', 'shopping'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', 'cadence_' || tab);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', 'cadence_' || tab);
    EXECUTE format('CREATE POLICY cadence_owner ON public.%I TO cadence_scope USING '
      || '(owner_id = nullif(current_setting(''cadence.owner_id'', true), '''')) WITH CHECK '
      || '(owner_id = nullif(current_setting(''cadence.owner_id'', true), ''''))', 'cadence_' || tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, cadence_scope', 'cadence_' || tab);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO cadence_scope', 'cadence_' || tab);
  END LOOP;
END $$;

-- Point de recherche sans compte : seule l'invitation active dont on possède le secret opaque.
CREATE POLICY cadence_pending_token ON public.cadence_profile_consents FOR SELECT TO cadence_scope USING (
  nullif(current_setting('cadence.owner_id', true), '') IS NULL
  AND token_digest = nullif(current_setting('cadence.consent_digest', true), '')
  AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()
);

GRANT UPDATE (self_created, demo_loaded) ON public.cadence_households TO cadence_scope;
GRANT UPDATE (archived), DELETE ON public.cadence_profiles TO cadence_scope;
GRANT UPDATE (profile_id, accepted_at, revoked_at) ON public.cadence_profile_consents TO cadence_scope;
GRANT UPDATE (undone_at) ON public.cadence_meal_groups TO cadence_scope;
GRANT UPDATE (date, time, version, status, actual, deleted) ON public.cadence_meals TO cadence_scope;
GRANT UPDATE (date, time, version, detail) ON public.cadence_training TO cadence_scope;
GRANT UPDATE (checked, stock) ON public.cadence_shopping TO cadence_scope;
COMMIT;
