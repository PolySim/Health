import { useRef, useState } from 'react'
import { nutrients, type Line, type Recipe, type Workspace } from '../contracts'
import { calculate } from '../nutrition'
import { decimal, fmt, labels, numeric, submit, title, unit, type Run } from './common'
import { LibraryPhoto } from './library-media'
import { clean, Lines, MealName, valid } from './meals'

type Props = { data: Workspace; run: Run }

export function RecipeForm({ data, run, recipe, close }: Props & { recipe?: Recipe; close?: () => void }) {
  const [name, setName] = useState(recipe?.name ?? '')
  const [lines, setLines] = useState<Line[]>(recipe?.lines ?? [])
  const retired = lines.some((line) => !data.foods.some((f) => f.id === line.ref && f.status === 'active'))
  return (
    <form
      className="w-stack recipe-form"
      aria-label={recipe ? 'Modifier la recette' : 'Nouvelle recette'}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          close &&
          !event.currentTarget.querySelector('[aria-expanded="true"]')
        ) {
          event.preventDefault()
          close()
        }
      }}
      onSubmit={submit((get, form) => {
        run(
          {
            type: 'recipe',
            ...(recipe && { previousId: recipe.id }),
            recipe: {
              name: get('name'),
              servings: decimal(get('servings')),
              instructions: get('instructions'),
              lines: clean(lines),
              ...(get('yield') ? { yieldG: decimal(get('yield')) } : {}),
            },
          },
          () => {
            if (close) return close()
            form.reset()
            setName('')
            setLines([])
          },
        )
      })}
    >
      <MealName label="Nom" value={name} change={setName} editing={!!recipe} />
      <div className="w-fields">
        <label>
          Parts
          <input {...numeric} required name="servings" defaultValue={recipe?.servings} />
        </label>
        <label>
          Poids final (g)
          <input {...numeric} name="yield" defaultValue={recipe?.yieldG} />
        </label>
      </div>
      <h3>Ingrédients</h3>
      {retired && <p role="alert">Remplacez ou retirez les ingrédients dont la fiche n’est plus active.</p>}
      <Lines data={data} lines={lines} change={setLines} foodOnly />
      <label>
        Préparation
        <textarea name="instructions" rows={4} defaultValue={recipe?.instructions} />
      </label>
      {recipe && <p>Les repas déjà enregistrés garderont la version précédente.</p>}
      <div className="w-row">
        <button className="primary" disabled={!valid(lines) || retired || !name.trim()}>
          {recipe ? 'Enregistrer les modifications' : 'Créer la recette'}
        </button>
        {close && (
          <button type="button" className="quiet" onClick={close}>
            Annuler
          </button>
        )}
      </div>
    </form>
  )
}

function RecipeDetails({ recipe, data }: { recipe: Recipe; data: Workspace }) {
  const total = calculate([{ kind: 'recipe', ref: recipe.id, quantity: '1', unit: 'part' }], data.foods, [
    recipe,
  ])
  return (
    <div className="recipe-sheet">
      <div>
        <h3>Ingrédients{recipe.yieldG && ` · ${fmt(recipe.yieldG)} g après préparation`}</h3>
        <ul className="w-prep">
          {recipe.lines.map((line, index) => (
            <li key={index}>
              <span>{title(data, line) ?? 'Référence indisponible'}</span>
              <strong>
                {fmt(line.quantity, 9)} {line.unit}
              </strong>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3>
          Apports par part
          {recipe.yieldG && ` · ${fmt(String(Number(recipe.yieldG) / Number(recipe.servings)), 1)} g`}
        </h3>
        <dl className="w-macros">
          {nutrients.map((n) => (
            <div key={n}>
              <dt>{labels[n]}</dt>
              <dd>
                {total.values[n] == null
                  ? '—'
                  : `${fmt(total.values[n], n === 'kcal' ? 0 : 1)} ${unit(n)}${total.incomplete.includes(n) ? ' (partiel)' : ''}`}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {recipe.instructions && (
        <div className="recipe-method">
          <h3>Préparation</h3>
          <p>{recipe.instructions}</p>
        </div>
      )}
    </div>
  )
}

export function RecipeCard({
  recipe,
  data,
  run,
  inactive,
  fallback,
}: Props & {
  recipe: Recipe
  inactive: boolean
  fallback: () => void
}) {
  const [editing, setEditing] = useState<Recipe>()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setEditing(undefined)
    requestAnimationFrame(() => {
      if (trigger.current) trigger.current.focus()
      else fallback()
    })
  }
  return (
    <details
      className="lib-recipe"
      onToggle={(event) => {
        if (event.target === event.currentTarget) setOpen(event.currentTarget.open)
      }}
    >
      <summary>
        {recipe.name} · {fmt(recipe.servings)} part{Number(recipe.servings) > 1 ? 's' : ''}
      </summary>
      {editing ? (
        <RecipeForm data={data} run={run} recipe={editing} close={close} />
      ) : (
        <>
          {open && <RecipeDetails data={data} recipe={recipe} />}
          {inactive && (
            <p>Remplacez les ingrédients retirés avant d’ajouter cette recette à un nouveau repas.</p>
          )}
          <div className="w-row">
            <button type="button" ref={trigger} onClick={() => setEditing(recipe)}>
              Modifier la recette
            </button>
            <LibraryPhoto kind="recipe" id={recipe.photoId ?? recipe.id} name={recipe.name} />
          </div>
        </>
      )}
    </details>
  )
}
