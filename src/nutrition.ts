import { Decimal } from 'decimal.js'
import {
  nutrients,
  type Bounds,
  type Food,
  type Line,
  type Nutrient,
  type Recipe,
  type Summary,
  type Total,
} from './contracts'

// Précision de travail, distincte de l’arrondi d’affichage. Les quotients sans
// écriture décimale finie restent à cette précision (p. ex. un tiers).
const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP })
const hundred = new D(100)
const factors = { protein: 4, carbs: 4, fat: 9 } as const
const macros = ['protein', 'carbs', 'fat'] as const
const weights = { kcal: 25, protein: 20, carbs: 20, fat: 15, fiber: 10, water: 10 } as const

type Range = { low?: Decimal; high?: Decimal }
type Macro = (typeof macros)[number]

function decimal(raw: string, label: string, positive = false): Decimal {
  const input = typeof raw === 'string' ? raw.trim().replace(',', '.') : ''
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i.exec(input)
  if (!match) throw new Error(`${label} : nombre décimal invalide.`)
  const value = new D(input)
  if (!value.isFinite() || value.lt(0) || (value.isZero() && (positive || /[1-9]/.test(match[1] ?? '')))) {
    throw new Error(
      `${label} : valeur ${positive ? 'strictement positive' : 'positive ou nulle'} et finie attendue.`,
    )
  }
  return value
}

function text(value: Decimal): string {
  if (!value.isFinite()) throw new Error('Résultat du calcul hors plage.')
  return value.toString()
}

function* ingredients(lines: Line[], foods: Food[], recipes: Recipe[]) {
  const byFood = new Map(foods.map((food) => [food.id, food]))
  const byRecipe = new Map(recipes.map((recipe) => [recipe.id, recipe]))
  const one = new D(1)

  function resolveFood(line: Line): Food {
    if (line.kind !== 'food') throw new Error('Une recette doit contenir uniquement des aliments.')
    const food = byFood.get(line.ref)
    if (!food) throw new Error('Aliment introuvable.')
    if ((food.unit !== 'g' && food.unit !== 'ml') || line.unit !== food.unit) {
      throw new Error('Conversion impossible : unité incompatible avec celle de l’aliment.')
    }
    return food
  }

  for (const line of lines) {
    const quantity = decimal(line.quantity, 'Quantité')
    if (line.kind === 'food') {
      const food = resolveFood(line)
      if (!quantity.isZero()) yield { food, numerator: quantity, divisor: one }
      continue
    }
    if (line.kind !== 'recipe') throw new Error('Type de ligne inconnu.')
    const recipe = byRecipe.get(line.ref)
    if (!recipe) throw new Error('Recette introuvable.')
    let divisor: Decimal
    if (line.unit === 'part') divisor = decimal(recipe.servings, 'Nombre de parts', true)
    else if (line.unit === 'g' && recipe.yieldG !== undefined)
      divisor = decimal(recipe.yieldG, 'Rendement en grammes', true)
    else throw new Error('Conversion impossible : utiliser des parts ou renseigner le rendement en grammes.')

    for (const item of recipe.lines) {
      const food = resolveFood(item)
      const amount = decimal(item.quantity, 'Quantité de l’ingrédient')
      if (!amount.isZero() && !quantity.isZero()) yield { food, numerator: amount.times(quantity), divisor }
    }
  }
}

/** Décompose en ingrédients dans leur unité/état d’origine, sans fusionner les lignes. */
export function expand(lines: Line[], foods: Food[], recipes: Recipe[]): { food: Food; quantity: string }[] {
  return Array.from(ingredients(lines, foods, recipes), ({ food, numerator, divisor }) => ({
    food,
    quantity: text(numerator.div(divisor)),
  }))
}

/** Valeurs par 100 g/ml. Une valeur manquante n’efface pas le sous-total connu.
 * Les lignes nulles en quantité ne contribuent pas ; un zéro nutritionnel explicite oui.
 * L’énergie 4/4/9 supplée seulement une énergie absente avec les trois macros connues.
 */
