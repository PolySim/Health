BEGIN;

-- PostgreSQL reconnaît certaines abréviations avant les noms tzdata (CET = UTC+1).
-- Le lien IANA CET vise Europe/Brussels ; ne pas deviner de région pour les autres abréviations.
CREATE FUNCTION public.cadence_sii_timezone(profile_timezone text) RETURNS text
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, public AS $$
  WITH candidate AS (
    SELECT CASE lower(profile_timezone COLLATE "C")
      WHEN 'cet' THEN 'europe/brussels'
      WHEN 'utc' THEN 'etc/utc'
      WHEN 'gmt' THEN 'etc/utc'
      ELSE lower(profile_timezone COLLATE "C") END AS key
  )
  SELECT name FROM pg_timezone_names CROSS JOIN candidate
  WHERE lower(name COLLATE "C") = key
    -- Liens IANA historiques sans barre (p. ex. Japan), mais jamais de formule POSIX.
    AND (key ~ '^(africa|america|antarctica|arctic|asia|atlantic|australia|brazil|canada|chile|etc|europe|indian|mexico|pacific|us)/'
      OR key ~ '^[a-z]{3,}$')
    AND NOT EXISTS (SELECT 1 FROM pg_timezone_abbrevs WHERE lower(abbrev COLLATE "C") = key)
$$;
REVOKE ALL ON FUNCTION public.cadence_sii_timezone(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cadence_sii_timezone(text) TO cadence_scope;

-- Seulement les futures écritures : ne changer ni les profils, ni les dates, ni les instants stockés.
ALTER POLICY sii_observation_insert ON public.cadence_sii_observations
  WITH CHECK (EXISTS (SELECT 1 FROM public.cadence_profiles p
    WHERE p.owner_id = cadence_sii_observations.owner_id AND p.id = cadence_sii_observations.profile_id
      AND public.cadence_sii_timezone(p.timezone) = cadence_sii_observations.timezone AND NOT p.archived));

COMMIT;
