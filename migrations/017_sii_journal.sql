BEGIN;

-- Le consentement généraliste, le poids et le ressenti sportif ne sont ni transférés ni modifiés.
CREATE TABLE public.cadence_sii_consents (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  id uuid NOT NULL,
  purpose text NOT NULL DEFAULT 'personal_sii_journal' CHECK (purpose = 'personal_sii_journal'),
  notice_version text NOT NULL CHECK (char_length(notice_version) BETWEEN 1 AND 32),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz CHECK (isfinite(revoked_at) AND revoked_at >= accepted_at),
  active boolean GENERATED ALWAYS AS (revoked_at IS NULL) STORED,
  PRIMARY KEY (owner_id, profile_id, id),
  UNIQUE (owner_id, profile_id, id, active),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);
CREATE UNIQUE INDEX cadence_sii_consents_one_active
  ON public.cadence_sii_consents (owner_id, profile_id) WHERE active;

CREATE TABLE public.cadence_sii_observations (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  id uuid NOT NULL,
  consent_id uuid NOT NULL,
  consent_active boolean GENERATED ALWAYS AS (true) STORED,
  date date NOT NULL CHECK (date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  observed_at timestamptz NOT NULL CHECK (observed_at >= TIMESTAMPTZ '0001-01-01 00:00:00Z'
    AND observed_at < TIMESTAMPTZ '10000-01-01 00:00:00Z'),
  timezone text NOT NULL CHECK (date = (observed_at AT TIME ZONE timezone)::date),
  pain smallint CHECK (pain BETWEEN 0 AND 10),
  bloating smallint CHECK (bloating BETWEEN 0 AND 10),
  bristol smallint CHECK (bristol BETWEEN 1 AND 7),
  urgency boolean,
  incomplete boolean,
  context text CHECK (char_length(context) <= 4000 AND context !~ '^[[:space:]]*$'),
  note text CHECK (char_length(note) <= 4000 AND note !~ '^[[:space:]]*$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, profile_id, id),
  FOREIGN KEY (owner_id, profile_id, consent_id, consent_active)
    REFERENCES public.cadence_sii_consents (owner_id, profile_id, id, active) ON DELETE CASCADE,
  CHECK (num_nonnulls(pain,bloating,bristol,urgency,incomplete,context,note) > 0)
);
CREATE INDEX cadence_sii_observations_day
  ON public.cadence_sii_observations (owner_id, profile_id, date, observed_at, created_at, id);
CREATE INDEX cadence_sii_observations_consent
  ON public.cadence_sii_observations (owner_id, profile_id, consent_id);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['cadence_sii_consents','cadence_sii_observations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY sii_self_only ON public.%I AS RESTRICTIVE TO cadence_scope
      USING (owner_id = nullif(current_setting(''cadence.owner_id'', true), '''')
        AND EXISTS (SELECT 1 FROM public.cadence_profiles p WHERE p.owner_id = %I.owner_id
          AND p.id = %I.profile_id AND p.origin = ''self'' AND p.withdrawn_at IS NULL))', tab, tab, tab);
    EXECUTE format('CREATE POLICY sii_self_read ON public.%I FOR SELECT TO cadence_scope USING (true)', tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, cadence_scope', tab);
  END LOOP;
END $$;

CREATE POLICY sii_consent_insert ON public.cadence_sii_consents FOR INSERT TO cadence_scope
  WITH CHECK (active AND notice_version = 'v1' AND EXISTS (SELECT 1 FROM public.cadence_profiles p
    WHERE p.owner_id = cadence_sii_consents.owner_id AND p.id = cadence_sii_consents.profile_id AND NOT p.archived));
CREATE POLICY sii_consent_withdraw ON public.cadence_sii_consents FOR UPDATE TO cadence_scope
  USING (active) WITH CHECK (NOT active);
CREATE POLICY sii_observation_insert ON public.cadence_sii_observations FOR INSERT TO cadence_scope
  WITH CHECK (EXISTS (SELECT 1 FROM public.cadence_profiles p
    WHERE p.owner_id = cadence_sii_observations.owner_id AND p.id = cadence_sii_observations.profile_id
      AND p.timezone = cadence_sii_observations.timezone AND NOT p.archived));
CREATE POLICY sii_observation_delete ON public.cadence_sii_observations FOR DELETE TO cadence_scope USING (true);

GRANT SELECT, INSERT (owner_id,profile_id,id,notice_version), UPDATE (revoked_at)
  ON public.cadence_sii_consents TO cadence_scope;
GRANT SELECT, INSERT (owner_id,profile_id,id,consent_id,date,observed_at,timezone,pain,bloating,bristol,urgency,incomplete,context,note), DELETE
  ON public.cadence_sii_observations TO cadence_scope;

-- Retrait indivisible, même en SQL sous cadence_scope. Le verrou est partagé avec la création
-- des exports : les anciens baux et téléchargements sont invalidés avant tout nouvel export.
CREATE FUNCTION public.cadence_withdraw_sii() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cadence_export_request'), hashtext(OLD.owner_id));
  DELETE FROM public.cadence_sii_observations
    WHERE owner_id=OLD.owner_id AND profile_id=OLD.profile_id AND consent_id=OLD.id;
  WITH affected AS MATERIALIZED (
    SELECT id,ready_file_id FROM public.cadence_export_jobs
      WHERE owner_id=OLD.owner_id AND scope='account' AND status NOT IN ('deleted','expired') FOR UPDATE
  ), revoked AS (
    UPDATE public.cadence_export_jobs j SET status='deleted', options=NULL, ready_file_id=NULL,
      lease_token=NULL, lease_until=NULL, failure_code=NULL FROM affected a WHERE j.id=a.id
      RETURNING a.id,a.ready_file_id
  ) UPDATE public.cadence_export_files f SET purge_after=statement_timestamp()
    FROM revoked r WHERE f.job_id=r.id AND f.id=r.ready_file_id;
  -- Les objets des tentatives en cours gardent leur purge différée (un PUT peut être en vol).
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cadence_withdraw_sii() FROM PUBLIC;
CREATE TRIGGER cadence_withdraw_sii BEFORE UPDATE OF revoked_at ON public.cadence_sii_consents
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.cadence_withdraw_sii();

COMMIT;
