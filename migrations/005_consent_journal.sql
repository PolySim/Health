BEGIN;

CREATE TABLE public.cadence_health_consents (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose = 'personal_health_journal'),
  notice_version text NOT NULL CHECK (char_length(notice_version) BETWEEN 1 AND 32),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz CHECK (revoked_at >= accepted_at),
  active boolean GENERATED ALWAYS AS (revoked_at IS NULL) STORED,
  PRIMARY KEY (owner_id, profile_id, id),
  UNIQUE (owner_id, profile_id, id, active),
  FOREIGN KEY (owner_id, profile_id) REFERENCES public.cadence_profiles ON DELETE CASCADE
);
CREATE UNIQUE INDEX cadence_health_consents_one_active
  ON public.cadence_health_consents (owner_id, profile_id) WHERE active;

CREATE TABLE public.cadence_journal (
  owner_id text NOT NULL,
  profile_id uuid NOT NULL,
  id uuid NOT NULL,
  consent_id uuid NOT NULL,
  consent_active boolean GENERATED ALWAYS AS (true) STORED,
  date date NOT NULL CHECK (date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  weight numeric(21,9) CHECK (weight > 0 AND weight <> 'NaN'::numeric),
  sleep integer CHECK (sleep BETWEEN 0 AND 1440),
  fatigue integer CHECK (fatigue BETWEEN 0 AND 10),
  stress integer CHECK (stress BETWEEN 0 AND 10),
  note text CHECK (char_length(note) <= 4000 AND note !~ '^[[:space:]]*$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, profile_id, id),
  -- Un retrait doit supprimer les observations avant de fermer l'accord, dans la même transaction.
  FOREIGN KEY (owner_id, profile_id, consent_id, consent_active)
    REFERENCES public.cadence_health_consents (owner_id, profile_id, id, active) ON DELETE CASCADE,
  CHECK (num_nonnulls(weight, sleep, fatigue, stress, note) > 0)
);
CREATE INDEX cadence_journal_window ON public.cadence_journal (owner_id, profile_id, date, created_at, id);
CREATE INDEX cadence_journal_consent ON public.cadence_journal (owner_id, profile_id, consent_id);

ALTER TABLE public.cadence_health_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_health_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cadence_journal FORCE ROW LEVEL SECURITY;

CREATE POLICY cadence_health_owner_read ON public.cadence_health_consents FOR SELECT TO cadence_scope
  USING (owner_id = nullif(current_setting('cadence.owner_id', true), ''));
CREATE POLICY cadence_health_self_insert ON public.cadence_health_consents FOR INSERT TO cadence_scope
  WITH CHECK (
    owner_id = nullif(current_setting('cadence.owner_id', true), '') AND revoked_at IS NULL
    AND EXISTS (SELECT 1 FROM public.cadence_profiles p
      WHERE p.owner_id = cadence_health_consents.owner_id AND p.id = cadence_health_consents.profile_id
        AND p.origin = 'self' AND NOT p.archived)
  );
CREATE POLICY cadence_health_owner_withdraw ON public.cadence_health_consents FOR UPDATE TO cadence_scope
  USING (owner_id = nullif(current_setting('cadence.owner_id', true), '') AND revoked_at IS NULL)
  WITH CHECK (owner_id = nullif(current_setting('cadence.owner_id', true), '') AND revoked_at IS NOT NULL);
CREATE POLICY cadence_journal_owner ON public.cadence_journal TO cadence_scope
  USING (owner_id = nullif(current_setting('cadence.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('cadence.owner_id', true), ''));

REVOKE ALL ON public.cadence_health_consents, public.cadence_journal FROM PUBLIC, cadence_scope;
GRANT SELECT, INSERT (owner_id, profile_id, id, purpose, notice_version), UPDATE (revoked_at)
  ON public.cadence_health_consents TO cadence_scope;
GRANT SELECT, INSERT (owner_id, profile_id, id, consent_id, date, weight, sleep, fatigue, stress, note), DELETE
  ON public.cadence_journal TO cadence_scope;

COMMIT;
