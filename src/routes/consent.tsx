import { Brand } from '../brand'
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { submitConsent, submitSubjectRights } from '../functions'

export const Route = createFileRoute('/consent')({
  validateSearch: (input: Record<string, unknown>) => ({
    token: typeof input.token === 'string' ? input.token : '',
  }),
  component: Consent,
})

// Le lien de droits partage le point d'entrée de consentement, mais sa vue est
// indépendante : aucun paramètre de recherche, loader ou rendu serveur ne reçoit le secret.
function Consent() {
  const { token } = Route.useSearch()
  const [rights, setRights] = useState<string | null>(null)
  const [rightsUrl, setRightsUrl] = useState('')
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (token) setRightsUrl('')
  }, [token])
  useEffect(() => {
    function readFragment() {
      if (window.location.hash.startsWith('#droits=')) {
        setRights(window.location.hash.slice('#droits='.length))
        window.history.replaceState(
          window.history.state,
          '',
          window.location.pathname + window.location.search,
        )
      }
      setLoaded(true)
    }
    readFragment()
    window.addEventListener('hashchange', readFragment)
    return () => window.removeEventListener('hashchange', readFragment)
  }, [])
  return (
    <main className="account-page">
      <section>
        <Brand />
        {rights !== null ? (
          <Rights key={rights} token={rights} />
        ) : !token && rightsUrl ? (
          <>
            <h1>Accord enregistré</h1>
            <p>
              Copiez et conservez ce lien personnel avant de quitter ou de recharger cette page. Ne le
              partagez pas.
            </p>
            <a className="underline" href={rightsUrl} target="_blank" rel="noopener noreferrer">
              Ouvrir mon lien de droits
            </a>
          </>
        ) : (
          <Invitation key={token} token={token} loaded={loaded} onAccepted={setRightsUrl} />
        )}
      </section>
    </main>
  )
}

function pendingReceipt(storageKey: string) {
  let secret: string | null = null
  try {
    secret = window.sessionStorage.getItem(storageKey)
  } catch {
    // Le rejeu reste possible en mémoire lorsque le stockage de session est bloqué.
  }
  if (secret && /^r_[A-Za-z0-9_-]{43}$/.test(secret)) return { secret, reloadable: true }
  const bytes = window.crypto.getRandomValues(new Uint8Array(32))
  secret =
    'r_' +
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
  try {
    window.sessionStorage.setItem(storageKey, secret)
    return { secret, reloadable: true }
  } catch {
    return { secret, reloadable: false }
  }
}

