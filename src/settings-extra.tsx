import { Select, Choice } from './ui/select'
import { DateField } from './ui/date-field'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Command, Feedback, Profile } from './contracts'
import { authClient } from './auth-client'
import { eraseAccount, fetchExports, makeExport, revokeExport } from './functions'

const scopes = [
  ['meals', 'Repas'],
  ['training', 'Séances'],
  ['summaries', 'Bilans et synthèse PDF'],
] as const

export function SettingsExtra({
  account,
  profile,
  date,
  send,
}: {
  account: string
  profile: Profile | undefined
  date: string
  send: (command: Command) => Promise<Feedback>
}) {
  const [mode, setMode] = useState<'profile' | 'account'>('profile')
  const [message, setMessage] = useState<{ text: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['exports', account],
    queryFn: async () => {
      const response = await fetchExports()
      if (!response.ok) throw new Error(response.message)
      return response.value
    },
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === 'queued' || j.status === 'running') ? 2000 : false,
  })
  async function perform(action: () => Promise<string>) {
    setBusy(true)
    setMessage(undefined)
    try {
      setMessage({ text: await action() })
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : 'Action impossible.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="w-stack w-privacy">
      <h2 id="exports" tabIndex={-1}>
        Exports
      </h2>
      <fieldset className="w-split entry-sheet" disabled={busy} aria-busy={busy}>
        <form
          className="w-stack w-panel"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            const separator: ',' | ';' = data.get('separator') === ';' ? ';' : ','
            void perform(async () => {
              const options =
                mode === 'account'
                  ? { scope: 'account' as const, separator }
                  : {
                      scope: 'profile' as const,
                      profileId: profile?.id ?? '',
                      from: String(data.get('from')),
                      to: String(data.get('to')),
                      sections: scopes.map(([k]) => k).filter((k) => data.has(k)),
                      separator,
                    }
              const result = await makeExport({
                data: { options, ...(mode === 'account' ? { password: String(data.get('password')) } : {}) },
              })
              if (!result.ok) throw new Error(result.message)
              form.reset()
              await query.refetch()
              return 'Export demandé.'
            })
          }}
        >
          <h3>Préparer un fichier ZIP</h3>
          <label>
            Périmètre
            <Select
              value={mode}
              onValueChange={(nextValue) => setMode(nextValue === 'account' ? 'account' : 'profile')}
            >
              <Choice value="profile">Dossier pour un tiers</Choice>
              <Choice value="account">Sauvegarde du compte</Choice>
            </Select>
          </label>
          {mode === 'account' ? (
            <>
              <p>
                La sauvegarde contient les données nominatives et les historiques disponibles. Le manifeste
                liste les éléments non compris.
              </p>
              <label>
                Mot de passe du compte
                <input name="password" type="password" autoComplete="current-password" required />
              </label>
            </>
          ) : (
            <>
              <p>
                Profil : <strong>{profile?.name ?? 'aucun profil actif'}</strong>. Les noms et les autres
                profils sont exclus ; les dates et les apports peuvent permettre une réidentification.
              </p>
              <div className="w-fields">
                <label>
                  Du
                  <DateField name="from" defaultValue={date} required />
                </label>
                <label>
                  Au
                  <DateField name="to" defaultValue={date} required />
                </label>
              </div>
              {scopes.map(([code, label]) => (
                <label key={code} className="w-check">
                  <input type="checkbox" name={code} defaultChecked />
                  {label}
                </label>
              ))}
            </>
          )}
          <details>
            <summary>Format CSV</summary>
            <label>
              Séparateur CSV
              <Select name="separator" defaultValue=";">
                <Choice value=";">Point-virgule</Choice>
                <Choice value=",">Virgule</Choice>
              </Select>
            </label>
          </details>
          <button className="primary" disabled={mode === 'profile' && !profile}>
            Demander l’export
          </button>
        </form>
        <section className="w-stack" aria-live="polite">
          <h3>Fichiers demandés</h3>
          {query.isPending && <p>Chargement des exports…</p>}
          {query.isSuccess && !query.data.length && <p>Aucun export disponible.</p>}
          {query.isError && (
            <p role="alert">
              Impossible de charger les exports.{' '}
              <button onClick={() => void query.refetch()}>Réessayer</button>
            </p>
          )}
          {query.data?.map((job) => (
            <div key={job.id} className="w-entry w-between">
              <span>
                {job.scope === 'profile' ? 'Dossier pour un tiers' : 'Sauvegarde'} ·{' '}
                {job.status === 'ready'
                  ? 'prêt'
                  : job.status === 'failed'
                    ? 'échec'
                    : job.status === 'queued'
                      ? 'en attente'
                      : 'en cours'}
              </span>
              {job.status === 'ready' && (
                <a className="underline" href={'/api/export/' + job.id}>
                  Télécharger
                </a>
              )}
              <button
                type="button"
                onClick={() =>
                  void perform(async () => {
                    const result = await revokeExport({ data: job.id })
                    if (!result.ok) throw new Error(result.message)
                    await query.refetch()
                    return 'Export retiré.'
                  })
                }
              >
                Retirer le fichier
              </button>
            </div>
          ))}
        </section>
      </fieldset>
      <h2 className="w-entry" id="compte" tabIndex={-1}>
        Compte et sécurité
      </h2>
      <fieldset className="w-stack" disabled={busy} aria-busy={busy}>
        <div className="w-row">
          <button
            type="button"
            onClick={() =>
              void perform(async () => {
                const result = await authClient.revokeOtherSessions()
                if (result.error) throw new Error('Révocation indisponible.')
                return 'Autres sessions révoquées.'
              })
            }
          >
            Révoquer les autres sessions
          </button>
        </div>
        {profile && (
          <details>
            <summary>Supprimer le profil {profile.name}</summary>
            <form
              className="w-stack"
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const data = new FormData(form)
                void perform(async () => {
                  const result = await send({
                    type: 'deleteProfile',
                    profileId: profile.id,
                    confirmation: String(data.get('name')),
                    password: String(data.get('password')),
                  })
                  form.reset()
                  return result.message
                })
              }}
            >
              <p>
                Le suivi de {profile.name} sera définitivement effacé. Les portions des autres profils restent
                intactes.
              </p>
              <label>
                Nom du profil à supprimer
                <input name="name" required />
              </label>
              <label>
                Mot de passe
                <input name="password" type="password" autoComplete="current-password" required />
              </label>
              <button className="danger">Supprimer définitivement</button>
            </form>
          </details>
        )}
        <details>
          <summary>Supprimer le compte</summary>
          <form
            method="post"
            className="w-stack"
            onSubmit={(event) => {
              event.preventDefault()
              const form = event.currentTarget
              const data = new FormData(form)
              const password = String(data.get('password') ?? '')
              const confirmation = String(data.get('confirmation') ?? '')
              form.reset()
              void perform(async () => {
                if (confirmation !== 'SUPPRIMER') throw new Error('Saisissez exactement SUPPRIMER.')
                const result = await eraseAccount({ data: { password, confirmation } })
                if (!result.ok) throw new Error(result.message)
                client.clear()
                window.location.replace('/')
                return 'Compte supprimé.'
              })
            }}
          >
            <p>
              Cette action est irréversible : tous les profils et leurs données seront effacés, les exports
              retirés et toutes les sessions déconnectées.
            </p>
            <label>
              Écrivez SUPPRIMER pour confirmer
              <input name="confirmation" autoComplete="off" required maxLength={9} />
            </label>
            <label>
              Mot de passe du compte
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                required
                maxLength={1024}
              />
            </label>
            <button className="danger">Supprimer définitivement le compte</button>
          </form>
        </details>
      </fieldset>
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </section>
  )
}
