import { Select, Choice } from './ui/select'
import { DateField, ProfileTimezone } from './ui/date-field'
import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  CalendarDays,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  Dumbbell,
  LogOut,
  NotebookPen,
  Settings,
  Sun,
  X,
} from 'lucide-react'
import { Brand } from './brand'
import { stepCalendar, type Meal, type View } from './contracts'
import type { Props, Run } from './ui/common'
import { FoodForm, Library, Profiles } from './ui/forms'
import { Planner } from './ui/meals'
import { Calendar, Day, Insights } from './ui/overview'
import { SiiJournal } from './ui/sii-journal'
import { TrainingActivities } from './ui/training'

const links = [
  ['today', 'Aujourd’hui', Sun],
  ['calendar', 'Calendrier', CalendarDays],
  ['add', 'Ajouter', CirclePlus],
  ['library', 'Bibliothèque', BookOpen],
  ['insights', 'Bilan', ChartNoAxesCombined],
  ['training', 'Séances', Dumbbell],
  ['journal', 'Journal SII', NotebookPen],
  ['settings', 'Réglages', Settings],
] as const

export function WorkspaceApp(props: Props) {
  return <Workspace key={props.account} {...props} />
}
function Workspace({ data, view, page, go, send, account, signOut, settingsExtra }: Props) {
  const people = data.profiles.filter((p) => !p.archived)
  const profile = people.find((p) => p.id === view.profileId)
  const fallback = people[0]?.id
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [notice, setNotice] = useState<{ message: string; error?: boolean; group?: string }>()
  const [source, setSource] = useState<{ meal: Meal; actual: boolean }>()
  const heading = useRef<HTMLHeadingElement>(null)
  const screen = profile ? page : 'settings'
  const title = links.find(([id]) => id === screen)?.[1] ?? 'Aujourd’hui'
  const date = view.date
  useEffect(() => {
    if (!profile && fallback) go(page, { ...view, profileId: fallback })
  }, [fallback, profile, go, page, view])
  const focusDate = page === 'calendar' ? undefined : date
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
    if (page !== 'add') setSource(undefined)
  }, [page, view.profileId, focusDate])
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(() => setNotice(undefined), notice.group ? 12000 : 4000)
    return () => clearTimeout(timer)
  }, [notice])
  function navigate(next: string, changes: Partial<View> = {}) {
    const base = next === page ? view : { ...(view.profileId ? { profileId: view.profileId } : {}), date }
    const target = { ...base, ...changes }
    if (next === 'calendar') target.calendarMode ??= 'week'
    go(next, target)
  }
  const run: Run = async (command, success, failure) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setNotice(undefined)
    try {
      const result = await send(command)
      if (
        command.type !== 'preview' &&
        command.type !== 'previewCalendarCopy' &&
        command.type !== 'previewCalendarMove'
      )
        setNotice({
          message: result.message,
          ...((command.type === 'plan' || command.type === 'confirmCalendarCopy') && result.groupId
            ? { group: result.groupId }
            : {}),
        })
      success?.(result)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Action impossible. Vérifiez la connexion et réessayez.'
      if (failure) failure(message)
      else setNotice({ message, error: true })
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const context = profile ? { profile, data, view, navigate, run, date } : null
  const mode = page === 'calendar' ? (view.calendarMode ?? 'week') : 'day'
  const previous = stepCalendar(date, mode, -1),
    next = stepCalendar(date, mode, 1)
  const calendarLabel = mode === 'month' ? 'Mois' : mode === 'week' ? 'Semaine' : 'Jour'
  const link = ([id, label, Icon]: (typeof links)[number]) => (
    <button
      type="button"
      key={id}
      disabled={!profile && id !== 'settings'}
      aria-current={screen === id ? 'page' : undefined}
      aria-label={label}
      title={label}
      onClick={() => {
        setSource(undefined)
        setNotice(undefined)
        if (id === 'today' && profile) {
          const today = new Intl.DateTimeFormat('sv-SE', { timeZone: profile.timezone }).format(new Date())
          navigate(id, { date: today })
        } else navigate(id)
      }}
    >
      <Icon aria-hidden="true" />
      <span>{label}</span>
    </button>
  )
  return (
    <ProfileTimezone.Provider value={profile?.timezone}>
      <div className="workspace" lang="fr">
        <a className="w-skip" href="#workspace-main">
          Aller au contenu
        </a>
        <fieldset disabled={busy} className="w-shell">
          <aside className="w-rail" data-start={!people.length}>
            <Brand />
            {!!people.length && (
              <label className="w-person">
                <span aria-hidden="true" style={{ backgroundColor: profile?.color }} />
                <Select
                  aria-label="Profil actif"
                  value={profile?.id ?? ''}
                  onValueChange={(nextValue) => {
                    setSource(undefined)
                    setNotice(undefined)
                    navigate(page, { profileId: nextValue })
                  }}
                >
                  {!profile && <Choice value="">Choisir un profil</Choice>}
                  {people.map((p) => (
                    <Choice key={p.id} value={p.id}>
                      {p.name}
                    </Choice>
                  ))}
                </Select>
              </label>
            )}

            <nav className="w-nav" aria-label="Navigation principale">
              {links.slice(0, 5).map(link)}
            </nav>
            <nav className="w-tools" aria-label="Foyer et suivi">
              {links.slice(5).map(link)}
            </nav>
            <div className="w-account">
              <span title={account}>{account}</span>
              <button aria-label="Se déconnecter" title="Se déconnecter" onClick={signOut}>
                <LogOut />
              </button>
            </div>
          </aside>
          <main id="workspace-main">
            <div aria-live="polite" className="w-message">
              {busy ? (
                <div role="status">En cours…</div>
              ) : (
                notice?.message && (
                  <div role={notice.error ? 'alert' : 'status'}>
                    <span>{notice.message}</span>
                    {notice.group && (
                      <button onClick={() => run({ type: 'undo', groupId: notice.group! })}>
                        Annuler ce lot
                      </button>
                    )}
                    <button aria-label="Fermer le message" onClick={() => setNotice(undefined)}>
                      <X />
                    </button>
                  </div>
                )
              )}
            </div>
            <header className={`w-between w-context${screen === 'journal' ? ' w-sii-context' : ''}`}>
              <h1 ref={heading} tabIndex={-1}>
                {!people.length && !data.profiles.length
                  ? 'Bienvenue dans votre foyer'
                  : screen === 'add'
                    ? 'Ajouter un repas'
                    : screen === 'today' && profile
                      ? new Intl.DateTimeFormat('fr-FR', {
                          weekday: 'long',
                          day: 'numeric',
                          month: 'long',
                          timeZone: 'UTC',
                        }).format(new Date(date + 'T12:00Z'))
                      : title}
              </h1>
              {profile && !['library', 'add'].includes(screen) && (
                <div className="w-date-tools">
                  {screen === 'calendar' && (
                    <button
                      className="quiet"
                      aria-label="Revenir à la date du jour"
                      onClick={() =>
                        navigate(page, {
                          date: new Intl.DateTimeFormat('sv-SE', { timeZone: profile.timezone }).format(
                            new Date(),
                          ),
                        })
                      }
                    >
                      Aujourd’hui
                    </button>
                  )}
                  <div className="w-dates">
                    <button
                      aria-label={`${calendarLabel} ${mode === 'week' ? 'précédente' : 'précédent'}`}
                      disabled={!previous}
                      onClick={() => previous && navigate(page, { date: previous })}
                    >
                      <ChevronLeft />
                    </button>
                    <DateField
                      aria-label="Date active"

                      value={date}
                      onValueChange={(nextValue) => {
                        if (nextValue) navigate(page, { date: nextValue })
                      }}
                    />
                    <button
                      aria-label={`${calendarLabel} ${mode === 'week' ? 'suivante' : 'suivant'}`}
                      disabled={!next}
                      onClick={() => next && navigate(page, { date: next })}
                    >
                      <ChevronRight />
                    </button>
                  </div>
                </div>
              )}
            </header>
            <div aria-busy={busy} key={[page, profile?.id, focusDate].join(':')}>
              {!context || screen === 'settings' ? (
                <>
                  <p className="w-account-name">Compte : {account}</p>
                  <Profiles data={data} profile={profile} run={run} date={date} />
                  {settingsExtra}
                </>
              ) : screen === 'add' ? (
                <>
                  <Planner
                    {...context}
                    key={source?.meal.id ?? 'new'}
                    {...(source ? { source: source.meal, actual: source.actual } : {})}
                    finish={(d) => {
                      setSource(undefined)
                      navigate('today', { profileId: d.portions[0]!.profileId, date: d.date })
                    }}
                  />
                  {!data.foods.some((food) => food.status === 'active') && (
                    <details id="premier-aliment" className="w-entry">
                      <summary>Nouvel aliment</summary>
                      <FoodForm run={run} />
                    </details>
                  )}
                </>
              ) : screen === 'library' ? (
                <Library data={data} run={run} />
              ) : screen === 'training' ? (
                <TrainingActivities {...context} />
              ) : screen === 'journal' ? (
                <SiiJournal
                  key={context.profile.siiConsentId}
                  profile={context.profile}
                  date={date}
                  observations={data.siiObservations}
                  timezone={data.siiTimezone}
                  run={run}
                  settings={() => navigate('settings')}
                />
              ) : screen === 'calendar' ? (
                <Calendar {...context} />
              ) : screen === 'insights' ? (
                <Insights {...context} />
              ) : (
                <Day
                  {...context}
                  copy={(meal, actual) => {
                    setSource({ meal, actual })
                    navigate('add')
                  }}
                />
              )}
            </div>
          </main>
        </fieldset>
      </div>
    </ProfileTimezone.Provider>
  )
}
