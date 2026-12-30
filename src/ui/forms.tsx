import './entries.css'
import './library.css'
import { Plus, Search, X } from 'lucide-react'
import { Select, Choice } from './select'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  ciqualQueryMax,
  foldFoodSearch,
  healthNoticeVersion,
  inactiveCompositionRefs,
  nutrients,
  type Bounds,
  type CiqualPage,
  type Food,
  type FoodFields,
  type FoodVersion,
  type Profile,
  type Workspace,
  type Line,
  type Values,
} from '../contracts'
import { findCiqual } from '../functions'
import { composition, decimal, fmt, labels, list, numeric, pretty, submit, unit, type Run } from './common'
import { portionGrams, practicalPortion } from '../food-portions'
import { LibraryPhoto } from './library-media'
import { clean, Lines } from './meals'
import { AssistedTargets } from './targets'
import { SiiJournalSettings } from './sii-journal'

export function Profiles({
  data,
  run,
  date,
  profile,
}: {
  data: Workspace
  run: Run
  date: string
  profile: Profile | undefined
}) {
  const [url, setUrl] = useState('')
  const mine = !data.profiles.length
  const self = data.profiles.find((p) => p.healthJournal !== 'unavailable')
  const healthProfile = self && (!self.archived || self.healthJournal !== 'disabled') ? self : undefined
  const siiProfile =
    profile?.siiJournal && profile.siiJournal !== 'unavailable'
      ? profile
      : data.profiles.find((p) => p.archived && (p.siiJournal === 'enabled' || p.siiJournal === 'outdated'))
  return (
    <>
      {!mine && (
        <nav className="entry-index" aria-label="Rubriques des réglages">
          <a href="#foyer">Foyer</a>
          {profile && <a href="#objectifs">Objectifs</a>}
          {(siiProfile || healthProfile) && <a href="#journaux">Accords de santé</a>}
          <a href="#exports">Exports</a>
          <a href="#compte">Compte</a>
        </nav>
      )}
      <div className={mine ? 'w-first' : 'w-split entry-sheet'}>
        <section className="w-stack">
          <h2 id="foyer" tabIndex={-1}>
            {mine ? 'Mon premier profil' : 'Profils du foyer'}
          </h2>
          {data.profiles.map((p) => (
            <div className="w-between w-entry" key={p.id}>
              <strong>
                {p.name}
                {p.archived ? ' (archivé)' : ''}
              </strong>
              <button onClick={() => run({ type: 'archiveProfile', profileId: p.id, archived: !p.archived })}>
                {p.archived ? 'Restaurer' : 'Archiver'}
              </button>
            </div>
          ))}
          {!mine && <h3>Inviter un autre adulte</h3>}
          <p>
            Toute personne connectée à ce compte peut consulter et modifier les profils du foyer. Ne partagez
            pas votre mot de passe.
          </p>
          {!mine && (
            <p>
              La personne invitée doit donner son accord via son lien individuel avant d’activer son profil.
            </p>
          )}
          <form
            className="w-stack"
            onSubmit={submit((get) => {
              const values = { timezone: get('timezone'), color: get('color') }
              if (mine) run({ type: 'createProfile', name: get('name'), ...values })
              else run({ type: 'inviteProfile', ...values }, (result) => setUrl(result.consentUrl ?? ''))
            })}
          >
            {mine && (
              <label>
                Mon prénom ou pseudonyme
                <input name="name" required />
              </label>
            )}
            <details open={mine}>
              <summary>Fuseau horaire et couleur</summary>
              <div className="w-fields">
                <label>
                  Fuseau horaire
                  <input name="timezone" required defaultValue="Europe/Paris" />
                </label>
                <label>
                  Couleur
                  <input name="color" type="color" defaultValue="#287464" />
                </label>
              </div>
            </details>
            <button className="primary">{mine ? 'Créer mon profil' : 'Créer un lien d’invitation'}</button>
          </form>
          {url && (
            <label>
              Lien individuel à transmettre en privé
              <input
                value={url.startsWith('/') ? window.location.origin + url : url}
                readOnly
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
          {data.demoAvailable && (
            <div className="w-entry w-stack">
              <h3>Essayer à deux</h3>
              <button onClick={() => run({ type: 'demo' })}>Charger les données de démonstration</button>
            </div>
          )}
        </section>
        {profile && (
          <section className="w-panel w-stack">
            <h2 id="objectifs" tabIndex={-1}>
              Objectifs de {profile.name}
            </h2>
            {profile.targetProvenance?.mode === 'assisted' && (
              <p>
                Dernière version applicable : proposition assistée confirmée (
                {profile.targetProvenance.weightSource === 'journal'
                  ? 'poids issu de l’ancien journal'
                  : 'mesure saisie pour le calcul'}
                ).
              </p>
            )}
            <h3>Objectifs manuels</h3>
            <form
              key={JSON.stringify([profile.targets, profile.restrictions])}
              className="w-stack"
              onSubmit={submit((get) => {
                const targets: Bounds = {}
                for (const n of nutrients) {
                  const low = decimal(get(n + 'low')),
                    high = decimal(get(n + 'high'))
                  if (low || high) targets[n] = { ...(low ? { low } : {}), ...(high ? { high } : {}) }
                }
                run({
                  type: 'targets',
                  profileId: profile.id,
                  date,
                  targets,
                  restrictions: list(get('restrictions')),
                })
              })}
            >
              <p>À partir du {pretty(date)}. Laissez les deux bornes vides pour désactiver une cible.</p>
              <div className="entry-bounds">
                <div className="w-bounds" aria-hidden="true">
                  <span>Nutriment</span>
                  <span>Min.</span>
                  <span>Max.</span>
                </div>
                {nutrients.map((n) => (
                  <div className="w-bounds" key={n}>
                    <strong>
                      {labels[n]} ({unit(n)})
                    </strong>
                    {(['low', 'high'] as const).map((b) => (
                      <label key={b}>
                        <input
                          {...numeric}
                          aria-label={`${labels[n]} ${b === 'low' ? 'minimum' : 'maximum'}`}
                          name={n + b}
                          defaultValue={profile.targets[n]?.[b]}
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
              <label>
                Restrictions strictes, séparées par une virgule
                <input name="restrictions" defaultValue={profile.restrictions.join(', ')} />
              </label>
              <button className="primary">Enregistrer les objectifs</button>
            </form>
            {profile.healthJournal !== 'unavailable' &&
              (data.summary?.closed ? (
                <p>
                  Le bilan de ce jour est figé. Choisissez un jour ouvert pour calculer des objectifs
                  assistés.
                </p>
              ) : (
                <AssistedTargets
                  key={profile.healthJournal}
                  profile={profile}
                  training={data.training}
                  date={date}
                  run={run}
                />
              ))}
          </section>
        )}
      </div>
      {(siiProfile || healthProfile) && (
        <section className="entry-section w-stack">
          <h2 id="journaux" tabIndex={-1}>
            Accords de santé
          </h2>
          <div className="w-split">
            {siiProfile && (
              <SiiJournalSettings
                key={`${siiProfile.id}:${siiProfile.siiJournal}`}
                profile={siiProfile}
                run={run}
              />
            )}
            {healthProfile && (
              <HealthJournalSettings key={healthProfile.id} profile={healthProfile} run={run} />
            )}
          </div>
        </section>
      )}
    </>
  )
}
function HealthJournalSettings({ profile, run }: { profile: Profile; run: Run }) {
  const queryClient = useQueryClient()
  const { id: profileId, healthJournal } = profile
  return (
    <section className="w-entry w-stack">
      <h3>Poids et notes de séance · {profile.name}</h3>
      {healthJournal === 'disabled' ? (
        <form
          className="w-stack"
          onSubmit={submit((get) => {
            if (get('healthAgreement')) {
              run({ type: 'enableHealthJournal', profileId, noticeVersion: healthNoticeVersion })
            }
          })}
        >
          <p>
            Notice {healthNoticeVersion} — Cet accord facultatif, distinct du journal SII, couvre les notes de
            ressenti en séance et l’ancien journal (poids, sommeil, fatigue, stress et notes). Les personnes
            connectées à ce compte peuvent consulter ces données. N’y inscrivez pas de données de tiers. Vous
            pouvez retirer votre accord ici et supprimer les observations enregistrées.
          </p>
          <label className="w-check">
            <input name="healthAgreement" type="checkbox" required />
            J’accepte le suivi de santé distinct du journal SII pour mon propre profil.
          </label>
          <button className="primary">Autoriser le suivi de santé</button>
        </form>
      ) : (
        <>
          {healthJournal === 'outdated' && (
            <p>Pour accepter la nouvelle notice, retirez d’abord votre accord précédent.</p>
          )}
          <details>
            <summary>Retirer mon accord</summary>
            <div className="w-stack">
              <p>
                Le retrait désactive le journal et supprime ses observations ainsi que les notes de ressenti
                des séances, y compris leurs versions précédentes. Il ne modifie ni les objectifs déjà
                confirmés ni les copies déjà téléchargées.
              </p>
              <button
                className="danger"
                onClick={() =>
                  run({ type: 'withdrawHealthJournal', profileId }, () => {
                    // Les anciens jours visités peuvent encore être présents dans le cache navigateur.
                    queryClient.removeQueries({ queryKey: ['workspace'], type: 'inactive' })
                  })
                }
              >
                Retirer l’accord et supprimer les observations
              </button>
            </div>
          </details>
        </>
      )}
    </section>
  )
}

function FoodComposition({ food }: { food: Food }) {
  const portion = practicalPortion(food)
  const basis = portion ? `1 ${portion.label} (≈ ${portion.grams} g)` : `100 ${food.unit}`
  const fields = nutrients.map((n) => {
    const value = food.values[n]
    const scaled = value != null && portion ? fmt(portionGrams(value, portion.grams / 100), 2) : value
    return (
      <span key={n}>
        <span>{labels[n]} </span>
        <strong>{scaled == null ? '—' : `${scaled} ${unit(n)}`} </strong>
      </span>
    )
  })
  return (
    <p className="lib-composition">
      <b>Pour {basis} : </b>
      {fields}
    </p>
  )
}

function ComparisonRow({ food, children }: { food: Food; children?: ReactNode }) {
  return (
    <article className="ciqual-row">
      <div>
        <h3>{food.name}</h3>
        <p>
          {food.state} · {food.aisle}
        </p>
      </div>
      <dl>
        {nutrients.map((n) => {
          const value = food.values[n]
          return (
            <div key={n}>
              <dt>{labels[n]}</dt>
              <dd>{value == null ? '—' : `${value.replace('.', ',')}\u00a0${unit(n)}`}</dd>
            </div>
          )
        })}
      </dl>
      {children}
    </article>
  )
}

function foodFilter(query: string) {
  const terms = foldFoodSearch(query).split(' ')
  const matches = (s: string) => {
    const text = foldFoodSearch(s)
    return terms.every((term) => text.includes(term))
  }
  const matchesFood = (f: FoodVersion) => matches([f.name, f.barcode, f.aisle, f.state].join(' '))
  return { matches, matchesFood }
}

function FoodComparison({
  foods,
  initialQuery,
  close,
}: {
  foods: FoodVersion[]
  initialQuery: string
  close: () => void
}) {
  const [query, setQuery] = useState(initialQuery)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
  }, [])
  const results = foods.filter(foodFilter(query).matchesFood)
  return (
    <section className="ciqual food-comparison w-stack" aria-label="Comparer les aliments">
      <div className="w-between">
        <h2>Comparer les aliments</h2>
        <button type="button" onClick={close}>
          Retour à la bibliothèque
        </button>
      </div>
      <div className="ciqual-search">
        <label>
          Filtrer les aliments
          <input
            type="search"
            ref={field}
            placeholder="Nom, état, rayon ou code-barres"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('')
              field.current?.focus()
            }}
          >
            Effacer le filtre
          </button>
        )}
      </div>
      <p role="status">
        {!foods.length
          ? 'Aucun aliment actif dans votre bibliothèque.'
          : !results.length
            ? 'Aucun aliment ne correspond à ce filtre.'
            : `${results.length} aliment${results.length > 1 ? 's' : ''}`}
      </p>
      {(['g', 'ml'] as const).map((basis) => {
        const group = results.filter((food) => food.unit === basis)
        if (!group.length) return null
        return (
          <section key={basis} aria-label={`Valeurs pour 100 ${basis}`}>
            <div className="w-between ciqual-key">
              <h3>Valeurs pour 100 {basis}</h3>
              <span>— : valeur non renseignée</span>
            </div>
            {group.map((food) => (
              <ComparisonRow key={food.id} food={food} />
            ))}
          </section>
        )
      })}
    </section>
  )
}

function CiqualCatalog({
  foods,
  run,
  initialQuery,
  close,
}: {
  foods: FoodVersion[]
  run: Run
  initialQuery: string
  close: () => void
}) {
  const [query, setQuery] = useState(initialQuery.trim().slice(0, ciqualQueryMax))
  const field = useRef<HTMLInputElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    field.current?.focus()
  }, [])
  const [page, setPage] = useState<{ number: number; result: CiqualPage }>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (page) status.current?.focus()
    else if (error) field.current?.focus()
  }, [page, error])
  const ready = foldFoodSearch(query).replaceAll(' ', '').length >= 3
  const copied = new Map(
    foods.flatMap((f) =>
      f.provenance && f.status !== 'superseded' ? [[f.provenance.catalogId, f.status] as const] : [],
    ),
  )

  async function search(number: number, edition?: string) {
    if (!ready || pending) return
    setPending(true)
    setError('')
    try {
      const response = await findCiqual({ data: { query, page: number, ...(edition ? { edition } : {}) } })
      if (!response.ok) {
        setPage(undefined)
        setError(response.message)
        return
      }
      setPage({ number, result: response.value })
    } catch {
      setPage(undefined)
      setError('Recherche CIQUAL impossible. Vérifiez la connexion et réessayez.')
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="ciqual w-stack" aria-label="Catalogue CIQUAL">
      <div className="w-between">
        <h2>Catalogue CIQUAL</h2>
        <button type="button" onClick={close}>
          Retour à la bibliothèque
        </button>
      </div>
      <form
        className="ciqual-search"
        onSubmit={(event) => {
          event.preventDefault()
          void search(1)
        }}
      >
        <label>
          Nom ou catégorie CIQUAL (3 caractères minimum)
          <input
            type="search"
            value={query}
            ref={field}
            maxLength={ciqualQueryMax}
            autoComplete="off"
            disabled={pending}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(undefined)
              setError('')
            }}
          />
        </label>
        <button className="primary" type="submit" disabled={!ready || pending}>
          Rechercher dans CIQUAL
        </button>
      </form>
      <p>Allergènes non renseignés : composition à vérifier. Aucune garantie d’absence de traces.</p>
      {pending && <p role="status">Recherche en cours…</p>}
      {error && <p role="alert">{error}</p>}
      {!pending && page && (
        <>
          <p role="status" tabIndex={-1} ref={status}>
            {page.result.edition === null
              ? 'Aucune édition CIQUAL publiée.'
              : page.result.items.length
                ? `Édition ${page.result.edition} · Page ${page.number}`
                : 'Aucun résultat dans CIQUAL.'}
          </p>
          {!!page.result.items.length && (
            <div>
              <div className="w-between ciqual-key">
                <h3>Valeurs pour 100 g</h3>
                <span>— : valeur non renseignée</span>
              </div>
              {page.result.items.map((food) => (
                <ComparisonRow key={food.id} food={food}>
                  <button
                    type="button"
                    aria-description={food.name}
                    disabled={copied.has(food.id)}
                    onClick={() => run({ type: 'copyCiqual', catalogId: food.id })}
                  >
                    {copied.get(food.id) === 'archived'
                      ? 'Copie privée archivée'
                      : copied.has(food.id)
                        ? 'Copie déjà ajoutée'
                        : 'Ajouter une copie privée'}
                  </button>
                </ComparisonRow>
              ))}
            </div>
          )}
          {page.result.capped && <p>Limite de résultats atteinte. Précisez votre recherche.</p>}
          {(page.number > 1 || page.result.hasNext) && (
            <div className="w-fields">
              <button
                type="button"
                disabled={page.number === 1}
                onClick={() => void search(page.number - 1, page.result.edition ?? undefined)}
              >
                Page précédente
              </button>
              <button
                type="button"
                disabled={!page.result.hasNext}
                onClick={() => void search(page.number + 1, page.result.edition ?? undefined)}
              >
                Page suivante
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

export function FoodForm({
  run,
  version,
  nameRef,
  barcodeRef,
}: {
  run: Run
  version?: FoodVersion
  nameRef?: Ref<HTMLInputElement>
  barcodeRef?: Ref<HTMLInputElement>
}) {
  return (
    <form
      className="w-stack lib-food-form"
      onSubmit={submit((get, form) => {
        const values: Values = {}
        for (const n of nutrients) if (get(n)) values[n] = decimal(get(n))
        const food: FoodFields = {
          name: get('name'),
          state: get('state'),
          aisle: get('aisle'),
          unit: get('unit') === 'ml' ? 'ml' : 'g',
          values,
          allergens: get('allergens') ? list(get('allergens')) : get('verified') ? [] : null,
          ...(get('barcode') ? { barcode: get('barcode') } : {}),
        }
        if (version) run({ type: 'reviseFood', id: version.id, expectedVersion: version.version, food })
        else run({ type: 'food', food }, () => form.reset())
      })}
    >
      <label>
        Nom
        <input ref={nameRef} name="name" required defaultValue={version?.name} />
      </label>
      <div className="w-fields">
        <label>
          Rayon
          <input name="aisle" required defaultValue={version?.aisle} />
        </label>
        <label>
          État
          <input name="state" required placeholder="Cru, cuit…" defaultValue={version?.state} />
        </label>
      </div>
      <label>
        Code-barres
        <input
          ref={barcodeRef}
          name="barcode"
          inputMode="numeric"
          maxLength={32}
          pattern="[0-9]{1,32}"
          defaultValue={version?.barcode}
        />
      </label>
      <label>
        Composition pour
        <Select name="unit" defaultValue={version?.unit ?? 'g'}>
          <Choice value="g">100 g</Choice>
          <Choice value="ml">100 ml</Choice>
        </Select>
      </label>
      <div className="w-fields lib-nutrients">
        {nutrients.map((n) => (
          <label key={n}>
            {labels[n]} ({unit(n)})<input {...numeric} name={n} defaultValue={version?.values[n]} />
          </label>
        ))}
      </div>
      <label>
        Allergènes, séparés par des virgules
        <input name="allergens" defaultValue={version?.allergens?.join(', ')} />
      </label>
      <label className="w-check">
        <input type="checkbox" name="verified" defaultChecked={version?.allergens?.length === 0} />
        Aucun allergène déclaré sur la fiche
      </label>
      <button className="primary">{version ? 'Enregistrer la nouvelle version' : 'Créer l’aliment'}</button>
    </form>
  )
}

const listedNutrients = ['kcal', 'protein', 'carbs', 'fat'] as const

function FoodHeading({ title }: { title: string }) {
  return (
    <div className="lib-heading">
      <h2>{title}</h2>
      <div className="lib-columns" aria-hidden="true">
        <span>Base</span>
        {listedNutrients.map((n) => (
          <span key={n}>{labels[n]}</span>
        ))}
      </div>
    </div>
  )
}

function FoodCard({ food, run }: { food: FoodVersion; run: Run }) {
  const { provenance } = food
  const [editing, setEditing] = useState(false)
  return (
    <div className="lib-item">
      <details className="lib-record">
        <summary>
          {food.name} · {food.state}
        </summary>
        <div className="lib-body">
          <p>
            {food.aisle}
            {food.version > 1 && (
              <>
                {' '}
                · <span>Version {food.version}</span>
              </>
            )}
          </p>
          <FoodComposition food={food} />
          {provenance && (
            <p>
              {food.version > 1 ? 'Révision privée · origine CIQUAL' : 'CIQUAL'} · édition{' '}
              {provenance.edition} · code {provenance.sourceCode} · {provenance.attribution} ·{' '}
              {provenance.license}
            </p>
          )}
          {food.barcode && <p>Code-barres : {food.barcode}</p>}
          <p>
            Allergènes :{' '}
            {food.allergens === null
              ? 'composition à vérifier'
              : food.allergens.join(', ') || 'aucun déclaré'}
          </p>
          {food.status === 'active' && (
            <div className="lib-actions">
              <LibraryPhoto kind="food" id={food.id} name={food.name} />
              <details
                className="lib-editor"
                onToggle={(event) => {
                  if (event.currentTarget.open) setEditing(true)
                }}
              >
                <summary>Réviser cet aliment</summary>
                {editing && <FoodForm run={run} version={food} />}
              </details>
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  if (
                    window.confirm(
                      `Archiver ${food.name} ? Les repas et autres compositions enregistrées garderont cette fiche.`,
                    )
                  )
                    run({ type: 'archiveFood', id: food.id, expectedVersion: food.version })
                }}
              >
                Archiver cet aliment
              </button>
            </div>
          )}
        </div>
      </details>
      <dl className="lib-columns">
        <div>
          <dt>Base</dt>
          <dd>100 {food.unit}</dd>
        </div>
        {listedNutrients.map((n) => (
          <div key={n}>
            <dt>{labels[n]}</dt>
            <dd>{food.values[n] == null ? '—' : `${food.values[n].replace('.', ',')} ${unit(n)}`}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export function Library({ data, run }: { data: Workspace; run: Run }) {
  const [search, setSearch] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [category, setCategory] = useState('Tout')
  const [view, setView] = useState<'library' | 'compare' | 'ciqual'>('library')
  const compareButton = useRef<HTMLButtonElement>(null)
  const catalogButton = useRef<HTMLButtonElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const foodForm = useRef<HTMLDetailsElement>(null)
  const barcodeField = useRef<HTMLInputElement>(null)
  const foodName = useRef<HTMLInputElement>(null)
  const { matches, matchesFood } = foodFilter(search)
  function closeView() {
    const trigger = view === 'compare' ? compareButton : catalogButton
    setView('library')
    requestAnimationFrame(() => (trigger.current ?? searchField.current)?.focus())
  }
  const barcode = /^[0-9]{1,32}$/.test(search.trim()) ? search.trim() : null
  const active = data.foods.filter((f) => f.status === 'active')
  const knownBarcode = barcode && active.some((f) => f.barcode === barcode)
  const foods = active.filter(matchesFood)
  const archived = data.foods.filter((f) => f.status === 'archived' && matchesFood(f))
  if (knownBarcode) foods.sort((a, b) => Number(b.barcode === barcode) - Number(a.barcode === barcode))
  const inactive = inactiveCompositionRefs(data.foods, data.recipes)
  const recipes = data.recipes.filter((r) => matches(r.name))
  const favorites = data.favorites.filter((f) => matches(f.name))
  const counts = {
    Aliments: foods.length + archived.length,
    Recettes: recipes.length,
    Favoris: favorites.length,
  }
  const total = counts.Aliments + counts.Recettes + counts.Favoris
  const categories: Record<string, number> = { Tout: total, ...counts }
  const resultCount = categories[category] ?? 0
  const show = (name: string) => category === 'Tout' || category === name
  const empty = !data.foods.length && !data.recipes.length && !data.favorites.length
  return (
    <>
      {view === 'compare' && <FoodComparison foods={active} initialQuery={search} close={closeView} />}
      {view === 'ciqual' && (
        <CiqualCatalog foods={data.foods} run={run} initialQuery={search} close={closeView} />
      )}
      <div
        className="lib-catalog"
        hidden={view !== 'library'}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          const editor = (event.target as HTMLElement).closest<HTMLDetailsElement>('.lib-editor[open]')
          if (!editor || editor.querySelector('[aria-expanded="true"]')) return
          editor.open = false
          editor.querySelector('summary')?.focus()
        }}
      >
        <section className="lib-tools">
          <label className="lib-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Rechercher dans vos aliments, recettes et favoris</span>
            <input
              type="search"
              ref={searchField}
              placeholder="Nom, rayon ou code-barres"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="lib-create">
            <details className="lib-editor" ref={foodForm} name="lib-create">
              <summary>
                <Plus aria-hidden="true" />
                <X aria-hidden="true" />
                Nouvel aliment
              </summary>
              <FoodForm run={run} nameRef={foodName} barcodeRef={barcodeField} />
            </details>
            <details className="lib-editor" name="lib-create">
              <summary>
                <Plus aria-hidden="true" />
                <X aria-hidden="true" />
                Nouvelle recette
              </summary>
              <form
                className="w-stack"
                onSubmit={submit((get, form) => {
                  run(
                    {
                      type: 'recipe',
                      recipe: {
                        name: get('name'),
                        servings: decimal(get('servings')),
                        instructions: get('instructions'),
                        lines: clean(lines),
                        ...(get('yield') ? { yieldG: decimal(get('yield')) } : {}),
                      },
                    },
                    () => {
                      form.reset()
                      setLines([])
                    },
                  )
                })}
              >
                <label>
                  Nom
                  <input required name="name" />
                </label>
                <div className="w-fields">
                  <label>
                    Parts
                    <input {...numeric} required name="servings" />
                  </label>
                  <label>
                    Poids final (g)
                    <input {...numeric} name="yield" />
                  </label>
                </div>
                <Lines data={data} lines={lines} change={setLines} foodOnly />
                <label>
                  Préparation
                  <textarea name="instructions" />
                </label>
                <button className="primary" disabled={!lines.length}>
                  Créer la recette
                </button>
              </form>
            </details>
          </div>
          <div className="lib-links">
            <button
              type="button"
              className="quiet"
              ref={compareButton}
              aria-label="Comparer les aliments"
              onClick={() => setView('compare')}
            >
              Comparer
            </button>
            {data.ciqualAvailable && (
              <button
                type="button"
                className="quiet"
                ref={catalogButton}
                aria-label="Consulter le catalogue CIQUAL"
                onClick={() => setView('ciqual')}
              >
                Catalogue CIQUAL
              </button>
            )}
          </div>
          {!empty && (
            <div className="lib-filters" role="group" aria-label="Filtrer la bibliothèque">
              {Object.entries(categories).map(([name, count]) => (
                <button
                  type="button"
                  key={name}
                  aria-pressed={category === name}
                  onClick={() => setCategory(name)}
                >
                  {name} <span>{count}</span>
                </button>
              ))}
            </div>
          )}
          <div className="lib-status">
            <p role="status" className={resultCount ? 'sr-only' : undefined}>
              {empty
                ? 'Votre bibliothèque est vide.'
                : !resultCount
                  ? `Aucun résultat ${category === 'Tout' ? 'dans votre bibliothèque' : 'dans cette catégorie'}.`
                  : `${resultCount} résultat${resultCount > 1 ? 's' : ''}`}
            </p>
            {(search || category !== 'Tout') && (
              <button
                className="quiet"
                type="button"
                onClick={() => {
                  setSearch('')
                  setCategory('Tout')
                  searchField.current?.focus()
                }}
              >
                Effacer les filtres
              </button>
            )}
          </div>
          {barcode && !knownBarcode && (
            <button
              type="button"
              onClick={() => {
                if (!foodForm.current || !barcodeField.current) return
                foodForm.current.open = true
                barcodeField.current.value = barcode
                foodName.current?.focus()
              }}
            >
              Créer un aliment avec ce code-barres
            </button>
          )}
        </section>
        <section className="lib-results">
          {show('Favoris') && !!favorites.length && <h2>Favoris</h2>}
          {show('Favoris') &&
            favorites.map((f) => (
              <div key={f.id}>
                <strong>{f.name}</strong>
                <p>{composition(data, f.lines)}</p>
              </div>
            ))}
          {show('Recettes') && !!recipes.length && <h2>Recettes</h2>}
          {show('Recettes') &&
            recipes.map((r) => (
              <details key={r.id}>
                <summary>
                  {r.name} · {r.servings} part{Number(r.servings) > 1 ? 's' : ''}
                </summary>
                <p>{composition(data, r.lines)}</p>
                {inactive.has(`recipe:${r.id}`) && (
                  <p>
                    Ingrédients retirés : créez une recette avec les fiches actives pour l’ajouter à un
                    nouveau repas.
                  </p>
                )}
                <p>{r.instructions}</p>
                <LibraryPhoto kind="recipe" id={r.id} name={r.name} />
              </details>
            ))}
          {show('Aliments') && !!foods.length && <FoodHeading title="Aliments" />}
          {show('Aliments') &&
            foods.map((food) => <FoodCard key={`${food.id}:${food.version}`} food={food} run={run} />)}
          {show('Aliments') && !!archived.length && (
            <details>
              <summary>Aliments archivés</summary>
              <FoodHeading title="Archives" />
              {archived.map((food) => (
                <FoodCard key={food.id} food={food} run={run} />
              ))}
            </details>
          )}
        </section>
      </div>
    </>
  )
}
