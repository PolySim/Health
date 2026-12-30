import { Decimal } from 'decimal.js'
import {
  inactiveCompositionRefs,
  lineRef,
  nutrients,
  type Bounds,
  type Favorite,
  type Food,
  type FoodVersion,
  type Line,
  type Meal,
  type MealSuggestion,
  type Profile,
  type Recipe,
  type ShoppingItem,
  type Suggestions,
  type Summary,
  type Total,
  type WeeklyInsight,
} from '../contracts'
import { calculate, expand, score, suggestionFit, trend } from '../nutrition'

export type Catalog = { foods: FoodVersion[]; recipes: Recipe[] }
export type ShoppingState = { key: string; checked: boolean; stock: string }
const D = Decimal.clone({ precision: 80 })

export class WorkspaceError extends Error {}

export function requireAvailableComposition(
  lines: Line[],
  inactive: ReadonlySet<string>,
  snapshot: Line[] = [],
) {
  const retained = new Set(snapshot.map(lineRef))
  if (lines.some((line) => inactive.has(lineRef(line)) && !retained.has(lineRef(line)))) {
    throw new WorkspaceError(
      'Cette composition contient une ancienne fiche ou un aliment archivé. Choisissez un ingrédient actif.',
    )
  }
}

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
// Vocabulaire minimal explicite : un terme non interprétable n'autorise jamais un repas.
const allergens = [
  ['gluten', 'ble', 'seigle', 'orge', 'avoine', 'epeautre', 'kamut', 'cereales contenant du gluten'],
  ['crustace', 'crustaces', 'crevette', 'crevettes', 'crabe', 'homard', 'langouste'],
  ['oeuf', 'oeufs', 'egg', 'eggs'],
  ['poisson', 'poissons', 'thon', 'saumon', 'cabillaud', 'sardine', 'truite'],
  ['arachide', 'arachides', 'cacahuete', 'cacahuetes', 'peanut', 'peanuts'],
  ['soja', 'soya', 'soy', 'tofu', 'tempeh', 'edamame'],
  [
    'lait',
    'milk',
    'laitages',
    'produit laitier',
    'produits laitiers',
    'lactose',
    'beurre',
    'lactoserum',
    'fromage',
    'yaourt',
    'caseine',
  ],
  [
    'fruits a coque',
    'fruit a coque',
    'noix',
    'noisette',
    'noisettes',
    'amande',
    'amandes',
    'pecan',
    'cajou',
    'pistache',
    'pistaches',
    'macadamia',
  ],
  ['celeri'],
  ['moutarde'],
  ['sesame'],
  ['sulfite', 'sulfites', 'dioxyde de soufre'],
  ['lupin'],
  ['mollusque', 'mollusques', 'moule', 'moules', 'huitre', 'huitres', 'calamar'],
]

const allergenGroup = (text: string) => allergens.find((group) => group.includes(normalize(text)))

export function portionTotal(
  lines: Line[],
  catalog: Catalog,
  restrictions: string[] = [],
  suggestionName?: string,
) {
  try {
    const ingredients = expand(lines, catalog.foods, catalog.recipes)
    if (suggestionName !== undefined || restrictions.length) {
      const excluded = restrictions.map(allergenGroup)
      if (excluded.some((group) => group === undefined)) {
        throw new WorkspaceError('Restriction stricte non reconnue : compatibilité impossible à vérifier.')
      }
      const recipeRefs = new Set(lines.filter((line) => line.kind === 'recipe').map((line) => line.ref))
      const declared =
        suggestionName === undefined
          ? []
          : [
              suggestionName,
              ...catalog.recipes.filter((recipe) => recipeRefs.has(recipe.id)).map((recipe) => recipe.name),
            ]
      for (const { food } of ingredients) {
        if (food.allergens === null) {
          throw new WorkspaceError(
            restrictions.length
              ? 'Composition à vérifier : restriction stricte active.'
              : 'Composition à vérifier.',
          )
        }
        // Une déclaration libre non interprétable n’autorise pas une suggestion sous restriction.
        if (
          suggestionName !== undefined &&
          restrictions.length &&
          food.allergens.some((tag) => !allergenGroup(tag))
        ) {
          throw new WorkspaceError('Composition à vérifier.')
        }
        declared.push(food.name, ...food.allergens)
      }
      const names = declared.map((name) => ` ${normalize(name)} `)
      if (
        excluded.some((group) => group?.some((alias) => names.some((name) => name.includes(` ${alias} `))))
      ) {
        throw new WorkspaceError('Une portion est incompatible avec une restriction stricte.')
      }
    }
    return calculate(lines, catalog.foods, catalog.recipes)
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    throw new WorkspaceError('Composition invalide : vérifiez les références et les unités des ingrédients.')
  }
}

