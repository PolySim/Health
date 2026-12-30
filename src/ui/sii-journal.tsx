import { useState } from 'react'
import {
  siiBooleanFields,
  siiNoticeVersion,
  siiNumberFields,
  siiTextFields,
  siiTimezoneUnavailable,
  type Profile,
  type SiiEntry,
  type SiiObservation,
} from '../contracts'
import { pretty, submit, type Run } from './common'
import { Choice, Select } from './select'

const labels = {
  pain: 'Douleur abdominale',
  bloating: 'Ballonnements',
  bristol: 'Selles (échelle de Bristol)',
  urgency: 'Urgence d’aller à la selle',
  incomplete: 'Sensation d’évacuation incomplète',
  context: 'Contexte',
  note: 'Note',
}
const bristolLabels = [
  'Petites boules dures séparées',
  'En forme de saucisse, grumeleuse',
  'En forme de saucisse, fissurée',
  'Lisse et souple',
  'Morceaux mous aux bords nets',
  'Morceaux pâteux aux bords irréguliers',
  'Liquides, sans morceaux',
]
const bristolLabel = (index: number) => `${index + 1} — ${bristolLabels[index]}`

export function SiiJournalSettings({ profile, run }: { profile: Profile; run: Run }) {
  const { id: profileId, siiJournal, siiConsentId, siiConsentRevision } = profile
  return (
    <section className="w-entry w-stack" aria-label="Réglages du journal SII">
      <h3>Journal SII · {profile.name}</h3>
      {siiJournal === 'disabled' && siiConsentRevision !== null ? (
        <form
          key={siiConsentRevision}
          className="w-stack"
          onSubmit={submit((get) => {
            if (get('agreement'))
              run({
                type: 'enableSiiJournal',
                profileId,
                noticeVersion: siiNoticeVersion,
                accepted: true,
                expectedConsentRevision: siiConsentRevision,
              })
          })}
        >
          <p>
            Notice {siiNoticeVersion} — Ce journal facultatif sert à noter vos symptômes digestifs. Il ne
            fournit ni diagnostic ni conseil de traitement.
          </p>
          <p>
            Seules les personnes connectées à votre compte peuvent consulter ces données. Elles figurent dans
            la sauvegarde du compte, pas dans les dossiers par profil. N’y inscrivez pas de données de tiers.
            Vous pouvez retirer votre accord ici à tout moment.
          </p>
          <label className="w-check">
            <input name="agreement" type="checkbox" required />
            J’accepte d’activer le journal SII pour mon propre profil.
          </label>
          <button className="primary">Activer mon journal SII</button>
        </form>
      ) : (
        <>
          {siiJournal === 'outdated' && (
            <p>Retirez d’abord votre accord SII pour accepter la nouvelle notice.</p>
          )}
          {siiJournal === 'enabled' && <p>Activé</p>}
          {siiConsentId && (
            <details key={siiConsentId}>
              <summary>Retirer mon accord SII</summary>
              <div className="w-stack">
                <p>
                  Le retrait supprime définitivement vos observations SII et désactive les téléchargements des
                  sauvegardes du compte déjà demandées. Les copies déjà téléchargées, les données de l’ancien
                  journal et les notes de séance ne sont pas modifiées.
                </p>
                <button
                  className="danger"
                  onClick={() => run({ type: 'withdrawSiiJournal', profileId, consentId: siiConsentId })}
                >
                  Désactiver et supprimer les observations SII
                </button>
              </div>
            </details>
          )}
        </>
      )}
    </section>
  )
}

function SiiHistoryEntry({ entry }: { entry: SiiObservation }) {
  return (
    <article className="w-entry w-stack">
      <h3>
        <time dateTime={entry.observedAt}>{entry.localTime}</time>
      </h3>
      <dl className="w-sii-values">
        {siiNumberFields.map((field) => {
          const value = entry[field]
          return (
            <div key={field}>
              <dt>{labels[field]}</dt>
              <dd>
                {value === undefined
                  ? 'Non renseigné'
                  : field === 'bristol'
                    ? bristolLabel(value - 1)
                    : `${value} / 10`}
              </dd>
            </div>
          )
        })}
        {siiBooleanFields.map((field) => (
          <div key={field}>
            <dt>{labels[field]}</dt>
            <dd>{entry[field] === undefined ? 'Non renseigné' : entry[field] ? 'Oui' : 'Non'}</dd>
          </div>
        ))}
        {siiTextFields.map(
          (field) =>
            entry[field] !== undefined && (
              <div key={field}>
                <dt>{labels[field]}</dt>
                <dd className="w-sii-free">{entry[field]}</dd>
              </div>
            ),
        )}
      </dl>
    </article>
  )
}

