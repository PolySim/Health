import { Select, Choice } from './select'
import { DateField } from './date-field'
import { useEffect, useId, useRef, useState } from 'react'
import {
  trainingGap,
  trainingIntensities,
  type Profile,
  type Training,
  type TrainingPlan,
  type TrainingRevision,
  type TrainingTemplate,
  type Workspace,
} from '../contracts'
import { composition, decimal, fmt, numeric, pretty, submit, type Run } from './common'
import { readTargetModel, TargetModelFields } from './targets'

const states = { planned: 'Prévue', done: 'Réalisée', adapted: 'Adaptée', cancelled: 'Annulée' } as const
const intensities = { light: 'Légère', moderate: 'Modérée', high: 'Élevée' } as const
const chrono = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
type Session = Workspace['training'][number]
type Get = (name: string) => string
const optionalMetric = <K extends string, T>(key: K, get: Get, parse: (value: string) => T) => {
  const value = get(key)
  return value === '' ? {} : ({ [key]: parse(value) } as Record<K, T>)
}

function SessionMetrics({ session }: { session: Training | TrainingRevision }) {
  const {
    sport,
    sessionType,
    minutes,
    distanceKm,
    elevationM,
    intensity,
    sets,
    reps,
    recoverySeconds,
    actualMinutes,
    actualDistanceKm,
    actualElevationM,
    chronoSeconds,
    effort,
    note,
    status,
  } = session
  const planned = [
    sport,
    sessionType,
    `${minutes} min`,
    distanceKm !== undefined && `${fmt(distanceKm)} km`,
    elevationM !== undefined && `${elevationM} m D+`,
    intensity && `intensité ${intensities[intensity].toLowerCase()}`,
    sets !== undefined && `${sets} série(s)`,
    reps !== undefined && `${reps} répétition(s)`,
    recoverySeconds !== undefined && `${recoverySeconds} s de récupération`,
  ]
    .filter(Boolean)
    .join(' · ')
  const actual = [
    actualMinutes !== undefined && `${actualMinutes} min`,
    actualDistanceKm !== undefined && `${fmt(actualDistanceKm)} km`,
    actualElevationM !== undefined && `${actualElevationM} m D+`,
    chronoSeconds !== undefined && `chrono ${chrono(chronoSeconds)}`,
    effort !== undefined && `effort ${effort}/10`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <p>
        <strong>Prévu :</strong> {planned}
      </p>
      {(status === 'done' || status === 'adapted') && (
        <p>
          <strong>Réalisé :</strong> {actual || 'Non renseigné'}
        </p>
      )}
      {note && (
        <p>
          <strong>Ressenti :</strong> {note}
        </p>
      )}
    </>
  )
}

function PlanFields({ plan }: { plan?: TrainingPlan | undefined }) {
  const intensityLabel = useId()
  return (
    <>
      <label>
        Intitulé <input name="name" required maxLength={120} defaultValue={plan?.name} />
      </label>
      <div className="w-fields">
        <label>
          Sport <input name="sport" required maxLength={120} defaultValue={plan?.sport} />
        </label>
        <label>
          Durée prévue (min){' '}
          <input name="minutes" type="number" required min="1" max="1440" defaultValue={plan?.minutes} />
        </label>
        <label>
          Distance prévue (km){' '}
          <input name="distanceKm" {...numeric} maxLength={24} defaultValue={plan?.distanceKm} />
        </label>
        <label>
          <span id={intensityLabel}>Intensité prévue</span>{' '}
          <Select aria-labelledby={intensityLabel} name="intensity" defaultValue={plan?.intensity ?? ''}>
            <Choice value="">Non renseignée</Choice>
            {trainingIntensities.map((value) => (
              <Choice key={value} value={value}>
                {intensities[value]}
              </Choice>
            ))}
          </Select>
        </label>
        <label>
          Séries <input name="sets" type="number" min="1" max="1000" defaultValue={plan?.sets} />
        </label>
        <label>
          Répétitions par série{' '}
          <input name="reps" type="number" min="1" max="1000" defaultValue={plan?.reps} />
        </label>
      </div>
      <details
        open={Boolean(
          plan?.sessionType || plan?.elevationM !== undefined || plan?.recoverySeconds !== undefined,
        )}
      >
        <summary>Type de séance, dénivelé et récupération</summary>
        <div className="w-fields">
          <label>
            Type de séance <input name="sessionType" maxLength={120} defaultValue={plan?.sessionType} />
          </label>
          <label>
            Dénivelé positif prévu (m){' '}
            <input name="elevationM" type="number" min="0" max="100000" defaultValue={plan?.elevationM} />
          </label>
          <label>
            Récupération (s){' '}
            <input
              name="recoverySeconds"
              type="number"
              min="0"
              max="86400"
              defaultValue={plan?.recoverySeconds}
            />
          </label>
        </div>
      </details>
    </>
  )
}

