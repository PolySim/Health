-- Les tables Better Auth sont créées par scripts/migrate.ts avant ces migrations.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='cadence_account_purge') THEN
    CREATE ROLE cadence_account_purge NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF current_user='cadence_account_purge' OR EXISTS (
    SELECT 1 FROM pg_roles r WHERE rolname='cadence_account_purge' AND (
      r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
    )
  ) THEN RAISE EXCEPTION 'cadence_account_purge doit rester un rôle non privilégié'; END IF;
  EXECUTE format('GRANT cadence_account_purge TO %I', current_user);
END $$;
GRANT USAGE ON SCHEMA public TO cadence_account_purge;

-- Les deux racines interdisent toute recréation de données par une requête qui avait déjà lu la session.
ALTER TABLE public.cadence_households ADD FOREIGN KEY (owner_id) REFERENCES public."user" (id);
ALTER TABLE public.cadence_export_jobs ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE public.cadence_export_jobs ADD FOREIGN KEY (owner_id) REFERENCES public."user" (id);
ALTER TABLE public.cadence_export_jobs ADD CHECK (owner_id IS NOT NULL OR (status='deleted' AND profile_id IS NULL));

-- La file ne conserve ni foyer ni fiche : l’UUID suffit pour retrouver la clé S3.
CREATE TABLE public.cadence_media_purge (
  id uuid PRIMARY KEY,
  purge_after timestamptz NOT NULL
);
CREATE INDEX cadence_media_purge_due ON public.cadence_media_purge (purge_after, id);
ALTER TABLE public.cadence_media_purge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_media_purge FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.cadence_media_purge FROM PUBLIC, cadence_scope;
CREATE POLICY cadence_media_enqueue ON public.cadence_media_purge FOR INSERT TO cadence_account_purge WITH CHECK (true);
CREATE POLICY cadence_media_reap ON public.cadence_media_purge TO cadence_export_worker USING (true) WITH CHECK (true);
GRANT INSERT ON public.cadence_media_purge TO cadence_account_purge;
GRANT SELECT, UPDATE (purge_after), DELETE ON public.cadence_media_purge TO cadence_export_worker;

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['cadence_households', 'cadence_profiles', 'cadence_meals', 'media_assets', 'cadence_export_jobs'] LOOP
    EXECUTE format('CREATE POLICY cadence_account_purge ON public.%I TO cadence_account_purge '
      || 'USING (owner_id=nullif(current_setting(''cadence.owner_id'', true), '''')) '
      || 'WITH CHECK (owner_id=nullif(current_setting(''cadence.owner_id'', true), ''''))', tab);
  END LOOP;
END $$;
-- Seul le rôle de ce trigger peut détacher un export, et uniquement après révocation.
CREATE POLICY cadence_export_detach ON public.cadence_export_jobs FOR UPDATE TO cadence_account_purge
  USING (false) WITH CHECK (owner_id IS NULL AND status='deleted');
CREATE POLICY cadence_export_detached_result ON public.cadence_export_jobs FOR SELECT TO cadence_account_purge
  USING (owner_id IS NULL AND status='deleted');
CREATE POLICY cadence_export_account_files ON public.cadence_export_files TO cadence_account_purge
  USING (EXISTS (SELECT 1 FROM public.cadence_export_jobs j WHERE j.id=job_id
    AND j.owner_id=nullif(current_setting('cadence.owner_id', true), '')));
GRANT SELECT, DELETE, UPDATE (self_created) ON public.cadence_households TO cadence_account_purge;
GRANT SELECT, DELETE ON public.cadence_profiles, public.cadence_meals, public.media_assets TO cadence_account_purge;
GRANT SELECT, UPDATE (owner_id,status,options,profile_id,ready_file_id,lease_token,lease_until,failure_code)
  ON public.cadence_export_jobs TO cadence_account_purge;
GRANT SELECT, UPDATE (purge_after) ON public.cadence_export_files TO cadence_account_purge;
GRANT SELECT (value,identifier), DELETE ON public.verification TO cadence_account_purge;

