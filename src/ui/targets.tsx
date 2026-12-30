import { Select, Choice } from './select'
import { DateField } from './date-field'
import { useEffect, useRef, useState } from 'react'
import {
  nutrients,
  type AssistedTargetPreview,
  type AssistedTargetRequest,
  type Profile,
  type TargetModel,
  type Training,
} from '../contracts'
import { writeWorkspace } from '../functions'
import { decimal, fmt, labels, numeric, pretty, submit, unit, type Run } from './common'

const modelFields = {
  proteinPerKg: 'Protéines (g/kg)',
  carbsPerKg: 'Glucides (g/kg)',
  fatG: 'Lipides (g)',
  fatPercent: 'Lipides (% de l’énergie)',
  waterMl: 'Eau (ml)',
} satisfies Record<keyof TargetModel, string>
const modelKeys = Object.keys(modelFields) as (keyof TargetModel)[]

export function readTargetModel(get: (name: string) => string) {
  const model: TargetModel = {}
  for (const key of modelKeys) {
    const value = get(key)
    if (value) model[key] = decimal(value)
  }
  return Object.keys(model).length ? model : undefined
}

export function TargetModelFields({ model }: { model?: TargetModel }) {
  return (
    <div className="w-fields">
      {modelKeys.map((key) => (
        <label key={key}>
          {modelFields[key]}
          <input {...numeric} name={key} defaultValue={model?.[key]} />
        </label>
      ))}
    </div>
  )
}

const energySources = {
  entered: 'Énergie saisie, prioritaire sur les estimations.',
  macros: 'Énergie calculée avec les trois macronutriments : 4 × protéines + 4 × glucides + 9 × lipides.',
  activity: 'Énergie estimée : dépense de repos × coefficient d’activité global.',
  unchanged: 'Pas de nouvelle cible énergétique.',
} satisfies Record<AssistedTargetPreview['energySource'], string>