export function calculate(lines: Line[], foods: Food[], recipes: Recipe[]): Total {
  const missing = new Set<Nutrient>()
  const sums = new Map<Nutrient, Map<string, Decimal>>()
  for (const { food, numerator, divisor } of ingredients(lines, foods, recipes)) {
    const values: Partial<Record<Nutrient, Decimal>> = {}
    for (const n of nutrients) {
      const raw = food.values[n]
      if (raw != null) values[n] = decimal(raw, 'Valeur nutritionnelle')
    }
    const { protein, carbs, fat } = values
    if (values.kcal === undefined && protein && carbs && fat) {
      values.kcal = protein
        .times(factors.protein)
        .plus(carbs.times(factors.carbs))
        .plus(fat.times(factors.fat))
    }
    const denominator = text(divisor.times(hundred))
    for (const n of nutrients) {
      const value = values[n]
      if (value === undefined) {
        missing.add(n)
        continue
      }
      // Additionner les termes de même diviseur avant la division : trois tiers
      // du même lot totalisent exactement le lot, sans arrondir chacune des parts.
      const terms = sums.get(n) ?? new Map<string, Decimal>()
      terms.set(denominator, numerator.times(value).plus(terms.get(denominator) ?? 0))
      sums.set(n, terms)
    }
  }
  const values: Total['values'] = {}
  for (const [n, terms] of sums) {
    let sum = new D(0)
    for (const [denominator, numerator] of terms) sum = sum.plus(numerator.div(denominator))
    values[n] = text(sum)
  }
  return { values, incomplete: nutrients.filter((n) => missing.has(n)) }
}

function range(bound: Bounds[Nutrient], pointTolerance = false): Range {
  const low = bound?.low === undefined ? undefined : decimal(bound.low, 'Borne minimale', true)
  const high = bound?.high === undefined ? undefined : decimal(bound.high, 'Borne maximale', true)
  if (low && high) {
    if (low.gt(high)) throw new Error('La borne minimale dépasse la borne maximale.')
    if (pointTolerance && low.eq(high)) return { low: low.times('0.9'), high: high.times('1.1') }
  }
  return { ...(low && { low }), ...(high && { high }) }
}

function observation(n: Nutrient, total: Total, water: string | null): Decimal | undefined {
  const raw = n === 'water' ? water : total.incomplete.includes(n) ? undefined : total.values[n]
  return raw == null ? undefined : decimal(raw, 'Apport observé')
}

export type TargetGap =
  { kind: 'missing' | 'partial' | 'unset' | 'met' } | { kind: 'below' | 'above' | 'limit'; amount: string }

function exactDifference(larger: Decimal, smaller: Decimal): string {
  if (smaller.isZero()) return text(larger)
  // Aligner les deux valeurs jusqu’au dernier chiffre significatif sans arrondir l’écart.
  const precision = Math.max(larger.sd(), larger.e - smaller.e + smaller.sd())
  const Exact = precision > D.precision ? D.clone({ precision }) : D
  return text(new Exact(larger).minus(smaller))
}

/** Écart entre l’apport enregistré et la cible du jour, sans la tolérance de la note. */
export function targetGap(summary: Summary, nutrient: Nutrient): TargetGap {
  const { low, high } = range(summary.targets[nutrient])
  if (!low && !high) return { kind: 'unset' }
  if (nutrient !== 'water' && summary.actual.values[nutrient] == null) return { kind: 'missing' }
  if (nutrient !== 'water' && summary.actual.incomplete.includes(nutrient)) return { kind: 'partial' }
  const value = observation(nutrient, summary.actual, summary.water)
  if (value === undefined) return { kind: 'missing' }
  if (low && value.lt(low)) return { kind: 'below', amount: exactDifference(low, value) }
  if (high && value.gt(high)) return { kind: 'above', amount: exactDifference(value, high) }
  if (high && !low) return { kind: 'limit', amount: exactDifference(high, value) }
  return { kind: 'met' }
}

