BEGIN;
ALTER TABLE public.cadence_export_jobs ADD COLUMN profile_id uuid;
GRANT INSERT (profile_id) ON public.cadence_export_jobs TO cadence_scope;
GRANT UPDATE (profile_id) ON public.cadence_export_jobs TO cadence_scope;

-- Les anciens dossiers prêts n'ont plus leurs options : ne pas les rendre
-- téléchargeables si l'on ne peut pas retrouver leur périmètre individuel.
SET LOCAL ROLE cadence_export_worker;
UPDATE public.cadence_export_jobs
SET profile_id = (options->>'profileId')::uuid
WHERE scope='profile' AND status IN ('queued','running');
UPDATE public.cadence_export_files f SET purge_after=statement_timestamp()
FROM public.cadence_export_jobs j
WHERE f.job_id=j.id AND f.id=j.ready_file_id AND j.scope='profile';
UPDATE public.cadence_export_jobs SET status='deleted', options=NULL, ready_file_id=NULL,
  lease_token=NULL, lease_until=NULL, failure_code=NULL
WHERE scope='profile' AND status='ready' AND profile_id IS NULL;
RESET ROLE;

ALTER TABLE public.cadence_export_jobs ADD CHECK (
  (scope <> 'account' OR profile_id IS NULL)
  AND (scope <> 'profile' OR status NOT IN ('queued','running','ready') OR profile_id IS NOT NULL)
);
CREATE INDEX cadence_export_jobs_subject ON public.cadence_export_jobs (owner_id, profile_id);

CREATE FUNCTION public.cadence_revoke_subject_exports() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  -- Les créations d'export acquièrent ce même verrou avant de relire le profil.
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
  UPDATE public.cadence_export_jobs SET profile_id=NULL WHERE owner_id=OLD.owner_id AND profile_id=OLD.id;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.cadence_revoke_subject_exports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cadence_revoke_subject_exports() TO cadence_scope;
CREATE TRIGGER cadence_revoke_subject_exports BEFORE DELETE ON public.cadence_profiles
FOR EACH ROW EXECUTE FUNCTION public.cadence_revoke_subject_exports();
COMMIT;