type Review = { input: AssistedTargetRequest; proposal: AssistedTargetPreview }
export function AssistedTargets({
  profile,
  training,
  date,
  run,
}: {
  profile: Profile
  training: Training[]
  date: string
  run: Run
}) {
  const [eligible, setEligible] = useState(false)
  const [journal, setJournal] = useState(false)
  const [sessionId, setSessionId] = useState('')
  const [review, setReview] = useState<Review>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const previewHeading = useRef<HTMLHeadingElement>(null)
  const inputs = useRef<HTMLLegendElement>(null)
  const sessions = training.filter(
    (t) => t.profileId === profile.id && t.date === date && t.targetModel && t.status !== 'cancelled',
  )
  useEffect(() => {
    if (review) previewHeading.current?.focus()
  }, [review])

  async function preview(input: AssistedTargetRequest) {
    setPending(true)
    setError('')
    try {
      const result = await writeWorkspace({
        data: { type: 'previewTargets', profileId: profile.id, date, input },
      })
      if (!result.ok) setError(result.message)
      else if (result.value.targetPreview) setReview({ input, proposal: result.value.targetPreview })
      else setError('Proposition indisponible. Réessayez.')
    } catch {
      setError('Calcul impossible. Vérifiez les valeurs saisies ou réessayez.')
    } finally {
      setPending(false)
    }
  }

  return (
    <details className="w-entry">
      <summary>Estimer mes objectifs (facultatif)</summary>
      <div className="w-stack">
        <div hidden={Boolean(review)}>
          <form
            className="w-stack"
            autoComplete="off"
            onSubmit={submit((get) => {
              if (!eligible || !get('calculateConsent') || pending) return
              const selectedSession = get('session')
              const model = selectedSession ? undefined : readTargetModel(get)
              const sex = get('sex')
              if (sex !== 'homme' && sex !== 'femme') return
              if (model?.fatPercent && model.fatG) {
                setError('Renseignez les lipides en grammes ou en pourcentage, pas les deux.')
                return
              }
              void preview({
                population: 'applicable-adult',
                calculateConsent: true,
                age: Number(get('age')),
                heightCm: decimal(get('height')),
                sex,
                weight:
                  get('weightSource') === 'journal'
                    ? { source: 'journal' }
                    : { source: 'input', kg: decimal(get('kg')), date: get('weighedOn') },
                ...(get('activity') ? { activityFactor: decimal(get('activity')) } : {}),
                ...(get('energy') ? { energyKcal: decimal(get('energy')) } : {}),
                ...(model ? { model } : {}),
                ...(selectedSession ? { sessionId: selectedSession } : {}),
              })
            })}
          >
            <label>
              L’équation s’applique-t-elle à vous ?
              <Select
                disabled={pending}
                value={eligible ? 'yes' : 'no'}
                onValueChange={(nextValue) => {
                  setError('')
                  setEligible(nextValue === 'yes')
                }}
              >
                <Choice value="no">Non, je ne sais pas ou je ne souhaite pas répondre</Choice>
                <Choice value="yes">Oui, je suis adulte sans situation particulière (ex. grossesse)</Choice>
              </Select>
            </label>
            {!eligible ? (
              <p>En cas de doute, utilisez les objectifs manuels ci-dessus.</p>
            ) : (
              <>
                <p>
                  Le poids, sa date, la taille et l’âge saisis ici ne sont pas enregistrés. Seules les cibles
                  confirmées et leur méthode de calcul sont conservées.
                </p>
                <fieldset className="w-stack" disabled={pending}>
                  <legend tabIndex={-1} ref={inputs}>
                    Mesures et activité
                  </legend>
                  <div className="w-fields">
                    <label>
                      Âge au jour choisi (ans) <input name="age" type="number" min="18" max="120" required />
                    </label>
                    <label>
                      Taille (cm) <input {...numeric} name="height" required />
                    </label>
                  </div>
                  <label>
                    Constante de l’équation de repos
                    <Select name="sex" required defaultValue="">
                      <Choice value="" disabled>
                        Choisir une constante
                      </Choice>
                      <Choice value="femme">−161 (femme)</Choice>
                      <Choice value="homme">+5 (homme)</Choice>
                    </Select>
                  </label>
                  {profile.healthJournal === 'enabled' && (
                    <label>
                      Source du poids
                      <Select
                        name="weightSource"
                        value={journal ? 'journal' : 'input'}
                        onValueChange={(nextValue) => setJournal(nextValue === 'journal')}
                      >
                        <Choice value="input">Saisir une mesure pour ce calcul</Choice>
                        <Choice value="journal">
                          Utiliser le dernier poids de l’ancien journal au jour choisi
                        </Choice>
                      </Select>
                    </label>
                  )}
                  {!journal && (
                    <div className="w-fields">
                      <label>
                        Poids (kg) <input {...numeric} name="kg" required />
                      </label>
                      <label>
                        Date de mesure <DateField name="weighedOn" max={date} defaultValue={date} required />
                      </label>
                    </div>
                  )}
                  <div className="w-fields">
                    <label>
                      Coefficient d’activité global (facultatif, de 1 à 5){' '}
                      <input {...numeric} name="activity" />
                    </label>
                    <label>
                      Cible énergétique directe (kcal/j, facultative) <input {...numeric} name="energy" />
                    </label>
                  </div>
                  <p>
                    Le coefficient inclut votre sport habituel. Aucun ajout de calories de séance, déficit ou
                    surplus automatique.
                  </p>
                  <details>
                    <summary>Macronutriments et eau (facultatif)</summary>
                    {sessions.length > 0 && (
                      <label>
                        Modèle de séance à utiliser dans le calcul
                        <Select
                          name="session"
                          value={sessionId}
                          onValueChange={(nextValue) => setSessionId(nextValue)}
                        >
                          <Choice value="">Saisir mes propres cibles</Choice>
                          {sessions.map((s) => (
                            <Choice key={s.id} value={s.id}>
                              {s.time} · {s.name}
                            </Choice>
                          ))}
                        </Select>
                      </label>
                    )}
                    {!sessions.some((s) => s.id === sessionId) && <TargetModelFields />}
                  </details>
                  <label className="w-check">
                    <input type="checkbox" name="calculateConsent" required />
                    J’accepte d’utiliser ces données pour calculer cette proposition pour mon profil.
                  </label>
                  <button type="submit">Calculer un aperçu</button>
                </fieldset>
              </>
            )}
          </form>
        </div>
        {pending && <p role="status">Calcul en cours…</p>}
        {error && <p role="alert">{error}</p>}
        {review && (
          <section className="w-stack entry-review">
            <h3 ref={previewHeading} tabIndex={-1}>
              {review.proposal.proposed.length
                ? `Objectifs proposés à partir du ${pretty(date)}`
                : 'Estimation de repos'}
            </h3>
            <p>
              <strong>{fmt(review.proposal.restingKcal)} kcal/j au repos</strong>
            </p>
            {Object.keys(review.proposal.targets).length > 0 && (
              <ul>
                {nutrients.map((n) => {
                  const bound = review.proposal.targets[n]
                  if (!bound) return null
                  const { low, high } = bound
                  const value =
                    low === high
                      ? fmt(low, 9)
                      : !low
                        ? `≤ ${fmt(high, 9)}`
                        : !high
                          ? `≥ ${fmt(low, 9)}`
                          : `${fmt(low, 9)} à ${fmt(high, 9)}`
                  return (
                    <li key={n}>
                      {labels[n]} : {value} {unit(n)}/j
                      {review.proposal.proposed.includes(n) ? '' : ' (cible conservée)'}
                    </li>
                  )
                })}
              </ul>
            )}
            {review.proposal.warnings.map((message) => (
              <p key={message}>{message}</p>
            ))}
            <details>
              <summary>Pourquoi cet objectif ?</summary>
              <div className="w-stack">
                <p>
                  Mifflin–St Jeor estime le repos pour un adulte éligible : 10 × poids + 6,25 × taille − 5 ×
                  âge {review.input.sex === 'homme' ? '+ 5' : '− 161'}.
                </p>
                <p>
                  {fmt(review.proposal.weight.kg)} kg (
                  {review.input.weight.source === 'journal' ? 'journal' : 'saisie'},{' '}
                  {pretty(review.proposal.weight.date)} {review.proposal.weight.date.slice(0, 4)}) ·{' '}
                  {fmt(review.input.heightCm)} cm · {review.input.age} ans.
                </p>
                {review.input.activityFactor && (
                  <p>
                    Coefficient d’activité saisi : {fmt(review.input.activityFactor, 9)} (sport habituel
                    inclus).
                  </p>
                )}
                {review.proposal.model && (
                  <p>
                    {review.input.sessionId ? 'Modèle d’une seule séance' : 'Paramètres saisis'} :{' '}
                    {modelKeys
                      .flatMap((k) => {
                        const value = review.proposal.model?.[k]
                        return value ? `${modelFields[k]} ${fmt(value)}` : []
                      })
                      .join(' · ')}
                    .
                  </p>
                )}
                {review.proposal.model?.fatPercent && review.proposal.proposed.includes('fat') && (
                  <p>Pour les lipides en pourcentage, l’énergie attribuée est convertie avec 9 kcal/g.</p>
                )}
                {review.input.energyKcal &&
                  review.proposal.model &&
                  [
                    ['protein', review.proposal.model.proteinPerKg],
                    ['carbs', review.proposal.model.carbsPerKg],
                    ['fat', review.proposal.model.fatG ?? review.proposal.model.fatPercent],
                  ].some(([n, rate]) => !rate && review.proposal.proposed.some((key) => key === n)) && (
                    <p>
                      Le macronutriment non renseigné est calculé à partir de l’énergie restante et de son
                      facteur (4 ou 9 kcal/g).
                    </p>
                  )}
                <p>
                  {energySources[review.proposal.energySource]} Aucun ajustement automatique lié au sport ou
                  au poids futur.
                </p>
              </div>
            </details>
            {review.proposal.proposed.length ? (
              <p>La confirmation ne modifie ni les restrictions ni les bilans clôturés.</p>
            ) : (
              <p>
                Aucune nouvelle cible à enregistrer. Ajoutez un coefficient, une énergie directe ou des cibles
                chiffrées.
              </p>
            )}
            <div className="w-fields">
              <button
                type="button"
                onClick={() => {
                  setReview(undefined)
                  requestAnimationFrame(() => inputs.current?.focus())
                }}
              >
                Modifier ou recalculer
              </button>
              {review.proposal.proposed.length > 0 && (
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    run(
                      {
                        type: 'confirmTargets',
                        profileId: profile.id,
                        date,
                        input: review.input,
                        revision: review.proposal.revision,
                      },
                      () => {
                        setReview(undefined)
                        setEligible(false)
                        setJournal(false)
                        setSessionId('')
                      },
                    )
                  }
                >
                  Confirmer ces objectifs
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </details>
  )
}