/** Couverture en pourcentage (0–100), y compris lorsque la note n’est pas admissible.
 * Une cible ponctuelle est représentée par deux bornes identiques (tolérance de ±10 %).
 */
export function score(
  total: Total,
  water: string | null,
  targets: Bounds,
  closed: boolean,
): { score: number | null; coverage: number } {
  let active = 0
  let known = 0
  let count = 0
  let weighted = new D(0)
  for (const n of nutrients) {
    const { low, high } = range(targets[n], true)
    if (!low && !high) continue
    const weight = weights[n]
    active += weight
    const value = observation(n, total, water)
    if (value === undefined) continue
    known += weight
    count++
    const part =
      low && value.lt(low)
        ? value.div(low)
        : high && value.gt(high)
          ? D.max(0, new D(2).minus(value.div(high)))
          : new D(1)
    weighted = weighted.plus(part.times(weight))
  }
  const coverage = active > 0 ? new D(known).times(100).div(active).toNumber() : 0
  const eligible = closed && count >= 3 && active > 0 && known * 5 >= active * 4
  return { score: eligible ? weighted.times(100).div(known).round().toNumber() : null, coverage }
}

/** Évalue une portion complète sur la projection du jour, sans simuler la note historique.
 * L’eau enregistrée n’est jamais augmentée via la composition d’un repas.
 */
export function suggestionFit(
  summary: Summary,
): 'unknown' | 'no-gap' | ((addition: Total) => Decimal | null) {
  const active: (Range & { n: Nutrient; before: Decimal })[] = []
  for (const n of nutrients) {
    const bounds = range(summary.targets[n], true)
    if (!bounds.low && !bounds.high) continue
    const before = observation(n, summary.projected, summary.water)
    if (before === undefined) return 'unknown'
    active.push({ n, ...bounds, before })
  }
  if (!active.length) return 'unknown'
  if (!active.some(({ n, low, before }) => n !== 'water' && low && before.lt(low))) return 'no-gap'
  return (addition) => {
    let improvement = new D(0)
    for (const { n, low, high, before } of active) {
      if (n === 'water') continue
      const added = observation(n, addition, null)
      if (added === undefined) return null
      const after = before.plus(added)
      if (high && after.gt(high) && after.gt(before)) return null
      if (low && before.lt(low)) {
        improvement = improvement.plus(D.min(after, low).minus(before).times(weights[n]).div(low))
      }
    }
    return improvement.gt(0) ? improvement : null
  }
}

/** Projection pour la revue : une valeur inconnue le reste, même avec une portion connue. */
export function projectionWithPortion(
  summary: Summary,
  portion: Total,
  n: Nutrient,
): { before: string | null; after: string | null } {
  const before = observation(n, summary.projected, summary.water)
  const delta = n === 'water' ? new D(0) : observation(n, portion, null)
  return {
    before: before === undefined ? null : text(before),
    after: before === undefined || delta === undefined ? null : text(before.plus(delta)),
  }
}

export type AssistedTargetInput = {
  weightKg?: string
  heightCm?: string
  age?: number
  sex?: 'homme' | 'femme'
  /** Indiquer toute circonstance rendant l’équation de repos inapplicable. */
  ineligible?: boolean
  /** Coefficient global déjà confirmé (sport habituel inclus). */
  activityFactor?: string
  /** Cible énergétique ponctuelle saisie à la place de la cible générale. */
  energyKcal?: string
  /** Un seul modèle choisi, éventuellement combiné ; jamais de somme de séances. */
  model?: { proteinPerKg?: string; carbsPerKg?: string; fatG?: string; fatPercent?: string; waterMl?: string }
  general?: Bounds
  locked?: Bounds
  exception?: Bounds
}

function optionalPositive(raw: string | undefined, label: string) {
  return raw === undefined ? undefined : decimal(raw, label, true)
}

function serialize({ low, high }: Range): NonNullable<Bounds[Nutrient]> {
  return { ...(low && { low: text(low) }), ...(high && { high: text(high) }) }
}

