import { Select, Choice } from './select'
import { DateField } from './date-field'
import { useEffect, useRef, useState } from 'react'
import { Droplets, Printer, Plus } from 'lucide-react'
import {
  calendarBatchLimit,
  calendarRange,
  calendarWeekdays,
  civilDayOffset,
  civilWeekday,
  nutrients,
  shiftCivilDate,
  type CalendarCopy,
  type CalendarKind,
  type CalendarMove,
  type Bounds,
  type Draft,
  type Feedback,
  type InsightWarning,
  type LeftoverPortion,
  type Meal,
  type MealSuggestion,
  type Nutrient,
  type Profile,
  type Summary,
  type Total,
  type WeeklyInsight,
  type WeeklyRepeat,
  type Workspace,
  type View,
} from '../contracts'
import { projectionWithPortion } from '../nutrition'
import {
  amount,
  composition,
  decimal,
  fmt,
  labels,
  localDate,
  numeric,
  pretty,
  shift,
  submit,
  title,
  unit,
  type Run,
} from './common'
import { MealRow } from './meals'

type Context = {
  data: Workspace
  profile: Profile
  view: View
  run: Run
  navigate: (page: string, changes?: Partial<View>) => void
}
function Totals({ summary: s }: { summary: Summary }) {
  return (
    <section className="w-panel w-stack w-totals" data-testid="daily-summary">
      <h2 id="apports" tabIndex={-1}>
        Apports du jour
      </h2>
      <table>
        <thead>
          <tr>
            <th>Apport</th>
            <th>Consommé</th>
            <th>Prévu restant</th>
            <th>Projection</th>
          </tr>
        </thead>
        <tbody>
          {nutrients
            .filter((n) => n !== 'water')
            .map((n) => {
              const target = s.targets[n]
              return (
                <tr key={n}>
                  <th scope="row">
                    {labels[n]} <small>{unit(n)}</small>
                    {target && (
                      <small>
                        {' '}
                        Cible :{' '}
                        {[target.low, target.high]
                          .filter(Boolean)
                          .map((x) => fmt(x))
                          .join(' à ')}
                      </small>
                    )}
                  </th>
                  <td data-label="Consommé">{amount(s.actual, n)}</td>
                  <td data-label="Prévu restant">{amount(s.remaining, n)}</td>
                  <td data-label="Projection">{amount(s.projected, n)}</td>
                </tr>
              )
            })}
        </tbody>
      </table>
    </section>
  )
}
const partsLabel = (parts: string) => `${parts.replace('.', ',')} ${parts === '1' ? 'part' : 'parts'}`

function LeftoverPlanner({ data, profile, view, run }: Context) {
  const request = useRef<{ signature: string; key: string } | undefined>(undefined)
  const batches = data.leftovers.filter((batch) => batch.availableParts !== '0')
  if (!data.leftovers.length || data.summary?.closed) return null
  return (
    <details className="w-entry">
      <summary>Planifier un reste</summary>
      {batches.length ? (
        <form
          className="w-stack"
          onSubmit={submit((get, form) => {
            const draft = {
              batchId: get('batch'),
              profileId: profile.id,
              date: view.date,
              time: get('time'),
              parts: decimal(get('parts')),
            }
            const signature = JSON.stringify(draft)
            const key = request.current?.signature === signature ? request.current.key : crypto.randomUUID()
            request.current = { signature, key }
            run({ type: 'planLeftover', ...draft, key }, () => {
              request.current = undefined
              form.closest('details')?.removeAttribute('open')
            })
          })}
        >
          <label>
            Lot cuisiné
            <Select name="batch" required>
              {batches.map((batch) => (
                <Choice
                  key={batch.id}
                  value={batch.id}
                  disabled={batch.preparedOn !== null && batch.preparedOn > view.date}
                >
                  {batch.name} · {partsLabel(batch.availableParts)} disponibles
                  {batch.preparedOn ? ` · Préparé le ${batch.preparedOn.split('-').reverse().join('/')}` : ''}
                </Choice>
              ))}
            </Select>
          </label>
          <div className="w-fields">
            <label>
              Parts à réserver
              <input name="parts" {...numeric} required defaultValue="1" />
            </label>
            <label>
              Heure
              <input name="time" type="time" required defaultValue="19:00" />
            </label>
          </div>
          <button
            className="primary"
            disabled={!batches.some((batch) => !batch.preparedOn || batch.preparedOn <= view.date)}
          >
            Réserver pour {profile.name}
          </button>
        </form>
      ) : (
        <p>Aucune part disponible.</p>
      )}
    </details>
  )
}

function DeclareLeftover({ meal, run }: { meal: Meal; run: Run }) {
  return (
    <details className="w-entry">
      <summary>Déclarer un lot cuisiné</summary>
      <form
        className="w-stack"
        onSubmit={submit((get) => {
          const preparedOn = get('preparedOn')
          run({
            type: 'declareLeftover',
            id: meal.id,
            version: meal.version,
            parts: decimal(get('parts')),
            ...(preparedOn ? { preparedOn } : {}),
          })
        })}
      >
        <p>Une part reprend la composition du réel ci-dessus. Indiquez uniquement les parts restantes.</p>
        <div className="w-fields">
          <label>
            Parts restantes
            <input name="parts" {...numeric} required />
          </label>
          <label>
            Date de préparation (facultative)
            <DateField name="preparedOn" />
          </label>
        </div>
        <button>Déclarer le lot</button>
      </form>
    </details>
  )
}

