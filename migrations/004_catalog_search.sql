-- Applicative : utilisable même sans catalogue local. Aucune donnée CIQUAL n'est importée ici.
BEGIN;

CREATE FUNCTION public.cadence_food_search_key(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT btrim(regexp_replace(replace(replace(replace(replace(
    lower(regexp_replace(normalize($1, NFD), U&'[\0300-\036f]', '', 'g') COLLATE "C"),
    'œ', 'oe'), 'Œ', 'oe'), 'æ', 'ae'), 'Æ', 'ae'), '[^a-z0-9]+', ' ', 'g'))
$$;

REVOKE ALL ON FUNCTION public.cadence_food_search_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cadence_food_search_key(text) TO cadence_scope;

-- Les aliments privés sont déjà en lecture/insertion seules pour cadence_scope (001).
-- La même édition et le même code conservent un seul UUID privé par foyer.
CREATE UNIQUE INDEX cadence_food_ciqual_once
  ON public.cadence_foods (owner_id, (detail->'provenance'->>'catalogId'))
  WHERE (detail->'provenance'->>'source') = 'ciqual';

COMMIT;

-- Intégration facultative, sur la MÊME base UTF-8 : appliquer scripts/ciqual.sql une fois
-- comme propriétaire du catalogue, puis préparer/publier une édition avec scripts/ciqual.ts.
-- Après création de cadence_scope (migration 001), lancer comme propriétaire du catalogue :
--   GRANT SELECT ON public.ciqual_current TO cadence_scope;
--   GRANT SELECT (id, edition, source_code, group_code, basis_quantity, nutrient_quality)
--     ON public.ciqual_food TO cadence_scope;
--   GRANT SELECT (edition, source_url, retrieved_on, attribution, license, fingerprint)
--     ON public.ciqual_edition TO cadence_scope;
-- Ne pas accorder d'écriture sur ces objets ni d'accès aux tables de publication.
-- Les droits SQL internes ne constituent pas une API publique ; ne pas exposer cadence_scope.
--
-- Sur PostgreSQL, avant d'ouvrir les connexions applicatives, un administrateur doit définir :
--   ALTER DATABASE <base_locale> SET log_parameter_max_length = 0;
-- La recherche refuse d'envoyer le terme à PostgreSQL si ce réglage est absent.
-- Désactiver aussi toute collecte du corps POST / paramètres / plans avec valeurs côté
-- proxy, observabilité, audit ou auto_explain. Aucun fournisseur externe n'est appelé.
--
-- Facultatif (comme administrateur puis propriétaire du catalogue après migration 004) :
--   CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
--   GRANT EXECUTE ON FUNCTION public.cadence_food_search_key(text) TO <proprietaire_ciqual>;
--   CREATE INDEX ciqual_food_cadence_name_trgm ON public.ciqual_food
--     USING gin (public.cadence_food_search_key(name) public.gin_trgm_ops);
--   CREATE INDEX ciqual_food_cadence_aisle_trgm ON public.ciqual_food
--     USING gin (public.cadence_food_search_key(aisle) public.gin_trgm_ops);
-- Sans pg_trgm dans public : recherche exacte, par préfixe et par inclusion seulement.
-- Faire confirmer les droits d'usage/redistribution et les obligations d'attribution avant
-- toute installation d'une édition réelle ; n'utiliser que des fixtures pour la vérification.
