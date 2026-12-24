BEGIN;

CREATE TABLE public.media_assets (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  food_id uuid,
  recipe_id uuid,
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 2097152),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'deleting')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (id),
  UNIQUE (owner_id, food_id),
  UNIQUE (owner_id, recipe_id),
  CHECK (num_nonnulls(food_id, recipe_id) = 1),
  -- Ne pas perdre la référence S3 si la suppression d'une fiche est ajoutée plus tard.
  FOREIGN KEY (owner_id, food_id) REFERENCES public.cadence_foods (owner_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_id, recipe_id) REFERENCES public.cadence_recipes (owner_id, id) ON DELETE RESTRICT
);

ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY media_owner ON public.media_assets TO cadence_scope
  USING (owner_id = nullif(current_setting('cadence.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('cadence.owner_id', true), ''));
REVOKE ALL ON public.media_assets FROM PUBLIC, cadence_scope;
GRANT SELECT, INSERT, UPDATE (state), DELETE ON public.media_assets TO cadence_scope;

COMMIT;
