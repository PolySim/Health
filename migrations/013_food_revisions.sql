BEGIN;

ALTER TABLE public.cadence_foods
  ADD COLUMN family_id uuid,
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'archived')),
  DROP CONSTRAINT cadence_foods_version_check;

-- Le propriétaire de la table initialise les fiches existantes, puis rétablit FORCE RLS
-- avant de libérer le verrou DDL. Les UUID et données déjà référencés ne changent pas.
ALTER TABLE public.cadence_foods NO FORCE ROW LEVEL SECURITY;
UPDATE public.cadence_foods SET family_id = id;
ALTER TABLE public.cadence_foods FORCE ROW LEVEL SECURITY;

ALTER TABLE public.cadence_foods
  ALTER COLUMN family_id SET NOT NULL,
  ADD CONSTRAINT cadence_food_revision CHECK (version > 0 AND ((version = 1) = (family_id = id))),
  ADD CONSTRAINT cadence_food_family_fk FOREIGN KEY (owner_id, family_id) REFERENCES public.cadence_foods (owner_id, id),
  ADD CONSTRAINT cadence_food_family_version UNIQUE (owner_id, family_id, version);

CREATE UNIQUE INDEX cadence_food_one_active
  ON public.cadence_foods (owner_id, family_id) WHERE status = 'active';

-- Une importation par édition/code et foyer, même archivée. Ses révisions privées
-- gardent la provenance d'origine sans être des copies supplémentaires du catalogue.
DROP INDEX public.cadence_food_ciqual_once;
CREATE UNIQUE INDEX cadence_food_ciqual_once
  ON public.cadence_foods (owner_id, (detail->'provenance'->>'catalogId'))
  WHERE version = 1 AND (detail->'provenance'->>'source') = 'ciqual';

CREATE FUNCTION public.cadence_retire_food() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.status <> 'active' OR NEW.status = 'active' THEN
    RAISE EXCEPTION 'Transition de statut alimentaire invalide' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER cadence_retire_food BEFORE UPDATE OF status ON public.cadence_foods
  FOR EACH ROW EXECUTE FUNCTION public.cadence_retire_food();
GRANT UPDATE (status) ON public.cadence_foods TO cadence_scope;

COMMIT;
