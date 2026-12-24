BEGIN;

-- Le rejeu public exige à la fois l'invitation et le droit individuel déjà lié
-- au même profil. La politique de cadence_subject_rights filtre par empreinte.
CREATE POLICY cadence_accepted_receipt ON public.cadence_profile_consents FOR SELECT TO cadence_scope USING (
  nullif(current_setting('cadence.owner_id', true), '') IS NULL
  AND token_digest = nullif(current_setting('cadence.consent_digest', true), '')
  AND accepted_at IS NOT NULL AND revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM public.cadence_subject_rights r
    WHERE r.owner_id = cadence_profile_consents.owner_id AND r.profile_id = cadence_profile_consents.profile_id)
);

COMMIT;
