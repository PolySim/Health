import { describe, expect, it } from 'vitest'
import { portionGrams, practicalPortion } from '../src/food-portions'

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
})
