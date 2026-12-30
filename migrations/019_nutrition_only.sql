BEGIN;

-- Les accords antérieurs et leurs reçus restent inchangés.
ALTER TABLE public.cadence_profile_consents
  DROP CONSTRAINT cadence_profile_consents_purpose_check,
  ADD CONSTRAINT cadence_profile_consents_purpose_check CHECK (
    purpose = 'household_nutrition_training' OR (purpose = 'household_nutrition' AND notice_version = 'v2')
  );

-- Un worker antérieur peut encore terminer une archive pendant le déploiement.
ALTER TABLE public.cadence_export_files
  ADD COLUMN format_version smallint NOT NULL DEFAULT 1 CHECK (format_version IN (1, 2));
GRANT INSERT (format_version) ON public.cadence_export_files TO cadence_export_worker;

-- L’ancienne clé étrangère impose d’effacer les notes avant de révoquer l’accord.
-- La compatibilité reste en base, avec les droits et la RLS du titulaire.
CREATE FUNCTION public.cadence_cleanup_legacy_notes() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.cadence_training_notes
    WHERE owner_id = OLD.owner_id AND profile_id = OLD.profile_id AND consent_id = OLD.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.cadence_cleanup_legacy_notes() FROM PUBLIC;
CREATE TRIGGER cadence_cleanup_legacy_notes BEFORE UPDATE OF revoked_at ON public.cadence_health_consents
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.cadence_cleanup_legacy_notes();

COMMIT;
