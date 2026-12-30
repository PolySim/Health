import { describe, expect, it } from 'vitest'
import { type Bounds, type Food, type Line, type Recipe, type Summary, type Total } from '../src/contracts'
import { assistedTargets, calculate, expand, score, targetGap, trend } from '../src/nutrition'

function food(id: string, values: Food['values'], unit: Food['unit'] = 'g'): Food {
  return { id, name: id, aisle: 'Test', state: 'cru', unit, values, allergens: [] }
}
const gram = (ref: string, quantity: string): Line => ({ kind: 'food', ref, quantity, unit: 'g' })
const served = (quantity: string, unit: Line['unit'] = 'g'): Line => ({
  kind: 'recipe',
  ref: 'plat',
  quantity,
  unit,
})
const rice = food('riz', { kcal: '350', protein: '7', carbs: '77', fat: '1', fiber: '1' })
const chicken = food('poulet', { protein: '20' })
const tofu = food('tofu', { protein: '12' })
const oil = food('huile', { kcal: '900', fat: '100' })
const foods = [rice, chicken, tofu, oil]
const cooked: Recipe = {
  id: 'plat',
  name: 'Riz cuit',
  servings: '3',
  yieldG: '900',
  instructions: '',
  lines: [gram('riz', '300')],
}

const targets: Bounds = {
  kcal: { low: '2000', high: '2500' },
  protein: { low: '100' },
  carbs: { low: '300' },
  fat: { high: '90' },
  fiber: { low: '25' },
  water: { low: '2000' },
}
const actual: Total = {
  values: { kcal: '2100', protein: '80', carbs: '320', fat: '90', fiber: '15', water: '2500' },
  incomplete: [],
}

describe('nutrition des portions', () => {
  it('T08 : ramène la composition à 150 g et bloque la conversion ml sans densité', () => {
    expect(calculate([gram('poulet', '150,0')], foods, []).values.protein).toBe('30')
    const incompatible: Line = { ...gram('poulet', '150'), unit: 'ml' }
    expect(() => calculate([incompatible], foods, [])).toThrow(/Conversion impossible/)
    expect(() => expand([incompatible], foods, [])).toThrow(/Conversion impossible/)
    const drink = food('boisson', { water: '98' }, 'ml')
    expect(
      calculate([{ kind: 'food', ref: drink.id, unit: 'ml', quantity: '250' }], [drink], []).values.water,
    ).toBe('245')
  })

  it('T09 : 300 g servis sur 900 g cuits équivalent à 100 g crus ou une part', () => {
    const third = calculate([gram('riz', '100')], foods, [])
    expect(calculate([served('300')], foods, [cooked])).toEqual(third)
    expect(calculate([served('1', 'part')], foods, [cooked])).toEqual(third)
    expect(expand([served('300')], foods, [cooked])).toEqual([{ food: rice, quantity: '100' }])
    expect(calculate([served('1', 'part'), served('2', 'part')], foods, [cooked])).toEqual(
      calculate(cooked.lines, foods, []),
    )
  })

  it('ne tronque pas chaque part non décimale avant d’additionner les portions', () => {
    const small: Recipe = { ...cooked, lines: [gram('riz', '1')] }
    const parts = [served('1', 'part'), served('1', 'part'), served('1', 'part')]
    expect(calculate(parts, foods, [small])).toEqual(calculate(small.lines, foods, []))
  })

  it('conserve les sous-totaux, les zéros connus et l’énergie déclarée avant le calcul 4/4/9', () => {
    const declared = food('déclaré', { kcal: '0', protein: '9', carbs: '0', fat: '0' })
    const estimated = food('estimé', { protein: '10', carbs: '0', fat: '2' })
    const unknown = food('inconnu', { protein: '0' })
    const catalog = [declared, estimated, unknown]
    const lines = catalog.map(({ id }) => gram(id, '100'))
    expect(calculate(lines, catalog, [])).toEqual({
      values: { kcal: '58', protein: '19', carbs: '0', fat: '2' },
      incomplete: ['kcal', 'carbs', 'fat', 'fiber', 'water'],
    })
    expect(calculate([gram('déclaré', '100'), gram('inconnu', '0')], catalog, [])).toEqual({
      values: { kcal: '0', protein: '9', carbs: '0', fat: '0' },
      incomplete: ['fiber', 'water'],
    })
    expect(calculate([], catalog, [])).toEqual({ values: {}, incomplete: [] })
    expect(expand([gram('inconnu', '0')], catalog, [])).toEqual([])
  })

  it.each(['-1', 'Infinity', 'NaN', '0x10', '1,5,0', ''])(
    'rejette une quantité invalide (%j)',
    (quantity) => {
      expect(() => calculate([gram('riz', quantity)], foods, [])).toThrow(/Quantité/)
    },
  )

  it('rejette les références manquantes en français, y compris au niveau ingrédient', () => {
    expect(() => expand([gram('absent', '100')], foods, [])).toThrow('Aliment introuvable.')
    expect(() => calculate([served('250')], foods, [])).toThrow('Recette introuvable.')
    expect(() => calculate([served('300')], foods, [{ ...cooked, lines: [gram('absent', '100')] }])).toThrow(
      'Aliment introuvable.',
    )
    expect(() => expand([served('1', 'part')], foods, [{ ...cooked, lines: [served('1', 'part')] }])).toThrow(
      /uniquement des aliments/,
    )
  })

  it('rejette les conversions de recette non justifiées ou divisant par zéro', () => {
    const { yieldG: _omitted, ...noYield } = cooked
    expect(() => expand([served('300')], foods, [noYield])).toThrow(/Conversion impossible/)
    expect(() => expand([served('300', 'ml')], foods, [cooked])).toThrow(/Conversion impossible/)
    expect(() => calculate([served('300')], foods, [{ ...cooked, yieldG: '0' }])).toThrow(
      /Rendement.*strictement positive/,
    )
    expect(() => calculate([served('1', 'part')], foods, [{ ...cooked, servings: '0' }])).toThrow(
      /parts.*strictement positive/,
    )
  })

  it('cas A, couche métier : les courses joignent les plans et les bilans restent indépendants', () => {
    const planA = [gram('riz', '120'), gram('poulet', '150'), gram('huile', '10')]
    const planB = [gram('riz', '80'), gram('tofu', '120'), gram('huile', '10')]
    const actualB = [gram('riz', '60'), ...planB.slice(1)]
    const shopping = new Map<string, number>()
    for (const { food, quantity } of expand([...planA, ...planB], foods, [])) {
      shopping.set(food.id, (shopping.get(food.id) ?? 0) + Number(quantity))
    }
    expect(Object.fromEntries(shopping)).toEqual({ riz: 200, poulet: 150, tofu: 120, huile: 20 })
    expect(calculate(planA, foods, []).values.protein).toBe('38.4')
    expect(calculate(actualB, foods, []).values.protein).toBe('18.6')
    expect(calculate(planB, foods, []).values.protein).toBe('20')
    expect(planB[0]?.quantity).toBe('80')
  })
})

