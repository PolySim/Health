BEGIN;

CREATE TABLE public.cadence_training_templates (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  id uuid NOT NULL,
  time time(0) NOT NULL,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, profile_id, id),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);

CREATE TABLE public.cadence_training_preferences (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  gap_minutes integer NOT NULL CHECK (gap_minutes BETWEEN 60 AND 720),
  PRIMARY KEY (owner_id, profile_id),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);

-- Les mesures sportives gardent leur historique normal. Le ressenti libre est
-- isolé pour pouvoir effacer toutes ses révisions sans réécrire cet historique.
ALTER TABLE public.cadence_training ADD UNIQUE (owner_id, profile_id, id), ADD CHECK (NOT (detail ? 'note'));
ALTER TABLE public.cadence_training_history ADD CHECK (NOT (detail ? 'note'));
CREATE TABLE public.cadence_training_notes (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  training_id uuid NOT NULL,
  version integer NOT NULL,
  consent_id uuid NOT NULL,
  consent_active boolean GENERATED ALWAYS AS (true) STORED,
  note text NOT NULL CHECK (char_length(note) <= 4000 AND note !~ '^[[:space:]]*$'),
  PRIMARY KEY (owner_id, training_id, version),
  FOREIGN KEY (owner_id, profile_id, training_id) REFERENCES public.cadence_training (owner_id, profile_id, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, training_id, version) REFERENCES public.cadence_training_history ON DELETE CASCADE,
  FOREIGN KEY (owner_id, profile_id, consent_id, consent_active)
    REFERENCES public.cadence_health_consents (owner_id, profile_id, id, active) ON DELETE CASCADE
);
CREATE INDEX cadence_training_notes_consent ON public.cadence_training_notes (owner_id, profile_id, consent_id);

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['training_templates','training_preferences','training_notes'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', 'cadence_' || tab);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', 'cadence_' || tab);
    EXECUTE format('CREATE POLICY cadence_owner ON public.%I TO cadence_scope USING '
      || '(owner_id = nullif(current_setting(''cadence.owner_id'', true), '''')) WITH CHECK '
      || '(owner_id = nullif(current_setting(''cadence.owner_id'', true), ''''))', 'cadence_' || tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, cadence_scope', 'cadence_' || tab);
  END LOOP;
END $$;

GRANT SELECT, INSERT (owner_id, profile_id, id, time, detail), DELETE ON public.cadence_training_templates TO cadence_scope;
GRANT SELECT, INSERT (owner_id, profile_id, gap_minutes), UPDATE (gap_minutes), DELETE ON public.cadence_training_preferences TO cadence_scope;
GRANT SELECT, INSERT (owner_id, profile_id, training_id, version, consent_id, note), DELETE ON public.cadence_training_notes TO cadence_scope;

COMMIT;