// Les quantités d'ingrédients suivent la précision nutritionnelle, distincte du
// décompte exact des parts dans PostgreSQL. Les références d'aliments sont immuables.
export function copyBatchIngredients(lines: Line[], catalog: Catalog): Line[] {
  return expand(lines, catalog.foods, catalog.recipes).map(({ food, quantity }) => ({
    kind: 'food',
    ref: food.id,
    unit: food.unit,
    quantity,
  }))
}

export function scaleBatchIngredients(ingredients: Line[], parts: string): Line[] {
  return ingredients.map((line) => ({ ...line, quantity: new D(line.quantity).times(parts).toString() }))
}

export function daily(
  date: string,
  meals: Meal[],
  catalog: Catalog,
  targets: Bounds,
  water: string | null,
  closed: boolean,
): Summary {
  // Les repas historiquement partiels contribuent par leur réel, jamais par leur prévu.
  const real = meals.flatMap((m) => (m.status === 'done' || m.status === 'partial' ? m.actual : []))
  const open = meals.flatMap((m) => (m.status === 'planned' ? m.plan : []))
  const actual = calculate(real, catalog.foods, catalog.recipes)
  return {
    date,
    planned: calculate(
      meals.flatMap((m) => m.plan),
      catalog.foods,
      catalog.recipes,
    ),
    actual,
    remaining: calculate(open, catalog.foods, catalog.recipes),
    projected: calculate([...real, ...open], catalog.foods, catalog.recipes),
    targets,
    water,
    closed,
    ...score(actual, water, targets, closed),
  }
}

export function weeklyInsight(history: Summary[], from: string, to: string): WeeklyInsight {
  const period = history.filter((day) => day.date >= from && day.date <= to)
  const notes = period.flatMap((day) => (day.closed && day.score !== null ? [day.score] : []))
  const warnings: WeeklyInsight['warnings'] = []
  const metrics = {} as WeeklyInsight['nutrients']
  for (const nutrient of nutrients) {
    const { direction, ...metric } = trend(period, nutrient, to)
    metrics[nutrient] = metric
    if (metric.eligibleDays < 5) warnings.push({ nutrient, kind: 'insufficient-data' })
    else if (direction)
      warnings.push({ nutrient, kind: direction === 'below' ? 'below-target' : 'above-target' })
  }
  return {
    from,
    to,
    warnings,
    nutrients: metrics,
    eligibleDays: notes.length,
    averageScore: notes.length ? notes.reduce((sum, score) => sum + score, 0) / notes.length : null,
    days: period.map(({ date, closed, score, coverage }) => ({ date, closed, score, coverage })),
  }
}

