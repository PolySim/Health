-- À appliquer une seule fois, par le propriétaire du catalogue, avec ON_ERROR_STOP.
BEGIN;

CREATE TABLE public.ciqual_edition (
  edition text PRIMARY KEY CHECK (edition ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  source_url text NOT NULL CHECK (source_url LIKE 'https://%'),
  retrieved_on date NOT NULL,
  attribution text NOT NULL CHECK (btrim(attribution) <> ''),
  license text NOT NULL CHECK (btrim(license) <> ''),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL,
  report jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE public.ciqual_food (
  edition text NOT NULL REFERENCES public.ciqual_edition(edition),
  source_code text NOT NULL CHECK (source_code ~ '^[0-9]{1,32}$'),
  id text GENERATED ALWAYS AS ('ciqual:' || edition || ':' || source_code) STORED NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> ''),
  group_code text NOT NULL CHECK (group_code ~ '^[0-9]{1,32}$'),
  aisle text NOT NULL CHECK (btrim(aisle) <> ''),
  state text NOT NULL CHECK (state IN ('cru', 'cuit', 'égoutté', 'non précisé')),
  unit text NOT NULL CHECK (unit = 'g'),
  basis_quantity integer NOT NULL CHECK (basis_quantity = 100),
  kcal numeric CHECK (kcal BETWEEN 0 AND 1000),
  protein numeric CHECK (protein BETWEEN 0 AND 100),
  carbs numeric CHECK (carbs BETWEEN 0 AND 100),
  fat numeric CHECK (fat BETWEEN 0 AND 100),
  fiber numeric CHECK (fiber BETWEEN 0 AND 100),
  nutrient_quality jsonb NOT NULL CHECK (jsonb_typeof(nutrient_quality) = 'object'),
  PRIMARY KEY (edition, source_code),
  UNIQUE (id)
);

CREATE TABLE public.ciqual_publication (
  publication_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition text NOT NULL REFERENCES public.ciqual_edition(edition),
  previous_publication bigint REFERENCES public.ciqual_publication(publication_id),
  published_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE public.ciqual_head (
  singleton boolean PRIMARY KEY CHECK (singleton),
  publication_id bigint REFERENCES public.ciqual_publication(publication_id)
);
INSERT INTO public.ciqual_head (singleton) VALUES (true);

CREATE VIEW public.ciqual_current AS
SELECT f.id, f.name, f.aisle, f.state, f.unit,
       jsonb_strip_nulls(jsonb_build_object(
         'kcal', f.kcal::text, 'protein', f.protein::text, 'carbs', f.carbs::text,
         'fat', f.fat::text, 'fiber', f.fiber::text
       )) AS values
FROM public.ciqual_head h
JOIN public.ciqual_publication p ON p.publication_id = h.publication_id
JOIN public.ciqual_food f ON f.edition = p.edition
WHERE h.singleton;

COMMIT;
