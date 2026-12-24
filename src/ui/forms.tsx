import { Select, Choice } from './select'
import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type Ref } from 'react'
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
  type JournalEntry,
  type Profile,
  type Workspace,
  type Line,
  type Values,
} from '../contracts'
import { findCiqual } from '../functions'
import { composition, decimal, labels, list, numeric, pretty, submit, unit, type Run } from './common'
import { LibraryPhoto } from './library-media'
import { clean, Lines } from './meals'
import { AssistedTargets } from './targets'
import { TrainingActivities } from './training'

type Context = { data: Workspace; run: Run; date: string; profile: Profile }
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
  return (
    <div className={mine ? 'w-first' : 'w-split'}>
      <section className="w-stack">
        <h2>{mine ? 'Mon premier profil' : 'Profils du foyer'}</h2>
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
        {self && (!self.archived || self.healthJournal !== 'disabled') && (
          <HealthJournalSettings key={self.id} profile={self} run={run} />
        )}
      </section>
      {profile && (
        <section className="w-panel w-stack">
          <h2>Objectifs de {profile.name}</h2>
          {profile.targetProvenance?.mode === 'assisted' && (
            <p>
              Dernière version applicable : proposition assistée confirmée (
              {profile.targetProvenance.weightSource === 'journal'
                ? 'poids issu du journal'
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
            {nutrients.map((n) => (
              <div className="w-bounds" key={n}>
                <strong>
                  {labels[n]} ({unit(n)})
                </strong>
                {(['low', 'high'] as const).map((b) => (
                  <label key={b}>
                    {b === 'low' ? 'Min.' : 'Max.'}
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
            <label>
              Restrictions strictes, séparées par une virgule
              <input name="restrictions" defaultValue={profile.restrictions.join(', ')} />
            </label>
            <button className="primary">Enregistrer les objectifs</button>
          </form>
          {profile.healthJournal !== 'unavailable' &&
            (data.summary?.closed ? (
              <p>
                Le bilan de ce jour est figé. Choisissez un jour ouvert pour calculer des objectifs assistés.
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
          <details>
            <summary>Supprimer mon profil</summary>
            <form
              className="w-stack"
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget,
                  fields = new FormData(form)
                run(
                  {
                    type: 'deleteProfile',
                    profileId: profile.id,
                    confirmation: String(fields.get('confirmation')),
                    password: String(fields.get('password')),
                  },
                  () => form.reset(),
                )
              }}
            >
              <p>La suppression de {profile.name} est définitive.</p>
              <label>
                Recopiez le nom du profil
                <input required name="confirmation" />
              </label>
              <label>
                Mot de passe
                <input required type="password" name="password" autoComplete="current-password" />
              </label>
              <button className="danger">Supprimer définitivement</button>
            </form>
          </details>
        </section>
      )}
    </div>
  )
}
function HealthJournalSettings({ profile, run }: { profile: Profile; run: Run }) {
  const queryClient = useQueryClient()
  const { id: profileId, healthJournal } = profile
  return (
    <section className="w-entry w-stack">
      <h3>Journal de santé · {profile.name}</h3>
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
            Notice {healthNoticeVersion} — Ce journal facultatif sert à suivre votre poids, votre sommeil,
            votre fatigue et votre stress au fil du temps. Toutes les saisies, y compris les notes, sont
            facultatives. Les personnes connectées à ce compte peuvent les consulter. N’y inscrivez pas de
            données de tiers. Vous pouvez retirer votre accord ici et supprimer les observations enregistrées.
          </p>
          <label className="w-check">
            <input name="healthAgreement" type="checkbox" required />
            J’accepte d’activer le journal de santé pour mon propre profil.
          </label>
          <button className="primary">Activer mon journal</button>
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

function FoodComposition({ food }: { food: Pick<Food, 'unit' | 'values'> }) {
  return (
    <p>
      Pour 100 {food.unit} :{' '}
      {nutrients.map((n) => `${labels[n]} ${food.values[n] ?? '—'} ${unit(n)}`).join(' · ')}
    </p>
  )
}

function CiqualCatalog({ foods, run }: { foods: FoodVersion[]; run: Run }) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState<{ number: number; result: CiqualPage }>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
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
    <details className="w-entry">
      <summary>Catalogue CIQUAL</summary>
      <div className="w-stack">
        <form
          className="w-stack"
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
          <button type="submit" disabled={!ready || pending}>
            Rechercher dans CIQUAL
          </button>
        </form>
        <p>Allergènes non renseignés : composition à vérifier. Aucune garantie d’absence de traces.</p>
        {pending && <p role="status">Recherche en cours…</p>}
        {error && <p role="alert">{error}</p>}
        {!pending && page && (
          <>
            <p role="status">
              {page.result.edition === null
                ? 'Aucune édition CIQUAL publiée.'
                : page.result.items.length
                  ? `Édition ${page.result.edition} · Page ${page.number}`
                  : 'Aucun résultat dans CIQUAL.'}
            </p>
            {page.result.items.map((food) => (
              <details key={food.id}>
                <summary>
                  {food.name} · {food.state}
                </summary>
                <p>{food.aisle}</p>
                <FoodComposition food={food} />
                <button
                  type="button"
                  disabled={copied.has(food.id)}
                  onClick={() => run({ type: 'copyCiqual', catalogId: food.id })}
                >
                  {copied.get(food.id) === 'archived'
                    ? 'Copie privée archivée'
                    : copied.has(food.id)
                      ? 'Copie déjà ajoutée'
                      : 'Ajouter une copie privée'}
                </button>
              </details>
            ))}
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
      </div>
    </details>
  )
}

function FoodForm({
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
      className="w-stack"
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
      <div className="w-fields">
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

function FoodCard({ food, run }: { food: FoodVersion; run: Run }) {
  const { provenance } = food
  const [editing, setEditing] = useState(false)
  return (
    <details>
      <summary>
        {food.name} · {food.state}
      </summary>
      {food.version > 1 && <p>Version {food.version}</p>}
      <FoodComposition food={food} />
      {provenance && (
        <p>
          {food.version > 1 ? 'Révision privée · origine CIQUAL' : 'CIQUAL'} · édition {provenance.edition} ·
          code {provenance.sourceCode} · {provenance.attribution} · {provenance.license}
        </p>
      )}
      {food.barcode && <p>Code-barres : {food.barcode}</p>}
      <p>
        Allergènes :{' '}
        {food.allergens === null ? 'composition à vérifier' : food.allergens.join(', ') || 'aucun déclaré'}
      </p>
      {food.status === 'active' && (
        <div className="w-stack">
          <LibraryPhoto kind="food" id={food.id} name={food.name} />
          <details
            onToggle={(event) => {
              if (event.currentTarget.open) setEditing(true)
            }}
          >
            <summary>Réviser cet aliment</summary>
            {editing && <FoodForm run={run} version={food} />}
          </details>
          <button
            type="button"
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
    </details>
  )
}

export function Library({ data, run }: { data: Workspace; run: Run }) {
  const [search, setSearch] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const foodForm = useRef<HTMLDetailsElement>(null)
  const barcodeField = useRef<HTMLInputElement>(null)
  const foodName = useRef<HTMLInputElement>(null)
  const term = foldFoodSearch(search)
  const matches = (s: string) => foldFoodSearch(s).includes(term)
  const barcode = /^[0-9]{1,32}$/.test(search.trim()) ? search.trim() : null
  const active = data.foods.filter((f) => f.status === 'active')
  const knownBarcode = barcode && active.some((f) => f.barcode === barcode)
  const matchesFood = (f: FoodVersion) => matches([f.name, f.barcode, f.aisle, f.state].join(' '))
  const foods = active.filter(matchesFood)
  const archived = data.foods.filter((f) => f.status === 'archived' && matchesFood(f))
  if (knownBarcode) foods.sort((a, b) => Number(b.barcode === barcode) - Number(a.barcode === barcode))
  const inactive = inactiveCompositionRefs(data.foods, data.recipes)
  const recipes = data.recipes.filter((r) => matches(r.name))
  const favorites = data.favorites.filter((f) => matches(f.name))
  return (
    <div className="w-split">
      <section className="w-stack">
        <label>
          Rechercher dans vos aliments, recettes et favoris
          <input
            type="search"
            placeholder="Nom, rayon ou code-barres"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="w-shortcuts">
          <a href="#creer">Ajouter un aliment ou une recette</a>
        </div>
        <CiqualCatalog foods={data.foods} run={run} />
        {!foods.length && !archived.length && !recipes.length && !favorites.length && (
          <p>Aucun résultat dans votre bibliothèque.</p>
        )}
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
        {!!favorites.length && <h2>Favoris</h2>}
        {favorites.map((f) => (
          <div key={f.id}>
            <strong>{f.name}</strong>
            <p>{composition(data, f.lines)}</p>
          </div>
        ))}
        {!!recipes.length && <h2>Recettes</h2>}
        {recipes.map((r) => (
          <details key={r.id}>
            <summary>
              {r.name} · {r.servings} part(s)
            </summary>
            <p>{composition(data, r.lines)}</p>
            {inactive.has(`recipe:${r.id}`) && (
              <p>
                Ingrédients retirés : créez une recette avec les fiches actives pour l’ajouter à un nouveau
                repas.
              </p>
            )}
            <p>{r.instructions}</p>
            <LibraryPhoto kind="recipe" id={r.id} name={r.name} />
          </details>
        ))}
        {!!foods.length && <h2>Aliments</h2>}
        {foods.map((food) => (
          <FoodCard key={food.id} food={food} run={run} />
        ))}
        {!!archived.length && (
          <details className="w-entry">
            <summary>Aliments archivés</summary>
            {archived.map((food) => (
              <FoodCard key={food.id} food={food} run={run} />
            ))}
          </details>
        )}
      </section>
      <section className="w-panel w-stack">
        <h2 id="creer" tabIndex={-1}>
          Enrichir la bibliothèque
        </h2>
        <details ref={foodForm}>
          <summary>Nouvel aliment</summary>
          <FoodForm run={run} nameRef={foodName} barcodeRef={barcodeField} />
        </details>
        <details>
          <summary>Nouvelle recette</summary>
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
      </section>
    </div>
  )
}
export function Activities({ journal, ...context }: Context & { journal: boolean }) {
  return journal ? <JournalActivities {...context} /> : <TrainingActivities {...context} />
}

function JournalActivities({ data, profile, date, run }: Context) {
  const profileId = profile.id
  if (profile.healthJournal !== 'enabled') {
    return (
      <p>
        {profile.healthJournal === 'unavailable'
          ? 'Le journal de santé est réservé à votre propre profil.'
          : 'Vous pouvez activer le journal de santé dans les Réglages.'}
      </p>
    )
  }
  const records = data.journal.filter((entry) => entry.date === date && entry.profileId === profileId)
  const optional = ['sleep', 'fatigue', 'stress'] as const
  return (
    <div className="w-split">
      <section className="w-stack">
        <h2>
          {profile.name} · {pretty(date)}
        </h2>
        {records.length ? (
          records.map((r) => (
            <div key={r.id} className="w-entry">
              <p>
                Poids {r.weight ?? '—'} kg · Sommeil {r.sleep ?? '—'} min · Fatigue {r.fatigue ?? '—'} ·
                Stress {r.stress ?? '—'}
              </p>
              <p>{r.note}</p>
            </div>
          ))
        ) : (
          <p>Aucune observation ce jour.</p>
        )}
      </section>
      <section className="w-panel w-stack">
        <form
          className="w-stack"
          onSubmit={submit((get, form) => {
            const entry: JournalEntry = { date, profileId }
            for (const field of optional) if (get(field)) entry[field] = Number(get(field))
            if (get('weight')) entry.weight = decimal(get('weight'))
            if (get('note')) entry.note = get('note')
            run({ type: 'journal', entry }, () => form.reset())
          })}
        >
          <h2>Nouvelle observation</h2>
          <div className="w-fields">
            <label>
              Poids (kg)
              <input {...numeric} name="weight" />
            </label>
            <label>
              Sommeil (min)
              <input type="number" min="0" max="1440" name="sleep" />
            </label>
            <label>
              Fatigue sur 10
              <input type="number" min="0" max="10" name="fatigue" />
            </label>
            <label>
              Stress sur 10
              <input type="number" min="0" max="10" name="stress" />
            </label>
          </div>
          <label>
            Note
            <textarea name="note" maxLength={4000} />
          </label>
          <button className="primary">Enregistrer dans le journal</button>
        </form>
      </section>
    </div>
  )
}
