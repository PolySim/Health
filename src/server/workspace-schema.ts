import { Decimal } from 'decimal.js'
import { z } from 'zod'
import {
  calendarBatchLimit,
  calendarKinds,
  calendarModes,
  calendarWeekdays,
  civilDayOffset,
  ciqualQueryMax,
  foldFoodSearch,
  healthNoticeVersion,
  siiNoticeVersion,
  trainingGap,
  trainingIntensities,
  type CiqualSearch,
  type Command,
  type View,
} from '../contracts'

const nonempty = (max: number) => z.string().max(max).trim().min(1)
const longText = z
  .string()
  .max(4000)
  .refine((value) => !value.includes('\0'))
const label = nonempty(120).refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
export const workspaceUserIdSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => !value.includes('\0'))
export const workspaceIdSchema = z.uuid().transform((value) => value.toLowerCase())
export const workspaceNameSchema = label
export const consentTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const rightsTokenSchema = z.string().regex(/^r_[A-Za-z0-9_-]{43}$/)
export const purgeRightsConfirmation = 'EFFACER'
export const workspaceDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`)
    return (
      value >= '0001-01-01' && Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
    )
  }, 'Date civile invalide.')
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const timezone = nonempty(80).refine((value) => {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: value })
    return true
  } catch {
    return false
  }
}, 'Fuseau IANA invalide.')
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const int = (min: number, max: number) => z.number().int().min(min).max(max)
const version = int(1, 2_147_483_647)
const ciqualEdition = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const ciqualId = z.string().regex(/^ciqual:[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[0-9]{1,32}$/)
export const ciqualPageSize = 20
export const ciqualPageLimit = 10
const catalogSearch = z
  .strictObject({
    query: z
      .string()
      .max(ciqualQueryMax)
      .transform(foldFoodSearch)
      .refine((value) => value.replaceAll(' ', '').length >= 3),
    page: int(1, ciqualPageLimit),
    edition: ciqualEdition.optional(),
  })
  .refine(({ page, edition }) => page === 1 || edition !== undefined)
const decimal = z
  .string()
  .max(24)
  .trim()
  .regex(/^\d{1,12}(?:[.,]\d{1,9})?$/)
  .transform((value) => value.replace(',', '.'))
const positive = decimal.refine((value) => /[1-9]/.test(value), 'Quantité strictement positive attendue.')
const inRange = (min: number, max: number) =>
  positive.refine((value) => new Decimal(value).gte(min) && new Decimal(value).lte(max))
export const assistedWeightSchema = inRange(20, 500)
const targetModel = z
  .strictObject({
    proteinPerKg: inRange(0, 100).optional(),
    carbsPerKg: inRange(0, 100).optional(),
    fatG: inRange(0, 10_000).optional(),
    fatPercent: inRange(0, 100).optional(),
    waterMl: inRange(0, 100_000).optional(),
  })
  .refine(
    (model) =>
      Object.values(model).some((value) => value !== undefined) && (!model.fatG || !model.fatPercent),
    'Renseignez au moins une cible, avec les lipides en grammes ou en pourcentage, pas les deux.',
  )
const assistedTargetInput = z
  .strictObject({
    population: z.literal('applicable-adult'),
    calculateConsent: z.literal(true),
    age: int(18, 120),
    heightCm: inRange(50, 300),
    sex: z.enum(['homme', 'femme']),
    weight: z.discriminatedUnion('source', [
      z.strictObject({ source: z.literal('input'), kg: assistedWeightSchema, date: workspaceDateSchema }),
      z.strictObject({ source: z.literal('journal') }),
    ]),
    activityFactor: inRange(1, 5).optional(),
    energyKcal: inRange(0, 100_000).optional(),
    model: targetModel.optional(),
    sessionId: workspaceIdSchema.optional(),
  })
  .refine(
    ({ model, sessionId }) => !model || !sessionId,
    'Choisissez des cibles saisies ou un seul modèle de séance.',
  )
const bound = z
  .strictObject({ low: positive.optional(), high: positive.optional() })
  .refine(
    ({ low, high }) => low === undefined || high === undefined || new Decimal(low).lte(high),
    'La borne minimale dépasse la borne maximale.',
  )
const bounds = z.strictObject({
  kcal: bound.optional(),
  protein: bound.optional(),
  carbs: bound.optional(),
  fat: bound.optional(),
  fiber: bound.optional(),
  water: bound.optional(),
})
const values = z.strictObject({
  kcal: decimal.optional(),
  protein: decimal.optional(),
  carbs: decimal.optional(),
  fat: decimal.optional(),
  fiber: decimal.optional(),
  water: decimal.optional(),
})
const line = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('food'),
    ref: workspaceIdSchema,
    quantity: positive,
    unit: z.enum(['g', 'ml']),
  }),
  z.strictObject({
    kind: z.literal('recipe'),
    ref: workspaceIdSchema,
    quantity: positive,
    unit: z.enum(['part', 'g']),
  }),
])
const lines = z.array(line).min(1).max(64)
const labels = z.array(label).max(64)
const food = z.strictObject({
  name: label,
  aisle: label,
  state: label,
  unit: z.enum(['g', 'ml']),
  values,
  allergens: labels.nullable(),
  barcode: z
    .string()
    .regex(/^\d{1,32}$/)
    .optional(),
})
const recipe = z.strictObject({
  name: label,
  servings: positive,
  yieldG: positive.optional(),
  instructions: longText,
  lines,
})
const favorite = z.strictObject({
  name: label,
  lines,
  presets: z.record(z.uuid(), lines).refine((p) => Object.keys(p).length <= 32),
})
const mealRef = { id: workspaceIdSchema, version }
const planKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/)
const revision = z.string().regex(/^[0-9a-f]{64}$/)
const fixedRepeat = z
  .strictObject({ count: int(1, 52), days: int(1, 365) })
  .refine(({ count, days }) => (count - 1) * days <= 365, 'Répétition limitée à un an.')
const weeklyRepeat = z.strictObject({
  weekdays: z
    .array(z.literal(calendarWeekdays))
    .min(1)
    .max(7)
    .refine((days) => new Set(days).size === days.length),
  interval: int(1, 52),
  limit: z.union([z.strictObject({ count: int(1, 52) }), z.strictObject({ until: workspaceDateSchema })]),
})
const calendarCopy = z.strictObject({
  entries: z
    .array(z.strictObject({ ...mealRef, kind: z.enum(calendarKinds) }))
    .min(1)
    .max(calendarBatchLimit)
    .refine((refs) => new Set(refs.map(({ kind, id }) => `${kind}:${id}`)).size === refs.length),
  from: workspaceDateSchema,
  to: workspaceDateSchema,
  profileId: workspaceIdSchema.optional(),
  allowExisting: z.boolean(),
})
const calendarMove = z.strictObject({
  ...mealRef,
  date: workspaceDateSchema,
  time,
  scope: z.enum(['occurrence', 'following', 'series']),
})
const draft = z
  .strictObject({
    name: label,
    date: workspaceDateSchema,
    time,
    allowExisting: z.boolean(),
    portions: z
      .array(z.strictObject({ profileId: workspaceIdSchema, lines }))
      .min(1)
      .max(32),
    source: z.strictObject({ ...mealRef, phase: z.enum(['plan', 'actual']).optional() }).optional(),
    favoriteId: workspaceIdSchema.optional(),
    repeat: z.union([fixedRepeat, weeklyRepeat]).optional(),
    mode: z.literal('suggestion').optional(),
  })
  .refine(
    ({ date, repeat }) =>
      !repeat ||
      !('weekdays' in repeat) ||
      !('until' in repeat.limit) ||
      (civilDayOffset(date, repeat.limit.until) >= 0 && civilDayOffset(date, repeat.limit.until) <= 365),
    'Répétition limitée à un an.',
  )
  .refine(({ source, favoriteId }) => !source || !favoriteId, 'Choisissez un seul modèle à copier.')
  .refine(
    ({ mode, portions, repeat, source, favoriteId, allowExisting }) =>
      mode !== 'suggestion' || (portions.length === 1 && !repeat && !source && !favoriteId && !allowExisting),
    'Une suggestion concerne une seule portion et une seule date.',
  )
const distance = decimal.refine((value) => new Decimal(value).lte(100_000))
const elevation = int(0, 100_000)
const training = z
  .strictObject({
    profileId: workspaceIdSchema,
    date: workspaceDateSchema,
    time,
    name: label,
    sport: label,
    minutes: int(1, 1440),
    sessionType: label.optional(),
    distanceKm: distance.optional(),
    elevationM: elevation.optional(),
    intensity: z.enum(trainingIntensities).optional(),
    sets: int(1, 1000).optional(),
    reps: int(1, 1000).optional(),
    recoverySeconds: int(0, 86_400).optional(),
    status: z.enum(['planned', 'done', 'adapted', 'cancelled']),
    actualMinutes: int(0, 1440).optional(),
    actualDistanceKm: distance.optional(),
    actualElevationM: elevation.optional(),
    chronoSeconds: int(0, 86_400).optional(),
    effort: int(1, 10).optional(),
    targetModel: targetModel.optional(),
    note: z
      .string()
      .max(4000)
      .trim()
      .min(1)
      .refine((value) => !value.includes('\0'))
      .optional(),
  })
  .refine(
    ({ status, actualMinutes, actualDistanceKm, actualElevationM, chronoSeconds, effort, note }) =>
      status === 'done' ||
      status === 'adapted' ||
      [actualMinutes, actualDistanceKm, actualElevationM, chronoSeconds, effort, note].every(
        (value) => value === undefined,
      ),
    'Pas de réalisé pour une séance prévue ou annulée.',
  )
const journal = z
  .strictObject({
    profileId: workspaceIdSchema,
    date: workspaceDateSchema,
    weight: positive.optional(),
    sleep: int(0, 1440).optional(),
    fatigue: int(0, 10).optional(),
    stress: int(0, 10).optional(),
    note: z
      .string()
      .max(4000)
      .trim()
      .min(1)
      .refine((value) => !value.includes('\0'))
      .optional(),
  })
  .refine(
    ({ weight, sleep, fatigue, stress, note }) =>
      [weight, sleep, fatigue, stress, note].some((value) => value !== undefined),
    'Renseignez au moins une observation.',
  )
const profileDate = { profileId: workspaceIdSchema, date: workspaceDateSchema }
const siiText = longText.pipe(z.string().trim().min(1)).optional()
const siiObservation = z
  .strictObject({
    ...profileDate,
    time,
    pain: int(0, 10).optional(),
    bloating: int(0, 10).optional(),
    bristol: int(1, 7).optional(),
    urgency: z.boolean().optional(),
    incomplete: z.boolean().optional(),
    context: siiText,
    note: siiText,
  })
  .refine(
    ({ pain, bloating, bristol, urgency, incomplete, context, note }) =>
      [pain, bloating, bristol, urgency, incomplete, context, note].some((value) => value !== undefined),
    'Renseignez au moins une observation.',
  )

// Les entrées sont des valeurs JSON : supprimer les propriétés optionnelles explicitement
// undefined assure aussi la compatibilité avec exactOptionalPropertyTypes.
type WithoutUndefined<T> = T extends (infer Item)[]
  ? WithoutUndefined<Item>[]
  : T extends object
    ? { [K in keyof T]: WithoutUndefined<Exclude<T[K], undefined>> }
    : T
const compact = <T>(value: T): WithoutUndefined<T> => JSON.parse(JSON.stringify(value)) as WithoutUndefined<T>

export const ciqualSearchSchema = catalogSearch.transform(compact)

export const commandSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('demo') }),
    z.strictObject({ type: z.literal('createProfile'), name: label, timezone, color }),
    z.strictObject({ type: z.literal('inviteProfile'), timezone, color }),
    z.strictObject({
      type: z.literal('archiveProfile'),
      profileId: workspaceIdSchema,
      archived: z.boolean(),
    }),
    z.strictObject({ type: z.literal('targets'), ...profileDate, targets: bounds, restrictions: labels }),
    z.strictObject({ type: z.literal('previewTargets'), ...profileDate, input: assistedTargetInput }),
    z.strictObject({
      type: z.literal('confirmTargets'),
      ...profileDate,
      input: assistedTargetInput,
      revision: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    z.strictObject({ type: z.literal('food'), food }),
    z.strictObject({ type: z.literal('reviseFood'), id: workspaceIdSchema, expectedVersion: version, food }),
    z.strictObject({ type: z.literal('archiveFood'), id: workspaceIdSchema, expectedVersion: version }),
    z.strictObject({ type: z.literal('copyCiqual'), catalogId: ciqualId }),
    z.strictObject({ type: z.literal('recipe'), recipe, previousId: workspaceIdSchema.optional() }),
    z.strictObject({ type: z.literal('favorite'), favorite }),
    z.strictObject({ type: z.literal('preview'), draft }),
    z.strictObject({ type: z.literal('plan'), draft, key: planKey, consumed: z.literal(true).optional() }),
    z.strictObject({ type: z.literal('previewCalendarCopy'), draft: calendarCopy }),
    z.strictObject({ type: z.literal('confirmCalendarCopy'), draft: calendarCopy, revision, key: planKey }),
    z.strictObject({ type: z.literal('previewCalendarMove'), draft: calendarMove }),
    z.strictObject({ type: z.literal('confirmCalendarMove'), draft: calendarMove, revision }),
    z.strictObject({
      type: z.literal('declareLeftover'),
      ...mealRef,
      parts: positive,
      preparedOn: workspaceDateSchema.optional(),
    }),
    z.strictObject({
      type: z.literal('planLeftover'),
      batchId: workspaceIdSchema,
      ...profileDate,
      time,
      parts: positive,
      key: planKey,
    }),
    z.strictObject({ type: z.literal('consumeLeftover'), ...mealRef, parts: decimal }),
    z
      .strictObject({
        type: z.literal('actual'),
        ...mealRef,
        status: z.enum(['planned', 'done', 'partial', 'skipped']),
        lines: z.array(line).max(64),
      })
      .refine(
        ({ status, lines }) => (status === 'done' || status === 'partial') === lines.length > 0,
        'Renseignez le réel seulement pour un repas consommé.',
      ),
    z.strictObject({ type: z.literal('reschedule'), ...mealRef, date: workspaceDateSchema, time }),
    z.strictObject({ type: z.literal('deleteMeal'), ...mealRef }),
    z.strictObject({ type: z.literal('undo'), groupId: workspaceIdSchema }),
    z.strictObject({ type: z.literal('water'), ...profileDate, ml: int(-10_000, 10_000) }),
    z.strictObject({ type: z.literal('close'), ...profileDate, closed: z.boolean(), skipOpen: z.boolean() }),
    z
      .strictObject({
        type: z.literal('training'),
        entry: training,
        id: workspaceIdSchema.optional(),
        expectedVersion: version.optional(),
        repeat: fixedRepeat.optional(),
        noteConsent: z.literal(true).optional(),
      })
      .refine(
        ({ id, expectedVersion, repeat, noteConsent, entry }) =>
          (id || expectedVersion === undefined) &&
          (!repeat || (!id && entry.status === 'planned')) &&
          (entry.note === undefined || noteConsent === true),
      ),
    z.strictObject({ type: z.literal('saveTrainingTemplate'), ...mealRef }),
    z.strictObject({
      type: z.literal('deleteTrainingTemplate'),
      id: workspaceIdSchema,
      profileId: workspaceIdSchema,
    }),
    z.strictObject({
      type: z.literal('trainingGap'),
      profileId: workspaceIdSchema,
      minutes: int(trainingGap.min, trainingGap.max).nullable(),
    }),
    z.strictObject({ type: z.literal('confirmTrainingSnack'), ...mealRef, revision, key: planKey }),
    z.strictObject({
      type: z.literal('enableHealthJournal'),
      profileId: workspaceIdSchema,
      noticeVersion: z.literal(healthNoticeVersion),
    }),
    z.strictObject({ type: z.literal('withdrawHealthJournal'), profileId: workspaceIdSchema }),
    z.strictObject({ type: z.literal('journal'), entry: journal }),
    z.strictObject({
      type: z.literal('enableSiiJournal'),
      profileId: workspaceIdSchema,
      noticeVersion: z.literal(siiNoticeVersion),
      accepted: z.literal(true),
      expectedConsentRevision: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
    }),
    z.strictObject({
      type: z.literal('withdrawSiiJournal'),
      profileId: workspaceIdSchema,
      consentId: workspaceIdSchema,
    }),
    z.strictObject({
      type: z.literal('recordSiiObservation'),
      consentId: workspaceIdSchema,
      entry: siiObservation,
    }),
    z.strictObject({
      type: z.literal('shopping'),
      key: workspaceIdSchema,
      checked: z.boolean(),
      stock: decimal,
    }),
    z.strictObject({
      type: z.literal('deleteProfile'),
      profileId: workspaceIdSchema,
      confirmation: label,
      password: z.string().min(1).max(1024),
    }),
  ])
  .transform(compact)

export const rangeValid = (from: string, to: string) => {
  const span = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)
  return span >= 0 && span <= 365 * 86_400_000
}
export const viewSchema = z
  .strictObject({
    date: workspaceDateSchema,
    profileId: workspaceIdSchema.optional(),
    from: workspaceDateSchema.optional(),
    to: workspaceDateSchema.optional(),
    original: z.boolean().optional(),
    healthJournal: z.literal(true).optional(),
    siiJournal: z.literal(true).optional(),
    profileIds: z.array(workspaceIdSchema).max(64).optional(),
    calendarMode: z.enum(calendarModes).optional(),
    calendarKind: z.enum([...calendarKinds, 'all']).optional(),
  })
  .refine(
    (view) => rangeValid(view.from ?? view.date, view.to ?? view.date),
    'Période invalide (366 jours au maximum).',
  )
  .transform(compact)

// Keep schema outputs compatible with the shared contracts without allowing unknown keys.
type Check<T extends true> = T
export type WorkspaceSchemaContract = Check<
  z.output<typeof commandSchema> extends Command
    ? z.output<typeof viewSchema> extends View
      ? z.output<typeof ciqualSearchSchema> extends CiqualSearch
        ? true
        : false
      : false
    : false
>