function defaultSiiTime(date: string, timeZone: string) {
  const now = new Date()
  try {
    if (new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now) === date)
      return new Intl.DateTimeFormat('fr-FR', { timeZone, timeStyle: 'short' }).format(now)
  } catch {
    // Un navigateur sans ce fuseau peut quand même envoyer l’heure civile saisie au serveur.
  }
  return ''
}

export function SiiJournal({
  observations,
  profile,
  date,
  timezone,
  run,
  settings,
}: {
  observations: SiiObservation[]
  profile: Profile
  date: string
  timezone: string | null | undefined
  run: Run
  settings: () => void
}) {
  const [error, setError] = useState('')
  const { id: profileId, siiJournal, siiConsentId } = profile
  if (siiJournal === 'unavailable') return <p>Le journal SII est réservé à votre propre profil.</p>
  if (siiJournal !== 'enabled' || !siiConsentId)
    return (
      <section className="w-stack">
        <p>Le journal SII est facultatif et s’active dans les Réglages.</p>
        <button onClick={settings}>Ouvrir les Réglages</button>
      </section>
    )
  const records = observations.filter((entry) => entry.profileId === profileId && entry.date === date)
  return (
    <div className="w-split entry-sheet">
      <section className="w-stack" aria-label="Observations du jour">
        <h2>
          {profile.name} · {pretty(date)}
        </h2>
        {records.length ? (
          <>
            {timezone && (
              <div className="w-shortcuts">
                <a href="#observation">Nouvelle observation</a>
              </div>
            )}
            {records.map((entry) => (
              <SiiHistoryEntry key={entry.id} entry={entry} />
            ))}
          </>
        ) : (
          <p>Aucune observation ce jour.</p>
        )}
      </section>
      {timezone ? (
        <section className="w-panel w-stack">
          <h2 id="observation" tabIndex={-1}>
            Nouvelle observation
          </h2>
          <p>
            Tous les symptômes sont facultatifs. Ce journal ne fournit ni diagnostic ni conseil de traitement.
          </p>
          <form
            className="w-stack"
            onSubmit={submit((get, form) => {
              setError('')
              const entry: SiiEntry = { profileId, date, time: get('time') }
              for (const field of siiNumberFields) if (get(field) !== '') entry[field] = Number(get(field))
              for (const field of siiBooleanFields) if (get(field) !== '') entry[field] = get(field) === 'yes'
              for (const field of siiTextFields) if (get(field)) entry[field] = get(field)
              if (Object.keys(entry).length === 3) {
                setError('Renseignez au moins un symptôme, un contexte ou une note.')
                return
              }
              run(
                { type: 'recordSiiObservation', consentId: siiConsentId, entry },
                () => form.reset(),
                setError,
              )
            })}
          >
            <label>
              Heure de l’observation ({timezone})
              <input type="time" name="time" required defaultValue={defaultSiiTime(date, timezone)} />
            </label>
            <div className="w-fields">
              {(['pain', 'bloating'] as const).map((field) => (
                <label key={field}>
                  {labels[field]} (0–10)
                  <input type="number" name={field} min="0" max="10" step="1" />
                </label>
              ))}
            </div>
            <p>0 = aucun symptôme. Laisser vide si non renseigné.</p>
            <label>
              {labels.bristol}
              <Select name="bristol" aria-label={labels.bristol}>
                <Choice value="">Non renseigné</Choice>
                {bristolLabels.map((_, index) => (
                  <Choice value={String(index + 1)} key={index}>
                    {bristolLabel(index)}
                  </Choice>
                ))}
              </Select>
            </label>
            <div className="w-fields">
              {siiBooleanFields.map((field) => (
                <label key={field}>
                  {labels[field]}
                  <Select name={field} aria-label={labels[field]}>
                    <Choice value="">Non renseigné</Choice>
                    <Choice value="yes">Oui</Choice>
                    <Choice value="no">Non</Choice>
                  </Select>
                </label>
              ))}
            </div>
            <div className="w-fields">
              {siiTextFields.map((field) => (
                <label key={field}>
                  {labels[field]}
                  <textarea name={field} rows={2} maxLength={4000} />
                </label>
              ))}
            </div>
            {error && <p role="alert">{error}</p>}
            <button className="primary">Enregistrer l’observation SII</button>
          </form>
        </section>
      ) : timezone === null ? (
        <p role="alert">{siiTimezoneUnavailable}</p>
      ) : (
        <p role="status">Chargement du fuseau horaire…</p>
      )}
    </div>
  )
}
