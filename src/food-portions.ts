import Decimal from 'decimal.js'
import type { FoodFields } from './contracts'

// Repères indicatifs pour le lot de base : partie comestible, dans l’état de la fiche.
// Œuf cru sans coquille : USDA SR28, NDB 01123. Cuillères : USDA FDC 169641, 170277 et 170459.
// Les portions ne sont pas des recommandations.
type Portion = { grams: number; label: string }
const portions = new Map<string, Portion>([
  ['Pâtes sèches de blé|Cru', { grams: 80, label: 'portion crue' }],
  ['Riz blanc|Cru', { grams: 60, label: 'portion crue' }],
  ['Pomme de terre sans peau|Cru', { grams: 150, label: 'pomme de terre' }],
  ['Quinoa|Cru', { grams: 60, label: 'portion crue' }],
  ['Lentilles vertes sèches|Cru', { grams: 60, label: 'portion sèche' }],
  ['Baguette blanche|Cuit', { grams: 63, label: 'quart de baguette' }],
  ['Flageolets verts secs|Cru', { grams: 60, label: 'portion sèche' }],
  ['Pois cassés secs|Cru', { grams: 60, label: 'portion sèche' }],
  ['Haricots blancs secs|Cru', { grams: 60, label: 'portion sèche' }],
  ['Haricots verts|Cru', { grams: 100, label: 'portion crue' }],
  ['Thon frais|Cru', { grams: 120, label: 'portion crue' }],
  ['Jambon blanc de Paris, découenné et dégraissé|Cuit', { grams: 40, label: 'tranche' }],
  ['Saumon d’élevage|Cru', { grams: 120, label: 'filet' }],
  ['Escalope de dinde|Cru', { grams: 120, label: 'escalope' }],
  ['Blanc de poulet sans peau|Cru', { grams: 120, label: 'filet' }],
  ['Œuf entier sans coquille|Cru', { grams: 50, label: 'œuf' }],
  ['Steak de bœuf (bifteck)|Cru', { grams: 120, label: 'steak' }],
  ['Cabillaud|Cru', { grams: 120, label: 'filet' }],
  ['Banane sans peau|Cru', { grams: 120, label: 'banane' }],
  ['Pomme avec peau|Cru', { grams: 150, label: 'pomme' }],
  ['Compote de pommes|Tel que vendu', { grams: 100, label: 'portion' }],
  ['Bonbons gélifiés|Tel que vendu', { grams: 5, label: 'bonbon' }],
  ['Courgette avec peau|Cru', { grams: 150, label: 'courgette' }],
  ['Carotte|Cru', { grams: 61, label: 'carotte' }],
  ['Laitue|Cru', { grams: 30, label: 'portion' }],
  ['Tomate|Cru', { grams: 120, label: 'tomate' }],
  ['Concombre avec peau|Cru', { grams: 100, label: 'portion' }],
  ['Radis rouge|Cru', { grams: 15, label: 'radis' }],
  ['Parmesan|Affiné', { grams: 10, label: 'portion' }],
  ['Amandes entières non salées|Nature', { grams: 30, label: 'poignée' }],
  ['Flocons d’avoine secs|Secs, non préparés', { grams: 40, label: 'portion sèche' }],
  // Repère volumique d’après Yerba Prima Whole Husks (téguments entiers), pas une dose conseillée.
  ['Psyllium blond téguments – Priméal|Tel que vendu', { grams: 5, label: 'c. à soupe' }],
  ['Confiture de fraises|Tel que vendu', { grams: 20, label: 'c. à soupe' }],
  ['Sirop d’agave|Tel que vendu', { grams: 21, label: 'c. à soupe' }],
  ['Pâte brisée pur beurre|Cru', { grams: 30, label: 'portion crue' }],
  ['Farine de blé T55|Cru', { grams: 30, label: 'portion' }],
  ['Crème fraîche d’Isigny AOP 40 % – Isigny Sainte-Mère|Tel que vendu', { grams: 15, label: 'portion' }],
  ['Crème liquide entière 30 % – Elle & Vire|Tel que vendu', { grams: 15, label: 'portion' }],
  ['Beurre doux gastronomique – Elle & Vire|Tel que vendu', { grams: 10, label: 'portion' }],
  ['Cordon bleu de poulet – Le Gaulois|Précuit, avant réchauffage', { grams: 100, label: 'cordon bleu' }],
  [
    'Escalope de dinde panée – Le Gaulois Les Milanaises (référence pro)|Avant cuisson',
    { grams: 125, label: 'escalope' },
  ],
  ['Yaourt Velouté Fruix – Danone, fruits panachés|Tel que vendu', { grams: 125, label: 'pot' }],
  ['Nutella – Ferrero|Tel que vendu', { grams: 15, label: 'portion' }],
  ['Huile d’olive vierge extra|Tel que vendu', { grams: 13.7, label: 'c. à soupe' }],
  ['Huile de tournesol|Tel que vendu', { grams: 13.8, label: 'c. à soupe' }],
  ['Prince goût chocolat – LU|Tel que vendu', { grams: 20, label: 'biscuit' }],
  ['Coulis de tomate nature (Passata Mutti)|Tel que vendu', { grams: 50, label: 'portion' }],
  ['Double concentré de tomate – Mutti|Tel que vendu', { grams: 16, label: 'c. à soupe' }],
])

export function practicalPortion(food: Pick<FoodFields, 'name' | 'state' | 'unit'>): Portion | undefined {
  if (food.unit !== 'g') return
  return portions.get(`${food.name}|${food.state}`)
}

export const portionGrams = (quantity: string, grams: number) =>
  new Decimal(quantity.replace(',', '.')).times(grams).toFixed()

export const portionsFromGrams = (quantity: string, grams: number) =>
  new Decimal(quantity).div(grams).toDecimalPlaces(9).toFixed()
