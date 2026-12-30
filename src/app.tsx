import { useLocation, useRouter } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { calendarKinds, calendarModes, type Command, type View } from './contracts'
import { authClient } from './auth-client'
import { AuthPanel } from './auth-panel'
import { readWorkspace, writeWorkspace } from './functions'
import { SettingsExtra } from './settings-extra'
import { WorkspaceApp } from './workspace'

const pages = [
  'today',
  'add',
  'calendar',
  'library',
  'insights',
  'settings',
  'training',
  'journal',
  'onboarding',
]
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const datePattern = /^\d{4}-\d{2}-\d{2}$/
function civilDate(value: string) {
  if (!datePattern.test(value) || value.startsWith('0000-')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
}
function parse(path: string, search: string): { page: string; view: View; retired: boolean } {
  const [, part = '', person = '', section = ''] = path.split('/')
  const requested = part === 'p' ? section : part
  const retired = requested === 'shopping' || requested === 'courses'
  const page = pages.includes(requested) ? requested : 'today'
  const params = new URLSearchParams(search)
  const local = new Intl.DateTimeFormat('sv-SE').format(new Date())
  const date = params.get('date') ?? ''
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const profiles = [
    ...new Set(
      params
        .getAll('profiles')
        .filter((p) => uuid.test(p))
        .map((p) => p.toLowerCase()),
    ),
  ].slice(0, page === 'calendar' ? 64 : 32)
  const id = (part === 'p' ? person : params.get('profile')) ?? ''
  const view: View = { date: civilDate(date) ? date : local }
  if (uuid.test(id)) view.profileId = id.toLowerCase()
  if (retired) return { page, view, retired }
  if (page === 'journal') view.siiJournal = true
  if (page === 'calendar') {
    view.calendarMode = calendarModes.find((mode) => mode === params.get('vue')) ?? 'week'
    const kind = calendarKinds.find((kind) => kind === params.get('type'))
    if (kind) view.calendarKind = kind
    if (profiles.length || params.get('profils') === 'aucun') view.profileIds = profiles
  } else {
    if (
      page !== 'insights' &&
      civilDate(from) &&
      civilDate(to) &&
      to >= from &&
      Date.parse(to) - Date.parse(from) <= 365 * 86400000
    ) {
      view.from = from
      view.to = to
    }
    if (params.get('original') === 'oui') view.original = true
    if (profiles.length) view.profileIds = profiles
  }
  return { page: page === 'onboarding' ? 'settings' : page, view, retired }
}
function address(page: string, view: View) {
  const p = new URLSearchParams({ date: view.date })
  const scoped = view.profileId && ['today', 'insights', 'journal'].includes(page)
  if (view.profileId && !scoped) p.set('profile', view.profileId)
  if (view.from) p.set('from', view.from)
  if (view.to) p.set('to', view.to)
  if (view.original) p.set('original', 'oui')
  if (page === 'calendar') {
    if (view.calendarMode) p.set('vue', view.calendarMode)
    if (view.calendarKind && view.calendarKind !== 'all') p.set('type', view.calendarKind)
    if (view.profileIds?.length === 0) p.set('profils', 'aucun')
  }
  view.profileIds?.forEach((profile) => p.append('profiles', profile))
  return (scoped ? '/p/' + view.profileId + '/' + page : '/' + page) + '?' + p
}

export function App() {
  const [mounted, setMounted] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [notice, setNotice] = useState('')
  const session = authClient.useSession()
  const client = useQueryClient()
  const { pathname, searchStr } = useLocation()
  const current = useRouter()
  const { view, page, retired } = useMemo(() => parse(pathname, searchStr), [pathname, searchStr])
  useEffect(() => {
    if (retired) current.history.replace(address(page, view))
  }, [current, page, retired, view])
  const go = useCallback(
    (page: string, view: View) => {
      const dest = address(page, view)
      if (current.history.location.href !== dest) current.history.push(dest)
    },
    [current],
  )
  const user = mounted && !leaving ? session.data?.user : undefined
  const workspace = useQuery({
    queryKey: ['workspace', user?.id, view],
    enabled: Boolean(user),
    gcTime: 0,
    placeholderData: (previous, query) => {
      if (!previous || query?.queryKey[1] !== user?.id) return undefined
      const { calendarNutrition: _calendarNutrition, ...placeholder } = previous
      return {
        ...placeholder,
        meals: [],
        training: [],
        journal: [],
        siiObservations: [],
        shopping: [],
        insights: [],
        summary: null,
      }
    },
    queryFn: async () => {
      const result = await readWorkspace({ data: view })
      if (!result.ok) throw new Error(result.message)
      return result.value
    },
  })
  useEffect(() => {
    setMounted(true)
    try {
      if (sessionStorage.getItem('cadence.recheck') === 'oui') {
        sessionStorage.removeItem('cadence.recheck')
        setNotice('La réponse à votre demande n’est pas arrivée. Vérifiez le profil avant de réessayer.')
      }
    } catch {
      /* la navigation fraîche ne dépend pas du stockage */
    }
    const hide = () => {
      document.documentElement.style.visibility = 'hidden'
    }
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) {
        window.location.reload()
        return
      }
      document.documentElement.style.visibility = ''
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }, [])
  const userId = user?.id
  // Aucune donnée privée du compte précédent n’est conservée dans Query.
  useEffect(
    () => () => {
      if (userId) client.removeQueries({ queryKey: ['workspace', userId] })
      if (userId) client.removeQueries({ queryKey: ['exports', userId] })
    },
    [client, userId],
  )
  useEffect(() => {
    if (!userId || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(`cadence-rights:${userId}`)
    channel.onmessage = ({ data }) => {
      if (data !== 'refresh') return
      document.documentElement.style.visibility = 'hidden'
      client.clear()
      window.location.reload()
    }
    return () => channel.close()
  }, [client, userId])

  function refreshAfterErasure(uncertain = false) {
    // Une invalidation ordinaire pourrait réafficher une vue précédemment mémorisée.
    document.documentElement.style.visibility = 'hidden'
    client.clear()
    if (userId && typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(`cadence-rights:${userId}`)
      channel.postMessage('refresh')
      channel.close()
    }
    if (uncertain) {
      // Un indicateur d’interface temporaire uniquement, sans identifiant ni donnée personnelle.
      try {
        sessionStorage.setItem('cadence.recheck', 'oui')
      } catch {
        /* stockage optionnel */
      }
    }
    window.location.replace(address('settings', { date: view.date }))
  }
  async function send(command: Command) {
    const erasure =
      command.type === 'deleteProfile' ||
      command.type === 'withdrawHealthJournal' ||
      command.type === 'withdrawSiiJournal'
    const result = await writeWorkspace({ data: command }).catch((error: unknown) => {
      // Le COMMIT peut avoir réussi sans que la réponse soit arrivée.
      if (erasure) refreshAfterErasure(true)
      throw error
    })
    if (!result.ok) throw new Error(result.message)
    if (erasure) {
      refreshAfterErasure()
      return result.value
    }
    if (
      command.type !== 'preview' &&
      command.type !== 'previewCalendarCopy' &&
      command.type !== 'previewCalendarMove'
    )
      await client.invalidateQueries({ queryKey: ['workspace', userId] })
    return result.value
  }
  async function signOut() {
    setLeaving(true)
    setNotice('')
    await client.cancelQueries()
    client.clear()
    try {
      const result = await authClient.signOut()
      if (result.error) throw result.error
      window.location.replace('/')
    } catch {
      setNotice('Déconnexion non confirmée. Réessayez.')
      setLeaving(false)
    }
  }
  if (!mounted || session.isPending || leaving)
    return (
      <main className="account-page">
        <p role="status">Chargement…</p>
      </main>
    )
  if (session.error && !user)
    return (
      <main className="account-page">
        <section>
          <p role="alert">La session est indisponible.</p>
          <button onClick={() => void session.refetch()}>Réessayer</button>
        </section>
      </main>
    )
  if (!user || pathname === '/reset') {
    const token = new URLSearchParams(searchStr).get('token')
    return <AuthPanel {...(pathname === '/reset' && token ? { resetToken: token } : {})} />
  }
  if (workspace.isError)
    return (
      <main className="account-page">
        <section>
          <p role="alert">{workspace.error.message}</p>
          <button onClick={() => void workspace.refetch()}>Réessayer</button>
          <button onClick={() => void signOut()}>Se déconnecter</button>
        </section>
      </main>
    )
  if (!workspace.data)
    return (
      <main className="account-page">
        <p role="status">Chargement du foyer…</p>
      </main>
    )
  return (
    <>
      {notice && <p role="alert">{notice}</p>}
      <WorkspaceApp
        data={workspace.data}
        view={view}
        page={page}
        go={go}
        send={send}
        signOut={() => void signOut()}
        account={user.name}
        settingsExtra={
          <SettingsExtra
            account={user.id}
            profile={workspace.data.profiles.find((p) => p.id === view.profileId && !p.archived)}
            date={view.date}
            send={send}
          />
        }
      />
    </>
  )
}
