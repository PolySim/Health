import { Select, Choice } from './select'
import { DateField } from './date-field'
import { useEffect, useId, useRef, useState } from 'react'
import { Check, CookingPot, Plus, Trash2 } from 'lucide-react'
import {
  inactiveCompositionRefs,
  lineRef,
  type Draft,
  type Feedback,
  type Line,
  type Meal,
  type Profile,
  type Workspace,
} from '../contracts'
import { amount, composition, decimal, fmt, numeric, submit, title, type Run } from './common'
import { portionGrams, portionsFromGrams, practicalPortion } from '../food-portions'

export function MealName({
  label,
  value,
  change,
  editing = false,
}: {
  label: string
  value: string
  change: (name: string) => void
  editing?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editing) input.current?.focus()
  }, [editing])
  return (
    <div className="meal-name">
      <label>
        {label}
        <input ref={input} name="name" required value={value} onChange={(e) => change(e.target.value)} />
      </label>
      <div role="group" aria-label="Suggestions de noms">
        {['Petit déjeuner', 'Déjeuner', 'Goûter', 'Dîner', 'Collation'].map((name) => (
          <button
            key={name}
            type="button"
            className="quiet"
            onClick={() => {
              change(name)
              input.current?.focus()
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  )
}

type EntryLine = Line & { portionG?: number | undefined; originalGrams?: string | undefined }
type Editor = {
  data: Workspace
  lines: EntryLine[]
  change: (lines: EntryLine[]) => void
  foodOnly?: boolean
}
export function Lines({ data, lines, change, foodOnly }: Editor) {
  const group = useRef<HTMLDivElement>(null)
  const equivalenceId = useId()
  function focusLine(index: number) {
    requestAnimationFrame(() => {
      const quantity = group.current?.querySelectorAll<HTMLInputElement>('.w-line input[aria-invalid]')[index]
      if (quantity) {
        quantity.focus()
        quantity.select()
      } else group.current?.querySelector<HTMLButtonElement>(':scope > .c-select button')?.focus()
    })
  }
  const inactive = inactiveCompositionRefs(data.foods, data.recipes)
  const options = [
    ...data.foods
      .filter((f) => f.status === 'active')
      .map((f) => ({
        kind: 'food' as const,
        ref: f.id,
        unit: f.unit,
        quantity: '100',
        label: `${f.name} (${f.state})`,
      })),
    ...(foodOnly
      ? []
      : data.recipes
          .filter((r) => !inactive.has(`recipe:${r.id}`))
          .map((r) => ({
            kind: 'recipe' as const,
            ref: r.id,
            unit: 'part' as const,
            quantity: '1',
            label: r.name,
          }))),
  ]
  function choose(index: number, ref: string) {
    const option = options.find((o) => o.ref === ref)
    if (!option) return
    const { kind, unit, quantity } = option
    const next = lines.slice()
    const food = kind === 'food' ? data.foods.find((f) => f.id === ref) : undefined
    const portion = food && practicalPortion(food)
    next[index] = portion
      ? { kind, ref, unit, quantity: '1', portionG: portion.grams }
      : { kind, ref, unit, quantity }
    change(next)
    focusLine(index)
  }
  return (
    <div className="w-stack entry-lines" ref={group}>
      {lines.map((l, i) => {
        const name = title(data, l) ?? 'Ingrédient'
        const update = (patch: Partial<EntryLine>) =>
          change(lines.map((item, k) => (k === i ? { ...item, ...patch } : item)))
        const food = l.kind === 'food' ? data.foods.find((f) => f.id === l.ref) : undefined
        const portion = food && practicalPortion(food)
        const equivalent = `${equivalenceId}-${i}`
        const unknown =
          l.kind === 'food'
            ? food?.allergens == null
            : data.recipes
                .find((r) => r.id === l.ref)
                ?.lines.some(
                  (ingredient) => data.foods.find((f) => f.id === ingredient.ref)?.allergens == null,
                )
        return (
          <div key={i} className="w-line">
            <Select
              aria-label={`Ingrédient ${i + 1}`}
              value={l.ref}
              onValueChange={(nextValue) => choose(i, nextValue)}
            >
              {!options.some((o) => o.kind === l.kind && o.ref === l.ref) && (
                <Choice value={l.ref} disabled>
                  {name} · fiche conservée
                </Choice>
              )}
              {options.map((o) => (
                <Choice key={o.ref} value={o.ref}>
                  {o.label}
                </Choice>
              ))}
            </Select>
            <input
              {...numeric}
              required
              aria-invalid={!positive(l)}
              aria-label={`Quantité de ${name}`}
              aria-describedby={portion ? equivalent : undefined}
              value={l.quantity}
              onChange={(e) => update({ quantity: e.target.value, originalGrams: undefined })}
            />
            {portion ? (
              <Select
                aria-label={`Unité de ${name}`}
                value={l.portionG ? 'portion' : 'g'}
                onValueChange={(nextUnit) => {
                  if (nextUnit === 'g') {
                    update({
                      quantity: positive(l) ? entryQuantity(l) : l.quantity,
                      portionG: undefined,
                      originalGrams: undefined,
                    })
                  } else {
                    const grams = positive(l) ? entryQuantity(l) : undefined
                    update({
                      quantity: grams ? portionsFromGrams(grams, portion.grams) : l.quantity,
                      portionG: portion.grams,
                      originalGrams: grams,
                    })
                  }
                }}
              >
                <Choice value="portion">{portion.label}</Choice>
                <Choice value="g">g</Choice>
              </Select>
            ) : l.kind === 'recipe' && data.recipes.find((r) => r.id === l.ref)?.yieldG ? (
              <Select
                aria-label={`Unité de ${name}`}
                value={l.unit}
                onValueChange={(nextValue) => update({ unit: nextValue === 'g' ? 'g' : 'part' })}
              >
                <Choice value="part">part</Choice>
                <Choice value="g">g</Choice>
              </Select>
            ) : (
              l.unit
            )}
            <button
              className="quiet"
              type="button"
              aria-label={`Retirer ${name}`}
              onClick={() => {
                change(lines.filter((_, k) => k !== i))
                focusLine(i)
              }}
            >
              <Trash2 />
            </button>
            {portion && (
              <small id={equivalent}>
                {positive(l) && l.portionG ? `≈ ${fmt(entryQuantity(l))} g · ` : ''}1 {portion.label} ≈{' '}
                {portion.grams} g
              </small>
            )}
            {!positive(l) && (
              <small className="w-quantity-error">Saisissez une quantité valide, supérieure à zéro.</small>
            )}
            {unknown && <small>Allergènes : composition à vérifier</small>}
          </div>
        )
      })}
      <Select
        aria-label="Ajouter un ingrédient"
        value=""
        disabled={!options.length}
        onValueChange={(nextValue) => choose(lines.length, nextValue)}
      >
        <Choice value="" disabled>
          {options.length ? 'Ajouter un ingrédient…' : 'Créez un aliment dans la bibliothèque'}
        </Choice>
        {options.map((o) => (
          <Choice value={o.ref} key={o.ref}>
            {o.label}
          </Choice>
        ))}
      </Select>
    </div>
  )
}
const entryQuantity = (line: EntryLine) =>
  line.originalGrams ?? (line.portionG ? portionGrams(line.quantity, line.portionG) : decimal(line.quantity))
export const clean = (lines: EntryLine[]): Line[] =>
  lines.map((line) => ({ kind: line.kind, ref: line.ref, unit: line.unit, quantity: entryQuantity(line) }))
const positive = (line: EntryLine) => {
  const pattern = /^\d{1,12}([.,]\d{1,9})?$/
  return (
    (line.originalGrams !== undefined || pattern.test(line.quantity)) &&
    pattern.test(entryQuantity(line)) &&
    /[1-9]/.test(entryQuantity(line))
  )
}
export const valid = (lines: Line[]) => lines.length > 0 && lines.every(positive)
function combined(draft: Draft) {
  const items = new Map<string, Line>()
  for (const l of clean(draft.portions.flatMap((p) => p.lines))) {
    const key = l.ref + l.unit
    items.set(key, {
      ...l,
      quantity: String(Number(items.get(key)?.quantity ?? 0) + Number(decimal(l.quantity))),
    })
  }
  return [...items.values()]
}

type Setup = {
  data: Workspace
  profile: Profile
  date: string
  run: Run
  finish: (draft: Draft) => void
  source?: Meal
  actual?: boolean
}
export function Planner({ data, profile, date, run, finish, source, actual }: Setup) {
  const people = data.profiles.filter((p) => !p.archived)
  const initial = source ? (actual ? source.actual : source.plan) : []
  const [draft, setDraft] = useState<Draft>({
    name: source?.name ?? 'Dîner',
    time: source?.time ?? '19:00',
    date,
    allowExisting: false,
    portions: [{ profileId: profile.id, lines: initial }],
    ...(source
      ? { source: { id: source.id, version: source.version, phase: actual ? 'actual' : 'plan' } }
      : {}),
  })
  const [active, setActive] = useState(profile.id)
  const [preview, setPreview] = useState<{ draft: Draft; feedback: Feedback; key: string }>()
  const editor = useRef<HTMLDivElement>(null)
  const feedback = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (preview) feedback.current?.focus()
  }, [preview])
  function editPortion(id: string) {
    setActive(id)
    requestAnimationFrame(() => {
      const target =
        editor.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]') ??
        editor.current?.querySelector<HTMLElement>('.w-line input, .w-stack > .c-select button:enabled')
      if (target) target.focus()
      else {
        const form = document.querySelector<HTMLDetailsElement>('#premier-aliment')
        if (form) {
          form.open = true
          form.querySelector('input')?.focus()
        }
      }
    })
  }
  const current = draft.portions.find((p) => p.profileId === active)!
  const preset = data.favorites.find((f) => f.id === draft.favoriteId)
  const person = (id: string) => people.find((p) => p.id === id)
  const ready = draft.portions.every((p) => valid(p.lines) && person(p.profileId))
  const inactive = inactiveCompositionRefs(data.foods, data.recipes)
  const canSaveFavorite =
    ready && draft.portions.every((p) => p.lines.every((line) => !inactive.has(lineRef(line))))
  const patch = (changes: Partial<Draft>) => {
    setDraft({ ...draft, ...changes })
    setPreview(undefined)
  }
  function toggle(id: string, checked: boolean) {
    const portions = checked
      ? [...draft.portions, { profileId: id, lines: preset?.presets[id] ?? current.lines }]
      : draft.portions.filter((p) => p.profileId !== id)
    patch({ portions })
    setActive(checked ? id : portions[0]!.profileId)
  }
  function occurrences(count: number) {
    if (count > 1) patch({ repeat: { count, days: draft.repeat?.days ?? 7 } })
    else {
      const next = { ...draft }
      delete next.repeat
      setDraft(next)
      setPreview(undefined)
    }
  }
  const direct = useRef<{ signature: string; key: string } | undefined>(undefined)
  const single = !draft.repeat && draft.portions.length === 1
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: person(current.profileId)?.timezone ?? profile.timezone,
  }).format(new Date())
  const consumed = draft.date <= today
  function normalizedDraft() {
    return { ...draft, portions: draft.portions.map((p) => ({ ...p, lines: clean(p.lines) })) }
  }
  function saveDirect() {
    const normalized = normalizedDraft()
    const signature = JSON.stringify([normalized, consumed])
    if (direct.current?.signature !== signature) direct.current = { signature, key: crypto.randomUUID() }
    run(
      {
        type: 'plan',
        draft: normalized,
        key: direct.current.key,
        ...(consumed ? { consumed: true as const } : {}),
      },
      () => finish(normalized),
    )
  }
  function review() {
    const normalized = normalizedDraft()
    run({ type: 'preview', draft: normalized }, (feedback) =>
      setPreview({ feedback, draft: normalized, key: crypto.randomUUID() }),
    )
  }
  const conflicts = preview?.feedback.conflicts ?? []
  return (
    <form
      className="w-split w-planner entry-sheet"
      onInput={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.closest('.c-date')) setPreview(undefined)
      }}
      onSubmit={submit(() => {
        if (ready && !preview) review()
      })}
    >
      <section className="w-stack">
        <div className="w-between">
          <h2>Menu et horaire</h2>
          <div className="w-shortcuts">
            <a href="#preparation">À préparer</a>
          </div>
        </div>
        {!!data.favorites.length && (
          <label>
            Repas favori
            <Select
              value={draft.favoriteId ?? ''}
              onValueChange={(nextValue) => {
                const f = data.favorites.find((x) => x.id === nextValue)
                const next = { ...draft }
                delete next.source
                delete next.favoriteId
                if (f) {
                  next.name = f.name
                  next.favoriteId = f.id
                }
                next.portions = draft.portions.map((p) => ({
                  ...p,
                  lines: f ? (f.presets[p.profileId] ?? f.lines) : [],
                }))
                setDraft(next)
                setPreview(undefined)
              }}
            >
              <Choice value="">Composition libre</Choice>
              {data.favorites.map((f) => (
                <Choice key={f.id} value={f.id}>
                  {f.name}
                </Choice>
              ))}
            </Select>
          </label>
        )}
        <MealName label="Nom du repas" value={draft.name} change={(name) => patch({ name })} />
        <div className="w-fields">
          <label>
            Date du repas
            <DateField
              required
              value={draft.date}
              onValueChange={(nextValue) => patch({ date: nextValue })}
            />
          </label>
          <label>
            Heure
            <input
              type="time"
              required
              value={draft.time}
              onChange={(e) => patch({ time: e.target.value })}
            />
          </label>
        </div>
        <details>
          <summary>
            Répétition{draft.repeat && ` · ${draft.repeat.count} repas, tous les ${draft.repeat.days} j`}
          </summary>
          <div className="w-fields">
            <label>
              Occurrences
              <input
                type="number"
                min="1"
                value={draft.repeat?.count ?? 1}
                onChange={(e) => occurrences(Number(e.target.value))}
              />
            </label>
            {draft.repeat && (
              <label>
                Intervalle (jours)
                <input
                  required
                  type="number"
                  min="1"
                  value={draft.repeat.days}
                  onChange={(e) =>
                    patch({ repeat: { count: draft.repeat!.count, days: Number(e.target.value) } })
                  }
                />
              </label>
            )}
          </div>
        </details>
        {people.length > 1 && (
          <>
            <h2 className="w-entry">Pour qui ?</h2>
            <div className="w-row">
              {people.map((p) => {
                const selected = draft.portions.some((x) => x.profileId === p.id)
                return (
                  <label className="w-check" key={p.id}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={selected && draft.portions.length === 1}
                      onChange={(e) => toggle(p.id, e.target.checked)}
                    />
                    {p.name}
                  </label>
                )
              })}
            </div>
          </>
        )}
        <div className="w-stack" ref={editor}>
          {draft.portions.length === 1 ? (
            <h3 className="w-entry">Portion de {person(active)?.name}</h3>
          ) : (
            <div className="w-row w-portions" role="group" aria-label="Portion à modifier">
              {draft.portions.map((p) => (
                <button
                  type="button"
                  key={p.profileId}
                  aria-pressed={active === p.profileId}
                  onClick={() => setActive(p.profileId)}
                >
                  Portion de {person(p.profileId)?.name}
                  <span>
                    {valid(p.lines)
                      ? `${p.lines.length} ingrédient${p.lines.length > 1 ? 's' : ''}`
                      : 'À compléter'}
                  </span>
                </button>
              ))}
            </div>
          )}
          {!!person(active)?.restrictions.length && (
            <p className="w-warning">Restrictions : {person(active)?.restrictions.join(', ')}</p>
          )}
          <Lines
            data={data}
            lines={current.lines}
            change={(lines) =>
              patch({ portions: draft.portions.map((p) => (p === current ? { ...p, lines } : p)) })
            }
          />
        </div>
      </section>
      <section className="w-panel w-stack">
        <div className="w-between">
          <h2 id="preparation" tabIndex={-1}>
            À préparer
          </h2>
          <strong>{draft.time}</strong>
        </div>
        {ready && (
          <ul className="w-prep">
            {combined(draft).map((line) => (
              <li key={line.ref + line.unit}>
                <span>{title(data, line) ?? 'Référence indisponible'}</span>
                <strong>
                  {fmt(line.quantity)} {line.unit}
                </strong>
              </li>
            ))}
          </ul>
        )}
        {draft.portions.map((p) => {
          const total = preview?.feedback.totals?.find((t) => t.profileId === p.profileId)?.total
          return (
            <div className="w-entry" key={p.profileId}>
              <div className="w-between">
                <strong>{person(p.profileId)?.name}</strong>
                <button type="button" className="quiet" onClick={() => editPortion(p.profileId)}>
                  {valid(p.lines)
                    ? 'Modifier'
                    : p.lines.length
                      ? 'Corriger la quantité'
                      : data.foods.some((food) => food.status === 'active')
                        ? 'Ajouter un ingrédient'
                        : 'Créer un aliment'}
                </button>
              </div>
              {valid(p.lines) && draft.portions.length > 1 && <p>{composition(data, clean(p.lines))}</p>}
              {total && (
                <dl className="w-macros">
                  <div>
                    <dt>Énergie</dt>
                    <dd>{amount(total, 'kcal')} kcal</dd>
                  </div>
                  <div>
                    <dt>Protéines</dt>
                    <dd>{amount(total, 'protein')} g</dd>
                  </div>
                  <div>
                    <dt>Glucides</dt>
                    <dd>{amount(total, 'carbs')} g</dd>
                  </div>
                  <div>
                    <dt>Lipides</dt>
                    <dd>{amount(total, 'fat')} g</dd>
                  </div>
                </dl>
              )}
            </div>
          )
        })}
        {preview && (
          <p role="status" tabIndex={-1} ref={feedback}>
            {preview.feedback.message}
          </p>
        )}
        {conflicts.map((c, i) => (
          <p role="alert" key={i}>
            {c}
          </p>
        ))}
        {(conflicts.length > 0 || draft.allowExisting) && (
          <label className="w-check">
            <input
              type="checkbox"
              checked={draft.allowExisting}
              onChange={(e) => patch({ allowExisting: e.target.checked })}
            />
            Ajouter aux repas existants sans les remplacer
          </label>
        )}
        {single && (!preview || consumed) && (
          <button
            type="button"
            className="primary"
            disabled={!ready || !!conflicts.length}
            onClick={(event) => {
              if (event.currentTarget.form?.reportValidity()) saveDirect()
            }}
          >
            {consumed ? 'Enregistrer comme consommé' : 'Planifier le repas'}
          </button>
        )}
        {!preview ? (
          <button disabled={!ready} className={single ? '' : 'primary'}>
            Prévisualiser
          </button>
        ) : (
          <>
            <button
              type="button"
              className={single && consumed ? '' : 'primary'}
              disabled={!ready || (!!conflicts.length && !draft.allowExisting)}
              onClick={(event) => {
                if (!event.currentTarget.form?.reportValidity()) return
                run({ type: 'plan', draft: preview.draft, key: preview.key }, () => finish(preview.draft))
              }}
            >
              Confirmer la planification
            </button>
            <button type="button" onClick={() => setPreview(undefined)}>
              Revoir l’aperçu
            </button>
          </>
        )}
        {canSaveFavorite && (
          <button
            type="button"
            onClick={() =>
              run({
                type: 'favorite',
                favorite: {
                  name: draft.name,
                  lines: clean(current.lines),
                  presets: Object.fromEntries(draft.portions.map((p) => [p.profileId, clean(p.lines)])),
                },
              })
            }
          >
            Enregistrer ces portions en favori
          </button>
        )}
      </section>
    </form>
  )
}