function point(value: Decimal | undefined): NonNullable<Bounds[Nutrient]> | undefined {
  return value === undefined ? undefined : serialize({ low: value, high: value })
}

function macroEnergy(ranges: Record<Macro, Range>): Range {
  let low = new D(0)
  let high: Decimal | undefined = new D(0)
  for (const n of macros) {
    const r = ranges[n]
    low = low.plus(r.low?.times(factors[n]) ?? 0)
    high = r.high && high?.plus(r.high.times(factors[n]))
  }
  return { ...(low.gt(0) && { low }), ...(high && { high }) }
}

/** Propose des cibles sans les activer. Poids et règles sont ceux de la date visée.
 * Priorité : exception > verrou > modèle choisi > général (dont kcal saisies) > estimation.
 * Une règle vide prioritaire désactive la cible. Une seule macro absente peut être
 * déduite si l’énergie est fixée (exception, verrou ou saisie dédiée) et si les
 * deux autres macros sont ponctuelles.
 * Les avertissements décrivent des contraintes de calcul, pas des conseils médicaux.
 */
export function assistedTargets(input: AssistedTargetInput): {
  targets: Bounds
  restingKcal: string | null
  warnings: string[]
} {
  const warnings: string[] = []
  const weight = optionalPositive(input.weightKg, 'Poids')
  const height = optionalPositive(input.heightCm, 'Taille')
  const factor = optionalPositive(input.activityFactor, 'Coefficient d’activité')
  const direct = optionalPositive(input.energyKcal, 'Énergie saisie')
  const { age, sex, model, exception, locked, general } = input
  if (age !== undefined && (!Number.isSafeInteger(age) || age < 1)) throw new Error('Âge invalide.')
  const rest =
    !input.ineligible &&
    age !== undefined &&
    age >= 18 &&
    weight &&
    height &&
    (sex === 'homme' || sex === 'femme')
      ? weight
          .times(10)
          .plus(height.times('6.25'))
          .minus(new D(age).times(5))
          .plus(sex === 'homme' ? 5 : -161)
      : undefined
  const resting = rest?.gt(0) ? rest : undefined
  const estimate = resting && factor ? point(resting.times(factor)) : undefined
  const fixedEnergy = exception?.kcal ?? locked?.kcal ?? point(direct)
  const explicitEnergy = fixedEnergy ?? general?.kcal
  const energy = range(explicitEnergy ?? estimate)
  const targets: Bounds = {}

  const proteinRate = optionalPositive(model?.proteinPerKg, 'Protéines par kg')
  const carbRate = optionalPositive(model?.carbsPerKg, 'Glucides par kg')
  const fat = optionalPositive(model?.fatG, 'Lipides en grammes')
  const percent = optionalPositive(model?.fatPercent, 'Pourcentage énergétique des lipides')
  const water = optionalPositive(model?.waterMl, 'Eau')
  if ((fat && percent) || percent?.gt(100))
    throw new Error('Configurer les lipides en grammes ou en pourcentage valide, pas les deux.')
  const percentApplies = percent !== undefined && (energy.low !== undefined || energy.high !== undefined)
  const fatBounds = percentApplies
    ? serialize({
        ...(energy.low && { low: energy.low.times(percent).div(900) }),
        ...(energy.high && { high: energy.high.times(percent).div(900) }),
      })
    : point(fat)
  const modelTargets = {
    protein: point(weight && proteinRate ? weight.times(proteinRate) : undefined),
    carbs: point(weight && carbRate ? weight.times(carbRate) : undefined),
    fat: fatBounds,
    fiber: undefined,
    water: point(water),
  }
  const selected = (n: keyof typeof modelTargets) =>
    exception?.[n] ?? locked?.[n] ?? modelTargets[n] ?? general?.[n]
  for (const n of ['protein', 'carbs', 'fat', 'fiber', 'water'] as const) {
    const bounds = range(selected(n))
    if (bounds.low || bounds.high) targets[n] = serialize(bounds)
  }

  const ranges = { protein: range(targets.protein), carbs: range(targets.carbs), fat: range(targets.fat) }
  const missing = macros.filter((n) => targets[n] === undefined)
  let resolved = energy
  if (missing.length === 0) {
    const implied = macroEnergy(ranges)
    const fatUsesEnergy = percentApplies && exception?.fat === undefined && locked?.fat === undefined
    if (explicitEnergy === undefined && !fatUsesEnergy) resolved = implied
    else if (
      (energy.high && implied.low?.gt(energy.high.times('1.05'))) ||
      (energy.low && implied.high?.lt(energy.low.times('0.95')))
    ) {
      warnings.push('Les cibles de macronutriments et d’énergie diffèrent de plus de 5 %.')
    }
  } else {
    const free = missing[0]
    if (
      missing.length === 1 &&
      free &&
      selected(free) === undefined &&
      fixedEnergy &&
      energy.low &&
      energy.high?.eq(energy.low) &&
      Object.values(ranges).filter((r) => r.low && r.high?.eq(r.low)).length === 2
    ) {
      const remainder = energy.low.minus(macroEnergy(ranges).low ?? 0)
      if (remainder.gt(0)) {
        const value = remainder.div(factors[free])
        targets[free] = serialize({ low: value, high: value })
      } else
        warnings.push(
          remainder.lt(0)
            ? 'L’énergie des macronutriments fixés dépasse la cible énergétique.'
            : 'Il ne reste aucune énergie pour une cible positive du macronutriment libre.',
        )
    }
  }
  if (resolved.low || resolved.high) targets.kcal = serialize(resolved)
  return { targets, restingKcal: resting === undefined ? null : text(resting), warnings }
}