describe('écart entre le consommé et la cible du jour', () => {
  const empty: Total = { values: {}, incomplete: [] }
  const day = (recorded: Total, overrides: Partial<Summary> = {}): Summary => ({
    date: '2026-03-28',
    planned: { values: { kcal: '3300' }, incomplete: [] },
    remaining: { values: { kcal: '2400' }, incomplete: [] },
    projected: { values: { kcal: '3069' }, incomplete: [] },
    actual: recorded,
    water: null,
    closed: false,
    score: null,
    coverage: 0,
    targets: { ...targets, kcal: { low: '2700', high: '3300' } },
    ...overrides,
  })

  it.each([
    ['669', { kind: 'below', amount: '2031' }],
    ['2700', { kind: 'met' }],
    ['3300', { kind: 'met' }],
    ['3300.01', { kind: 'above', amount: '0.01' }],
  ])('compare %s kcal à la fourchette, pas au prévu ni à la projection', (kcal, expected) => {
    expect(targetGap(day({ values: { kcal }, incomplete: [] }), 'kcal')).toEqual(expected)
  })

  it.each([
    ['82.25', { kind: 'limit', amount: '7.75' }],
    ['90', { kind: 'limit', amount: '0' }],
    ['92.25', { kind: 'above', amount: '2.25' }],
  ])('distingue la marge au plafond, le plafond atteint et le dépassement (%s g)', (fat, expected) => {
    expect(targetGap(day({ values: { fat }, incomplete: [] }), 'fat')).toEqual(expected)
  })

  it('ne reprend pas la tolérance de la note autour d’une cible ponctuelle', () => {
    expect(
      targetGap(
        day(
          { values: { protein: '99.9' }, incomplete: [] },
          {
            targets: { protein: { low: '100', high: '100' } },
          },
        ),
        'protein',
      ),
    ).toEqual({ kind: 'below', amount: '0.1' })
  })

  it('distingue apport absent, sous-total partiel, zéro mesuré et absence de cible', () => {
    expect(targetGap(day(empty), 'kcal')).toEqual({ kind: 'missing' })
    expect(targetGap(day({ values: {}, incomplete: ['kcal'] }), 'kcal')).toEqual({ kind: 'missing' })
    expect(targetGap(day({ values: { kcal: '669' }, incomplete: ['kcal'] }), 'kcal')).toEqual({
      kind: 'partial',
    })
    expect(targetGap(day({ values: { kcal: '0' }, incomplete: [] }), 'kcal')).toEqual({
      kind: 'below',
      amount: '2700',
    })
    expect(targetGap(day(actual, { targets: {} }), 'kcal')).toEqual({ kind: 'unset' })
  })

  it('ne prend en compte que l’eau enregistrée, y compris un zéro explicite', () => {
    const withFoodWater = { ...actual, incomplete: ['water' as const] }
    expect(targetGap(day(withFoodWater), 'water')).toEqual({ kind: 'missing' })
    expect(targetGap(day(withFoodWater, { water: '0' }), 'water')).toEqual({ kind: 'below', amount: '2000' })
    expect(targetGap(day(withFoodWater, { water: '1750' }), 'water')).toEqual({
      kind: 'below',
      amount: '250',
    })
    expect(targetGap(day(withFoodWater, { water: '2000' }), 'water')).toEqual({ kind: 'met' })
  })
})