const status = { planned: 'Prévu', done: 'Consommé', partial: 'Partiellement consommé', skipped: 'Ignoré' }
function DeclareLeftover({ meal, run }: { meal: Meal; run: Run }) {
  return (
    <details className="day-batch">
      <summary aria-label="Déclarer un lot cuisiné" title="Déclarer un lot cuisiné">
        <CookingPot aria-hidden="true" />
        <span>Déclarer un lot cuisiné</span>
      </summary>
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

export function Ingredients({ data, lines }: { data: Workspace; lines: Meal['plan'] }) {
  return (
    <ul className="day-ingredients">
      {lines.map((line, index) => (
        <li key={index}>
          <span>{title(data, line) ?? 'Référence indisponible'}</span>{' '}
          <span>
            {fmt(line.quantity)} {line.unit}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function DayMeal({
  data,
  meal,
  run,
  copy,
}: {
  data: Workspace
  run: Run
  meal: Meal
  copy: (meal: Meal, actual: boolean) => void
}) {
  const actual = !!meal.actual.length
  const items = actual ? meal.actual : meal.plan
  const [lines, setLines] = useState(items)
  const [editing, setEditing] = useState(false)
  const planned = meal.status === 'planned'
  const ref = { id: meal.id, version: meal.version }
  const record = (status: Meal['status'], entries: Meal['plan']) =>
    run({ type: 'actual', ...ref, status, lines: clean(entries) }, () => setEditing(false))
  return (
    <article className="w-entry w-stack w-meal daily-meal" data-state={meal.status}>
      <div className="w-row">
        <time dateTime={`${meal.date}T${meal.time}`}>{meal.time.slice(0, 5)}</time>
        <h3>{meal.name}</h3>
        <span>{status[meal.status]}</span>
      </div>
      {!editing && <Ingredients data={data} lines={items} />}
      <div className="w-row day-actions">
        {!editing && planned && (
          <button className="primary" onClick={() => record('done', meal.plan)}>
            <Check aria-hidden="true" />
            Marquer comme consommé
          </button>
        )}
        <button
          className="quiet"
          aria-expanded={editing}
          onClick={() => {
            if (editing) setLines(items)
            setEditing(!editing)
          }}
        >
          {editing ? 'Annuler' : 'Modifier les quantités'}
        </button>
        {!editing && (
          <div className="w-row day-secondary">
            <details>
              <summary>Copier, déplacer ou supprimer</summary>
              <div className="w-row">
                <button onClick={() => copy(meal, actual)}>
                  <Plus />
                  Copier le repas
                </button>
                {actual && composition(data, meal.plan) !== composition(data, meal.actual) && (
                  <button onClick={() => copy(meal, false)}>Copier les quantités initiales</button>
                )}
              </div>
              {planned && (
                <form
                  className="entry-reschedule"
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
                    <input name="time" required type="time" defaultValue={meal.time} />
                  </label>
                  <button>Déplacer</button>
                </form>
              )}
              <button
                className="danger"
                onClick={() => {
                  if (window.confirm(`Supprimer uniquement cette portion de ${meal.name} ?`))
                    run({ type: 'deleteMeal', ...ref })
                }}
              >
                Supprimer cette portion
              </button>
            </details>
            {actual && !data.leftovers.some((batch) => batch.sourceMealId === meal.id) && (
              <DeclareLeftover meal={meal} run={run} />
            )}
          </div>
        )}
      </div>
      {editing && (
        <div className="w-stack">
          <Lines data={data} lines={lines} change={setLines} />
          <div className="w-row">
            <button className="primary" disabled={!valid(lines)} onClick={() => record('done', lines)}>
              {meal.status === 'done' ? 'Enregistrer' : 'Enregistrer comme consommé'}
            </button>
            <button disabled={!valid(lines)} onClick={() => record('partial', lines)}>
              Partiellement consommé
            </button>
            <button onClick={() => record('skipped', [])}>Ignorer</button>
          </div>
        </div>
      )}
    </article>
  )
}
