export const nutrients = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'water'] as const
export type Nutrient = (typeof nutrients)[number]
export type Values = Partial<Record<Nutrient, string>>
export type Bounds = Partial<Record<Nutrient, { low?: string; high?: string }>>
export const profileExportSections = ['meals', 'summaries'] as const
export function profileToday(timezone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date())
}

export const healthNoticeVersion = 'v1'
export type HealthJournalStatus = 'unavailable' | 'disabled' | 'enabled' | 'outdated'
export type TargetModel = {
  proteinPerKg?: string
  carbsPerKg?: string
  fatG?: string
  fatPercent?: string
  waterMl?: string
}
export type AssistedTargetRequest = {
  population: 'applicable-adult'
  calculateConsent: true
  age: number
  heightCm: string
  sex: 'homme' | 'femme'
  weight: { source: 'input'; kg: string; date: string } | { source: 'journal' }
  activityFactor?: string
  energyKcal?: string
  model?: TargetModel
}
export type TargetProvenance =
  | { mode: 'manual' }
  | {
      mode: 'assisted'
      method: 'mifflin-st-jeor-v1'
      weightSource: 'input' | 'journal'
      energySource: 'activity' | 'macros' | 'entered' | 'unchanged'
      modelSource?: 'input' | 'none'
      proposed: Nutrient[]
    }
export type AssistedTargetPreview = {
  revision: string
  targets: Bounds
  proposed: Nutrient[]
  restingKcal: string
  weight: { kg: string; date: string }
  energySource: 'activity' | 'macros' | 'entered' | 'unchanged'
  model?: TargetModel
  warnings: string[]
}
export type Profile = {
  id: string
  name: string
  color: string
  timezone: string
  archived: boolean
  targets: Bounds
  restrictions: string[]
  healthJournal: HealthJournalStatus
  targetProvenance?: TargetProvenance
}
export type CiqualProvenance = {
  source: 'ciqual'
  catalogId: string
  edition: string
  sourceCode: string
  groupCode: string
  basisQuantity: 100
  sourceUrl: string
  retrievedOn: string
  attribution: string
  license: string
  fingerprint: string
  nutrientQuality: Partial<
    Record<
      Nutrient,
      {
        kind: 'published' | 'trace' | 'bound' | 'unknown' | 'absent'
        unit: string
        raw?: string
        limit?: string
        operator?: string
        min?: string
        max?: string
        confidence?: string
        source?: string
      }
    >
  >
}
export type FoodFields = {
  name: string
  aisle: string
  state: string
  unit: 'g' | 'ml'
  values: Values
  allergens: string[] | null
  barcode?: string
}
export type Food = FoodFields & { id: string; provenance?: CiqualProvenance }
export type FoodVersion = Food & {
  familyId: string
  version: number
  status: 'active' | 'superseded' | 'archived'
}
export type CiqualHit = Pick<Food, 'id' | 'name' | 'aisle' | 'state' | 'values'> & {
  unit: 'g'
  allergens: null
}
export type CiqualSearch = { query: string; page: number; edition?: string }
export type CiqualPage = { edition: string | null; items: CiqualHit[]; hasNext: boolean; capped: boolean }
export const ciqualQueryMax = 100
export const foldFoodSearch = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
export type RecipeFields = {
  name: string
  servings: string
  yieldG?: string
  instructions: string
  lines: Line[]
}
export type Recipe = RecipeFields & {
  id: string
  // Référence de la fiche racine pour l’API photo ; à défaut, utiliser id.
  photoId?: string
  previousId?: string
  superseded?: boolean
}
export type Line = { kind: 'food' | 'recipe'; ref: string; quantity: string; unit: 'g' | 'ml' | 'part' }
export const lineRef = ({ kind, ref }: Pick<Line, 'kind' | 'ref'>) => `${kind}:${ref}`
// Les références de lecture restent toutes disponibles. Ce filtre ne concerne que la composition libre.
export function inactiveCompositionRefs(foods: FoodVersion[], recipes: Recipe[]) {
  const inactive = new Set(foods.filter((f) => f.status !== 'active').map((f) => `food:${f.id}`))
  for (const recipe of recipes)
    if (recipe.superseded || recipe.lines.some((line) => inactive.has(lineRef(line))))
      inactive.add(`recipe:${recipe.id}`)
  return inactive
}
export type LeftoverBatch = {
  id: string
  sourceMealId: string | null
  name: string
  preparedOn: string | null
  totalParts: string
  availableParts: string
}
export type LeftoverPortion = { batchId: string; parts: string; consumedParts: string }
export type Meal = {
  id: string
  profileId: string
  groupId: string
  date: string
  time: string
  name: string
  version: number
  status: 'planned' | 'done' | 'partial' | 'skipped' // 'partial' et 'skipped' sont historiques.
  plan: Line[]
  actual: Line[]
  leftover?: LeftoverPortion
}
export type JournalEntry = {
  profileId: string
  date: string
  weight?: string
  sleep?: number
  fatigue?: number
  stress?: number
  note?: string
}
export type Journal = JournalEntry & { id: string; createdAt: string }
export type Favorite = { id: string; name: string; lines: Line[]; presets: Record<string, Line[]> }
export type Total = { values: Values; incomplete: Nutrient[] }
export type Summary = {
  date: string
  planned: Total
  actual: Total
  remaining: Total
  projected: Total
  water: string | null
  closed: boolean
  targets: Bounds
  score: number | null
  coverage: number
}
export type ShoppingItem = {
  key: string
  name: string
  aisle: string
  state: string
  unit: string
  quantity: string
  checked: boolean
  stock: string
  contributions: { name: string; date: string; quantity: string }[]
}
export type InsightWarning = {
  nutrient: Nutrient
  kind: 'insufficient-data' | 'below-target' | 'above-target'
}
export type WeeklyInsight = {
  from: string
  to: string
  eligibleDays: number
  averageScore: number | null
  days: { date: string; closed: boolean; score: number | null; coverage: number }[]
  nutrients: Record<
    Nutrient,
    { eligibleDays: number; average: string | null; averageTarget: NonNullable<Bounds[Nutrient]> }
  >
  warnings: InsightWarning[]
}
export type MealSuggestion = { id: string; name: string; lines: Line[]; total: Total }
export type Suggestions =
  { kind: 'closed' | 'unknown' | 'no-gap' | 'no-candidate' } | { kind: 'available'; items: MealSuggestion[] }
