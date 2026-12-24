BEGIN;

-- Un ticket ne conserve que la clé, même si le foyer disparaît avant la purge S3.
CREATE FUNCTION public.cadence_detach_media() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.media_assets WHERE owner_id=NEW.owner_id AND id=NEW.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Détachement de photo impossible'; END IF;
  -- Comme lors d'une suppression de compte, laisser un PUT incertain finir côté S3.
  INSERT INTO public.cadence_media_purge (id, purge_after) VALUES (
    NEW.id, clock_timestamp() + CASE WHEN OLD.state='pending' THEN interval '30 seconds' ELSE interval '0' END
  );
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cadence_detach_media() FROM PUBLIC;
CREATE TRIGGER cadence_detach_media AFTER UPDATE OF state ON public.media_assets
  FOR EACH ROW WHEN (NEW.state='deleting' AND OLD.state IS DISTINCT FROM NEW.state)
  EXECUTE FUNCTION public.cadence_detach_media();
GRANT CREATE ON SCHEMA public TO cadence_account_purge;
ALTER FUNCTION public.cadence_detach_media() OWNER TO cadence_account_purge;
REVOKE CREATE ON SCHEMA public FROM cadence_account_purge;

-- Reprendre les photos bloquées par l'ancien DELETE. Seul le propriétaire des tables
-- contourne les politiques pendant cette transaction de migration.
ALTER TABLE public.media_assets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_media_purge NO FORCE ROW LEVEL SECURITY;
WITH detached AS (DELETE FROM public.media_assets WHERE state='deleting' RETURNING id)
INSERT INTO public.cadence_media_purge (id, purge_after)
  SELECT id, clock_timestamp() + interval '30 seconds' FROM detached ON CONFLICT DO NOTHING;
ALTER TABLE public.cadence_media_purge FORCE ROW LEVEL SECURITY;
ALTER TABLE public.media_assets FORCE ROW LEVEL SECURITY;

COMMIT;