type TrendDay = Pick<Summary, 'date' | 'actual' | 'targets' | 'water' | 'closed'>

function civilDate(date: string): number {
  const time = Date.parse(`${date}T00:00:00Z`)
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== date
  ) {
    throw new Error('Date civile invalide (AAAA-MM-JJ attendu).')
  }
  return time
}

/** Tendance d’un seul profil sur sept jours civils, fin incluse. Une seule
 * synthèse par date. Compare chaque apport complet à sa cible historique ;
 * les moyennes des bornes excluent les jours où cette borne n’est pas définie.
 * `direction: null` signifie couverture insuffisante (<5 jours) ou absence de tendance.
 */
export function trend(
  days: readonly TrendDay[],
  nutrient: Nutrient,
  endDate: string,
): {
  direction: 'below' | 'above' | null
  eligibleDays: number
  average: string | null
  averageTarget: NonNullable<Bounds[Nutrient]>
} {
  const end = civilDate(endDate)
  const start = end - 6 * 86_400_000
  let below = 0
  let above = 0
  let eligibleDays = 0
  let lowDays = 0
  let highDays = 0
  let sum = new D(0)
  let lowSum = new D(0)
  let highSum = new D(0)
  const seen = new Set<number>()
  for (const day of days) {
    const date = civilDate(day.date)
    if (date < start || date > end) continue
    if (seen.has(date)) throw new Error('Plusieurs bilans pour la même date.')
    seen.add(date)
    if (!day.closed) continue
    const { low, high } = range(day.targets[nutrient], true)
    if (!low && !high) continue
    const value = observation(nutrient, day.actual, day.water)
    if (value === undefined) continue
    eligibleDays++
    sum = sum.plus(value)
    if (low) {
      lowDays++
      lowSum = lowSum.plus(low)
      if (value.lt(low)) below++
    }
    if (high) {
      highDays++
      highSum = highSum.plus(high)
      if (value.gt(high)) above++
    }
  }
  const direction =
    eligibleDays < 5
      ? null
      : below * 10 >= eligibleDays * 7
        ? 'below'
        : above * 10 >= eligibleDays * 7
          ? 'above'
          : null
  return {
    direction,
    eligibleDays,
    average: eligibleDays ? text(sum.div(eligibleDays)) : null,
    averageTarget: serialize({
      ...(lowDays && { low: lowSum.div(lowDays) }),
      ...(highDays && { high: highSum.div(highDays) }),
    }),
  }
}