const leftoverStatus = {
  planned: 'Réservé',
  done: 'Consommé',
  partial: 'Partiellement consommé',
  skipped: 'Ignoré',
}
function LeftoverMeal({
  data,
  meal,
  leftover,
  run,
}: {
  data: Workspace
  meal: Meal
  leftover: LeftoverPortion
  run: Run
}) {
  const ref = { id: meal.id, version: meal.version }
  const planned = meal.status === 'planned'
  const record = (parts: string) => run({ type: 'consumeLeftover', ...ref, parts })
  return (
    <article className="w-entry w-stack">
      <div className="w-row">
        <time>{meal.time}</time>
        <h3>{meal.name}</h3>
        <span>{leftoverStatus[meal.status]}</span>
      </div>
      <p>
        Prévu : {partsLabel(leftover.parts)} · {composition(data, meal.plan)}
      </p>
      {!!meal.actual.length && (
        <p>
          Réel : {partsLabel(leftover.consumedParts)} · {composition(data, meal.actual)}
        </p>
      )}
      {!data.summary?.closed && (
        <>
          {planned && (
            <div className="w-row">
              <button className="primary" onClick={() => record(leftover.parts)}>
                Consommé tel quel
              </button>
              <button onClick={() => record('0')}>Ignorer</button>
            </div>
          )}
          <details>
            <summary>{planned ? 'Ajuster, déplacer ou retirer' : 'Supprimer cette portion'}</summary>
            {planned && (
              <>
                <form className="w-row" onSubmit={submit((get) => record(decimal(get('parts'))))}>
                  <label>
                    Parts consommées
                    <input name="parts" {...numeric} required />
                  </label>
                  <button>Enregistrer et libérer l’inutilisé</button>
                </form>
                <form
                  className="w-row"
                  onSubmit={submit((get) =>
                    run({ type: 'reschedule', ...ref, date: get('date'), time: get('time') }),
                  )}
                >
                  <label>
                    Nouvelle date
                    <DateField required name="date" defaultValue={meal.date} />
                  </label>
                  <label>
                    Heure
                    <input required name="time" type="time" defaultValue={meal.time} />
                  </label>
                  <button>Déplacer</button>
                </form>
              </>
            )}
            <button
              className="danger"
              onClick={() => {
                if (
                  window.confirm(
                    planned
                      ? 'Retirer ce repas et libérer les parts réservées ?'
                      : 'Supprimer ce repas du bilan sans remettre en stock les parts consommées ?',
                  )
                )
                  run({ type: 'deleteMeal', ...ref })
              }}
            >
              {planned ? 'Retirer et libérer les parts' : 'Supprimer cette portion'}
            </button>
          </details>
        </>
      )}
    </article>
  )
}

export function Day({
  data,
  profile,
  view,
  run,
  navigate,
  copy,
}: Context & { copy: (meal: Meal, actual: boolean) => void }) {
  const { date } = view,
    profileId = profile.id
  const relevant = (x: { date: string; profileId: string }) => x.date === date && x.profileId === profileId
  const meals = data.meals.filter(relevant).sort((a, b) => a.time.localeCompare(b.time))
  const sessions = data.training.filter(relevant).sort((a, b) => a.time.localeCompare(b.time))
  const s = data.summary
  const open = meals.filter((m) => m.status === 'planned').length
  function water(ml: number) {
    run({ type: 'water', profileId, date, ml })
  }
  return (
    <div className="w-split">
      <section className="w-stack">
        <div className="w-shortcuts">
          {s && <a href="#apports">Apports du jour</a>}
          <a href="#eau">Eau</a>
        </div>
        <div className="w-between">
          <h2>Repas de {profile.name}</h2>
          <button className="primary" onClick={() => navigate('add')}>
            <Plus />
            Ajouter un repas
          </button>
        </div>
        <LeftoverPlanner
          key={`${profileId}:${date}`}
          data={data}
          profile={profile}
          view={view}
          run={run}
          navigate={navigate}
        />
        {!meals.length && (
          <div className="w-empty">
            <h3>Le menu est libre</h3>
            <p>Choisissez un favori ou composez un repas à partager.</p>
          </div>
        )}
        {meals.map((m) => {
          const key = `${m.id}:${m.version}`
          return m.leftover ? (
            <LeftoverMeal key={key} data={data} meal={m} leftover={m.leftover} run={run} />
          ) : (
            <div className="w-stack" key={key}>
              <MealRow data={data} meal={m} run={run} copy={(actual) => copy(m, actual)} />
              {!!m.actual.length && !data.leftovers.some((batch) => batch.sourceMealId === m.id) && (
                <DeclareLeftover meal={m} run={run} />
              )}
            </div>
          )
        })}
        <div className="w-between w-entry">
          <h2>Séances</h2>
          <button onClick={() => navigate('training')}>Gérer les séances</button>
        </div>
        {sessions.length ? (
          sessions.map((t) => (
            <p key={t.id}>
              {t.time} · {t.name} · {t.actualMinutes ?? t.minutes} min{' '}
              {t.status === 'cancelled' ? '(annulée)' : ''}
            </p>
          ))
        ) : (
          <p>Aucune séance prévue.</p>
        )}
      </section>
      <div className="w-stack">
        {s ? <Totals summary={s} /> : <p>Pas encore de bilan pour cette date.</p>}
        <section className="w-stack w-water" tabIndex={-1} id="eau">
          <div className="w-between">
            <h2>
              <Droplets /> Eau
            </h2>
            <strong>{s?.water == null ? 'Non renseignée' : `${fmt(s.water)} ml`}</strong>
          </div>
          <div className="w-row">
            {[250, 500].map((ml) => (
              <button key={ml} onClick={() => water(ml)}>
                + {ml} ml
              </button>
            ))}
            <details>
              <summary>Autre volume</summary>
              <form className="w-row" onSubmit={submit((get) => water(Number(get('ml'))))}>
                <label>
                  Volume (ml)
                  <input name="ml" type="number" required min="0" />
                </label>
                <button>Ajouter</button>
              </form>
            </details>
          </div>
        </section>
        <div className="w-entry w-row">
          <button
            onClick={() => {
              if (
                !s?.closed &&
                open &&
                !window.confirm(
                  `Clôturer la journée de ${profile.name} en ignorant les repas encore prévus (${open}) ?`,
                )
              )
                return
              run({ type: 'close', date, profileId, closed: !s?.closed, skipOpen: !s?.closed && !!open })
            }}
          >
            {s?.closed ? 'Rouvrir la journée' : 'Clôturer la journée'}
          </button>
          <button className="quiet" onClick={() => navigate('journal')}>
            Ouvrir le journal
          </button>
        </div>
      </div>
    </div>
  )
}
const calendarKindText: Record<CalendarKind, string> = { meal: 'Repas', training: 'Séance' }
const calendarStatus = {
  planned: 'Prévu',
  done: 'Terminé',
  partial: 'Partiel',
  skipped: 'Ignoré',
  adapted: 'Adaptée',
  cancelled: 'Annulée',
}
const fullDate = (date: string) =>
  localDate(date).toLocaleDateString('fr-FR', { dateStyle: 'full', timeZone: 'UTC' })
