BEGIN;

ALTER TABLE public.cadence_profiles ADD COLUMN withdrawn_at timestamptz CHECK (
  withdrawn_at IS NULL OR (origin = 'consent' AND archived AND withdrawn_at >= created_at)
);
GRANT UPDATE (withdrawn_at) ON public.cadence_profiles TO cadence_scope;

-- La cascade supprime le droit d'accès avec le profil, pas avec le retrait.
-- Les accords antérieurs restent valides ; aucun secret ne peut être recréé depuis leur empreinte.
CREATE TABLE public.cadence_subject_rights (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (owner_id, profile_id),
  FOREIGN KEY (owner_id, profile_id)
    REFERENCES public.cadence_profile_consents (owner_id, profile_id) ON DELETE CASCADE
);
ALTER TABLE public.cadence_subject_rights ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_subject_rights FORCE ROW LEVEL SECURITY;
CREATE POLICY cadence_rights_token ON public.cadence_subject_rights FOR SELECT TO cadence_scope
  USING (token_digest = nullif(current_setting('cadence.rights_digest', true), ''));
CREATE POLICY cadence_rights_issue ON public.cadence_subject_rights FOR INSERT TO cadence_scope
  WITH CHECK (owner_id = nullif(current_setting('cadence.owner_id', true), ''));
REVOKE ALL ON public.cadence_subject_rights FROM PUBLIC, cadence_scope;
GRANT SELECT (owner_id, profile_id), INSERT ON public.cadence_subject_rights TO cadence_scope;

CREATE FUNCTION public.cadence_guard_subject_withdrawal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.withdrawn_at IS NOT NULL AND NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at THEN
      RAISE EXCEPTION 'Retrait irréversible' USING ERRCODE = '42501';
    END IF;
    IF NEW.withdrawn_at IS NOT DISTINCT FROM OLD.withdrawn_at THEN RETURN NEW; END IF;
  ELSIF OLD.withdrawn_at IS NULL THEN
    RETURN OLD;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cadence_subject_rights r
    WHERE r.owner_id=OLD.owner_id AND r.profile_id=OLD.id) THEN
    RAISE EXCEPTION 'Droit individuel requis' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cadence_guard_subject_withdrawal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cadence_guard_subject_withdrawal() TO cadence_scope;
CREATE TRIGGER cadence_guard_subject_withdrawal BEFORE UPDATE OF withdrawn_at OR DELETE ON public.cadence_profiles
  FOR EACH ROW EXECUTE FUNCTION public.cadence_guard_subject_withdrawal();

-- Un retrait invalide aussi les sauvegardes de compte et les baux de production.
-- La purge physique des ZIP reste à la charge du worker existant.
CREATE OR REPLACE FUNCTION public.cadence_revoke_subject_exports() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cadence_export_request'), hashtext(OLD.owner_id));
  WITH affected AS MATERIALIZED (
    SELECT id, ready_file_id FROM public.cadence_export_jobs
    WHERE owner_id=OLD.owner_id AND (scope='account' OR profile_id=OLD.id)
    AND status NOT IN ('deleted','expired') FOR UPDATE
  ), revoked AS (
    UPDATE public.cadence_export_jobs j SET status='deleted', options=NULL, ready_file_id=NULL,
      lease_token=NULL, lease_until=NULL, failure_code=NULL, profile_id=NULL
    FROM affected a WHERE j.id=a.id RETURNING a.id, a.ready_file_id
  )
  UPDATE public.cadence_export_files f SET purge_after=statement_timestamp()
  FROM revoked r WHERE f.job_id=r.id AND f.id=r.ready_file_id;
  IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
  UPDATE public.cadence_export_jobs SET profile_id=NULL WHERE owner_id=OLD.owner_id AND profile_id=OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER cadence_withdraw_subject_exports BEFORE UPDATE OF withdrawn_at ON public.cadence_profiles
  FOR EACH ROW WHEN (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL)
  EXECUTE FUNCTION public.cadence_revoke_subject_exports();

-- requestExport prend le même verrou avant son INSERT. La politique refuse un
-- nouvel export ciblé même si son contrôle applicatif ne vérifie que l'existence.
CREATE POLICY cadence_export_active_subject ON public.cadence_export_jobs AS RESTRICTIVE FOR INSERT TO cadence_scope
  WITH CHECK (scope <> 'profile' OR EXISTS (SELECT 1 FROM public.cadence_profiles p
    WHERE p.owner_id=cadence_export_jobs.owner_id AND p.id=cadence_export_jobs.profile_id AND p.withdrawn_at IS NULL));

COMMIT;
