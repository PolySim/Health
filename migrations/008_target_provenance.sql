BEGIN;

-- Les valeurs confirmées sont versionnées avec la méthode, jamais avec les données
-- physiologiques, les identifiants du journal ou l’empreinte de l’aperçu.
ALTER TABLE public.cadence_profile_settings ADD COLUMN provenance jsonb NOT NULL DEFAULT '{"mode":"manual"}';
ALTER TABLE public.cadence_profile_settings ADD CONSTRAINT cadence_target_provenance_shape CHECK (
  provenance = '{"mode":"manual"}'::jsonb OR (
    provenance ?& ARRAY['mode','method','weightSource','energySource','modelSource','proposed']
    AND (provenance - ARRAY['mode','method','weightSource','energySource','modelSource','proposed']) = '{}'::jsonb
    AND provenance @> '{"mode":"assisted","method":"mifflin-st-jeor-v1"}'::jsonb
    AND provenance->>'weightSource' IN ('input','journal')
    AND provenance->>'energySource' IN ('activity','macros','entered','unchanged')
    AND provenance->>'modelSource' IN ('input','session','none')
    AND jsonb_typeof(provenance->'proposed') = 'array'
    AND provenance->'proposed' <> '[]'::jsonb
    AND (provenance->'proposed') <@ '["kcal","protein","carbs","fat","fiber","water"]'::jsonb
  ) IS TRUE
);

COMMIT;