-- Une suppression du foyer entier n'est pas l'exercice des droits sur un seul profil.
-- La révocation globale est déjà faite ; aucun stock d'un foyer supprimé n'est à recréditer.
CREATE OR REPLACE FUNCTION public.cadence_guard_subject_withdrawal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.withdrawn_at IS NOT NULL AND NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at THEN
      RAISE EXCEPTION 'Retrait irréversible' USING ERRCODE = '42501';
    END IF;
    IF NEW.withdrawn_at IS NOT DISTINCT FROM OLD.withdrawn_at THEN RETURN NEW; END IF;
  ELSIF OLD.withdrawn_at IS NULL OR current_user='cadence_account_purge' THEN
    RETURN OLD;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cadence_subject_rights r
    WHERE r.owner_id=OLD.owner_id AND r.profile_id=OLD.id) THEN
    RAISE EXCEPTION 'Droit individuel requis' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER cadence_revoke_subject_exports BEFORE DELETE ON public.cadence_profiles
  FOR EACH ROW WHEN (current_user <> 'cadence_account_purge') EXECUTE FUNCTION public.cadence_revoke_subject_exports();
CREATE OR REPLACE TRIGGER cadence_release_leftover AFTER UPDATE OF status, deleted OR DELETE ON public.cadence_meals
  FOR EACH ROW WHEN (current_user <> 'cadence_account_purge') EXECUTE FUNCTION public.cadence_release_leftover();

CREATE FUNCTION public.cadence_purge_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public SET cadence.owner_id='' AS $$
BEGIN
  PERFORM set_config('cadence.owner_id', OLD.id, true);
  -- Même verrou que les mutations du foyer ; les transactions médias prennent FOR SHARE.
  PERFORM 1 FROM public.cadence_households WHERE owner_id=OLD.id FOR UPDATE;
  WITH affected AS MATERIALIZED (
    SELECT id,ready_file_id FROM public.cadence_export_jobs WHERE owner_id=OLD.id FOR UPDATE
  )
  UPDATE public.cadence_export_files f SET purge_after=clock_timestamp()
  FROM affected a WHERE f.job_id=a.id AND f.id=a.ready_file_id;
  -- Ne pas avancer la purge des fichiers de tentatives : un PUT en vol peut encore aboutir.
  UPDATE public.cadence_export_jobs SET owner_id=NULL,status='deleted',options=NULL,profile_id=NULL,
    ready_file_id=NULL,lease_token=NULL,lease_until=NULL,failure_code=NULL WHERE owner_id=OLD.id;

  WITH detached AS (DELETE FROM public.media_assets WHERE owner_id=OLD.id RETURNING id,state)
  INSERT INTO public.cadence_media_purge (id,purge_after)
    SELECT id, clock_timestamp() + CASE WHEN state='pending' THEN interval '30 seconds' ELSE interval '0' END
    FROM detached;
  -- Exécuter les triggers métier en tant que rôle de purge, pas en tant que propriétaire
  -- des tables (les actions référentielles CASCADE changent de rôle).
  DELETE FROM public.cadence_meals WHERE owner_id=OLD.id;
  DELETE FROM public.cadence_profiles WHERE owner_id=OLD.id;
  DELETE FROM public.cadence_households WHERE owner_id=OLD.id;
  DELETE FROM public.verification WHERE value=OLD.id AND identifier LIKE 'reset-password:%';
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.cadence_purge_account() FROM PUBLIC;
CREATE TRIGGER cadence_purge_account BEFORE DELETE ON public."user"
  FOR EACH ROW EXECUTE FUNCTION public.cadence_purge_account();
GRANT CREATE ON SCHEMA public TO cadence_account_purge;
ALTER FUNCTION public.cadence_purge_account() OWNER TO cadence_account_purge;
REVOKE CREATE ON SCHEMA public FROM cadence_account_purge;

COMMIT;