export function mealSuggestions(
  summary: Summary,
  profile: Profile,
  catalog: Catalog,
  favorites: Favorite[],
): Suggestions {
  if (summary.closed || profile.archived) return { kind: 'closed' }
  const fit = suggestionFit(summary)
  if (typeof fit !== 'function') return { kind: fit }
  if (profile.restrictions.some((restriction) => !allergenGroup(restriction))) return { kind: 'no-candidate' }

  type Candidate = Omit<MealSuggestion, 'total'>
  // Quantités existantes : portion du favori, ou valeur initiale de l’éditeur (1 part / 100 g ou ml).
  const candidates: Candidate[] = [
    ...favorites.map((f) => ({ id: f.id, name: f.name, lines: f.presets[profile.id] ?? f.lines })),
    ...catalog.recipes.map((r): Candidate => ({
      id: r.id,
      name: r.name,
      lines: [{ kind: 'recipe', ref: r.id, quantity: '1', unit: 'part' }],
    })),
    ...catalog.foods.map((f): Candidate => ({
      id: f.id,
      name: f.name,
      lines: [{ kind: 'food', ref: f.id, quantity: '100', unit: f.unit }],
    })),
  ]
  const inactive = inactiveCompositionRefs(catalog.foods, catalog.recipes)
  const byFood = new Map(catalog.foods.map((f) => [f.id, f]))
  const byRecipe = new Map(catalog.recipes.map((r) => [r.id, r]))
  const seen = new Set<string>()
  const best: { item: MealSuggestion; gain: Decimal }[] = []
  for (const candidate of candidates) {
    if (candidate.lines.some((line) => inactive.has(lineRef(line)))) continue
    // Ne construire que le sous-catalogue de la portion pour éviter de reparcourir toute la bibliothèque.
    const recipes = candidate.lines.flatMap((line) => {
      const recipe = line.kind === 'recipe' ? byRecipe.get(line.ref) : undefined
      return recipe ? [recipe] : []
    })
    const foods = [...candidate.lines, ...recipes.flatMap((recipe) => recipe.lines)].flatMap((line) => {
      const food = line.kind === 'food' ? byFood.get(line.ref) : undefined
      return food ? [food] : []
    })
    let total: Total
    try {
      total = portionTotal(candidate.lines, { foods, recipes }, profile.restrictions, candidate.name)
    } catch (error) {
      if (error instanceof WorkspaceError) continue
      throw error
    }
    const gain = fit(total)
    if (gain === null) continue
    const signature = JSON.stringify(
      candidate.lines.map(({ kind, ref, quantity, unit }) => [kind, ref, quantity, unit].join(':')).sort(),
    )
    if (seen.has(signature)) continue
    seen.add(signature)
    best.push({ item: { ...candidate, total }, gain })
    best.sort((a, b) => b.gain.cmp(a.gain))
    if (best.length > 3) best.pop()
  }
  return best.length ? { kind: 'available', items: best.map(({ item }) => item) } : { kind: 'no-candidate' }
}

export function buildShopping(
  meals: Meal[],
  catalog: Catalog,
  states: ShoppingState[],
  original: boolean,
): ShoppingItem[] {
  const saved = new Map(states.map((state) => [state.key, state]))
  const items = new Map<
    string,
    { food: Food; gross: Decimal; contributions: ShoppingItem['contributions'] }
  >()
  for (const meal of meals) {
    if (meal.leftover || (!original && meal.status !== 'planned')) continue
    const forMeal = new Map<string, { food: Food; quantity: Decimal }>()
    for (const { food, quantity } of expand(meal.plan, catalog.foods, catalog.recipes)) {
      forMeal.set(food.id, { food, quantity: new D(quantity).plus(forMeal.get(food.id)?.quantity ?? 0) })
    }
    for (const [key, { food, quantity }] of forMeal) {
      const item = items.get(key) ?? { food, gross: new D(0), contributions: [] }
      item.gross = item.gross.plus(quantity)
      item.contributions.push({ name: meal.name, date: meal.date, quantity: quantity.toString() })
      items.set(key, item)
    }
  }
  return [...items]
    .map(([key, { food, gross, contributions }]) => {
      const stock = saved.get(key)?.stock ?? '0'
      return {
        key,
        name: food.name,
        aisle: food.aisle,
        state: food.state,
        unit: food.unit,
        checked: saved.get(key)?.checked ?? false,
        quantity: D.max(0, gross.minus(stock)).toString(),
        stock,
        contributions,
      }
    })
    .sort(
      (a, b) =>
        a.aisle.localeCompare(b.aisle, 'fr') ||
        a.name.localeCompare(b.name, 'fr') ||
        a.key.localeCompare(b.key),
    )
}
