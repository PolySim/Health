-- Après 001_workspace.sql. Les deux rôles sans login sont activés par transaction.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cadence_export_worker') THEN
    CREATE ROLE cadence_export_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF current_user = 'cadence_export_worker' OR EXISTS (
    SELECT 1 FROM pg_roles r WHERE rolname = 'cadence_export_worker' AND (
      r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
    )
  ) THEN RAISE EXCEPTION 'cadence_export_worker doit être un rôle de domaine non privilégié'; END IF;
  EXECUTE format('GRANT cadence_export_worker TO %I', current_user);
END $$;
GRANT USAGE ON SCHEMA public TO cadence_export_worker;

CREATE TABLE public.cadence_export_jobs (
  id uuid PRIMARY KEY,
  -- Pas de cascade depuis l'espace nutrition : la suppression du compte doit révoquer
  -- les exports, mais ne doit pas perdre les clés nécessaires au nettoyage du bucket.
  owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 255),
  scope text NOT NULL CHECK (scope IN ('profile', 'account')),
  options jsonb CHECK (jsonb_typeof(options) = 'object'),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'deleted', 'expired')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '24 hours'),
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  ready_file_id uuid,
  failure_code text CHECK (failure_code IN ('too_large', 'generation_failed')),
  CHECK (expires_at > created_at),
  CHECK ((status = 'ready') = (ready_file_id IS NOT NULL)),
  CHECK ((status = 'running') = (lease_token IS NOT NULL) AND (lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((status = 'failed') = (failure_code IS NOT NULL)),
  CHECK ((status IN ('queued', 'running')) = (options IS NOT NULL))
);
CREATE INDEX cadence_export_jobs_owner ON public.cadence_export_jobs (owner_id, expires_at, created_at DESC);
CREATE INDEX cadence_export_jobs_available ON public.cadence_export_jobs (available_at, id) WHERE status = 'queued';
CREATE INDEX cadence_export_jobs_leased ON public.cadence_export_jobs (lease_until, id) WHERE status = 'running';
CREATE INDEX cadence_export_jobs_expiry ON public.cadence_export_jobs (expires_at, id);

CREATE TABLE public.cadence_export_files (
  job_id uuid NOT NULL REFERENCES public.cadence_export_jobs,
  id uuid NOT NULL UNIQUE,
  object_key text GENERATED ALWAYS AS ('cadence/exports/v1/' || id::text || '.zip') STORED,
  bytes integer CHECK (bytes > 0 AND bytes <= 16777216),
  purge_after timestamptz NOT NULL,
  PRIMARY KEY (job_id, id)
);
CREATE INDEX cadence_export_files_purge ON public.cadence_export_files (purge_after, id);
ALTER TABLE public.cadence_export_jobs ADD FOREIGN KEY (id, ready_file_id) REFERENCES public.cadence_export_files (job_id, id);

ALTER TABLE public.cadence_export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_export_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_export_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_export_files FORCE ROW LEVEL SECURITY;
CREATE POLICY cadence_export_owner ON public.cadence_export_jobs TO cadence_scope
  USING (owner_id = nullif(current_setting('cadence.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('cadence.owner_id', true), ''));
CREATE POLICY cadence_export_file_owner ON public.cadence_export_files TO cadence_scope
  USING (EXISTS (SELECT 1 FROM public.cadence_export_jobs j WHERE j.id = job_id));
CREATE POLICY cadence_export_queue ON public.cadence_export_jobs TO cadence_export_worker USING (true) WITH CHECK (true);
CREATE POLICY cadence_export_objects ON public.cadence_export_files TO cadence_export_worker USING (true) WITH CHECK (true);

REVOKE ALL ON public.cadence_export_jobs, public.cadence_export_files FROM PUBLIC, cadence_scope, cadence_export_worker;
GRANT SELECT, INSERT (id, owner_id, scope, options),
  UPDATE (status, options, ready_file_id, lease_token, lease_until, failure_code) ON public.cadence_export_jobs TO cadence_scope;
GRANT SELECT, UPDATE (purge_after), DELETE ON public.cadence_export_files TO cadence_scope;
GRANT SELECT, UPDATE, DELETE ON public.cadence_export_jobs TO cadence_export_worker;
GRANT SELECT, INSERT (job_id, id, purge_after), UPDATE (bytes, purge_after), DELETE ON public.cadence_export_files TO cadence_export_worker;
COMMIT;
