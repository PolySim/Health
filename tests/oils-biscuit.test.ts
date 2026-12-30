import { describe, expect, it } from 'vitest'
import { portionGrams, practicalPortion } from '../src/food-portions'
import { displayQuantity } from '../src/ui/common'
import type { Workspace } from '../src/contracts'

describe('portions des huiles et du biscuit', () => {
  it.each([
    ['Huile d’olive vierge extra', 13.7, 'c. à soupe'],
    ['Huile de tournesol', 13.8, 'c. à soupe'],
    ['Prince goût chocolat – LU', 20, 'biscuit'],
  ])('%s a une unité pratique', (name, grams, label) => {
    const food = { name, state: 'Tel que vendu', unit: 'g' as const }
    expect(practicalPortion(food)).toEqual({ grams, label })
    expect(portionGrams('2', grams)).toBe(String(2 * grams))
    expect(practicalPortion({ ...food, unit: 'ml' })).toBeUndefined()
  })

  it('affiche les unités pratiques dans le résumé sans modifier la masse stockée', () => {
    const foods = [
      { id: 'olive', name: 'Huile d’olive vierge extra', state: 'Tel que vendu', unit: 'g' },
      { id: 'sunflower', name: 'Huile de tournesol', state: 'Tel que vendu', unit: 'g' },
      { id: 'prince', name: 'Prince goût chocolat – LU', state: 'Tel que vendu', unit: 'g' },
    ]
    const data = { foods } as unknown as Workspace
    expect(displayQuantity(data, { kind: 'food', ref: 'olive', unit: 'g', quantity: '13.7' })).toBe(
      '1 c. à soupe (13,7 g)',
    )
    expect(displayQuantity(data, { kind: 'food', ref: 'sunflower', unit: 'g', quantity: '6.9' })).toBe(
      '0,5 c. à soupe (6,9 g)',
    )
    expect(displayQuantity(data, { kind: 'food', ref: 'prince', unit: 'g', quantity: '40' })).toBe(
      '2 biscuits (40 g)',
    )
    expect(displayQuantity(data, { kind: 'food', ref: 'olive', unit: 'g', quantity: '10' })).toBe(
      '≈ 0,73 c. à soupe (10 g)',
    )
    expect(displayQuantity(data, { kind: 'food', ref: 'olive', unit: 'g', quantity: '0.001' })).toBe(
      '0,001 g',
    )
  })
})