const reviewDate = (date: string) =>
  localDate(date).toLocaleDateString('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
const calendarWeekLabels = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']
type AgendaEntry = Pick<Meal, 'id' | 'profileId' | 'name' | 'date' | 'time' | 'version'> & {
  kind: CalendarKind
  status: keyof typeof calendarStatus
  meal?: Meal
}
const agendaId = ({ kind, id }: AgendaEntry) => `${kind}:${id}`

function CalendarReview({ feedback, people }: { feedback: Feedback; people: Profile[] }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const review = feedback.calendarPreview
  useEffect(() => {
    heading.current?.focus()
  }, [feedback])
  return (
    <section className="w-stack" aria-label="Aperçu du calendrier">
      <h3 ref={heading} tabIndex={-1}>
        {feedback.message}
      </h3>
      {feedback.conflicts?.map((message) => (
        <p role="alert" key={message}>
          {message}
        </p>
      ))}
      {review && (
        <ul>
          {review.entries.map((entry) => (
            <li key={`${entry.kind}:${entry.id}`}>
              {calendarKindText[entry.kind]} · {entry.name} ·{' '}
              {people.find((p) => p.id === entry.sourceProfileId)?.name}
              {entry.profileId !== entry.sourceProfileId &&
                ` → ${people.find((p) => p.id === entry.profileId)?.name}`}
              <br />
              {reviewDate(entry.fromDate)} à {entry.fromTime} →{' '}
              <strong>
                {reviewDate(entry.date)} à {entry.time}
              </strong>
              {entry.occupied && ' · Créneau en conflit'}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function CopyAgenda({
  entries,
  date,
  range,
  people,
  run,
}: {
  entries: AgendaEntry[]
  date: string
  range: { from: string; to: string }
  people: Profile[]
  run: Run
}) {
  const week = calendarRange(date, 'week')
  const canCopyWeek = week.from >= range.from && week.to <= range.to
  const [scope, setScope] = useState<'entries' | 'day' | 'week'>('entries')
  const [day, setDay] = useState(date)
  const [selected, setSelected] = useState<string[]>([])
  const [review, setReview] = useState<{ draft: CalendarCopy; feedback: Feedback; key: string }>()
  const chosen = entries.filter((entry) =>
    scope === 'week'
      ? entry.date >= week.from && entry.date <= week.to
      : scope === 'day'
        ? entry.date === day
        : selected.includes(agendaId(entry)),
  )
  const from = scope === 'week' ? week.from : scope === 'day' ? day : (chosen[0]?.date ?? date)
  return (
    <details className="w-entry">
      <summary>Copier des entrées prévues</summary>
      <form
        className="w-stack"
        onInput={() => setReview(undefined)}
        onSubmit={submit((get) => {
          const profileId = get('profile')
          const draft: CalendarCopy = {
            from,
            to: get('destination'),
            allowExisting: get('allow') === 'on',
            entries: chosen.map(({ id, kind, version }) => ({ id, kind, version })),
            ...(profileId && { profileId }),
          }
          run({ type: 'previewCalendarCopy', draft }, (feedback) =>
            setReview({ draft, feedback, key: crypto.randomUUID() }),
          )
        })}
      >
        <div className="w-row">
          <label>
            À copier
            <Select
              value={scope}
              onValueChange={(nextValue) => {
                const value = nextValue
                setScope(value === 'day' || value === 'week' ? value : 'entries')
              }}
            >
              <Choice value="entries">Entrées choisies</Choice>
              <Choice value="day">Un jour affiché</Choice>
              {canCopyWeek && <Choice value="week">La semaine de la date active</Choice>}
            </Select>
          </label>
          {scope === 'day' && (
            <label>
              Jour source
              <DateField
                min={range.from}
                max={range.to}
                value={day}
                required
                onValueChange={(nextValue) => setDay(nextValue)}
              />
            </label>
          )}
        </div>
        {scope === 'entries' && (
          <fieldset className="w-stack">
            <legend>Entrées à copier</legend>
            {entries.map((entry) => (
              <label key={agendaId(entry)} className="w-check">
                <input
                  type="checkbox"
                  checked={selected.includes(agendaId(entry))}
                  onChange={(e) => {
                    const id = agendaId(entry)
                    setSelected(e.target.checked ? [...selected, id] : selected.filter((item) => item !== id))
                  }}
                />
                {pretty(entry.date)}, {entry.time} · {calendarKindText[entry.kind]} · {entry.name} ·{' '}
                {people.find((p) => p.id === entry.profileId)?.name}
              </label>
            ))}
          </fieldset>
        )}
        <p>
          {chosen.length} {chosen.length === 1 ? 'entrée' : 'entrées'} à copier
          {scope === 'week' && ` · Du ${pretty(week.from)} au ${pretty(week.to)}`}
        </p>
        {chosen.length > calendarBatchLimit && (
          <p role="alert">Sélectionnez au maximum {calendarBatchLimit} entrées par lot.</p>
        )}
        <div className="w-row">
          <label>
            {scope === 'week' ? 'Date où copier le lundi source' : 'Date de destination'}
            <DateField
              key={`${scope}:${from}`}
              name="destination"

              required
              defaultValue={shiftCivilDate(from, scope === 'week' ? 7 : 1) ?? from}
            />
          </label>
          <label>
            Profil de destination
            <Select name="profile">
              <Choice value="">Conserver les profils</Choice>
              {people.map((p) => (
                <Choice key={p.id} value={p.id}>
                  {p.name}
                </Choice>
              ))}
            </Select>
          </label>
        </div>
        <label className="w-check">
          <input type="checkbox" name="allow" /> Ajouter aux créneaux occupés sans rien remplacer
        </label>
        <div className="w-row">
          <button disabled={!chosen.length || chosen.length > calendarBatchLimit}>
            Prévisualiser la copie
          </button>
        </div>
        {review && <CalendarReview feedback={review.feedback} people={people} />}
        {review?.feedback.calendarPreview && !review.feedback.conflicts?.length && (
          <button
            type="button"
            className="primary"
            onClick={(e) => {
              const details = e.currentTarget.closest('details')
              const revision = review.feedback.calendarPreview!.revision
              run({ type: 'confirmCalendarCopy', draft: review.draft, revision, key: review.key }, () => {
                setReview(undefined)
                setSelected([])
                details?.removeAttribute('open')
                details?.querySelector('summary')?.focus()
              })
            }}
          >
            Confirmer la copie
          </button>
        )}
      </form>
    </details>
  )
}

function MoveAgenda({
  meal,
  series,
  people,
  run,
}: {
  meal: Meal
  series: boolean
  people: Profile[]
  run: Run
}) {
  const [review, setReview] = useState<{ draft: CalendarMove; feedback: Feedback }>()
  return (
    <details>
      <summary>Déplacer {meal.name}</summary>
      <form
        className="w-stack"
        onInput={() => setReview(undefined)}
        onSubmit={submit((get) => {
          const selected = get('scope')
          const draft: CalendarMove = {
            id: meal.id,
            version: meal.version,
            date: get('date'),
            time: get('time'),
            scope: selected === 'following' || selected === 'series' ? selected : 'occurrence',
          }
          run({ type: 'previewCalendarMove', draft }, (feedback) => setReview({ draft, feedback }))
        })}
      >
        <div className="w-row">
          <label>
            Nouvelle date <DateField name="date" required defaultValue={meal.date} />
          </label>
          <label>
            Heure <input type="time" name="time" required defaultValue={meal.time} />
          </label>
          {series && (
            <label>
              Occurrences à déplacer
              <Select name="scope">
                <Choice value="occurrence">Ce repas uniquement</Choice>
                <Choice value="following">Ce repas et les suivants encore prévus</Choice>
                <Choice value="series">Toute la série ouverte de ce profil</Choice>
              </Select>
            </label>
          )}
          <button>Prévisualiser le déplacement</button>
        </div>
        {review && <CalendarReview feedback={review.feedback} people={people} />}
        {review?.feedback.calendarPreview && !review.feedback.conflicts?.length && (
          <button
            className="primary"
            type="button"
            onClick={() =>
              run(
                {
                  type: 'confirmCalendarMove',
                  draft: review.draft,
                  revision: review.feedback.calendarPreview!.revision,
                },
                () => setReview(undefined),
              )
            }
          >
            Confirmer le déplacement
          </button>
        )}
      </form>
    </details>
  )
}

function FavoriteSeries({ data, view: { date }, profile, run }: Context) {
  const [limit, setLimit] = useState<'count' | 'until'>('count')
  const [start, setStart] = useState(date)
  const [weekdays, setWeekdays] = useState<WeeklyRepeat['weekdays']>([
    calendarWeekdays[civilWeekday(date) - 1]!,
  ])
  const [review, setReview] = useState<{ draft: Draft<WeeklyRepeat>; feedback: Feedback; key: string }>()
  return (
    <details className="w-entry">
      <summary>Planifier un favori récurrent pour {profile.name}</summary>
      <form
        className="w-stack"
        onInput={() => setReview(undefined)}
        onSubmit={submit((get) => {
          const favorite = data.favorites.find((item) => item.id === get('favorite'))
          if (!favorite || !weekdays.length) return
          const draft: Draft<WeeklyRepeat> = {
            name: favorite.name,
            date: get('start'),
            time: get('time'),
            portions: [{ profileId: profile.id, lines: favorite.presets[profile.id] ?? favorite.lines }],
            favoriteId: favorite.id,
            repeat: {
              weekdays,
              interval: Number(get('interval')),
              limit: limit === 'count' ? { count: Number(get('count')) } : { until: get('until') },
            },
            allowExisting: false,
          }
          run({ type: 'preview', draft }, (feedback) =>
            setReview({ draft, feedback, key: crypto.randomUUID() }),
          )
        })}
      >
        <div className="w-row">
          <label>
            Favori{' '}
            <Select name="favorite">
              {data.favorites.map((f) => (
                <Choice key={f.id} value={f.id}>
                  {f.name}
                </Choice>
              ))}
            </Select>
          </label>
          <label>
            À partir du{' '}
            <DateField
              name="start"
              required
              value={start}
              onValueChange={(nextValue) => setStart(nextValue)}
            />
          </label>
          <label>
            Heure locale <input type="time" name="time" required defaultValue="19:00" />
          </label>
        </div>
        <fieldset className="w-row">
          <legend>Jours de la semaine</legend>
          {calendarWeekdays.map((day) => (
            <label className="w-check" key={day}>
              <input
                type="checkbox"
                checked={weekdays.includes(day)}
                onChange={(e) =>
                  setWeekdays(e.target.checked ? [...weekdays, day] : weekdays.filter((d) => d !== day))
                }
              />{' '}
              {calendarWeekLabels[day - 1]}
            </label>
          ))}
        </fieldset>
        <div className="w-row">
          <label>
            Intervalle (semaines){' '}
            <input name="interval" type="number" min="1" max="52" defaultValue="1" required />
          </label>
          <label>
            Fin de la série{' '}
            <Select
              value={limit}
              onValueChange={(nextValue) => setLimit(nextValue === 'until' ? 'until' : 'count')}
            >
              <Choice value="count">Après un nombre de repas</Choice>
              <Choice value="until">À une date incluse</Choice>
            </Select>
          </label>
          {limit === 'count' ? (
            <label>
              Nombre de repas <input name="count" type="number" min="1" max="52" defaultValue="4" required />
            </label>
          ) : (
            <label>
              Date de fin{' '}
              <DateField
                name="until"

                min={start}
                max={shiftCivilDate(start, 365) ?? '9999-12-31'}
                required
              />
            </label>
          )}
        </div>
        <div>
          <button disabled={!weekdays.length}>Prévisualiser la série</button>
        </div>
        {review && (
          <div aria-live="polite">
            {review.feedback.conflicts?.map((message) => (
              <p role="alert" key={message}>
                {message}
              </p>
            ))}
            {!!review.feedback.dates?.length && (
              <ul>
                {review.feedback.dates.map((day) => (
                  <li key={day}>
                    {fullDate(day)} · {review.draft.time}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {review?.feedback.dates?.length && !review.feedback.conflicts?.length && (
          <button
            className="primary"
            type="button"
            onClick={(e) => {
              const details = e.currentTarget.closest('details')
              run({ type: 'plan', draft: review.draft, key: review.key }, () => {
                setReview(undefined)
                details?.removeAttribute('open')
                details?.querySelector('summary')?.focus()
              })
            }}
          >
            Confirmer la série
          </button>
        )}
      </form>
    </details>
  )
}

export function Calendar(context: Context) {
  const { data, view, navigate, profile, run } = context
  const mode = view.calendarMode ?? 'week'
  const range = calendarRange(view.date, mode)
  const periodHeading = useRef<HTMLHeadingElement>(null)
  const focusPeriod = useRef(false)
  useEffect(() => {
    if (!focusPeriod.current) return
    focusPeriod.current = false
    periodHeading.current?.focus()
  }, [mode, view.date])
  const people = data.profiles.filter((p) => !p.archived)
  const visible = people.filter((p) => !view.profileIds || view.profileIds.includes(p.id))
  const visibleIds = new Set(visible.map((p) => p.id))
  const entries: AgendaEntry[] = [
    ...(view.calendarKind === 'training'
      ? []
      : data.meals.map((meal) => ({ ...meal, meal, kind: 'meal' as const }))),
    ...(view.calendarKind === 'meal'
      ? []
      : data.training.map((entry) => ({ ...entry, kind: 'training' as const }))),
  ]
    .filter((entry) => visibleIds.has(entry.profileId) && entry.date >= range.from && entry.date <= range.to)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.name.localeCompare(b.name, 'fr'),
    )
  const copyable = entries.filter(
    (e) => e.status === 'planned' && (!e.meal || (!e.meal.leftover && e.meal.plan.length)),
  )
  const byDay = new Map<string, AgendaEntry[]>()
  for (const entry of entries) {
    const group = byDay.get(entry.date) ?? []
    group.push(entry)
    byDay.set(entry.date, group)
  }
  const days = Array.from({ length: civilDayOffset(range.from, range.to) + 1 }, (_, i) =>
    shiftCivilDate(range.from, i)!,
  )
  function showDay(date: string) {
    focusPeriod.current = true
    navigate('calendar', { date, calendarMode: 'day' })
  }
  const series = new Set(data.calendarSeries)
  const period =
    mode === 'month'
      ? localDate(view.date).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
      : mode === 'day'
        ? fullDate(view.date)
        : `Du ${fullDate(range.from)} au ${fullDate(range.to)}`
  return (
    <section className="w-stack w-agenda" aria-label="Agenda du foyer">
      <div className="w-row">
        <label>
          Vue du calendrier
          <Select
            value={mode}
            onValueChange={(nextValue) => {
              const mode = nextValue
              navigate('calendar', { calendarMode: mode === 'day' || mode === 'month' ? mode : 'week' })
            }}
          >
            <Choice value="day">Jour</Choice>
            <Choice value="week">Semaine</Choice>
            <Choice value="month">Mois</Choice>
          </Select>
        </label>
        <label>
          Type d’entrée
          <Select
            value={view.calendarKind ?? 'all'}
            onValueChange={(nextValue) => {
              const value = nextValue
              navigate('calendar', { calendarKind: value === 'meal' || value === 'training' ? value : 'all' })
            }}
          >
            <Choice value="all">Repas et séances</Choice>
            <Choice value="meal">Repas</Choice>
            <Choice value="training">Séances</Choice>
          </Select>
        </label>
        <button className="primary" onClick={() => navigate('add')}>
          Ajouter un repas
        </button>
      </div>
      <fieldset className="w-row">
        <legend>Profils affichés</legend>
        {people.map((p) => (
          <label key={p.id} className="w-check">
            <input
              type="checkbox"
              checked={visibleIds.has(p.id)}
              onChange={(e) => {
                navigate('calendar', {
                  profileIds: e.target.checked
                    ? [...visibleIds, p.id]
                    : [...visibleIds].filter((id) => id !== p.id),
                })
              }}
            />
            {p.name}
          </label>
        ))}
      </fieldset>
      <h2 ref={periodHeading} tabIndex={-1} aria-live="polite">
        {period}
      </h2>
      {mode !== 'day' && visible.length > 0 && (
        <div className="w-period">
          {['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((day) => (
            <span key={day}>{day}</span>
          ))}
          {days.map((date, i) => {
            const count = byDay.get(date)?.length ?? 0
            return (
              <button
                key={date}
                type="button"
                aria-label={`Afficher le ${fullDate(date)}`}
                aria-current={date === view.date ? 'date' : undefined}
                aria-description={
                  count === 0 ? 'Aucune entrée' : count === 1 ? '1 entrée' : `${count} entrées`
                }
                style={i === 0 ? { gridColumnStart: civilWeekday(date) } : undefined}
                onClick={() => showDay(date)}
              >
                {Number(date.slice(8))}
                {count > 0 && (
                  <small>
                    {count}
                    <span>{count === 1 ? ' entrée' : ' entrées'}</span>
                  </small>
                )}
              </button>
            )
          })}
        </div>
      )}
      {!!copyable.length && (
        <CopyAgenda
          key={JSON.stringify([view.date, mode, view.calendarKind, view.profileIds])}
          entries={copyable}
          date={view.date}
          range={range}
          people={people}
          run={run}
        />
      )}
      {!!data.favorites.length && <FavoriteSeries key={`${profile.id}:${view.date}`} {...context} />}
      {!visible.length ? (
        <p>Sélectionnez un profil à afficher.</p>
      ) : (
        days
          .filter((date) => mode !== 'month' || byDay.has(date) || date === view.date)
          .map((date) => (
            <section key={date} className="w-day w-entry w-stack" aria-label={fullDate(date)}>
              <div className="w-between">
                <h3>
                  <time dateTime={date} aria-current={date === view.date ? 'date' : undefined}>
                    {fullDate(date)}
                  </time>
                </h3>
                {mode !== 'day' && (
                  <button
                    type="button"
                    aria-label={`Voir le détail du ${fullDate(date)}`}
                    onClick={() => showDay(date)}
                  >
                    Voir le jour
                  </button>
                )}
              </div>
              {!byDay.get(date)?.length && <p>Aucune entrée.</p>}
              {byDay.get(date)?.map((entry) => {
                const owner = visible.find((p) => p.id === entry.profileId)!
                return (
                  <article className="w-entry" key={agendaId(entry)}>
                    <div className="w-row">
                      <time dateTime={`${entry.date}T${entry.time}`}>{entry.time}</time>
                      <strong>{entry.name}</strong>
                      <span>
                        {calendarKindText[entry.kind]} · {owner.name} · {calendarStatus[entry.status]}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          navigate(entry.kind === 'meal' ? 'today' : 'training', {
                            date,
                            profileId: owner.id,
                          })
                        }
                      >
                        {entry.kind === 'meal' ? `Repas de ${owner.name}` : `Séances de ${owner.name}`}
                      </button>
                    </div>
                    {entry.meal?.status === 'planned' && (
                      <MoveAgenda
                        key={`${entry.id}:${entry.version}`}
                        meal={entry.meal}
                        series={series.has(entry.id)}
                        people={people}
                        run={run}
                      />
                    )}
                  </article>
                )
              })}
            </section>
          ))
      )}
    </section>
  )
}
const warningText: Record<InsightWarning['kind'], string> = {
  'below-target': 'Sous la cible',
  'above-target': 'Au-dessus de la cible',
  'insufficient-data': 'Données insuffisantes',
}
const measured = (n: Nutrient, value: string | null) =>
  value === null ? 'Inconnu' : `${fmt(value, n === 'kcal' ? 0 : 1)} ${unit(n)}`
function targetText(n: Nutrient, target: Bounds[Nutrient]): string {
  const { low, high } = target ?? {}
  if (low && low === high) return measured(n, low)
  if (low && high) return `${fmt(low)} à ${measured(n, high)}`
  if (low) return `≥ ${measured(n, low)}`
  if (high) return `≤ ${measured(n, high)}`
  return 'Non définie'
}
const periodScore = ({ eligibleDays, averageScore }: WeeklyInsight) =>
  `${averageScore === null ? 'Données insuffisantes' : `${fmt(String(averageScore), 1)}/100`} · ${eligibleDays} ${eligibleDays === 1 ? 'jour noté' : 'jours notés'} sur 7`

function Trends({ period }: { period: WeeklyInsight }) {
  const warnings = new Map(period.warnings.map(({ nutrient, kind }) => [nutrient, kind]))
  return (
    <table className="w-insight-table">
      <caption>Tendances sur 7 jours</caption>
      <thead>
        <tr>
          <th scope="col">Apport</th>
          <th scope="col">Moyenne</th>
          <th scope="col">Jours</th>
          <th scope="col">Tendance</th>
        </tr>
      </thead>
      <tbody>
        {nutrients.map((n) => {
          const { eligibleDays, average, averageTarget } = period.nutrients[n]
          const warning = warnings.get(n)
          return (
            <tr key={n}>
              <th scope="row">{labels[n]}</th>
              <td>
                {measured(n, average)}
                <small>Cible : {targetText(n, averageTarget)}</small>
              </td>
              <td>{eligibleDays}/7</td>
              <td>{warning ? warningText[warning] : 'Aucune tendance'}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function SuggestionEffect({ summary, portion }: { summary: Summary; portion: Total }) {
  return (
    <table className="w-insight-table">
      <caption>Projection avec cette portion</caption>
      <thead>
        <tr>
          <th scope="col">Apport</th>
          <th scope="col">Avant</th>
          <th scope="col">Après</th>
          <th scope="col">Cible</th>
        </tr>
      </thead>
      <tbody>
        {nutrients
          .filter((n) => summary.targets[n]?.low || summary.targets[n]?.high)
          .map((n) => {
            const { before, after } = projectionWithPortion(summary, portion, n)
            return (
              <tr key={n}>
                <th scope="row">{labels[n]}</th>
                <td>{measured(n, before)}</td>
                <td>{measured(n, after)}</td>
                <td>{targetText(n, summary.targets[n])}</td>
              </tr>
            )
          })}
      </tbody>
    </table>
  )
}

function SuggestionReview({
  item,
  data,
  profile,
  summary,
  run,
}: {
  item: MealSuggestion
  data: Workspace
  profile: Profile
  summary: Summary
  run: Run
}) {
  const [preview, setPreview] = useState<{ draft: Draft; feedback: Feedback; key: string }>()
  const [edited, setEdited] = useState(false)
  const portion = preview
    ? preview.feedback.totals?.find((total) => total.profileId === profile.id)?.total
    : edited
      ? undefined
      : item.total
  return (
    <details className="w-entry">
      <summary>Vérifier : {item.name}</summary>
      <form
        className="w-stack"
        onChange={() => {
          setPreview(undefined)
          setEdited(true)
        }}
        onSubmit={submit((get) => {
          if (preview) return
          const draft: Draft = {
            name: item.name,
            mode: 'suggestion',
            date: summary.date,
            time: get('time'),
            allowExisting: false,
            portions: [
              {
                profileId: profile.id,
                lines: item.lines.map((line, i) => ({ ...line, quantity: decimal(get(`quantity-${i}`)) })),
              },
            ],
          }
          run({ type: 'preview', draft }, (feedback) =>
            setPreview({ draft, feedback, key: crypto.randomUUID() }),
          )
        })}
      >
        <p>
          Pour <strong>{profile.name}</strong> · {pretty(summary.date)}
        </p>
        {item.lines.map((line, i) => {
          const food = line.kind === 'food' ? data.foods.find((f) => f.id === line.ref) : undefined
          return (
            <label key={i}>
              {title(data, line)}
              {food && ` · ${food.state}`} ({line.unit})
              <input {...numeric} name={`quantity-${i}`} required defaultValue={line.quantity} />
            </label>
          )
        })}
        <label>
          Heure <input name="time" type="time" required defaultValue="19:00" />
        </label>
        {portion && <SuggestionEffect summary={summary} portion={portion} />}
        {preview?.feedback.conflicts?.map((message) => (
          <p role="alert" key={message}>
            {message}
          </p>
        ))}
        {preview && portion && !preview.feedback.conflicts?.length ? (
          <button
            className="primary"
            type="button"
            onClick={() =>
              run({ type: 'plan', draft: preview.draft, key: preview.key }, () => {
                setPreview(undefined)
                setEdited(true)
              })
            }
          >
            Confirmer pour {profile.name}
          </button>
        ) : (
          <button disabled={!!preview}>Prévisualiser la planification</button>
        )}
      </form>
    </details>
  )
}

export function Insights({ data, navigate, profile, view, run }: Context) {
  const { summary, analysis } = data
  // Les données de transition réutilisent le catalogue mais n’ont pas de bilan courant.
  if (!summary || !analysis || analysis.profileId !== profile.id || analysis.current.to !== view.date)
    return null
  const { current, previous, suggestions } = analysis
  const byDate = new Map(current.days.map((day) => [day.date, day]))
  return (
    <div className="w-split">
      <section className="w-stack">
        <h2>Adéquation aux objectifs de {profile.name}</h2>
        <p>
          Du {pretty(current.from)} au {pretty(current.to)} : <strong>{periodScore(current)}</strong>
        </p>
        {previous && (
          <p>
            7 jours précédents ({pretty(previous.from)} au {pretty(previous.to)}) : {periodScore(previous)}
          </p>
        )}
        <p>
          La note nécessite une journée clôturée, trois composantes calculables et au moins 80 % de
          couverture.
        </p>
        <table className="w-insight-table">
          <caption>Notes par journée</caption>
          <thead>
            <tr>
              <th scope="col">Journée</th>
              <th scope="col">Note</th>
              <th scope="col">Couverture</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 7 }, (_, index) => shift(current.from, index))
              .filter((date) => date <= current.to)
              .map((date) => {
                const day = byDate.get(date)
                return (
                  <tr key={date}>
                    <th scope="row">
                      <button className="quiet" onClick={() => navigate('today', { date })}>
                        {pretty(date)}
                      </button>
                    </th>
                    <td>
                      {!day
                        ? 'Non renseignée'
                        : (day.score ?? (day.closed ? 'Données insuffisantes' : 'Non clôturée'))}
                    </td>
                    <td>
                      {day ? (
                        <>
                          {fmt(String(day.coverage), 1)} %
                          <meter aria-hidden="true" min={0} max={100} value={Number(day.coverage)} />
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                )
              })}
          </tbody>
        </table>
        <Trends period={current} />
        <button onClick={() => navigate('settings')}>Régler les objectifs</button>
      </section>
      <div className="w-stack">
        <Totals summary={summary} />
        {suggestions.kind !== 'closed' && (
          <section className="w-panel w-stack">
            <h2>Suggestions de portions</h2>
            {suggestions.kind === 'available' ? (
              suggestions.items.map((item) => (
                <SuggestionReview
                  key={JSON.stringify([
                    item,
                    summary.projected,
                    summary.targets,
                    summary.water,
                    profile.restrictions,
                  ])}
                  item={item}
                  data={data}
                  profile={profile}
                  summary={summary}
                  run={run}
                />
              ))
            ) : suggestions.kind === 'unknown' ? (
              <p>
                Les objectifs ou les apports du jour sont insuffisamment renseignés pour proposer une portion.
              </p>
            ) : suggestions.kind === 'no-gap' ? (
              <p>Aucun apport alimentaire projeté n’est sous une cible.</p>
            ) : (
              <>
                <p>
                  Aucune portion vérifiable de la bibliothèque ne réduit l’écart sans aggraver un dépassement.
                </p>
                <button onClick={() => navigate('library')}>Ouvrir la bibliothèque</button>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
export function Shopping({ data, view, navigate, run }: Context) {
  const people = data.profiles.filter((p) => !p.archived)
  const selected = view.profileIds?.length ? view.profileIds : people.map((p) => p.id)
  const [stock, setStock] = useState<Record<string, string>>({})
  const aisles = [...new Set(data.shopping.map((i) => i.aisle))].sort((a, b) => a.localeCompare(b, 'fr'))
  return (
    <div className="w-shopping">
      <section className="w-panel w-stack">
        <div className="w-between">
          <h2>Périmètre</h2>
          <a href="#shopping-items" className="w-list-link">
            Voir la liste
          </a>
        </div>
        <form
          className="w-stack"
          onSubmit={submit((get) => navigate('shopping', { from: get('from'), to: get('to') }))}
        >
          <div className="w-fields">
            <label>
              Du
              <DateField name="from" required defaultValue={view.from ?? view.date} />
            </label>
            <label>
              Au
              <DateField name="to" required defaultValue={view.to ?? view.date} />
            </label>
          </div>
          <button>Appliquer les dates</button>
        </form>
        <div className="w-row">
          {people.map((p) => (
            <label key={p.id} className="w-check">
              <input
                type="checkbox"
                checked={selected.includes(p.id)}
                disabled={selected.length === 1 && selected[0] === p.id}
                onChange={(e) =>
                  navigate('shopping', {
                    profileIds: e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id),
                  })
                }
              />
              {p.name}
            </label>
          ))}
        </div>
        <label>
          Repas inclus
          <Select
            value={view.original ? 'original' : 'open'}
            onValueChange={(nextValue) => navigate('shopping', { original: nextValue === 'original' })}
          >
            <Choice value="open">Prévus encore ouverts</Choice>
            <Choice value="original">Plan original</Choice>
          </Select>
        </label>
        <button onClick={() => window.print()}>
          <Printer />
          Imprimer
        </button>
      </section>
      <section className="w-stack w-list" id="shopping-items" tabIndex={-1} data-testid="shopping-list">
        {!aisles.length && (
          <>
            <h2>Aucun achat pour cette sélection</h2>
            <button onClick={() => navigate('add')}>Planifier un repas</button>
          </>
        )}
        {aisles.map((aisle) => (
          <section className="w-stack" key={aisle}>
            <h2>{aisle}</h2>
            {data.shopping
              .filter((i) => i.aisle === aisle)
              .map((item) => {
                const value = stock[item.key] ?? item.stock
                const save = (checked: boolean, quantity: string) =>
                  run({ type: 'shopping', key: item.key, checked, stock: decimal(quantity) }, () =>
                    setStock((prev) => {
                      const next = { ...prev }
                      delete next[item.key]
                      return next
                    }),
                  )
                return (
                  <article className="w-entry" key={item.key}>
                    <div className="w-between">
                      <label className="w-check">
                        <input
                          type="checkbox"
                          checked={item.checked}
                          onChange={(e) => save(e.target.checked, item.stock)}
                        />
                        {item.name} · {item.state}
                      </label>
                      <strong>
                        {fmt(item.quantity)} {item.unit}
                      </strong>
                    </div>
                    <details>
                      <summary>
                        Stock : {fmt(item.stock)} {item.unit} · Détail
                      </summary>
                      {item.contributions.map((c, i) => (
                        <p key={i}>
                          {pretty(c.date)} · {c.name} · {fmt(c.quantity)} {item.unit}
                        </p>
                      ))}
                      <form className="w-row" onSubmit={submit(() => save(item.checked, value))}>
                        <label>
                          En stock ({item.unit})
                          <input
                            {...numeric}
                            required
                            value={value}
                            onChange={(e) => setStock({ ...stock, [item.key]: e.target.value })}
                          />
                        </label>
                        <button>Enregistrer le stock</button>
                      </form>
                    </details>
                  </article>
                )
              })}
          </section>
        ))}
      </section>
    </div>
  )
}