function SessionForm({
  profile,
  date,
  run,
  edit,
  currentNote,
  template,
  reset,
}: {
  profile: Profile
  date: string
  run: Run
  edit?: Session | undefined
  currentNote?: string | undefined
  template?: TrainingTemplate | undefined
  reset: () => void
}) {
  const [status, setStatus] = useState<Training['status']>(edit?.status ?? 'planned')
  const [repeated, setRepeated] = useState(false)
  const [note, setNote] = useState(currentNote ?? '')
  const heading = useRef<HTMLHeadingElement>(null)
  const statusLabel = useId()
  useEffect(() => {
    if (edit || template) heading.current?.focus()
  }, [edit, template])
  const real = status === 'done' || status === 'adapted'
  const cancellation = status === 'cancelled'
  const movable = !edit || (edit.status === 'planned' && status === 'planned')
  const mayNote = profile.healthJournal === 'enabled'
  return (
    <form
      className="w-stack"
      onSubmit={submit((get) => {
        const model = readTargetModel(get)
        const baseline = edit ?? template
        const entry: Omit<Training, 'id'> = {
          ...(edit && cancellation
            ? { name: edit.name, sport: edit.sport, minutes: edit.minutes }
            : {
                name: get('name'),
                sport: get('sport'),
                minutes: Number(get('minutes')),
                ...optionalMetric('sessionType', get, String),
                ...optionalMetric('distanceKm', get, decimal),
                ...optionalMetric('elevationM', get, Number),
                ...optionalMetric(
                  'intensity',
                  get,
                  (value) => value as NonNullable<TrainingPlan['intensity']>,
                ),
                ...optionalMetric('sets', get, Number),
                ...optionalMetric('reps', get, Number),
                ...optionalMetric('recoverySeconds', get, Number),
              }),
          profileId: profile.id,
          date: movable ? get('date') : (edit?.date ?? date),
          time: movable ? get('time') : (baseline?.time ?? get('time')),
          status,
          ...(model && { targetModel: model }),
          ...(real && {
            ...optionalMetric('actualMinutes', get, Number),
            ...optionalMetric('actualDistanceKm', get, decimal),
            ...optionalMetric('actualElevationM', get, Number),
            ...optionalMetric('effort', get, Number),
            ...optionalMetric('chronoSeconds', get, (value) =>
              value.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0),
            ),
            ...(mayNote && get('note') && { note: get('note') }),
          }),
        }
        run(
          {
            type: 'training',
            entry,
            ...(edit && { id: edit.id, expectedVersion: edit.version }),
            ...(!edit &&
              status === 'planned' &&
              repeated && { repeat: { count: Number(get('count')), days: Number(get('days')) } }),
            ...(entry.note && get('noteConsent') ? { noteConsent: true } : {}),
          },
          reset,
        )
      })}
    >
      <h2 id="seance" ref={heading} tabIndex={-1}>
        {edit ? 'Modifier la séance' : 'Nouvelle séance'}
      </h2>
      <label>
        <span id={statusLabel}>État</span>{' '}
        <Select
          aria-labelledby={statusLabel}
          name="status"
          value={status}
          onValueChange={(nextValue) => setStatus(nextValue as Training['status'])}
        >
          {Object.entries(states)
            .filter(([value]) =>
              edit ? value !== 'planned' || edit.status === 'planned' : value !== 'cancelled',
            )
            .map(([value, label]) => (
              <Choice key={value} value={value}>
                {label}
              </Choice>
            ))}
        </Select>
      </label>
      <div className="w-fields" key={movable ? 'mobile' : 'fixed'}>
        <label>
          Date locale <DateField required name="date" readOnly={!movable} defaultValue={edit?.date ?? date} />
        </label>
        <label>
          Heure locale{' '}
          <input
            required
            type="time"
            name="time"
            readOnly={!movable}
            defaultValue={edit?.time ?? template?.time}
          />
        </label>
      </div>
      {cancellation ? (
        <p>
          {edit?.name} · {edit?.sport} · {edit?.minutes} min prévues
        </p>
      ) : (
        <PlanFields plan={edit ?? template} />
      )}
      {real && (
        <>
          <h3 className="w-entry">Réalisé</h3>
          <div className="w-fields">
            <label>
              Durée réelle (min){' '}
              <input
                type="number"
                min="0"
                max="1440"
                name="actualMinutes"
                defaultValue={edit?.actualMinutes}
              />
            </label>
            <label>
              Distance réelle (km){' '}
              <input
                {...numeric}
                maxLength={24}
                name="actualDistanceKm"
                defaultValue={edit?.actualDistanceKm}
              />
            </label>
            <label>
              Dénivelé positif réel (m){' '}
              <input
                type="number"
                min="0"
                max="100000"
                name="actualElevationM"
                defaultValue={edit?.actualElevationM}
              />
            </label>
            <label>
              Chrono (h:mm:ss){' '}
              <input
                name="chronoSeconds"
                placeholder="0:42:15"
                maxLength={8}
                pattern="(?:0?[0-9]|1[0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]|24:00:00"
                defaultValue={edit?.chronoSeconds === undefined ? undefined : chrono(edit.chronoSeconds)}
              />
            </label>
            <label>
              Effort perçu (1–10){' '}
              <input type="number" min="1" max="10" name="effort" defaultValue={edit?.effort} />
            </label>
          </div>
          {mayNote ? (
            <>
              <label>
                Ressenti (facultatif){' '}
                <textarea
                  name="note"
                  value={note}
                  maxLength={4000}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              {note.trim() && (
                <label className="w-check">
                  <input required type="checkbox" name="noteConsent" />
                  J’accepte de conserver cette note et ses versions, visibles depuis ce compte, jusqu’au
                  retrait de mon accord de suivi de santé.
                </label>
              )}
            </>
          ) : (
            profile.healthJournal !== 'unavailable' && (
              <p>Autorisez le suivi de santé dans les Réglages pour noter votre ressenti.</p>
            )
          )}
        </>
      )}
      {!edit && status === 'planned' && (
        <>
          <label className="w-check">
            <input type="checkbox" checked={repeated} onChange={(e) => setRepeated(e.target.checked)} />
            Répéter la séance
          </label>
          {repeated && (
            <div className="w-fields">
              <label>
                Nombre de séances (première incluse){' '}
                <input type="number" name="count" min="2" max="52" defaultValue="2" required />
              </label>
              <label>
                Tous les combien de jours{' '}
                <input type="number" name="days" min="1" max="365" defaultValue="7" required />
              </label>
            </div>
          )}
        </>
      )}
      {!cancellation && profile.healthJournal !== 'unavailable' && (
        <details open={Boolean(edit?.targetModel)}>
          <summary>Modèle de cibles pour cette séance (facultatif)</summary>
          <div className="w-stack">
            <p>
              Ce modèle peut être choisi dans l’aperçu des objectifs assistés du jour. Il ne change aucun
              objectif sans confirmation.
            </p>
            <TargetModelFields {...(edit?.targetModel ? { model: edit.targetModel } : {})} />
          </div>
        </details>
      )}
      <button className="primary">
        {cancellation ? 'Confirmer l’annulation de la séance' : 'Enregistrer la séance'}
      </button>
      {(edit || template) && (
        <button type="button" onClick={reset}>
          Abandonner la saisie
        </button>
      )}
    </form>
  )
}