function Invitation({
  token,
  loaded,
  onAccepted,
}: {
  token: string
  loaded: boolean
  onAccepted: (url: string) => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<ReturnType<typeof pendingReceipt>>(null)
  const storageKey = `cadence:consent-pending:${token}`
  return (
    <>
      <h1>Participer au foyer</h1>
      <p>
        Votre nom ou pseudonyme, vos portions, objectifs et séances seront accessibles au titulaire du compte
        qui vous a invité. Ces données servent à organiser ses repas et à suivre votre planning.
      </p>
      <p>
        Les données digestives et de santé ne sont pas activées. Après votre accord, un lien personnel vous
        permettra de télécharger vos données, de retirer votre accord ou d’effacer votre profil sans passer
        par le titulaire.
      </p>
      {token ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            setBusy(true)
            setError('')
            try {
              const { secret } = (request.current ??= pendingReceipt(storageKey))
              const result = await submitConsent({
                data: { token, name: String(form.get('name')), receiptProof: secret },
              })
              if (result) {
                if (
                  window.location.pathname !== '/consent' ||
                  new URLSearchParams(window.location.search).get('token') !== token
                )
                  return
                try {
                  window.sessionStorage.removeItem(storageKey)
                } catch {
                  // Le lien reste disponible à l'écran si le stockage est inaccessible.
                }
                request.current = null
                onAccepted(result.rightsUrl)
                window.history.replaceState(window.history.state, '', '/consent')
              } else setError('Lien invalide, expiré ou déjà utilisé.')
            } catch {
              setError(
                request.current?.reloadable
                  ? 'La remise du lien n’a pas été confirmée. Réessayez dans le même onglet, même après rechargement.'
                  : 'La remise du lien n’a pas été confirmée. Réessayez sans quitter ni recharger cette page.',
              )
            } finally {
              setBusy(false)
            }
          }}
        >
          <label>
            Prénom ou pseudonyme
            <input name="name" required maxLength={120} />
          </label>
          <label className="flex items-center" style={{ display: 'flex' }}>
            <input type="checkbox" required /> Je donne mon accord pour ce suivi.
          </label>
          <button type="submit" disabled={busy}>
            Autoriser le suivi
          </button>
        </form>
      ) : (
        loaded && <p>Ouvrez votre invitation ou votre lien personnel.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}

type RightsRequest = { action: 'status' | 'export' | 'withdraw' } | { action: 'purge'; confirmation: string }
type RightsState = 'loading' | 'active' | 'withdrawn' | 'invalid' | 'purged'

function saveDataset(dataset: object) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(dataset, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'cadence-mes-donnees.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Rights({ token }: { token: string }) {
  const [state, setState] = useState<RightsState>('loading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  const act = useCallback(
    async (input: RightsRequest, isCurrent: () => boolean = () => true) => {
      setBusy(true)
      setError('')
      setFeedback('')
      try {
        const response = await submitSubjectRights({ data: { ...input, token } })
        if (!isCurrent()) return
        if (!response.ok) {
          if ('invalid' in response) setState('invalid')
          setError(response.message)
          return
        }
        const { result } = response
        if (result.kind === 'status') setState(result.withdrawnAt ? 'withdrawn' : 'active')
        else if (result.kind === 'purged') setState('purged')
        else {
          saveDataset(result.dataset)
          setFeedback('Téléchargement préparé.')
        }
      } catch {
        if (isCurrent()) setError('Action impossible. Réessayez.')
      } finally {
        if (isCurrent()) setBusy(false)
      }
    },
    [token],
  )
  useEffect(() => {
    let current = true
    void act({ action: 'status' }, () => current)
    return () => {
      current = false
    }
  }, [act])

  return (
    <>
      <h1>Mes droits</h1>
      {state === 'loading' &&
        (error ? (
          <button type="button" disabled={busy} onClick={() => void act({ action: 'status' })}>
            Réessayer
          </button>
        ) : (
          <p role="status">Vérification du lien…</p>
        ))}
      {state === 'purged' && (
        <p role="status">Votre profil a été effacé. Ce lien ne donne plus accès à vos données.</p>
      )}
      {(state === 'active' || state === 'withdrawn') && (
        <>
          {state === 'withdrawn' && (
            <p role="status">
              Votre accord est retiré. Le titulaire ne peut plus utiliser votre profil. Vous pouvez encore
              télécharger vos données.
            </p>
          )}
          <p>
            Le fichier JSON contient vos portions, bilans, objectifs et séances, sans les noms, le texte libre
            ni les données des autres profils.
          </p>
          <button type="button" disabled={busy} onClick={() => void act({ action: 'export' })}>
            Télécharger mes données (JSON)
          </button>
          {state === 'active' ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                void act({ action: 'withdraw' })
              }}
            >
              <p>
                Le retrait arrête immédiatement votre suivi dans le foyer, sans effacer vos données ni celles
                des autres profils.
              </p>
              <button type="submit" disabled={busy}>
                Retirer mon accord
              </button>
            </form>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                const confirmation = String(new FormData(event.currentTarget).get('confirmation'))
                void act({ action: 'purge', confirmation })
              }}
            >
              <p>
                L’effacement est définitif. Téléchargez d’abord vos données si vous souhaitez les conserver.
              </p>
              <label>
                Tapez EFFACER pour confirmer
                <input name="confirmation" required pattern="EFFACER" maxLength={7} autoComplete="off" />
              </label>
              <button type="submit" disabled={busy}>
                Effacer mon profil
              </button>
            </form>
          )}
        </>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
