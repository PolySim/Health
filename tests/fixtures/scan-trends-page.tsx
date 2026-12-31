import { createRoot } from 'react-dom/client'
import type { ProfileInsights, Workspace } from '../../src/contracts'
import { Library } from '../../src/ui/forms'
import { ConsumptionChart } from '../../src/ui/trends'
import { knownEan, unknownEan } from './ean'

const workspace: Workspace = {
  profiles: [],
  foods: [
    {
      id: '00000000-0000-4000-8000-000000000001',
      familyId: '00000000-0000-4000-8000-000000000002',
      version: 1,
      status: 'active',
      name: 'Riz fictif',
      aisle: 'Sec',
      state: 'Cru',
      unit: 'g',
      values: { kcal: '100' },
      allergens: [],
      barcode: knownEan.code,
    },
    {
      id: '00000000-0000-4000-8000-000000000003',
      familyId: '00000000-0000-4000-8000-000000000004',
      version: 1,
      status: 'active',
      name: `Étiquette fictive ${unknownEan.code}`,
      aisle: 'Sec',
      state: 'Tel que vendu',
      unit: 'g',
      values: {},
      allergens: [],
    },
    {
      id: '00000000-0000-4000-8000-000000000005',
      familyId: '00000000-0000-4000-8000-000000000006',
      version: 1,
      status: 'active',
      name: 'Produit UPC fictif',
      aisle: 'Sec',
      state: 'Cru',
      unit: 'g',
      values: {},
      allergens: null,
      barcode: '123456000070',
    },
  ],
  recipes: [],
  favorites: [],
  meals: [],
  journal: [],
  summary: null,
  insights: [],
  analysis: null,
  shopping: [],
  leftovers: [],
  demoAvailable: false,
}
const days: NonNullable<ProfileInsights['consumption']> = [
  { date: '2028-01-01', actual: { values: { kcal: '900' }, incomplete: [] }, water: null },
  { date: '2028-01-02', actual: { values: { kcal: '60' }, incomplete: [] }, water: null },
  { date: '2028-02-29', actual: { values: { kcal: '80' }, incomplete: [] }, water: null },
  { date: '2028-03-02', actual: { values: {}, incomplete: ['kcal'] }, water: null },
  { date: '2028-03-30', actual: { values: { kcal: '25' }, incomplete: ['kcal'] }, water: null },
  { date: '2028-03-31', actual: { values: { kcal: '0' }, incomplete: [] }, water: '0' },
  { date: '2028-04-01', actual: { values: { kcal: '999' }, incomplete: [] }, water: null },
]
createRoot(document.body).render(
  <>
    <Library
      data={workspace}
      run={() => {
        throw new Error('Écriture inattendue dans la fixture')
      }}
    />
    <ConsumptionChart days={days} to="2028-03-31" />
  </>,
)
