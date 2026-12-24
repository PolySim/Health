BEGIN;

CREATE TABLE public.cadence_signup_invitations (
  id uuid PRIMARY KEY,
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  email_binding text NOT NULL CHECK (email_binding ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '168 hours'),
  used_at timestamptz CHECK (used_at >= created_at AND used_at < expires_at)
);
REVOKE ALL ON public.cadence_signup_invitations FROM PUBLIC, cadence_scope, cadence_export_worker, cadence_account_purge;

-- Horloge PostgreSQL après la prise du verrou de ligne : une attente ne prolonge pas le code.
CREATE FUNCTION public.cadence_stamp_signup_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE claimed_at timestamptz := clock_timestamp();
BEGIN
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL OR claimed_at >= OLD.expires_at THEN
    RETURN NULL;
  END IF;
  NEW.used_at := claimed_at;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cadence_stamp_signup_invitation() FROM PUBLIC;
CREATE TRIGGER cadence_stamp_signup_invitation BEFORE UPDATE OF used_at ON public.cadence_signup_invitations
  FOR EACH ROW EXECUTE FUNCTION public.cadence_stamp_signup_invitation();

COMMIT;
