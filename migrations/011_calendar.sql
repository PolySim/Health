BEGIN;
ALTER TABLE public.cadence_meal_groups ADD COLUMN calendar_copy boolean NOT NULL DEFAULT false;

-- A copy is one undoable lot even when it contains several meals per profile/day.
-- Normal plans and legacy occurrences keep slot 0 and their original uniqueness rule.
ALTER TABLE public.cadence_meals ADD COLUMN occurrence_slot smallint NOT NULL DEFAULT 0 CHECK (occurrence_slot BETWEEN 0 AND 128),
  ADD COLUMN series_exception boolean,
  DROP CONSTRAINT cadence_meals_owner_id_group_id_profile_id_occurrence_date_key,
  ADD UNIQUE (owner_id, group_id, profile_id, occurrence_date, occurrence_slot);
GRANT UPDATE (series_exception) ON public.cadence_meals TO cadence_scope;

-- Undo retains the training audit trail; operational reads exclude an undone group.
ALTER TABLE public.cadence_training ADD COLUMN copy_group_id uuid,
  ADD FOREIGN KEY (owner_id, copy_group_id) REFERENCES public.cadence_meal_groups ON DELETE CASCADE;
CREATE INDEX cadence_training_copy_group ON public.cadence_training (owner_id, copy_group_id) WHERE copy_group_id IS NOT NULL;
COMMIT;