export type ProfileInsights = {
  profileId: string
  consumption?: Pick<Summary, 'date' | 'actual' | 'water'>[]
  current: WeeklyInsight
  previous: WeeklyInsight | null
  suggestions: Suggestions
}
export const calendarModes = ['day', 'week', 'month'] as const
export type CalendarMode = (typeof calendarModes)[number]
export const calendarWeekdays = [1, 2, 3, 4, 5, 6, 7] as const
export const calendarBatchLimit = 128
export const civilDayMs = 86_400_000
const minDate = '0001-01-01',
  maxDate = '9999-12-31'
const midnight = (date: string) => new Date(`${date}T00:00:00Z`)
export const civilDayOffset = (from: string, to: string) =>
  (midnight(to).valueOf() - midnight(from).valueOf()) / civilDayMs
export const civilWeekday = (date: string) => ((midnight(date).getUTCDay() + 6) % 7) + 1
function boundedDate(value: Date) {
  return value.getUTCFullYear() >= 1 && value.getUTCFullYear() <= 9999
    ? value.toISOString().slice(0, 10)
    : null
}
export function shiftCivilDate(date: string, offset: number) {
  const value = midnight(date)
  value.setUTCDate(value.getUTCDate() + offset)
  return boundedDate(value)
}
export function calendarRange(date: string, mode: CalendarMode) {
  if (mode === 'week') {
    const offset = civilWeekday(date) - 1
    return { from: shiftCivilDate(date, -offset) ?? minDate, to: shiftCivilDate(date, 6 - offset) ?? maxDate }
  }
  if (mode === 'month') {
    const from = `${date.slice(0, 7)}-01`
    const last = midnight(from)
    last.setUTCMonth(last.getUTCMonth() + 1, 0)
    return { from, to: last.toISOString().slice(0, 10) }
  }
  return { from: date, to: date }
}
export function stepCalendar(date: string, mode: CalendarMode, step: -1 | 1) {
  if (mode === 'day') return shiftCivilDate(date, step)
  if (mode === 'week') {
    const { from, to } = calendarRange(date, mode)
    return shiftCivilDate(date, step * 7) ?? (step < 0 ? shiftCivilDate(from, -1) : shiftCivilDate(to, 1))
  }
  const month = midnight(`${date.slice(0, 7)}-01`)
  month.setUTCMonth(month.getUTCMonth() + step)
  const first = boundedDate(month)
  if (!first) return null
  const { to } = calendarRange(first, 'month')
  return `${first.slice(0, 7)}-${date.slice(8) < to.slice(8) ? date.slice(8) : to.slice(8)}`
}
export type Workspace = {
  profiles: Profile[]
  foods: FoodVersion[]
  recipes: Recipe[]
  favorites: Favorite[]
  meals: Meal[]
  journal: Journal[]
  summary: Summary | null
  insights: Summary[]
  analysis: ProfileInsights | null
  shopping: ShoppingItem[]
  leftovers: LeftoverBatch[]
  demoAvailable: boolean
  ciqualAvailable?: boolean
  calendarSeries?: string[]
  /** Bilans datés du seul profil actif, s’il est affiché avec les repas. */
  calendarNutrition?: { profileId: string; days: Summary[] }
}
export type View = {
  consumptionHistory?: true
  profileId?: string
  date: string
  from?: string
  to?: string
  original?: boolean
  healthJournal?: true
  profileIds?: string[]
  calendarMode?: CalendarMode
}
type EntryRef = { id: string; version: number }
export type WeeklyRepeat = {
  weekdays: (typeof calendarWeekdays)[number][]
  interval: number
  limit: { count: number } | { until: string }
}
export type Draft<Repeat = { count: number; days: number }> = {
  name: string
  date: string
  time: string
  portions: { profileId: string; lines: Line[] }[]
  source?: EntryRef & { phase?: 'plan' | 'actual' }
  favoriteId?: string
  allowExisting: boolean
  repeat?: Repeat
  mode?: 'suggestion'
}
export type PlanDraft = Draft<{ count: number; days: number } | WeeklyRepeat>
export type CalendarCopy = {
  entries: EntryRef[]
  from: string
  to: string
  profileId?: string
  allowExisting: boolean
}
export type CalendarMove = EntryRef & {
  date: string
  time: string
  scope: 'occurrence' | 'following' | 'series'
}
export type CalendarPreview = {
  revision: string
  entries: {
    id: string
    name: string
    profileId: string
    sourceProfileId: string
    fromDate: string
    fromTime: string
    date: string
    time: string
    occupied: boolean
  }[]
}
export type Command =
  | { type: 'demo' }
  | { type: 'createProfile'; name: string; timezone: string; color: string }
  | { type: 'inviteProfile'; timezone: string; color: string }
  | { type: 'archiveProfile'; profileId: string; archived: boolean }
  | { type: 'targets'; profileId: string; targets: Bounds; restrictions: string[]; date: string }
  | { type: 'previewTargets'; profileId: string; date: string; input: AssistedTargetRequest }
  | {
      type: 'confirmTargets'
      profileId: string
      date: string
      input: AssistedTargetRequest
      revision: string
    }
  | { type: 'food'; food: FoodFields }
  | { type: 'reviseFood'; id: string; expectedVersion: number; food: FoodFields }
  | { type: 'archiveFood'; id: string; expectedVersion: number }
  | { type: 'copyCiqual'; catalogId: string }
  | { type: 'recipe'; recipe: RecipeFields; previousId?: string }
  | { type: 'favorite'; favorite: Omit<Favorite, 'id'> }
  | { type: 'preview'; draft: PlanDraft }
  | { type: 'plan'; draft: PlanDraft; key: string; consumed?: true }
  | { type: 'previewCalendarCopy'; draft: CalendarCopy }
  | { type: 'confirmCalendarCopy'; draft: CalendarCopy; revision: string; key: string }
  | { type: 'previewCalendarMove'; draft: CalendarMove }
  | { type: 'confirmCalendarMove'; draft: CalendarMove; revision: string }
  | { type: 'declareLeftover'; id: string; version: number; parts: string; preparedOn?: string }
  | {
      type: 'planLeftover'
      batchId: string
      profileId: string
      date: string
      time: string
      parts: string
      key: string
    }
  | { type: 'consumeLeftover'; id: string; version: number; parts: string }
  | { type: 'actual'; id: string; version: number; status: 'done'; lines: Line[] }
  | { type: 'reschedule'; id: string; version: number; date: string; time: string }
  | { type: 'deleteMeal'; id: string; version: number }
  | { type: 'undo'; groupId: string }
  | { type: 'water'; profileId: string; date: string; ml: number }
  | { type: 'close'; profileId: string; date: string; closed: boolean }
  | { type: 'enableHealthJournal'; profileId: string; noticeVersion: typeof healthNoticeVersion }
  | { type: 'withdrawHealthJournal'; profileId: string }
  | { type: 'journal'; entry: JournalEntry }
  | { type: 'shopping'; key: string; checked: boolean; stock: string }
  | { type: 'deleteProfile'; profileId: string; confirmation: string; password: string }
export type Feedback = {
  message: string
  conflicts?: string[]
  totals?: { profileId: string; total: Total }[]
  consentUrl?: string
  groupId?: string
  targetPreview?: AssistedTargetPreview
  calendarPreview?: CalendarPreview
  dates?: string[]
}
