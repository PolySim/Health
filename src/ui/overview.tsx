import { Select, Choice } from './select'
import { DateField } from './date-field'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowRightLeft, Droplets, Dumbbell, Plus, Utensils } from 'lucide-react'
import './agenda.css'
import './daily.css'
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
import { projectionWithPortion, targetGap, type TargetGap } from '../nutrition'
import {
  amount,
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
import { DayMeal, Ingredients } from './meals'

type Context = {
  data: Workspace
  profile: Profile
  view: View
  run: Run
  navigate: (page: string, changes?: Partial<View>) => void
}

function gapText(gap: TargetGap, n: Nutrient) {
  switch (gap.kind) {
    case 'missing':
      return 'Apport inconnu'
    case 'partial':
      return 'Apport partiel'
    case 'unset':
      return 'Sans cible'
    case 'met':
      return 'Dans la cible'
  }
  const digits = n === 'kcal' ? 0 : 1
  const rounded = fmt(gap.amount, digits)
  const value = rounded === '0' && gap.amount !== '0' ? (digits ? 'moins de 0,1' : 'moins de 1') : rounded
  const quantity = `${value} ${unit(n)}`
  if (gap.kind === 'below') return `Encore ${quantity}`
  if (gap.kind === 'above') return `Dépassement de ${quantity}`
  return gap.amount === '0' ? 'Plafond atteint' : `Marge de ${quantity}`
}

function Totals({ summary: s, name }: { summary: Summary; name?: string }) {
  return (
    <section className="daily-totals" data-testid="daily-summary">
      <h2 id="apports" tabIndex={-1}>
        Apports du jour{name && ` · ${name}`}
      </h2>
      <table aria-labelledby="apports" className="daily-ledger">
        <thead>
          <tr>
            <th scope="col">Apport</th>
            <th scope="col">Consommé</th>
            <th scope="col">Écart à la cible</th>
          </tr>
        </thead>
        <tbody>
          {nutrients
            .filter((n) => n !== 'water' || s.water !== null || s.targets.water)
            .map((n) => {
              const target = s.targets[n]
              const gap = targetGap(s, n)
              return (
                <tr key={n}>
                  <th scope="row">
                    {labels[n]} <span>({unit(n)})</span>
                    {target && <small>Cible : {targetText(n, target)}</small>}
                  </th>
                  <td data-label="Consommé">
                    {n === 'water' ? fmt(s.water) : s.actual.values[n] == null ? '—' : amount(s.actual, n)}
                  </td>
                  <td data-label="Écart à la cible" data-gap={gap.kind}>
                    {gapText(gap, n)}
                  </td>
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

function closeDayDetails(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof HTMLElement)) return
  const details = event.target.closest('details[open]')
  if (
    !(details instanceof HTMLDetailsElement) ||
    !event.currentTarget.contains(details) ||
    event.target.closest('dialog, [role="dialog"]')
  )
    return
  details.open = false
  details.querySelector('summary')?.focus()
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
    <article className="w-entry w-stack daily-meal" data-state={meal.status}>
      <div className="w-row">
        <time dateTime={`${meal.date}T${meal.time}`}>{meal.time.slice(0, 5)}</time>
        <h3>{meal.name}</h3>
        <span>{leftoverStatus[meal.status]}</span>
      </div>
      <p>Prévu : {partsLabel(leftover.parts)}</p>
      <Ingredients data={data} lines={meal.plan} />
      {!!meal.actual.length && (
        <>
          <p>Réel : {partsLabel(leftover.consumedParts)}</p>
          <Ingredients data={data} lines={meal.actual} />
        </>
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

const sessionStatus = { planned: 'Prévue', done: 'Réalisée', adapted: 'Adaptée', cancelled: 'Annulée' }

function DayEnergy({ summary: s }: { summary: Summary }) {
  const target = s.targets.kcal
  const gap = targetGap(s, 'kcal')
  const value = s.actual.values.kcal
  const consumed = value == null ? 'Énergie non renseignée' : amount(s.actual, 'kcal')
  const max = Number(target?.high ?? target?.low)
  const min = Number(target?.low)
  const known = value != null && !s.actual.incomplete.includes('kcal')
  return (
    <section className="day-energy" data-testid="daily-summary">
      <div role="table" aria-label="Énergie du jour">
        <div role="row" data-gap={gap.kind}>
          <div role="rowheader">Énergie {target && <span> · Cible : {targetText('kcal', target)}</span>}</div>
          <div role="cell" aria-label={value == null ? undefined : `${consumed} kcal consommées`}>
            {value == null && gap.kind === 'missing' ? '—' : consumed}
          </div>
          <div role="cell">{gapText(gap, 'kcal')}</div>
        </div>
      </div>
      {known && max > 0 && (
        <div className="day-track" aria-hidden="true">
          <span style={{ width: `${Math.min(100, (100 * Number(value)) / max)}%` }} />
          {min > 0 && min < max && <i style={{ left: `${(100 * min) / max}%` }} />}
        </div>
      )}
    </section>
  )
}

function DayMacros({ summary: s }: { summary: Summary }) {
  return (
    <section className="day-macros">
      <h2 id="apports" tabIndex={-1}>
        Apports du jour
      </h2>
      <dl>
        {nutrients
          .filter((n) => n !== 'water' && n !== 'kcal')
          .map((n) => {
            const target = s.targets[n]
            const gap = targetGap(s, n)
            return (
              <div key={n} data-gap={gap.kind}>
                <dt>{labels[n]}</dt>
                <dd>{s.actual.values[n] == null ? '—' : `${fmt(s.actual.values[n], 1)} g`}</dd>
                {target && <dd>Cible : {targetText(n, target)}</dd>}
                <dd>
                  {gap.kind === 'unset' && s.actual.values[n] != null && s.actual.incomplete.includes(n)
                    ? 'Apport partiel'
                    : gapText(gap, n)}
                </dd>
              </div>
            )
          })}
      </dl>
    </section>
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
    <div className="w-split daily-sheet day-view" onKeyDown={closeDayDetails}>
      {s ? <DayEnergy summary={s} /> : <p className="day-energy">Pas encore de bilan pour cette date.</p>}
      <section className="w-stack daily-log">
        <div className="w-shortcuts">
          {s && <a href="#apports">Apports du jour</a>}
          <a href="#eau">Eau</a>
        </div>
        <div className="w-between">
          <div>
            <h2>Repas de {profile.name}</h2>
            {s?.closed ? (
              <p>Journée clôturée</p>
            ) : open ? (
              <p>
                {open} repas planifié{open > 1 ? 's' : ''}
              </p>
            ) : null}
          </div>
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
        {!meals.length && <p className="daily-empty">Aucun repas pour cette journée.</p>}
        {meals.map((m) => {
          const key = `${m.id}:${m.version}`
          return m.leftover ? (
            <LeftoverMeal key={key} data={data} meal={m} leftover={m.leftover} run={run} />
          ) : (
            <DayMeal key={key} data={data} meal={m} run={run} copy={copy} />
          )
        })}
        <div className="w-between daily-section">
          <h2>Séances</h2>
          <button onClick={() => navigate('training')}>Gérer les séances</button>
        </div>
        {sessions.length ? (
          <ul className="daily-sessions">
            {sessions.map((t) => (
              <li key={t.id}>
                <time>{t.time}</time>
                <span>{t.name}</span>
                <span>
                  {sessionStatus[t.status]} · {t.actualMinutes ?? t.minutes} min
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>Aucune séance prévue.</p>
        )}
      </section>
      <div className="w-stack daily-side">
        {s && <DayMacros summary={s} />}
        <section className="w-stack daily-section daily-water" tabIndex={-1} id="eau">
          <div className="w-between">
            <h2>
              <Droplets aria-hidden="true" /> Eau
            </h2>
            <div aria-live="polite">
              <strong>{s?.water == null ? 'Non renseignée' : `${fmt(s.water)} ml`}</strong>
              {s?.targets.water && (
                <>
                  <small>Cible : {targetText('water', s.targets.water)}</small>
                  {s.water != null && <span>{gapText(targetGap(s, 'water'), 'water')}</span>}
                </>
              )}
            </div>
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
                  <input name="ml" type="number" required min="0" max="10000" />
                </label>
                <button>Ajouter</button>
              </form>
            </details>
          </div>
        </section>
        <div className="daily-section w-row">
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
          {profile.siiJournal === 'enabled' && (
            <button className="quiet" onClick={() => navigate('journal')}>
              Ouvrir le journal SII
            </button>
          )}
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
  target,
  close,
}: {
  meal: Meal
  series: boolean
  people: Profile[]
  run: Run
  target: { date: string; sequence: number } | undefined
  close: (confirmed: boolean) => void
}) {
  const [review, setReview] = useState<{ draft: CalendarMove; feedback: Feedback }>()
  const form = useRef<HTMLFormElement>(null)
  const request = useRef(0)
  function invalidate() {
    request.current++
    setReview(undefined)
  }
  useEffect(() => {
    if (target) {
      invalidate()
      form.current?.requestSubmit()
    } else {
      const row = form.current?.closest('.ag-line')
      const day = row?.querySelector<HTMLButtonElement>(':scope > .ag-date')
      ;(day ?? form.current?.querySelector('h3'))?.focus()
    }
  }, [target])
  return (
    <form
      ref={form}
      className="w-stack ag-move"
      onInput={invalidate}
      onSubmit={submit((get) => {
        const selected = get('scope')
        const draft: CalendarMove = {
          id: meal.id,
          version: meal.version,
          date: get('date'),
          time: get('time'),
          scope: selected === 'following' || selected === 'series' ? selected : 'occurrence',
        }
        const id = ++request.current
        run({ type: 'previewCalendarMove', draft }, (feedback) => {
          if (id === request.current) setReview({ draft, feedback })
        })
      })}
    >
      <div className="w-between">
        <h3 tabIndex={-1}>
          Choisir une date pour {meal.name} · {people.find((p) => p.id === meal.profileId)?.name}
        </h3>
        <button type="button" onClick={() => close(false)}>
          Annuler
        </button>
      </div>
      <div className="w-row">
        <label>
          Nouvelle date{' '}
          <DateField key={target?.sequence} name="date" required defaultValue={target?.date ?? meal.date} />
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
              () => close(true),
            )
          }
        >
          Confirmer le déplacement
        </button>
      )}
    </form>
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

function calendarPreview(day: Summary) {
  const recorded = nutrients.filter((key) =>
    key === 'water' ? day.water !== null : day.actual.values[key] != null,
  )
  const ranked = recorded.map((n) => ({ n, gap: targetGap(day, n) }))
  const first =
    ranked.find(({ gap }) => gap.kind === 'below' || gap.kind === 'above') ??
    ranked.find(({ gap }) => gap.kind === 'met' || gap.kind === 'limit') ??
    ranked.find(({ gap }) => gap.kind === 'partial') ??
    ranked[0]
  if (!first) return
  const { n, gap } = first
  const value = n === 'water' ? fmt(day.water) : amount(day.actual, n)
  const text = gap.kind === 'unset' ? `${value} ${unit(n)}` : gapText(gap, n)
  const compact = {
    below: 'Bas',
    above: 'Haut',
    met: 'OK',
    limit: 'OK',
    partial: 'Partiel',
    missing: '?',
    unset: 'Saisi',
  }[gap.kind]
  return { text: `${labels[n]} : ${text}`, compact: n === 'kcal' ? compact : labels[n] }
}

type AgendaDays = {
  previews: Map<string, NonNullable<ReturnType<typeof calendarPreview>>>
  days: string[]
  byDay: Map<string, AgendaEntry[]>
  showDay: (date: string) => void
}

function dateKeys(e: KeyboardEvent<HTMLButtonElement>, vertical: boolean) {
  const dates = Array.from(
    e.currentTarget.closest('.ag-grid')!.querySelectorAll<HTMLButtonElement>('.ag-date'),
  )
  const i = dates.indexOf(e.currentTarget)
  const step = vertical ? 1 : 7
  const next: Record<string, number> = {
    ArrowLeft: i - 1,
    ArrowRight: i + 1,
    ArrowDown: i + step,
    ArrowUp: i - step,
    Home: 0,
    End: dates.length - 1,
  }
  if (Object.hasOwn(next, e.key)) {
    e.preventDefault()
    dates[next[e.key]!]?.focus()
  }
}

function AgendaMonth({ days, byDay, active, showDay, previews }: AgendaDays & { active: string }) {
  return (
    <div className="ag-grid ag-month">
      {calendarWeekLabels.map((name) => (
        <span key={name}>{name.slice(0, 3)}</span>
      ))}
      {days.map((date, i) => {
        const preview = previews.get(date)
        const events = byDay.get(date) ?? []
        return (
          <button
            key={date}
            type="button"
            className="ag-date"
            style={i === 0 ? { gridColumnStart: civilWeekday(date) } : undefined}
            aria-label={`Afficher le ${fullDate(date)}`}
            aria-description={[
              events.length
                ? events.map((entry) => `${entry.time} ${entry.name}`).join(', ')
                : preview
                  ? undefined
                  : 'Aucune entrée',
              preview?.text,
            ]
              .filter(Boolean)
              .join('. ')}
            aria-current={date === active ? 'date' : undefined}
            onKeyDown={(e) => dateKeys(e, false)}
            onClick={() => showDay(date)}
          >
            <time dateTime={date}>{Number(date.slice(8))}</time>
            {events.slice(0, 2).map((entry) => (
              <span key={agendaId(entry)}>
                {entry.time} {entry.name}
              </span>
            ))}
            {events.length > 2 && <span>+ {events.length - 2}</span>}
            {!!events.length && <small>{events.length}</small>}
            {preview && (
              <b className="ag-gap" title={preview.text}>
                <span>{preview.text}</span>
                <small>{preview.compact}</small>
              </b>
            )}
          </button>
        )
      })}
    </div>
  )
}

const dayParts = ['Matin', 'Midi et après-midi', 'Soir']
function AgendaBoard({
  previews,
  days,
  byDay,
  people,
  showDay,
  data,
  view,
  navigate,
  run,
}: Context & AgendaDays & { people: Profile[] }) {
  const week = view.calendarMode !== 'day'
  const [moving, setMoving] = useState<{
    id: string
    version: number
    target?: { date: string; sequence: number }
  }>()
  const source =
    moving &&
    data.meals.find((m) => m.id === moving.id && m.version === moving.version && m.status === 'planned')
  const trigger = useRef<HTMLButtonElement>(null)
  const board = useRef<HTMLDivElement>(null)
  function close(confirmed: boolean) {
    setMoving(undefined)
    if (confirmed) board.current?.focus()
    else trigger.current?.focus()
  }
  function pick(date: string) {
    setMoving(
      (current) => current && { ...current, target: { date, sequence: (current.target?.sequence ?? 0) + 1 } },
    )
  }
  return (
    <div
      ref={board}
      tabIndex={-1}
      className={`ag-grid ${week ? 'ag-week' : 'ag-day'}`}
      onKeyDown={(e) => {
        if (
          source &&
          e.key === 'Escape' &&
          !e.defaultPrevented &&
          e.target instanceof HTMLElement &&
          !e.target.closest('.c-pop, .c-date, [aria-expanded="true"][role="combobox"]')
        )
          close(false)
      }}
    >
      {week && (
        <div className="ag-columns" aria-hidden="true">
          <span>Jour</span>
          {dayParts.map((part) => (
            <span key={part}>{part}</span>
          ))}
        </div>
      )}
      {days.map((date) => {
        const events = byDay.get(date) ?? []
        const groups = week
          ? [
              events.filter((e) => e.time < '12:00'),
              events.filter((e) => e.time >= '12:00' && e.time < '18:00'),
              events.filter((e) => e.time >= '18:00'),
            ]
          : [events]
        const label = fullDate(date)
        return (
          <section className="ag-line" key={date} aria-label={label} data-active={week && view.date === date}>
            {week && (
              <>
                <button
                  type="button"
                  className="ag-date"
                  aria-current={view.date === date ? 'date' : undefined}
                  aria-label={source ? `Déplacer au ${label}` : `Afficher le ${label}`}
                  aria-description={previews.get(date)?.text}
                  onClick={() => (source ? pick(date) : showDay(date))}
                  onKeyDown={(e) => dateKeys(e, true)}
                >
                  <time dateTime={date}>{Number(date.slice(8))}</time>
                  <span>{calendarWeekLabels[civilWeekday(date) - 1]}</span>
                  {previews.has(date) && <b className="ag-gap">{previews.get(date)?.text}</b>}
                </button>
                <button
                  type="button"
                  className="ag-add"
                  aria-label={source ? `Choisir le ${label}` : `Ajouter un repas le ${label}`}
                  title={source ? `Déplacer au ${label}` : `Ajouter un repas le ${label}`}
                  onClick={() => (source ? pick(date) : navigate('add', { date }))}
                >
                  {source ? <ArrowRightLeft aria-hidden="true" /> : <Plus aria-hidden="true" />}
                </button>
              </>
            )}
            {!week && !events.length && !previews.has(date) && <p>Aucune entrée.</p>}
            {groups.map((group, i) => (
              <div className="ag-slot" key={dayParts[i]}>
                {group.map((entry) => {
                  const owner = people.find((p) => p.id === entry.profileId)!
                  const meal = entry.kind === 'meal'
                  const Icon = meal ? Utensils : Dumbbell
                  return (
                    <article key={agendaId(entry)}>
                      <button
                        type="button"
                        className="ag-event"
                        onClick={() => navigate(meal ? 'today' : 'training', { date, profileId: owner.id })}
                      >
                        <time dateTime={`${date}T${entry.time}`}>
                          <Icon aria-hidden="true" />
                          {entry.time}
                        </time>
                        <strong>{entry.name}</strong>
                        <span>
                          <span className="ag-hidden">{calendarKindText[entry.kind]} de </span>
                          {owner.name} · {calendarStatus[entry.status]}
                        </span>
                      </button>
                      {entry.meal?.status === 'planned' && (
                        <button
                          className="ag-shift"
                          type="button"
                          title={`Déplacer ${entry.name}`}
                          aria-expanded={source?.id === entry.id}
                          onClick={(e) => {
                            if (source?.id === entry.id) return close(false)
                            trigger.current = e.currentTarget
                            setMoving({ id: entry.id, version: entry.version })
                          }}
                        >
                          <ArrowRightLeft aria-hidden="true" />
                          Déplacer<span className="ag-hidden"> {entry.name}</span>
                        </button>
                      )}
                    </article>
                  )
                })}
              </div>
            ))}
            {source?.date === date && (
              <>
                {!week && (
                  <div className="ag-targets">
                    {calendarWeekLabels.map((day, i) => {
                      const dest = shiftCivilDate(calendarRange(date, 'week').from, i)
                      return (
                        dest && (
                          <button
                            type="button"
                            className="ag-date"
                            key={dest}
                            aria-label={`Déplacer au ${fullDate(dest)}`}
                            onClick={() => pick(dest)}
                            onKeyDown={(e) => dateKeys(e, false)}
                          >
                            {day.slice(0, 3)} <time dateTime={dest}>{Number(dest.slice(8))}</time>
                          </button>
                        )
                      )
                    })}
                  </div>
                )}
                <MoveAgenda
                  key={`${source.id}:${source.version}`}
                  meal={source}
                  series={data.calendarSeries?.includes(source.id) ?? false}
                  people={people}
                  run={run}
                  target={moving?.target}
                  close={close}
                />
              </>
            )}
          </section>
        )
      })}
    </div>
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
  const nutrition =
    visibleIds.has(profile.id) &&
    view.calendarKind !== 'training' &&
    data.calendarNutrition?.profileId === profile.id
      ? data.calendarNutrition.days.filter((day) => day.date >= range.from && day.date <= range.to)
      : []
  const detail = mode === 'day' ? nutrition.find((day) => day.date === view.date) : undefined
  const previews: AgendaDays['previews'] = new Map()
  for (const day of nutrition) {
    const preview = calendarPreview(day)
    if (preview) previews.set(day.date, preview)
  }
  const boardKey = JSON.stringify([view.date, mode, view.calendarKind, view.profileIds, profile.id])
  const period =
    mode === 'month'
      ? localDate(view.date).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
      : mode === 'day'
        ? fullDate(view.date)
        : `Du ${fullDate(range.from)} au ${fullDate(range.to)}`
  return (
    <section className="w-stack agenda" aria-label="Agenda du foyer">
      <div className="ag-tools">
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
        <fieldset className="w-row">
          <legend className="ag-hidden">Profils affichés</legend>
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
      </div>
      <div className="w-between ag-title">
        <h2 ref={periodHeading} tabIndex={-1} aria-live="polite">
          {period}
        </h2>
        <button className="primary" onClick={() => navigate('add', { date: view.date })}>
          <Plus aria-hidden="true" /> Ajouter un repas
        </button>
      </div>
      {mode !== 'day' && previews.size > 0 && (
        <p className="ag-nutrition">
          Apports de <strong>{profile.name}</strong> · Écart à la cible
        </p>
      )}
      {!visible.length ? (
        <p>Sélectionnez un profil à afficher.</p>
      ) : mode === 'month' ? (
        <AgendaMonth previews={previews} days={days} byDay={byDay} active={view.date} showDay={showDay} />
      ) : (
        <AgendaBoard
          key={boardKey}
          {...context}
          previews={previews}
          days={days}
          byDay={byDay}
          people={people}
          showDay={showDay}
        />
      )}
      {detail &&
        (previews.has(detail.date) ||
          entries.some((entry) => entry.kind === 'meal' && entry.profileId === profile.id)) && (
          <div className="daily-sheet ag-nutrition-detail">
            <Totals summary={detail} name={profile.name} />
          </div>
        )}
      {!!copyable.length && (
        <CopyAgenda
          key={`copy:${boardKey}`}
          entries={copyable}
          date={view.date}
          range={range}
          people={people}
          run={run}
        />
      )}
      {!!data.favorites.length && <FavoriteSeries key={`${profile.id}:${view.date}`} {...context} />}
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
  if (low && low === high) return `${fmt(low)} ${unit(n)}`
  if (low && high) return `${fmt(low)} à ${fmt(high)} ${unit(n)}`
  if (low) return `≥ ${fmt(low)} ${unit(n)}`
  if (high) return `≤ ${fmt(high)} ${unit(n)}`
  return 'Non définie'
}
const periodScore = ({ eligibleDays, averageScore }: WeeklyInsight) =>
  `${averageScore === null ? 'Données insuffisantes' : `${fmt(String(averageScore), 1)}/100`} · ${eligibleDays} ${eligibleDays === 1 ? 'jour noté' : 'jours notés'} sur 7`

function Trends({ period }: { period: WeeklyInsight }) {
  const warnings = new Map(period.warnings.map(({ nutrient, kind }) => [nutrient, kind]))
  return (
    <table className="w-insight-table daily-trends">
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
              <td data-label="Moyenne">
                {measured(n, average)}
                <small>Cible : {targetText(n, averageTarget)}</small>
              </td>
              <td data-label="Jours">{eligibleDays}/7</td>
              <td data-label="Tendance">{warning ? warningText[warning] : 'Aucune tendance'}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function SuggestionEffect({ summary, portion }: { summary: Summary; portion: Total }) {
  return (
    <table className="w-insight-table daily-ledger">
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
                <td data-label="Avant">{measured(n, before)}</td>
                <td data-label="Après">{measured(n, after)}</td>
                <td data-label="Cible">{targetText(n, summary.targets[n])}</td>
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

function DailyGaps({ day }: { day: Summary }) {
  const gaps = nutrients.map((n) => ({ n, gap: targetGap(day, n) })).filter(({ gap }) => gap.kind !== 'unset')
  if (!gaps.length) return 'Sans cible'
  if (gaps.every(({ gap }) => gap.kind === 'missing')) return 'Apports inconnus'
  const rows = gaps
    .sort((a, b) => Number(a.gap.kind === 'missing') - Number(b.gap.kind === 'missing'))
    .map(({ n, gap }) => (
      <span key={n} data-gap={gap.kind}>
        {labels[n]} : {gapText(gap, n)}
      </span>
    ))
  if (rows.length === 1) return rows[0]
  return (
    <details className="daily-gaps">
      <summary>{rows[0]}</summary>
      {rows.slice(1)}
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
  const totals = new Map(data.insights.map((day) => [day.date, day]))
  totals.set(summary.date, summary)
  return (
    <div className="w-split daily-sheet">
      <section className="w-stack daily-report">
        <div className="w-shortcuts">
          <a href="#apports">Apports du jour</a>
          {suggestions.kind !== 'closed' && <a href="#portions">Suggestions de portions</a>}
        </div>
        <div className="w-between">
          <h2>Adéquation aux objectifs de {profile.name}</h2>
          <button onClick={() => navigate('settings')}>Régler les objectifs</button>
        </div>
        <div className="daily-periods">
          {[current, previous].map(
            (period) =>
              period && (
                <p key={period.from}>
                  <span>
                    Du {pretty(period.from)} au {pretty(period.to)}
                  </span>
                  <strong>{periodScore(period)}</strong>
                </p>
              ),
          )}
        </div>
        <table className="w-insight-table daily-scores">
          <caption>Notes par journée</caption>
          <thead>
            <tr>
              <th scope="col">Journée</th>
              <th scope="col">Note</th>
              <th scope="col">Écarts à la cible</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 7 }, (_, index) => shift(current.from, index))
              .filter((date) => date <= current.to)
              .map((date) => {
                const day = byDate.get(date)
                const recorded = totals.get(date)
                return (
                  <tr key={date}>
                    <th scope="row">
                      <button
                        className="quiet"
                        aria-current={date === view.date ? 'date' : undefined}
                        onClick={() => navigate('today', { date })}
                      >
                        {pretty(date)}
                      </button>
                    </th>
                    <td>
                      {!day
                        ? 'Non renseignée'
                        : (day.score ?? (day.closed ? 'Données insuffisantes' : 'Non clôturée'))}
                    </td>
                    <td>{day && recorded ? <DailyGaps day={recorded} /> : '—'}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
        <p>
          Pour obtenir une note, clôturez la journée avec au moins trois composantes calculables et 80 % de
          couverture.
        </p>
        <Trends period={current} />
      </section>
      <div className="w-stack daily-side">
        <Totals summary={summary} />
        {suggestions.kind !== 'closed' && (
          <section className="w-stack daily-section daily-suggestions">
            <h2 id="portions" tabIndex={-1}>
              Suggestions de portions
            </h2>
            <p>Simulation avec les repas prévus non encore consommés.</p>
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