export function TrainingActivities({
  data,
  profile,
  date,
  run,
}: {
  data: Workspace
  profile: Profile
  date: string
  run: Run
}) {
  const [form, setForm] = useState<{ key: number; edit?: Session; template?: TrainingTemplate }>({ key: 0 })
  const reset = () => setForm(({ key }) => ({ key: key + 1 }))
  const details =
    data.trainingDetails?.profileId === profile.id && data.trainingDetails.date === date
      ? data.trainingDetails
      : undefined
  const closed = data.summary?.closed === true && data.summary.date === date
  const sessions = data.training.filter(
    (session) => session.profileId === profile.id && session.date === date,
  )
  return (
    <div className={sessions.length ? 'w-split entry-sheet' : 'w-stack training-start'}>
      <section className="w-stack">
        {!closed && sessions.length > 0 && (
          <div className="w-shortcuts">
            <a href="#seance">{form.edit ? 'Modifier la séance' : 'Nouvelle séance'}</a>
          </div>
        )}
        {sessions.length ? (
          <h2>
            {profile.name} · {pretty(date)}
          </h2>
        ) : (
          <p>
            Aucune séance pour {profile.name} le {pretty(date)}.
          </p>
        )}
        {sessions.map((session) => {
          const history = details?.history[session.id] ?? []
          const current = history.find(({ version }) => session.version === version) ?? session
          const context = details?.context[session.id]
          const snack = context?.snack
          return (
            <article key={session.id} className="w-entry w-stack">
              <h3>
                <time dateTime={`${session.date}T${session.time}`}>{session.time}</time> · {session.name} ·{' '}
                <span className="entry-state">{states[session.status]}</span>
              </h3>
              <SessionMetrics session={current} />
              {context && (context.previous || context.next) && (
                <div>
                  <h4>Repas autour de la séance</h4>
                  {(
                    [
                      ['Avant', context.previous],
                      ['Après le début', context.next],
                    ] as const
                  ).map(
                    ([label, meal]) =>
                      meal && (
                        <p key={label}>
                          {label} : {meal.date === date ? '' : `${pretty(meal.date)} · `}
                          {meal.time} · {meal.name}
                        </p>
                      ),
                  )}
                </div>
              )}
              {snack && !closed && (
                <details>
                  <summary>
                    Collation proposée : {snack.name} à {snack.time}
                  </summary>
                  <p>{composition(data, snack.lines)}</p>
                  <button
                    type="button"
                    onClick={() =>
                      run({
                        type: 'confirmTrainingSnack',
                        id: session.id,
                        version: session.version,
                        revision: snack.revision,
                        key: globalThis.crypto.randomUUID(),
                      })
                    }
                  >
                    Confirmer l’ajout de la collation
                  </button>
                </details>
              )}
              {history.length > 1 && (
                <details>
                  <summary>Historique des modifications</summary>
                  <ol className="entry-revisions">
                    {history.map((revision) => (
                      <li key={revision.version}>
                        <strong>
                          Version {revision.version} · {pretty(revision.date)} · {revision.time} ·{' '}
                          {revision.name} · {states[revision.status]}
                        </strong>
                        <SessionMetrics session={revision} />
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              <div className="w-row">
                {!closed && (
                  <button
                    type="button"
                    onClick={() => setForm(({ key }) => ({ key: key + 1, edit: session }))}
                  >
                    Modifier la séance
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    run({ type: 'saveTrainingTemplate', id: session.id, version: session.version })
                  }
                >
                  Enregistrer comme modèle
                </button>
              </div>
            </article>
          )
        })}
      </section>
      <section className="w-panel w-stack">
        {closed ? (
          <p>Rouvrez la journée pour ajouter ou modifier une séance.</p>
        ) : (
          <SessionForm
            key={form.key}
            profile={profile}
            date={date}
            run={run}
            edit={form.edit}
            currentNote={
              form.edit
                ? details?.history[form.edit.id]?.find(({ version }) => version === form.edit?.version)?.note
                : undefined
            }
            template={form.template}
            reset={reset}
          />
        )}
        {!!details?.templates.length && (
          <details>
            <summary>Modèles de séances</summary>
            <ul className="w-stack">
              {details.templates.map((template) => (
                <li key={template.id}>
                  <strong>{template.name}</strong> · {template.sport} · {template.minutes} min
                  <div className="w-row">
                    {!closed && (
                      <button
                        type="button"
                        onClick={() => setForm(({ key }) => ({ key: key + 1, template }))}
                      >
                        Utiliser le modèle
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        run({ type: 'deleteTrainingTemplate', id: template.id, profileId: profile.id })
                      }
                    >
                      Supprimer le modèle
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
        {details && (
          <details>
            <summary>Collations autour des séances</summary>
            <form
              className="w-stack"
              key={details.gapMinutes ?? 'off'}
              onSubmit={submit((get) =>
                run({
                  type: 'trainingGap',
                  profileId: profile.id,
                  minutes: get('gap') ? Number(get('gap')) : null,
                }),
              )}
            >
              <label>
                Intervalle minimum entre deux repas (min){' '}
                <input
                  type="number"
                  name="gap"
                  min={trainingGap.min}
                  max={trainingGap.max}
                  defaultValue={details.gapMinutes ?? ''}
                />
              </label>
              <p>Laissez vide pour désactiver les propositions de collations.</p>
              <button type="submit">Enregistrer le seuil</button>
            </form>
          </details>
        )}
      </section>
    </div>
  )
}