describe('objectifs et note', () => {
  it('T11 : calcule les objectifs du profil fictif et la note du cas indépendant', () => {
    expect(
      assistedTargets({ weightKg: '64', model: { proteinPerKg: '1,6', carbsPerKg: '5', fatG: '90' } }),
    ).toEqual({
      targets: {
        protein: { low: '102.4', high: '102.4' },
        carbs: { low: '320', high: '320' },
        fat: { low: '90', high: '90' },
        kcal: { low: '2499.6', high: '2499.6' },
      },
      restingKcal: null,
      warnings: [],
    })
    expect(score(actual, null, targets, true)).toEqual({ score: 91, coverage: 90 })
  })

  it('T12 : les glucides partiels et l’eau non confirmée donnent une couverture de 70 %, sans note', () => {
    const partial: Total = { ...actual, incomplete: ['carbs'] }
    expect(score(partial, null, targets, true)).toEqual({ score: null, coverage: 70 })
    const noCarbs: Total = { values: { kcal: '2100', protein: '80', fat: '90', fiber: '15' }, incomplete: [] }
    expect(score(noCarbs, null, targets, true)).toEqual({ score: null, coverage: 70 })
    expect(score(partial, '2000', targets, true)).toEqual({ score: 90, coverage: 80 })
  })

  it('exige clôture, trois composantes, couverture suffisante et conserve l’eau nulle explicite', () => {
    expect(score(actual, '0', targets, true)).toEqual({ score: 82, coverage: 100 })
    expect(score(actual, null, targets, false)).toEqual({ score: null, coverage: 90 })
    expect(score(actual, null, { protein: { low: '100' }, fat: { high: '90' } }, true)).toEqual({
      score: null,
      coverage: 100,
    })
    expect(score({ values: { kcal: '2100', protein: '80' }, incomplete: [] }, null, targets, true)).toEqual({
      score: null,
      coverage: 45,
    })
    expect(score(calculate([], foods, []), null, targets, true)).toEqual({ score: null, coverage: 0 })
    expect(score(actual, null, {}, true)).toEqual({ score: null, coverage: 0 })
  })

  it('applique une tolérance ponctuelle et les pénalités au-dessus d’un maximum', () => {
    const pointAndMax: Bounds = {
      protein: { low: '100', high: '100' },
      fat: { high: '90' },
      fiber: { low: '10' },
    }
    expect(
      score({ values: { protein: '90', fat: '135', fiber: '20' }, incomplete: [] }, null, pointAndMax, true),
    ).toEqual({ score: 83, coverage: 100 })
    expect(
      score({ values: { protein: '110', fat: '200', fiber: '20' }, incomplete: [] }, null, pointAndMax, true),
    ).toEqual({ score: 67, coverage: 100 })
  })

  it('estime le repos adulte et ne fixe pas l’énergie sans coefficient confirmé', () => {
    const demographics = { weightKg: '64', heightCm: '170', age: 30, sex: 'femme' as const }
    expect(assistedTargets(demographics)).toEqual({ targets: {}, restingKcal: '1391.5', warnings: [] })
    expect(
      assistedTargets({ ...demographics, activityFactor: '1,5', model: { fatPercent: '30' } }).targets,
    ).toEqual({ kcal: { low: '2087.25', high: '2087.25' }, fat: { low: '69.575', high: '69.575' } })
    expect(assistedTargets({ ...demographics, activityFactor: '1.5', ineligible: true }).targets).toEqual({})
    expect(assistedTargets({ ...demographics, activityFactor: '1.5', age: 17 }).restingKcal).toBeNull()
  })

  it('arbitre par indicateur et propose ou refuse le reste selon l’énergie fixée', () => {
    const input = {
      weightKg: '64',
      energyKcal: '2100',
      model: { proteinPerKg: '2', carbsPerKg: '4', waterMl: '2000' },
      general: {
        kcal: { low: '1900' },
        protein: { low: '70' },
        carbs: { low: '150' },
        fiber: { low: '25' },
        water: { low: '1000' },
      },
      locked: { carbs: { low: '200', high: '200' } },
      exception: { protein: { low: '100', high: '100' } },
    }
    expect(assistedTargets(input).targets).toEqual({
      kcal: { low: '2100', high: '2100' },
      protein: { low: '100', high: '100' },
      carbs: { low: '200', high: '200' },
      fat: { low: '100', high: '100' },
      fiber: { low: '25' },
      water: { low: '2000', high: '2000' },
    })
    const conflict = assistedTargets({ ...input, energyKcal: '1000' })
    expect(conflict.targets.fat).toBeUndefined()
    expect(conflict.warnings).toEqual([expect.stringContaining('dépasse')])
    const disabled = assistedTargets({ ...input, exception: { ...input.exception, fat: {} } })
    expect(disabled.targets.fat).toBeUndefined()
  })

  it('compare les plages énergétiques possibles sans réécrire les contraintes', () => {
    const macros: Bounds = {
      protein: { low: '100', high: '110' },
      carbs: { low: '190', high: '200' },
      fat: { low: '90', high: '100' },
    }
    expect(assistedTargets({ locked: { ...macros, kcal: { low: '2070', high: '2200' } } }).warnings).toEqual(
      [],
    )
    const locked = { ...macros, kcal: { low: '2500', high: '2600' } }
    const result = assistedTargets({ locked })
    expect(result.targets).toEqual(locked)
    expect(result.warnings).toEqual([expect.stringContaining('5 %')])
  })
})

