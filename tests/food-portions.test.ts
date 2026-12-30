import { describe, expect, it } from 'vitest'
import { portionGrams, practicalPortion } from '../src/food-portions'

describe('psyllium blond', () => {
  it('propose une portion indicative de 3 g sans conversion en liquide', () => {
    const food = { name: 'Psyllium blond téguments – Priméal', state: 'Tel que vendu', unit: 'g' as const }
    expect(practicalPortion(food)).toEqual({ grams: 3, label: 'portion' })
    expect(portionGrams('2', 3)).toBe('6')
    expect(practicalPortion({ ...food, unit: 'ml' })).toBeUndefined()
  })
})

describe('carotte crue', () => {
  it('propose une carotte moyenne de 61 g sans confondre avec une carotte cuite', () => {
    const food = { name: 'Carotte', state: 'Cru', unit: 'g' as const }
    expect(practicalPortion(food)).toEqual({ grams: 61, label: 'carotte' })
    expect(portionGrams('2', 61)).toBe('122')
    expect(practicalPortion({ ...food, state: 'Cuit' })).toBeUndefined()
  })
})

describe('concentré de tomate', () => {
  it('propose une cuillère à soupe de 16 g pour le produit tel que vendu', () => {
    const food = { name: 'Double concentré de tomate – Mutti', state: 'Tel que vendu', unit: 'g' as const }
    expect(practicalPortion(food)).toEqual({ grams: 16, label: 'c. à soupe' })
    expect(portionGrams('0,5', 16)).toBe('8')
    expect(practicalPortion({ ...food, state: 'Cru' })).toBeUndefined()
  })
})
