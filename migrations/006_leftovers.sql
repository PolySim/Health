BEGIN;

CREATE TABLE public.cadence_leftover_batches (
  owner_id text NOT NULL REFERENCES public.cadence_households ON DELETE CASCADE,
  id uuid NOT NULL,
  source_meal_id uuid,
  name text NOT NULL,
  prepared_on date,
  total_parts numeric(21,9) NOT NULL CHECK (total_parts > 0 AND total_parts < 1e12),
  available_parts numeric(21,9) NOT NULL CHECK (available_parts >= 0 AND available_parts <= total_parts),
  -- Composition d'une part, copiée en aliments de bibliothèque immuables.
  ingredients jsonb NOT NULL CHECK (jsonb_typeof(ingredients) = 'array' AND jsonb_array_length(ingredients) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, source_meal_id),
  FOREIGN KEY (owner_id, source_meal_id) REFERENCES public.cadence_meals ON DELETE SET NULL (source_meal_id)
);

ALTER TABLE public.cadence_leftover_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_leftover_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY cadence_owner ON public.cadence_leftover_batches TO cadence_scope
  USING (owner_id = nullif(current_setting('cadence.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('cadence.owner_id', true), ''));
REVOKE ALL ON public.cadence_leftover_batches FROM PUBLIC, cadence_scope;
GRANT SELECT, INSERT ON public.cadence_leftover_batches TO cadence_scope;
GRANT UPDATE (available_parts) ON public.cadence_leftover_batches TO cadence_scope;

ALTER TABLE public.cadence_meals
  ADD COLUMN leftover_batch_id uuid,
  ADD COLUMN leftover_parts numeric(21,9),
  ADD COLUMN leftover_consumed_parts numeric(21,9),
  ADD FOREIGN KEY (owner_id, leftover_batch_id) REFERENCES public.cadence_leftover_batches,
  ADD CONSTRAINT cadence_meal_leftover_parts CHECK (
    (leftover_batch_id IS NULL AND leftover_parts IS NULL AND leftover_consumed_parts IS NULL)
    OR (leftover_batch_id IS NOT NULL AND leftover_parts IS NOT NULL AND leftover_parts > 0 AND leftover_parts < 1e12
      AND leftover_consumed_parts IS NOT NULL AND (
        (status IN ('planned', 'skipped') AND leftover_consumed_parts = 0)
        OR (status = 'done' AND leftover_consumed_parts = leftover_parts)
        OR (status = 'partial' AND leftover_consumed_parts > 0 AND leftover_consumed_parts < leftover_parts)
      ))
  );
CREATE INDEX cadence_meals_leftover ON public.cadence_meals (owner_id, leftover_batch_id) WHERE leftover_batch_id IS NOT NULL;
GRANT UPDATE (leftover_consumed_parts) ON public.cadence_meals TO cadence_scope;

-- La réservation est débitée à l'insertion par le workspace sous verrou du foyer.
-- La sortie d'un prévu ne rend que l'inutilisé, y compris via la clôture ou la suppression d'un profil.
CREATE FUNCTION public.cadence_release_leftover() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
DECLARE unused numeric;
BEGIN
  IF OLD.leftover_batch_id IS NULL OR OLD.status <> 'planned' OR OLD.deleted THEN
    RETURN NULL;
  END IF;
  unused := OLD.leftover_parts;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'planned' AND NOT NEW.deleted THEN RETURN NULL; END IF;
    unused := unused - NEW.leftover_consumed_parts;
  END IF;
  IF unused > 0 THEN
    UPDATE public.cadence_leftover_batches SET available_parts = available_parts + unused
      WHERE owner_id = OLD.owner_id AND id = OLD.leftover_batch_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cadence_release_leftover() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cadence_release_leftover() TO cadence_scope;
CREATE TRIGGER cadence_release_leftover AFTER UPDATE OF status, deleted OR DELETE ON public.cadence_meals
  FOR EACH ROW EXECUTE FUNCTION public.cadence_release_leftover();

COMMIT;