function day(date: string, protein: string) {
  return {
    date,
    closed: true,
    water: null,
    targets: { protein: { low: '100' } },
    actual: { values: { protein }, incomplete: [] as Total['incomplete'] },
  }
}

describe('tendance sur sept jours civils', () => {
  it('T13 : trois journées éligibles sous la cible ne suffisent pas', () => {
    const days = [day('2026-03-26', '75'), day('2026-03-28', '80'), day('2026-03-31', '85')]
    const open = { ...day('2026-03-30', '50'), closed: false }
    const incomplete = day('2026-03-27', '35')
    incomplete.actual.incomplete = ['protein']
    expect(
      trend(
        [...days, open, incomplete, day('2026-03-24', '80'), day('2026-04-01', '80')],
        'protein',
        '2026-03-31',
      ),
    ).toEqual({ direction: null, eligibleDays: 3, average: '80', averageTarget: { low: '100' } })
  })

  it('T21 : quatre journées sous la cible sur cinq, puis la tendance disparaît après correction', () => {
    const days = ['80', '80', '80', '80', '100'].map((value, i) => day(`2026-12-${22 + i}`, value))
    expect(trend(days, 'protein', '2026-12-28')).toEqual({
      direction: 'below',
      eligibleDays: 5,
      average: '84',
      averageTarget: { low: '100' },
    })
    const corrected = days.map((d, i) => (i < 2 ? day(d.date, '100') : d))
    expect(trend(corrected, 'protein', '2026-12-28')).toEqual({
      direction: null,
      eligibleDays: 5,
      average: '92',
      averageTarget: { low: '100' },
    })
  })

  it('compte les dépassements selon la cible historique de chaque jour et rejette les dates ambiguës', () => {
    const days = [5, 6, 7, 8, 9].map((d, i) => ({
      ...day(`2027-01-0${d}`, '100'),
      targets: { protein: { high: i === 4 ? '105' : '90' } },
    }))
    expect(trend(days, 'protein', '2027-01-09')).toEqual({
      direction: 'above',
      eligibleDays: 5,
      average: '100',
      averageTarget: { high: '93' },
    })
    expect(() => trend([...days, ...days], 'protein', '2027-01-09')).toThrow(/même date/)
    expect(() => trend(days, 'protein', '2027-02-29')).toThrow(/Date civile invalide/)
  })
})
