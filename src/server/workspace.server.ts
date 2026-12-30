import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { PoolClient, QueryResultRow } from 'pg'
import {
  calendarRange,
  civilDayOffset,
  civilWeekday,
  shiftCivilDate,
  healthNoticeVersion,
  siiNoticeVersion,
  siiTimezoneUnavailable,
  inactiveCompositionRefs,
  type CalendarCopy,
  type CalendarMove,
  type CalendarPreview,
  type Bounds,
  type TargetProvenance,
  type CiqualPage,
  type CiqualSearch,
  type Command,
  type PlanDraft,
  type Favorite,
  type Feedback,
  type Food,
  type FoodVersion,
  type Journal,
  type JournalEntry,
  type SiiObservation,
  type LeftoverBatch,
  type Line,
  type Meal,
  type Profile,
  type Recipe,
  type Summary,
  type Training,
  type TrainingPlan,
  type TrainingTemplate,
  type TrainingContext,
  type TrainingRevision,
  type View,
  type Workspace,
} from '../contracts'
import { calculate } from '../nutrition'
import { pool } from './db.server'
import {
  assistedWeightSchema,
  ciqualSearchSchema,
  commandSchema,
  consentTokenSchema,
  purgeRightsConfirmation,
  rangeValid,
  rightsTokenSchema,
  viewSchema,
  workspaceDateSchema,
  workspaceIdSchema,
  workspaceNameSchema,
  workspaceUserIdSchema,
} from './workspace-schema'
import {
  buildShopping,
  copyBatchIngredients,
  daily,
  mealSuggestions,
  portionTotal,
  requireAvailableComposition,
  scaleBatchIngredients,
  weeklyInsight,
  WorkspaceError,
  type Catalog,
  type ShoppingState,
} from './workspace-nutrition'
import { ciqualSnapshot, searchCiqualPage } from './workspace-catalog'
import { proposeTargets } from './workspace-targets'

export { commandSchema, viewSchema } from './workspace-schema'
export const consentNoticeVersion = 'v1'
const consentPurpose = 'household_nutrition_training'
const healthPurpose = 'personal_health_journal'
const healthUnavailable = 'Le journal de santé est réservé à votre propre profil.'
const healthDisabled = 'Activez le journal de santé dans les paramètres avant de saisir une observation.'
const siiUnavailable = 'Le journal SII est réservé à votre propre profil.'
const staleSiiConsent = 'L’accord SII a changé ou a été retiré. Rechargez la page avant de réessayer.'
const siiDisabled = 'Activez le journal SII dans les Réglages avant de saisir une observation.'
const scoreVersion = 'v1'
const dateError = 'Période invalide (366 jours au maximum).'
const unavailable = 'Élément introuvable ou indisponible.'
const archived = 'Ce profil est archivé.'
const stale = 'Le repas a changé. Rechargez la page et créez un nouvel aperçu.'
const dayClosed = 'Cette journée est clôturée. Rouvrez-la avant de la modifier.'
const json = JSON.stringify
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const ok = (message: string): Feedback => ({ message })
const fail = (message: string): never => {
  throw new WorkspaceError(message)
}
const demoEnabled = () => process.env.ALLOW_DEMO === 'true'

const shiftDate = shiftCivilDate

function draftDates({ date, repeat }: Pick<PlanDraft, 'date' | 'repeat'>) {
  if (!repeat) return [date]
  if ('days' in repeat)
    return Array.from({ length: repeat.count }, (_, i) => shiftDate(date, i * repeat.days) ?? fail(dateError))
  const firstWeekday = civilWeekday(date)
  const count = 'count' in repeat.limit ? repeat.limit.count : undefined
  const span = 'until' in repeat.limit ? civilDayOffset(date, repeat.limit.until) : 365
  const dates: string[] = []
  for (let offset = 0; offset <= span; offset++) {
    const index = firstWeekday - 1 + offset
    const weekday = ((index % 7) + 1) as (typeof repeat.weekdays)[number]
    if (Math.floor(index / 7) % repeat.interval !== 0 || !repeat.weekdays.includes(weekday)) continue
    dates.push(shiftDate(date, offset) ?? fail(dateError))
    if (dates.length === count) break
    if (dates.length > 52) fail('Limitez la série à 52 occurrences.')
  }
  if (!dates.length || (count !== undefined && dates.length !== count))
    fail('Aucune série complète possible sur cette période (un an au maximum).')
  return dates
}

async function rows<T extends QueryResultRow>(db: PoolClient, sql: string, params: unknown[] = []) {
  return (await db.query<T>(sql, params)).rows
}
async function first<T extends QueryResultRow>(
  db: PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  return (await rows<T>(db, sql, params))[0]
}

// La connexion sort toujours de la transaction avant d'être rendue au pool. Le rôle et
// les paramètres locaux ne sont jamais réutilisés pour la requête du compte suivant.
async function transaction<T>(
  owner: string | null,
  read: boolean,
  work: (db: PoolClient) => Promise<T>,
): Promise<T> {
  let db: PoolClient | undefined
  let discard = false
  try {
    if (owner !== null && !workspaceUserIdSchema.safeParse(owner).success) fail(unavailable)
    db = await pool.connect()
    await db.query(
      read ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN ISOLATION LEVEL READ COMMITTED',
    )
    await db.query('SET LOCAL ROLE cadence_scope')
    await db.query(
      "SET LOCAL DateStyle TO 'ISO, YMD'; SET LOCAL TIME ZONE 'UTC'; SET LOCAL search_path TO pg_catalog, public; SET LOCAL lock_timeout TO '5s'",
    )
    await db.query(
      `SELECT set_config('cadence.owner_id', $1, true), set_config('cadence.consent_digest', '', true),
      set_config('cadence.rights_digest', '', true)`,
      [owner ?? ''],
    )
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    if (db) {
      try {
        await db.query('ROLLBACK')
      } catch {
        discard = true
      }
    }
    if (error instanceof WorkspaceError) throw error
    // Les détails PostgreSQL contiennent potentiellement des identifiants ou des données.
    throw new WorkspaceError('Opération indisponible. Réessayez dans un instant.')
  } finally {
    db?.release(discard)
  }
}

type Household = { self_created: boolean; demo_loaded: boolean }
const household = (db: PoolClient, owner: string) =>
  first<Household & { ciqual_available: boolean }>(
    db,
    `SELECT self_created, demo_loaded,
    current_setting('log_parameter_max_length') = '0'
      AND coalesce(has_table_privilege(to_regclass('public.ciqual_current'), 'SELECT'), false) AS ciqual_available
    FROM public.cadence_households WHERE owner_id=$1`,
    [owner],
  )

// Toutes les mutations domaine d'un même compte (y compris l'acceptation publique)
// partagent ce verrou. La réévaluation d'un aperçu et les écritures sont indissociables.
async function lockHousehold(db: PoolClient, owner: string, create = true) {
  if (create)
    await db.query('INSERT INTO public.cadence_households (owner_id) VALUES ($1) ON CONFLICT DO NOTHING', [
      owner,
    ])
  return (
    (await first<Household>(
      db,
      'SELECT self_created, demo_loaded FROM public.cadence_households WHERE owner_id=$1 FOR UPDATE',
      [owner],
    )) ?? fail(unavailable)
  )
}

type Person = Pick<Profile, 'id' | 'name' | 'color' | 'timezone' | 'archived'> & {
  origin: 'self' | 'consent' | 'demo'
  withdrawnAt: string | null
}
type Settings = { date: string; targets: Bounds; restrictions: string[] }
type Day = { date: string; version: number; closed: boolean; summary: Summary | null }
type Water = { date: string; water: string }
const emptySettings = { targets: {}, restrictions: [] } satisfies Omit<Settings, 'date'>

async function person(db: PoolClient, owner: string, profileId: string, active = true) {
  const profile =
    (await first<Person>(
      db,
      `SELECT id,name,color,timezone,archived,origin,withdrawn_at::text AS "withdrawnAt"
    FROM public.cadence_profiles WHERE owner_id=$1 AND id=$2`,
      [owner, profileId],
    )) ?? fail(unavailable)
  if (active && profile.archived) fail(archived)
  return profile
}

async function settingsAt(db: PoolClient, owner: string, profileId: string, date: string) {
  return (
    (await first<Settings & { version: number }>(
      db,
      `SELECT date::text,version,targets,restrictions FROM public.cadence_profile_settings
    WHERE owner_id=$1 AND profile_id=$2 AND date <= $3 ORDER BY date DESC, version DESC LIMIT 1`,
      [owner, profileId, date],
    )) ?? emptySettings
  )
}

// Une acceptation puis son retrait comptent chacun comme une nouvelle révision.
// Tant que le profil existe, ses accords sont conservés : aucun tri par horloge n’est nécessaire.
const siiConsentState = `SELECT (count(*) + count(revoked_at))::text AS revision,
  max(id::text) FILTER (WHERE active) AS id, max(notice_version) FILTER (WHERE active) AS notice_version
  FROM public.cadence_sii_consents`

async function profilesAt(db: PoolClient, owner: string, date: string) {
  return rows<Profile>(
    db,
    `SELECT p.id,p.name,p.color,p.timezone,p.archived,
    coalesce(s.targets,'{}'::jsonb) AS targets, coalesce(s.restrictions,'[]'::jsonb) AS restrictions,
    coalesce(s.provenance,'{"mode":"manual"}'::jsonb) AS "targetProvenance",
    CASE WHEN p.origin <> 'self' THEN 'unavailable' WHEN c.id IS NULL THEN 'disabled'
      WHEN c.notice_version = $3 THEN 'enabled' ELSE 'outdated' END AS "healthJournal",
    CASE WHEN p.origin <> 'self' THEN 'unavailable' WHEN si.id IS NULL THEN 'disabled'
      WHEN si.notice_version = $4 THEN 'enabled' ELSE 'outdated' END AS "siiJournal",
    si.id AS "siiConsentId", si.revision AS "siiConsentRevision"
    FROM public.cadence_profiles p LEFT JOIN LATERAL (
      SELECT targets,restrictions,provenance FROM public.cadence_profile_settings s
      WHERE s.owner_id=$1 AND s.profile_id=p.id AND s.date <= $2 ORDER BY s.date DESC,s.version DESC LIMIT 1
    ) s ON true LEFT JOIN public.cadence_health_consents c
      ON c.owner_id=p.owner_id AND c.profile_id=p.id AND c.active
    LEFT JOIN LATERAL (
      ${siiConsentState} WHERE owner_id=p.owner_id AND profile_id=p.id
    ) si ON p.origin = 'self'
    WHERE p.owner_id=$1 AND p.withdrawn_at IS NULL ORDER BY p.created_at,p.id`,
    [owner, date, healthNoticeVersion, siiNoticeVersion],
  )
}

async function insertPerson(
  db: PoolClient,
  owner: string,
  profile: Pick<Person, 'name' | 'timezone' | 'color'>,
  origin: 'self' | 'consent' | 'demo',
) {
  const id = randomUUID()
  await db.query(
    `INSERT INTO public.cadence_profiles (owner_id,id,name,timezone,color,origin)
    VALUES ($1,$2,$3,$4,$5,$6)`,
    [owner, id, profile.name, profile.timezone, profile.color, origin],
  )
  return id
}

// Les profils archivés restent restaurables ; les profils retirés ne subsistent que pour leurs droits.
async function hasVisibleProfiles(db: PoolClient, owner: string) {
  return Boolean(
    await first(
      db,
      'SELECT 1 FROM public.cadence_profiles WHERE owner_id=$1 AND withdrawn_at IS NULL LIMIT 1',
      [owner],
    ),
  )
}

async function dayAt(db: PoolClient, owner: string, profileId: string, date: string) {
  return first<Day>(
    db,
    `SELECT date::text,version,closed,summary FROM public.cadence_day_revisions
    WHERE owner_id=$1 AND profile_id=$2 AND date=$3 ORDER BY version DESC LIMIT 1`,
    [owner, profileId, date],
  )
}

async function requireOpen(db: PoolClient, owner: string, profileId: string, date: string) {
  if ((await dayAt(db, owner, profileId, date))?.closed) fail(dayClosed)
}

type RecipeDetail = Omit<Recipe, 'id' | 'superseded'>

async function catalogFor(db: PoolClient, owner: string): Promise<Catalog> {
  // Le calcul des repas ne lit que les références privées, jamais l'édition CIQUAL active.
  const foods = (
    await rows<Pick<FoodVersion, 'id' | 'familyId' | 'version' | 'status'> & { detail: Omit<Food, 'id'> }>(
      db,
      'SELECT id,family_id AS "familyId",version,status,detail FROM public.cadence_foods WHERE owner_id=$1 ORDER BY created_at,id',
      [owner],
    )
  ).map(({ detail, ...ref }) => ({ ...detail, ...ref }))
  const recipeRows = await rows<{ id: string; detail: RecipeDetail }>(
    db,
    'SELECT id,detail FROM public.cadence_recipes WHERE owner_id=$1 ORDER BY created_at,id',
    [owner],
  )
  const replaced = new Set(recipeRows.map(({ detail }) => detail.previousId))
  const recipes = recipeRows.map(({ id, detail }) => ({
    ...detail,
    id,
    ...(replaced.has(id) && { superseded: true }),
  }))
  return { foods, recipes }
}

async function insertFood(
  db: PoolClient,
  owner: string,
  detail: Omit<Food, 'id'>,
  revision?: { family_id: string; version: number },
) {
  const id = randomUUID()
  await db.query(
    `INSERT INTO public.cadence_foods (owner_id,id,family_id,version,detail) VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [owner, id, revision?.family_id ?? id, (revision?.version ?? 0) + 1, json(detail)],
  )
  return id
}

async function changeFood(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'reviseFood' | 'archiveFood' }>,
) {
  // Sous le verrou foyer : la fiche active attendue est retirée et sa remplaçante
  // est éventuellement insérée dans la même transaction, sans toucher aux références.
  const status = cmd.type === 'reviseFood' ? 'superseded' : 'archived'
  const prior = await first<{
    family_id: string
    version: number
    provenance: NonNullable<Food['provenance']> | null
  }>(
    db,
    `UPDATE public.cadence_foods SET status=$4 WHERE owner_id=$1 AND id=$2 AND version=$3 AND status='active'
      RETURNING family_id,version,detail->'provenance' AS provenance`,
    [owner, cmd.id, cmd.expectedVersion, status],
  )
  if (!prior) return fail('Fiche alimentaire introuvable ou modifiée. Rechargez la bibliothèque.')
  if (cmd.type === 'archiveFood') return ok('Aliment archivé.')
  await insertFood(
    db,
    owner,
    { ...cmd.food, ...(prior.provenance ? { provenance: prior.provenance } : {}) },
    prior,
  )
  return ok('Nouvelle version enregistrée.')
}

export async function searchWorkspaceCiqual(owner: string, search: CiqualSearch): Promise<CiqualPage> {
  const parsed = ciqualSearchSchema.safeParse(search)
  if (!parsed.success)
    return fail(
      'Recherche CIQUAL invalide. Saisissez au moins trois lettres ou chiffres et relancez la recherche.',
    )
  return transaction(owner, true, (db) => searchCiqualPage(db, parsed.data))
}

async function copyCiqual(db: PoolClient, owner: string, catalogId: string): Promise<Feedback> {
  const existing = await first<{ status: FoodVersion['status'] }>(
    db,
    `SELECT status FROM public.cadence_foods WHERE owner_id=$1
    AND detail->'provenance'->>'source' = 'ciqual' AND detail->'provenance'->>'catalogId' = $2
    ORDER BY version DESC LIMIT 1`,
    [owner, catalogId],
  )
  if (existing)
    return ok(
      existing.status === 'archived'
        ? 'Cette copie privée CIQUAL est archivée.'
        : 'Cet aliment CIQUAL est déjà dans votre bibliothèque.',
    )
  const snapshot =
    (await ciqualSnapshot(db, catalogId)) ??
    fail('Cette fiche CIQUAL n’est plus disponible. Relancez la recherche.')
  await insertFood(db, owner, snapshot)
  return ok('Copie privée ajoutée à vos aliments.')
}

async function favoritesFor(db: PoolClient, owner: string): Promise<Favorite[]> {
  return rows<Favorite>(
    db,
    `SELECT f.id,f.name,f.lines,coalesce((
    SELECT jsonb_object_agg(p.profile_id,p.lines) FROM public.cadence_favorite_presets p
    JOIN public.cadence_profiles subject ON subject.owner_id=p.owner_id AND subject.id=p.profile_id
    WHERE p.owner_id=$1 AND p.favorite_id=f.id AND subject.withdrawn_at IS NULL
  ),'{}'::jsonb) AS presets FROM public.cadence_favorites f WHERE f.owner_id=$1 ORDER BY f.created_at,f.id`,
    [owner],
  )
}

async function insertFavorite(db: PoolClient, owner: string, favorite: Omit<Favorite, 'id'>) {
  const id = randomUUID()
  await db.query(
    'INSERT INTO public.cadence_favorites (owner_id,id,name,lines) VALUES ($1,$2,$3,$4::jsonb)',
    [owner, id, favorite.name, json(favorite.lines)],
  )
  for (const [profileId, lines] of Object.entries(favorite.presets)) {
    await db.query(
      `INSERT INTO public.cadence_favorite_presets (owner_id,favorite_id,profile_id,lines) VALUES ($1,$2,$3,$4::jsonb)`,
      [owner, id, profileId, json(lines)],
    )
  }
}

const mealColumns = `id,profile_id AS "profileId",group_id AS "groupId",date::text AS date,left(time::text,5) AS time,name,version,status,plan,actual,
  CASE WHEN leftover_batch_id IS NOT NULL THEN jsonb_build_object('batchId',leftover_batch_id,
    'parts',trim_scale(leftover_parts)::text,'consumedParts',trim_scale(leftover_consumed_parts)::text) END AS leftover`
type MealRow = Omit<Meal, 'leftover'> & { leftover: NonNullable<Meal['leftover']> | null }
const fromMealRow = ({ leftover, ...meal }: MealRow): Meal => (leftover ? { ...meal, leftover } : meal)

async function mealsFor(db: PoolClient, owner: string, ids: string[], from: string, to: string) {
  return ids.length
    ? (
        await rows<MealRow>(
          db,
          `SELECT ${mealColumns} FROM public.cadence_meals
     WHERE owner_id=$1 AND profile_id=ANY($2::uuid[]) AND date BETWEEN $3 AND $4 AND NOT deleted
     ORDER BY date,time,id`,
          [owner, ids, from, to],
        )
      ).map(fromMealRow)
    : []
}

async function requireMeal(db: PoolClient, owner: string, id: string, version: number) {
  const meal =
    (await first<MealRow>(
      db,
      `SELECT ${mealColumns} FROM public.cadence_meals m
    WHERE owner_id=$1 AND id=$2 AND NOT deleted AND EXISTS (SELECT 1 FROM public.cadence_profiles p
      WHERE p.owner_id=m.owner_id AND p.id=m.profile_id AND p.withdrawn_at IS NULL)`,
      [owner, id],
    )) ?? fail(unavailable)
  if (meal.version !== version) fail(stale)
  await person(db, owner, meal.profileId)
  return fromMealRow(meal)
}

// Les occurrences déplacées avant la migration sont détectées dans l'historique.
// Un déplacement collectif ne transforme pas les autres occurrences en exceptions.
const seriesException = `coalesce(m.series_exception, EXISTS (
  SELECT 1 FROM public.cadence_meal_history h WHERE h.owner_id=m.owner_id AND h.meal_id=m.id
  AND (h.date,h.time)<>(m.date,m.time)))`
const hasSeries = `m.occurrence_slot=0 AND EXISTS (SELECT 1 FROM public.cadence_meals n
  WHERE n.owner_id=m.owner_id AND n.group_id=m.group_id AND n.profile_id=m.profile_id AND n.id<>m.id)`
async function movableSeries(db: PoolClient, owner: string, meals: Meal[]) {
  const ids = meals.filter((m) => m.status === 'planned' && !m.leftover).map((m) => m.id)
  if (!ids.length) return []
  return (
    await rows<{ id: string }>(
      db,
      `SELECT m.id FROM public.cadence_meals m
    WHERE m.owner_id=$1 AND m.id=ANY($2::uuid[]) AND ${hasSeries} AND NOT ${seriesException}`,
      [owner, ids],
    )
  ).map((m) => m.id)
}

// Un lot déclaré appartient au stock commun. Son lien vers une portion retirée n'est plus exposé.
const batchSource = `CASE WHEN NOT EXISTS (SELECT 1 FROM public.cadence_meals m
  JOIN public.cadence_profiles p ON p.owner_id=m.owner_id AND p.id=m.profile_id
  WHERE m.owner_id=r.owner_id AND m.id=r.source_meal_id AND p.withdrawn_at IS NOT NULL) THEN r.source_meal_id END`
const batchColumns = `id,${batchSource} AS "sourceMealId",name,prepared_on::text AS "preparedOn",
  trim_scale(total_parts)::text AS "totalParts",trim_scale(available_parts)::text AS "availableParts"`
async function requireBatch(db: PoolClient, owner: string, id: string) {
  return (
    (await first<LeftoverBatch & { ingredients: Line[] }>(
      db,
      `SELECT ${batchColumns},ingredients
    FROM public.cadence_leftover_batches r WHERE owner_id=$1 AND id=$2`,
      [owner, id],
    )) ?? fail(unavailable)
  )
}

function checkPreparedOn(batch: LeftoverBatch, date: string) {
  if (batch.preparedOn && date < batch.preparedOn)
    fail('Choisissez une date à partir de la préparation du lot.')
}

const trainingColumns =
  'id,profile_id AS "profileId",date::text AS date,left(time::text,5) AS time,detail,version'
const visibleTraining = `NOT EXISTS (SELECT 1 FROM public.cadence_meal_groups g
  WHERE g.owner_id=t.owner_id AND g.id=t.copy_group_id AND g.undone_at IS NOT NULL)`
type TrainingRow = Pick<Training, 'id' | 'profileId' | 'date' | 'time'> & {
  detail: Omit<Training, 'id' | 'profileId' | 'date' | 'time' | 'note'>
  version: number
}
const trainingPlan = ({
  name,
  sport,
  minutes,
  sessionType,
  distanceKm,
  elevationM,
  intensity,
  sets,
  reps,
  recoverySeconds,
}: TrainingPlan): TrainingPlan => ({
  name,
  sport,
  minutes,
  ...(sessionType !== undefined && { sessionType }),
  ...(distanceKm !== undefined && { distanceKm }),
  ...(elevationM !== undefined && { elevationM }),
  ...(intensity !== undefined && { intensity }),
  ...(sets !== undefined && { sets }),
  ...(reps !== undefined && { reps }),
  ...(recoverySeconds !== undefined && { recoverySeconds }),
})

async function requireTraining(
  db: PoolClient,
  owner: string,
  id: string,
  version?: number,
  profileId?: string,
) {
  const row =
    (await first<TrainingRow>(
      db,
      `SELECT ${trainingColumns} FROM public.cadence_training t
    WHERE owner_id=$1 AND id=$2 AND ($3::uuid IS NULL OR profile_id=$3) AND ${visibleTraining}`,
      [owner, id, profileId ?? null],
    )) ?? fail(unavailable)
  if ((await person(db, owner, row.profileId)).withdrawnAt) fail(unavailable)
  if (version !== undefined && row.version !== version)
    fail('La séance a changé. Rechargez-la avant de confirmer.')
  return row
}
async function trainingFor(
  db: PoolClient,
  owner: string,
  ids: string[],
  from: string,
  to: string,
): Promise<Workspace['training']> {
  if (!ids.length) return []
  return (
    await rows<TrainingRow>(
      db,
      `SELECT ${trainingColumns} FROM public.cadence_training t WHERE owner_id=$1
    AND profile_id=ANY($2::uuid[]) AND date BETWEEN $3 AND $4 AND ${visibleTraining} ORDER BY date,time,id`,
      [owner, ids, from, to],
    )
  ).map(({ detail, ...row }) => ({ ...detail, ...row }))
}

const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
const mealTime = (date: string, meal: Pick<Meal, 'date' | 'time'>) =>
  civilDayOffset(date, meal.date) * 1440 + clockMinutes(meal.time)
const mealRef = ({ id, version, name, date, time }: Meal) => ({ id, version, name, date, time })
const timeLabel = (minute: number) =>
  [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, '0')).join(':')

async function trainingGapFor(db: PoolClient, owner: string, profileId: string) {
  return (
    (
      await first<{ gap_minutes: number }>(
        db,
        `SELECT gap_minutes FROM public.cadence_training_preferences
    WHERE owner_id=$1 AND profile_id=$2`,
        [owner, profileId],
      )
    )?.gap_minutes ?? null
  )
}

async function nearbyTrainingMeals(db: PoolClient, owner: string, profileId: string, date: string) {
  return (
    await mealsFor(db, owner, [profileId], shiftDate(date, -1) ?? date, shiftDate(date, 1) ?? date)
  ).filter((meal) => meal.status !== 'skipped')
}

function snackCandidate(profileId: string, restrictions: string[], catalog: Catalog, favorites: Favorite[]) {
  const inactive = inactiveCompositionRefs(catalog.foods, catalog.recipes)
  for (const { id, name, lines, presets } of favorites) {
    const portion = presets[profileId] ?? lines
    try {
      requireAvailableComposition(portion, inactive)
      portionTotal(portion, catalog, restrictions, name)
      return { favoriteId: id, name, lines: portion }
    } catch (error) {
      if (!(error instanceof WorkspaceError)) throw error
    }
  }
  return undefined
}

function contextForTraining(
  training: Pick<Training, 'date' | 'time' | 'minutes' | 'status' | 'id'> & { version: number },
  meals: Meal[],
  gapMinutes: number | null,
  candidate: () => ReturnType<typeof snackCandidate>,
): TrainingContext {
  if (training.status === 'cancelled') return {}
  const { date, time } = training
  const start = clockMinutes(time)
  const end = start + training.minutes
  const nextIndex = meals.findIndex((meal) => mealTime(date, meal) >= start)
  const previous = meals[nextIndex < 0 ? meals.length - 1 : nextIndex - 1]
  const next = meals[nextIndex]
  const context = { ...(previous && { previous: mealRef(previous) }), ...(next && { next: mealRef(next) }) }
  if (training.status !== 'planned' || gapMinutes === null || !previous || !next) return context
  const before = mealTime(date, previous),
    after = mealTime(date, next)
  if (after < end || after - before < gapMinutes) return context
  // Le créneau reste sur la date civile de la séance, hors de la séance. On exige
  // 15 minutes de chaque côté (repas/séance), puis on choisit le plus grand intervalle.
  const slots = [
    { first: Math.max(0, before + 15), last: start - 15 },
    { first: end + 15, last: Math.min(1439, after - 15) },
  ].filter(({ first, last }) => first <= last)
  slots.sort((a, b) => b.last - b.first - (a.last - a.first))
  const slot = slots[0]
  const favorite = slot && candidate()
  if (!slot || !favorite) return context
  const snack = { ...favorite, date, time: timeLabel(Math.floor((slot.first + slot.last) / 2)) }
  return {
    ...context,
    snack: { ...snack, revision: digest(json([training.id, training.version, gapMinutes, context, snack])) },
  }
}

async function trainingDetails(
  db: PoolClient,
  owner: string,
  profile: Profile,
  date: string,
  training: Workspace['training'],
  catalog: Catalog,
  favorites: Favorite[],
  closed: boolean,
): Promise<NonNullable<Workspace['trainingDetails']>> {
  const profileId = profile.id
  const templates = (
    await rows<{ id: string; time: string; detail: TrainingPlan }>(
      db,
      `SELECT id,left(time::text,5) AS time,detail FROM public.cadence_training_templates
      WHERE owner_id=$1 AND profile_id=$2 ORDER BY created_at,id`,
      [owner, profileId],
    )
  ).map(({ detail, ...row }): TrainingTemplate => ({ ...detail, ...row, profileId }))
  const gapMinutes = await trainingGapFor(db, owner, profileId)
  const sessions = training.filter((entry) => entry.profileId === profileId && entry.date === date)
  const history: Record<string, TrainingRevision[]> = {}
  const context: Record<string, TrainingContext> = {}
  if (sessions.length) {
    const revisions = await rows<{
      id: string
      version: number
      date: string
      time: string
      detail: TrainingRow['detail']
      note: string | null
    }>(
      db,
      `SELECT h.training_id AS id,h.version,h.date::text,left(h.time::text,5) AS time,h.detail,n.note
      FROM public.cadence_training_history h LEFT JOIN public.cadence_training_notes n
        ON $3::boolean AND n.owner_id=h.owner_id AND n.training_id=h.training_id AND n.version=h.version
      WHERE h.owner_id=$1 AND h.training_id=ANY($2::uuid[]) ORDER BY h.version DESC`,
      [owner, sessions.map(({ id }) => id), profile.healthJournal === 'enabled'],
    )
    for (const { id, detail, note, ...revision } of revisions)
      (history[id] ??= []).push({ ...detail, ...revision, ...(note !== null && { note }) })
    const meals = await nearbyTrainingMeals(db, owner, profileId, date)
    let candidate: ReturnType<typeof snackCandidate> | null = null
    for (const session of sessions) {
      context[session.id] = contextForTraining(session, meals, closed ? null : gapMinutes, () =>
        candidate === null
          ? (candidate = snackCandidate(profileId, profile.restrictions, catalog, favorites) ?? undefined)
          : candidate,
      )
    }
  }
  return { templates, gapMinutes, context, history, profileId, date }
}

async function confirmTrainingSnack(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'confirmTrainingSnack' }>,
) {
  const session = await requireTraining(db, owner, cmd.id, cmd.version)
  const { profileId, date } = session
  await requireOpen(db, owner, profileId, date)
  const meals = await nearbyTrainingMeals(db, owner, profileId, date)
  const gap = await trainingGapFor(db, owner, profileId)
  const { restrictions } = await settingsAt(db, owner, profileId, date)
  const catalog = await catalogFor(db, owner)
  const favorites = await favoritesFor(db, owner)
  const { snack } = contextForTraining({ ...session.detail, ...session }, meals, gap, () =>
    snackCandidate(profileId, restrictions, catalog, favorites),
  )
  if (!snack || snack.revision !== cmd.revision)
    return fail('La collation proposée a changé. Rechargez la séance avant de confirmer.')
  return plan(
    db,
    owner,
    {
      name: snack.name,
      date: snack.date,
      time: snack.time,
      allowExisting: false,
      portions: [{ profileId, lines: snack.lines }],
      mode: 'suggestion',
    },
    cmd.key,
  )
}

async function journalFor(db: PoolClient, owner: string, profileId: string, from: string, to: string) {
  const records = await rows<{ entry: Journal }>(
    db,
    `SELECT jsonb_strip_nulls(jsonb_build_object(
      'id', id, 'profileId', profile_id, 'date', date, 'createdAt', created_at,
      'weight', trim_scale(weight)::text, 'sleep', sleep, 'fatigue', fatigue, 'stress', stress, 'note', note)) AS entry
    FROM public.cadence_journal WHERE owner_id=$1 AND profile_id=$2 AND date BETWEEN $3 AND $4
    ORDER BY date,created_at,id`,
    [owner, profileId, from, to],
  )
  return records.map(({ entry }) => entry)
}

async function resolveSiiTimezone(db: PoolClient, profileTimezone: string) {
  const zone = await first<{ timezone: string | null }>(
    db,
    'SELECT public.cadence_sii_timezone($1) AS timezone',
    [profileTimezone],
  )
  if (!zone?.timezone) return null
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: zone.timezone })
    return zone.timezone
  } catch {
    return null
  }
}

async function siiFor(db: PoolClient, owner: string, profileId: string, date: string) {
  const records = await rows<{ entry: SiiObservation }>(
    db,
    `SELECT jsonb_strip_nulls(jsonb_build_object(
      'id', id, 'profileId', profile_id, 'date', date, 'observedAt', observed_at,
      'createdAt', created_at, 'timezone', timezone,
      'localTime', to_char(observed_at AT TIME ZONE timezone, 'HH24:MI'),
      'pain', pain, 'bloating', bloating, 'bristol', bristol, 'urgency', urgency,
      'incomplete', incomplete, 'context', context, 'note', note)) AS entry
    FROM public.cadence_sii_observations WHERE owner_id=$1 AND profile_id=$2 AND date=$3
    ORDER BY observed_at,created_at,id`,
    [owner, profileId, date],
  )
  return records.map(({ entry }) => entry)
}

async function waterFor(db: PoolClient, owner: string, profileId: string, from: string, to: string) {
  return rows<Water>(
    db,
    `SELECT date::text,sum(ml)::text AS water FROM public.cadence_water
    WHERE owner_id=$1 AND profile_id=$2 AND date BETWEEN $3 AND $4 GROUP BY date`,
    [owner, profileId, from, to],
  )
}

async function summariesFor(
  db: PoolClient,
  owner: string,
  profileId: string,
  from: string,
  to: string,
  meals: Meal[],
  catalog: Catalog,
  include?: string,
) {
  const days = await rows<Day>(
    db,
    `SELECT DISTINCT ON (date) date::text,version,closed,summary FROM public.cadence_day_revisions
    WHERE owner_id=$1 AND profile_id=$2 AND date BETWEEN $3 AND $4 ORDER BY date,version DESC`,
    [owner, profileId, from, to],
  )
  const water = await waterFor(db, owner, profileId, from, to)
  const settings = await rows<Settings>(
    db,
    `SELECT DISTINCT ON (date) date::text,targets,restrictions FROM public.cadence_profile_settings
    WHERE owner_id=$1 AND profile_id=$2 AND date BETWEEN $3 AND $4 ORDER BY date,version DESC`,
    [owner, profileId, from, to],
  )
  const mealDays = new Map<string, Meal[]>()
  for (const meal of meals) {
    const list = mealDays.get(meal.date) ?? []
    list.push(meal)
    mealDays.set(meal.date, list)
  }
  const dayMap = new Map(days.map((day) => [day.date, day]))
  const waterMap = new Map(water.map((entry) => [entry.date, entry.water]))
  const dates = new Set([...mealDays.keys(), ...dayMap.keys(), ...waterMap.keys()])
  if (include) dates.add(include)
  let effective: Pick<Settings, 'targets'> = await settingsAt(db, owner, profileId, from)
  let index = 0
  return [...dates].sort().map((date) => {
    while (settings[index] && settings[index]!.date <= date) effective = settings[index++]!
    return (
      dayMap.get(date)?.summary ??
      daily(date, mealDays.get(date) ?? [], catalog, effective.targets, waterMap.get(date) ?? null, false)
    )
  })
}

export async function getWorkspace(userId: string, view: View): Promise<Workspace> {
  const parsed = viewSchema.safeParse(view)
  if (!parsed.success) return fail('Vue invalide. Vérifiez la date, la période et les profils.')
  const { date, profileId, profileIds, original = false, calendarMode, calendarKind } = parsed.data
  const { from, to } = calendarMode
    ? calendarRange(date, calendarMode)
    : { from: parsed.data.from ?? date, to: parsed.data.to ?? date }
  return transaction(userId, true, async (db) => {
    const profiles = await profilesAt(db, userId, date)
    const active = profiles.filter((profile) => !profile.archived)
    const selected = profileId ? active.find((profile) => profile.id === profileId) : active[0]
    const filter = calendarMode ? profileIds !== undefined : !!profileIds?.length
    const ids = active.filter((p) => !filter || profileIds?.includes(p.id)).map(({ id }) => id)
    const catalog = await catalogFor(db, userId)
    const favorites = await favoritesFor(db, userId)
    const meals = calendarMode && calendarKind === 'training' ? [] : await mealsFor(db, userId, ids, from, to)
    const leftovers = await rows<LeftoverBatch>(
      db,
      `SELECT ${batchColumns} FROM public.cadence_leftover_batches r
      WHERE owner_id=$1 ORDER BY created_at DESC,id`,
      [userId],
    )
    const training =
      calendarMode && calendarKind === 'meal' ? [] : await trainingFor(db, userId, ids, from, to)
    const calendarSeries = calendarMode ? await movableSeries(db, userId, meals) : undefined
    const journal =
      parsed.data.healthJournal &&
      !calendarMode &&
      selected?.healthJournal === 'enabled' &&
      ids.includes(selected.id)
        ? await journalFor(db, userId, selected.id, from, to)
        : []
    const siiProfile =
      parsed.data.siiJournal && !calendarMode && selected?.siiJournal === 'enabled' ? selected : undefined
    const siiObservations = siiProfile ? await siiFor(db, userId, siiProfile.id, date) : []
    const siiTimezone = siiProfile ? await resolveSiiTimezone(db, siiProfile.timezone) : null
    const states = calendarMode
      ? []
      : await rows<ShoppingState>(
          db,
          `SELECT food_id AS key,checked,trim_scale(stock)::text AS stock
      FROM public.cadence_shopping WHERE owner_id=$1`,
          [userId],
        )
    let calendarNutrition: Workspace['calendarNutrition']
    let summary: Summary | null = null
    let insights: Summary[] = []
    let analysis: Workspace['analysis'] = null
    if (calendarMode && calendarKind !== 'training' && selected && ids.includes(selected.id)) {
      const own = meals.filter((meal) => meal.profileId === selected.id)
      const mealDates = new Set(own.map((meal) => meal.date))
      const days = await summariesFor(db, userId, selected.id, from, to, own, catalog, date)
      calendarNutrition = {
        profileId: selected.id,
        days: days.filter(
          (day) => day.date === date || day.closed || day.water !== null || mealDates.has(day.date),
        ),
      }
    } else if (selected && !calendarMode) {
      const weekFrom = shiftDate(date, -6) ?? '0001-01-01'
      const previousFrom = shiftDate(date, -13)
      const previousTo = shiftDate(date, -7)
      const historyFrom = previousFrom ?? weekFrom
      const own = await mealsFor(db, userId, [selected.id], historyFrom, date)
      const history = await summariesFor(db, userId, selected.id, historyFrom, date, own, catalog)
      const recorded = history.find((day) => day.date === date)
      summary = recorded ?? daily(date, [], catalog, selected.targets, null, false)
      analysis = {
        profileId: selected.id,
        current: weeklyInsight(history, weekFrom, date),
        previous: previousFrom && previousTo ? weeklyInsight(history, previousFrom, previousTo) : null,
        suggestions: mealSuggestions(summary, selected, catalog, favorites),
      }
      // Conserver la plage demandée par les autres vues sans la laisser modifier le Bilan.
      const dated = recorded ? history : [...history, summary]
      if (!parsed.data.from && !parsed.data.to) insights = dated.filter((day) => day.date >= weekFrom)
      else if (from >= historyFrom && to <= date)
        insights = dated.filter((day) => day.date >= from && day.date <= to)
      else
        insights = await summariesFor(
          db,
          userId,
          selected.id,
          from,
          to,
          await mealsFor(db, userId, [selected.id], from, to),
          catalog,
          date >= from && date <= to ? date : undefined,
        )
    }
    const details =
      !calendarMode && selected && ids.includes(selected.id)
        ? await trainingDetails(
            db,
            userId,
            selected,
            date,
            training,
            catalog,
            favorites,
            summary?.closed ?? false,
          )
        : undefined
    const flags = await household(db, userId)
    return {
      profiles,
      ...catalog,
      favorites,
      meals,
      training,
      journal,
      siiObservations,
      ...(siiProfile && { siiTimezone }),
      summary,
      insights,
      analysis,
      leftovers,
      ...(calendarSeries && { calendarSeries }),
      ...(calendarNutrition && { calendarNutrition }),
      ...(details && { trainingDetails: details }),
      shopping: calendarMode ? [] : buildShopping(meals, catalog, states, original),
      ...(flags?.ciqual_available && { ciqualAvailable: true }),
      demoAvailable: demoEnabled() && profiles.length === 0 && !flags?.demo_loaded && !flags?.self_created,
    }
  })
}

type Destination = {
  profileId: string
  date: string
  closed: boolean
  occupied: boolean
  restrictions: string[]
}
async function checkDraft(db: PoolClient, owner: string, draft: PlanDraft, batchSnapshot?: Line[]) {
  const ids = draft.portions.map(({ profileId }) => profileId)
  if (new Set(ids).size !== ids.length) fail('Chaque profil ne peut recevoir qu’une portion par occurrence.')
  let snapshot = batchSnapshot
  if (draft.source) {
    const source = await requireMeal(db, owner, draft.source.id, draft.source.version)
    if (source.leftover) fail('Pour réutiliser un lot cuisiné, planifiez un reste depuis le stock.')
    snapshot = draft.source.phase === 'actual' ? source.actual : source.plan
  } else if (draft.favoriteId) {
    const saved = await rows<{ lines: Line[] }>(
      db,
      `SELECT lines FROM public.cadence_favorites WHERE owner_id=$1 AND id=$2
      UNION ALL SELECT f.lines FROM public.cadence_favorite_presets f JOIN public.cadence_profiles p
        ON p.owner_id=f.owner_id AND p.id=f.profile_id AND p.withdrawn_at IS NULL
        WHERE f.owner_id=$1 AND f.favorite_id=$2`,
      [owner, draft.favoriteId],
    )
    if (!saved.length) fail(unavailable)
    snapshot = saved.flatMap(({ lines }) => lines)
  }
  const dates = draftDates(draft)
  const catalog = await catalogFor(db, owner)
  const inactive = inactiveCompositionRefs(catalog.foods, catalog.recipes)
  const destinations = await rows<Destination>(
    db,
    `
    SELECT p.id AS "profileId", d.date::text AS date, coalesce(j.closed,false) AS closed,
      coalesce(s.restrictions,'[]'::jsonb) AS restrictions,
      EXISTS (SELECT 1 FROM public.cadence_meals m WHERE m.owner_id=$1 AND m.profile_id=p.id
        AND m.date=d.date AND m.time=$4 AND NOT m.deleted) AS occupied
    FROM public.cadence_profiles p CROSS JOIN unnest($3::date[]) AS d(date)
    LEFT JOIN LATERAL (SELECT closed FROM public.cadence_day_revisions j WHERE j.owner_id=$1 AND j.profile_id=p.id
      AND j.date=d.date ORDER BY j.version DESC LIMIT 1) j ON true
    LEFT JOIN LATERAL (SELECT restrictions FROM public.cadence_profile_settings s WHERE s.owner_id=$1 AND s.profile_id=p.id
      AND s.date <= d.date ORDER BY s.date DESC,s.version DESC LIMIT 1) s ON true
    WHERE p.owner_id=$1 AND p.id=ANY($2::uuid[]) AND NOT p.archived AND p.withdrawn_at IS NULL ORDER BY d.date,p.id`,
    [owner, ids, dates, draft.time],
  )
  if (destinations.length !== ids.length * dates.length)
    fail('Au moins un profil est introuvable ou archivé. Aucune portion enregistrée.')
  if (destinations.some((d) => d.closed)) fail(dayClosed)
  const restrictions = new Map<string, Set<string>>()
  for (const dest of destinations) {
    const effective = restrictions.get(dest.profileId) ?? new Set<string>()
    for (const restriction of dest.restrictions) effective.add(restriction)
    restrictions.set(dest.profileId, effective)
  }
  const suggestionName = draft.mode === 'suggestion' ? draft.name : undefined
  const totals = draft.portions.map(({ profileId, lines }) => {
    requireAvailableComposition(lines, inactive, snapshot)
    return {
      profileId,
      total: portionTotal(lines, catalog, [...(restrictions.get(profileId) ?? [])], suggestionName),
    }
  })
  const collisions = new Set(destinations.filter((d) => d.occupied).map((d) => d.date))
  const conflicts = draft.allowExisting
    ? []
    : [...collisions].map((date) => `Un repas existe déjà le ${date} à ${draft.time}.`)
  return { dates, conflicts, totals }
}

async function preview(db: PoolClient, owner: string, draft: PlanDraft): Promise<Feedback> {
  try {
    const { conflicts, totals, dates } = await checkDraft(db, owner, draft)
    return {
      message: conflicts.length ? 'Vérifiez les créneaux occupés.' : 'Aperçu prêt à confirmer.',
      conflicts,
      totals,
      dates,
    }
  } catch (error) {
    if (!(error instanceof WorkspaceError)) throw error
    return { message: 'Aperçu impossible.', conflicts: [error.message] }
  }
}

async function plan(
  db: PoolClient,
  owner: string,
  draft: PlanDraft,
  key: string,
  consumed = false,
): Promise<Feedback> {
  const keyDigest = digest(key)
  // Les objets Zod ressortent dans l'ordre du schéma ; les tableaux gardent l'ordre saisi.
  const request = digest(json(consumed ? { draft, consumed } : draft))
  const prior = await first<{ group_id: string; request_digest: string }>(
    db,
    `SELECT group_id,request_digest FROM public.cadence_plan_keys WHERE owner_id=$1 AND key_digest=$2`,
    [owner, keyDigest],
  )
  if (prior) {
    if (prior.request_digest !== request)
      fail('Cette clé a déjà servi pour un autre lot. Créez un nouvel aperçu.')
    if (consumed) return ok('Ce repas est déjà enregistré.')
    return { message: 'Ce lot a déjà été enregistré.', groupId: prior.group_id }
  }
  if (consumed) {
    if (draft.repeat || draft.portions.length !== 1 || draft.mode === 'suggestion')
      fail('Choisissez un seul repas et un seul profil.')
    const profile = await person(db, owner, draft.portions[0]!.profileId)
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: profile.timezone }).format(new Date())
    if (draft.date > today) fail('Un repas à venir doit être planifié.')
  }
  const { dates, conflicts, totals } = await checkDraft(db, owner, draft)
  if (conflicts.length)
    fail('Un créneau est déjà occupé. Vérifiez le nouvel aperçu avant de confirmer l’ajout.')
  const groupId = randomUUID()
  await db.query('INSERT INTO public.cadence_meal_groups (owner_id,id,occurrence_count) VALUES ($1,$2,$3)', [
    owner,
    groupId,
    dates.length * draft.portions.length,
  ])
  await db.query(
    `INSERT INTO public.cadence_meals (owner_id,id,profile_id,group_id,occurrence_date,date,time,name,version,status,plan,actual)
    SELECT $1,d.id,d.profile_id,$2,d.date,d.date,$3,$4,1,CASE WHEN $6::boolean THEN 'done' ELSE 'planned' END,
      d.plan,CASE WHEN $6 THEN d.plan ELSE '[]'::jsonb END
    FROM jsonb_to_recordset($5::jsonb) AS d(id uuid,profile_id uuid,date date,plan jsonb)`,
    [
      owner,
      groupId,
      draft.time,
      draft.name,
      json(
        dates.flatMap((date) =>
          draft.portions.map(({ profileId, lines }) => ({
            id: randomUUID(),
            profile_id: profileId,
            date,
            plan: lines,
          })),
        ),
      ),
      consumed,
    ],
  )
  await db.query(
    'INSERT INTO public.cadence_plan_keys (owner_id,key_digest,request_digest,group_id) VALUES ($1,$2,$3,$4)',
    [owner, keyDigest, request, groupId],
  )
  if (consumed) return { message: 'Repas enregistré.', totals }
  return { message: 'Repas planifiés.', groupId, totals }
}

type CalendarRow = CalendarPreview['entries'][number]
const slot = ({ kind, profileId, date, time }: CalendarRow) => `${kind}:${profileId}:${date}:${time}`
const calendarChanged = 'Le calendrier a changé. Créez un nouvel aperçu avant de confirmer.'
const displayCalendar = (entries: CalendarRow[], revisionData: unknown): CalendarPreview => ({
  entries,
  revision: digest(json(revisionData)),
})

// Retourne aussi les versions des occupants pour invalider un aperçu différent, même si
// « ajouter sans remplacer » était déjà coché. Le verrou foyer couvre validation et écriture.
async function calendarOccupants(
  db: PoolClient,
  owner: string,
  entries: CalendarRow[],
  excluding: string[] = [],
) {
  return rows<{ index: number; id: string; version: number }>(
    db,
    `WITH desired AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb) d(index int, kind text, "profileId" uuid, date date, time time)
  ) SELECT d.index,m.id,m.version FROM desired d JOIN public.cadence_meals m
    ON d.kind='meal' AND m.owner_id=$1 AND m.profile_id=d."profileId" AND m.date=d.date AND m.time=d.time
    WHERE NOT m.deleted AND NOT (m.id=ANY($3::uuid[]))
  UNION ALL SELECT d.index,t.id,t.version FROM desired d JOIN public.cadence_training t
    ON d.kind='training' AND t.owner_id=$1 AND t.profile_id=d."profileId" AND t.date=d.date AND t.time=d.time
    WHERE ${visibleTraining} ORDER BY index,id`,
    [owner, json(entries.map((entry, index) => ({ ...entry, index }))), excluding],
  )
}

async function checkCalendarCopy(db: PoolClient, owner: string, draft: CalendarCopy) {
  const catalog = draft.entries.some((e) => e.kind === 'meal') ? await catalogFor(db, owner) : undefined
  const entries: CalendarRow[] = []
  const copies: ({ plan: Line[] } | { detail: TrainingRow['detail'] })[] = []
  for (const ref of draft.entries) {
    const source =
      ref.kind === 'meal'
        ? await requireMeal(db, owner, ref.id, ref.version)
        : ((await first<TrainingRow>(
            db,
            `SELECT ${trainingColumns} FROM public.cadence_training t
          WHERE owner_id=$1 AND id=$2 AND ${visibleTraining}`,
            [owner, ref.id],
          )) ?? fail(unavailable))
    if (source.version !== ref.version) fail(calendarChanged)
    const sourcePerson = await person(db, owner, source.profileId)
    if (sourcePerson.withdrawnAt) fail(unavailable)
    if (source.date < draft.from) fail('La date de départ doit précéder les entrées à copier.')
    const date = shiftDate(draft.to, civilDayOffset(draft.from, source.date)) ?? fail(dateError)
    const profileId = draft.profileId ?? source.profileId
    const recipient = await person(db, owner, profileId)
    if (recipient.withdrawnAt) fail(unavailable)
    await requireOpen(db, owner, profileId, date)
    if ('plan' in source) {
      if (source.status !== 'planned' || source.leftover || !source.plan.length)
        fail('Seuls les repas prévus hors restes réservés sont copiables dans un lot.')
      const settings = await settingsAt(db, owner, profileId, date)
      portionTotal(source.plan, catalog!, settings.restrictions)
      copies.push({ plan: source.plan })
    } else {
      if (source.detail.status !== 'planned') fail('Seules les séances prévues sont copiables dans un lot.')
      copies.push({ detail: { ...trainingPlan(source.detail), status: 'planned' } })
    }
    entries.push({
      kind: ref.kind,
      id: ref.id,
      name: 'name' in source ? source.name : source.detail.name,
      profileId,
      sourceProfileId: source.profileId,
      fromDate: source.date,
      fromTime: source.time,
      date,
      time: source.time,
      occupied: false,
    })
  }
  const occupants = await calendarOccupants(db, owner, entries)
  const occupied = new Set(occupants.map(({ index }) => index))
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(slot(entry), (counts.get(slot(entry)) ?? 0) + 1)
  const review = entries.map((entry, i) => ({
    ...entry,
    occupied: occupied.has(i) || (counts.get(slot(entry)) ?? 0) > 1,
  }))
  return {
    preview: displayCalendar(review, ['copy', draft, entries, copies, occupants]),
    copies,
    conflicts:
      !draft.allowExisting && review.some((e) => e.occupied)
        ? [
            'Certains créneaux contiennent déjà une entrée ou recevraient plusieurs copies. Décalez le lot ou autorisez explicitement l’ajout sans remplacement.',
          ]
        : [],
  }
}

async function confirmCalendarCopy(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'confirmCalendarCopy' }>,
): Promise<Feedback> {
  const key = digest(cmd.key)
  const request = digest(json(['calendar-copy', cmd.draft, cmd.revision]))
  const prior = await first<{ group_id: string; request_digest: string }>(
    db,
    'SELECT group_id,request_digest FROM public.cadence_plan_keys WHERE owner_id=$1 AND key_digest=$2',
    [owner, key],
  )
  if (prior) {
    if (prior.request_digest !== request)
      fail('Cette clé a déjà servi pour un autre lot. Créez un nouvel aperçu.')
    return { message: 'Ce lot a déjà été enregistré.', groupId: prior.group_id }
  }
  const { preview, copies, conflicts } = await checkCalendarCopy(db, owner, cmd.draft)
  if (preview.revision !== cmd.revision) fail(calendarChanged)
  if (conflicts[0]) fail(conflicts[0])
  const groupId = randomUUID()
  await db.query(
    `INSERT INTO public.cadence_meal_groups (owner_id,id,occurrence_count,calendar_copy)
    VALUES ($1,$2,$3,true)`,
    [owner, groupId, copies.length],
  )
  for (const [i, entry] of preview.entries.entries()) {
    const copy = copies[i]!
    const { profileId, date, time, name } = entry
    if ('plan' in copy)
      await db.query(
        `INSERT INTO public.cadence_meals
      (owner_id,id,profile_id,group_id,occurrence_date,occurrence_slot,date,time,name,version,status,plan,actual)
      VALUES ($1,$2,$3,$4,$5,$6,$5,$7,$8,1,'planned',$9,'[]'::jsonb)`,
        [owner, randomUUID(), profileId, groupId, date, i + 1, time, name, json(copy.plan)],
      )
    else
      await db.query(
        `INSERT INTO public.cadence_training (owner_id,id,profile_id,copy_group_id,date,time,version,detail)
      VALUES ($1,$2,$3,$4,$5,$6,1,$7)`,
        [owner, randomUUID(), profileId, groupId, date, time, json(copy.detail)],
      )
  }
  await db.query(
    'INSERT INTO public.cadence_plan_keys (owner_id,key_digest,request_digest,group_id) VALUES ($1,$2,$3,$4)',
    [owner, key, request, groupId],
  )
  return { message: 'Lot copié.', groupId }
}

async function checkCalendarMove(db: PoolClient, owner: string, draft: CalendarMove) {
  const meal = await requireMeal(db, owner, draft.id, draft.version)
  if (meal.status !== 'planned') fail('Seul un repas prévu peut être déplacé.')
  const series = draft.scope !== 'occurrence'
  if (series && !(await movableSeries(db, owner, [meal])).length)
    fail('Choisissez une occurrence ouverte de la série, hors exception.')
  const linked = await rows<MealRow & { occurrence: string; exception: boolean; seriesEntry: boolean }>(
    db,
    `SELECT ${mealColumns},
    m.occurrence_date::text AS occurrence, ${seriesException} AS exception, m.occurrence_slot=0 AS "seriesEntry"
    FROM public.cadence_meals m WHERE m.owner_id=$1 AND m.group_id=$2 AND m.profile_id=$3 AND NOT m.deleted
    ORDER BY m.occurrence_date,m.occurrence_slot,m.id`,
    [owner, meal.groupId, meal.profileId],
  )
  const anchor = linked.find((entry) => entry.id === meal.id) ?? fail(unavailable)
  const offset = civilDayOffset(meal.date, draft.date)
  const onlyTime = draft.time !== meal.time
  if (!offset && !onlyTime) fail('Indiquez un nouveau créneau.')
  const moved = series
    ? linked.filter(
        (entry) =>
          !entry.exception &&
          entry.status === 'planned' &&
          (draft.scope === 'series' || entry.occurrence >= anchor.occurrence),
      )
    : [anchor]
  const moving = new Set(moved.map((entry) => entry.id))
  const protectedDates = new Set(
    linked.filter((entry) => entry.seriesEntry && !moving.has(entry.id)).map((entry) => entry.date),
  )
  const catalog = await catalogFor(db, owner)
  const entries: CalendarRow[] = []
  for (const entry of moved) {
    const date = shiftDate(entry.date, offset) ?? fail(dateError)
    await requireOpen(db, owner, meal.profileId, entry.date)
    await requireOpen(db, owner, meal.profileId, date)
    if (entry.leftover) checkPreparedOn(await requireBatch(db, owner, entry.leftover.batchId), date)
    const settings = await settingsAt(db, owner, meal.profileId, date)
    portionTotal(entry.plan, catalog, settings.restrictions)
    entries.push({
      kind: 'meal',
      id: entry.id,
      name: entry.name,
      profileId: meal.profileId,
      sourceProfileId: meal.profileId,
      fromDate: entry.date,
      fromTime: entry.time,
      date,
      time: onlyTime ? draft.time : entry.time,
      occupied: entry.seriesEntry && protectedDates.has(date),
    })
  }
  const occupants = await calendarOccupants(db, owner, entries, [...moving])
  const occupied = new Set(occupants.map(({ index }) => index))
  const review = entries.map((entry, i) => ({ ...entry, occupied: entry.occupied || occupied.has(i) }))
  return {
    preview: displayCalendar(review, [
      'move',
      draft,
      review,
      moved.map(({ id, version }) => ({ id, version })),
      occupants,
    ]),
    conflicts: review.some((e) => e.occupied)
      ? [
          'Un créneau est occupé ou une occurrence à conserver existe déjà ce jour. Aucun repas ne sera déplacé.',
        ]
      : [],
    moved,
  }
}

async function confirmCalendarMove(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'confirmCalendarMove' }>,
): Promise<Feedback> {
  const { preview, conflicts, moved } = await checkCalendarMove(db, owner, cmd.draft)
  if (preview.revision !== cmd.revision) fail(calendarChanged)
  if (conflicts[0]) fail(conflicts[0])
  for (const [i, entry] of preview.entries.entries()) {
    if (entry.date === entry.fromDate && entry.time === entry.fromTime) continue
    const updated = await db.query(
      `UPDATE public.cadence_meals SET date=$4,time=$5,version=version+1,series_exception=$6
      WHERE owner_id=$1 AND id=$2 AND version=$3 AND NOT deleted AND status='planned'`,
      [owner, entry.id, moved[i]!.version, entry.date, entry.time, cmd.draft.scope === 'occurrence'],
    )
    if (updated.rowCount !== 1) fail(calendarChanged)
  }
  return ok(preview.entries.length === 1 ? 'Portion déplacée.' : 'Occurrences déplacées.')
}

async function previewCalendar(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'previewCalendarCopy' | 'previewCalendarMove' }>,
): Promise<Feedback> {
  try {
    const { preview, conflicts } =
      cmd.type === 'previewCalendarCopy'
        ? await checkCalendarCopy(db, owner, cmd.draft)
        : await checkCalendarMove(db, owner, cmd.draft)
    return {
      message: conflicts.length ? 'Vérifiez les créneaux occupés.' : 'Aperçu prêt à confirmer.',
      calendarPreview: preview,
      conflicts,
    }
  } catch (error) {
    if (!(error instanceof WorkspaceError)) throw error
    return { message: 'Aperçu impossible.', conflicts: [error.message] }
  }
}

async function declareLeftover(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'declareLeftover' }>,
) {
  const meal = await requireMeal(db, owner, cmd.id, cmd.version)
  if (meal.leftover || (meal.status !== 'done' && meal.status !== 'partial')) {
    fail('Déclarez un lot à partir du réel d’un repas qui ne provient pas déjà du stock.')
  }
  if (
    await first(db, 'SELECT 1 FROM public.cadence_leftover_batches WHERE owner_id=$1 AND source_meal_id=$2', [
      owner,
      meal.id,
    ])
  ) {
    fail('Un lot a déjà été déclaré pour cette portion.')
  }
  const ingredients = copyBatchIngredients(meal.actual, await catalogFor(db, owner))
  await db.query(
    `INSERT INTO public.cadence_leftover_batches
    (owner_id,id,source_meal_id,name,prepared_on,total_parts,available_parts,ingredients)
    VALUES ($1,$2,$3,$4,$5,$6,$6,$7::jsonb)`,
    [owner, randomUUID(), meal.id, meal.name, cmd.preparedOn ?? null, cmd.parts, json(ingredients)],
  )
  return ok('Lot cuisiné déclaré.')
}

async function planLeftover(
  db: PoolClient,
  owner: string,
  { key, ...cmd }: Extract<Command, { type: 'planLeftover' }>,
): Promise<Feedback> {
  const keyDigest = digest(key)
  const request = digest(json(cmd))
  const prior = await first<{ group_id: string; request_digest: string }>(
    db,
    'SELECT group_id,request_digest FROM public.cadence_plan_keys WHERE owner_id=$1 AND key_digest=$2',
    [owner, keyDigest],
  )
  if (prior) {
    if (prior.request_digest !== request) fail('Cette clé a déjà servi pour un autre lot.')
    return { message: 'Ce reste a déjà été planifié.', groupId: prior.group_id }
  }
  const batch = await requireBatch(db, owner, cmd.batchId)
  checkPreparedOn(batch, cmd.date)
  const lines = scaleBatchIngredients(batch.ingredients, cmd.parts)
  const name = `Reste · ${batch.name}`
  const { conflicts, totals } = await checkDraft(
    db,
    owner,
    {
      date: cmd.date,
      time: cmd.time,
      name,
      allowExisting: false,
      portions: [{ profileId: cmd.profileId, lines }],
    },
    batch.ingredients,
  )
  if (conflicts.length) fail('Un repas existe déjà à ce créneau. Choisissez une autre heure.')
  const reserved = await db.query(
    `UPDATE public.cadence_leftover_batches SET available_parts=available_parts-$3::numeric
    WHERE owner_id=$1 AND id=$2 AND available_parts >= $3::numeric`,
    [owner, batch.id, cmd.parts],
  )
  if (reserved.rowCount !== 1)
    fail('Stock insuffisant. Diminuez le nombre de parts ou choisissez un autre lot.')
  const groupId = randomUUID()
  await db.query('INSERT INTO public.cadence_meal_groups (owner_id,id,occurrence_count) VALUES ($1,$2,1)', [
    owner,
    groupId,
  ])
  await db.query(
    `INSERT INTO public.cadence_meals
    (owner_id,id,profile_id,group_id,occurrence_date,date,time,name,version,status,plan,actual,leftover_batch_id,leftover_parts,leftover_consumed_parts)
    VALUES ($1,$2,$3,$4,$5,$5,$6,$7,1,'planned',$8::jsonb,'[]'::jsonb,$9,$10,0)`,
    [owner, randomUUID(), cmd.profileId, groupId, cmd.date, cmd.time, name, json(lines), batch.id, cmd.parts],
  )
  await db.query(
    'INSERT INTO public.cadence_plan_keys (owner_id,key_digest,request_digest,group_id) VALUES ($1,$2,$3,$4)',
    [owner, keyDigest, request, groupId],
  )
  return { message: 'Reste planifié.', groupId, totals }
}

async function consumeLeftover(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'consumeLeftover' }>,
) {
  const meal = await requireMeal(db, owner, cmd.id, cmd.version)
  const leftover = meal.leftover ?? fail(unavailable)
  await requireOpen(db, owner, meal.profileId, meal.date)
  if (meal.status !== 'planned')
    fail('Ce reste a déjà été traité. Seuls les restes encore prévus sont modifiables.')
  const parts = new Decimal(cmd.parts)
  if (parts.gt(leftover.parts)) fail('Le réel ne peut pas dépasser les parts réservées.')
  const status = parts.isZero() ? 'skipped' : parts.eq(leftover.parts) ? 'done' : 'partial'
  const actual =
    status === 'skipped'
      ? []
      : status === 'done'
        ? meal.plan
        : scaleBatchIngredients((await requireBatch(db, owner, leftover.batchId)).ingredients, cmd.parts)
  if (actual.length) {
    const settings = await settingsAt(db, owner, meal.profileId, meal.date)
    portionTotal(actual, await catalogFor(db, owner), settings.restrictions)
  }
  const changed = await db.query(
    `UPDATE public.cadence_meals SET version=version+1,status=$4,actual=$5::jsonb,leftover_consumed_parts=$6
    WHERE owner_id=$1 AND id=$2 AND version=$3 AND NOT deleted`,
    [owner, meal.id, meal.version, status, json(actual), cmd.parts],
  )
  if (changed.rowCount !== 1) fail(stale)
  return ok(status === 'skipped' ? 'Reste ignoré, parts libérées.' : 'Reste consommé enregistré.')
}

async function undo(db: PoolClient, owner: string, groupId: string): Promise<Feedback> {
  const group =
    (await first<{ occurrence_count: number; undone_at: Date | null; calendar_copy: boolean }>(
      db,
      'SELECT occurrence_count,undone_at,calendar_copy FROM public.cadence_meal_groups WHERE owner_id=$1 AND id=$2',
      [owner, groupId],
    )) ?? fail(unavailable)
  if (group.undone_at) return ok('Ce lot est déjà annulé.')
  const last = await first<{ id: string }>(
    db,
    `SELECT id FROM public.cadence_meal_groups
    WHERE owner_id=$1 AND undone_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1`,
    [owner],
  )
  if (last?.id !== groupId) fail('Seul le dernier lot peut être annulé en une fois.')
  const entries = await rows<{
    version: number
    status: Meal['status']
    deleted: boolean
    archived: boolean
    closed: boolean
  }>(
    db,
    `SELECT m.version,m.status,m.deleted,p.archived,coalesce(j.closed,false) AS closed
    FROM public.cadence_meals m JOIN public.cadence_profiles p ON p.owner_id=$1 AND p.id=m.profile_id
    LEFT JOIN LATERAL (SELECT closed FROM public.cadence_day_revisions j WHERE j.owner_id=$1 AND j.profile_id=m.profile_id
      AND j.date=m.date ORDER BY version DESC LIMIT 1) j ON true
    WHERE m.owner_id=$1 AND m.group_id=$2`,
    [owner, groupId],
  )
  if (group.calendar_copy)
    entries.push(
      ...(await rows<(typeof entries)[number]>(
        db,
        `SELECT t.version,t.detail->>'status' AS status,false AS deleted,p.archived,coalesce(j.closed,false) AS closed
    FROM public.cadence_training t JOIN public.cadence_profiles p ON p.owner_id=$1 AND p.id=t.profile_id
    LEFT JOIN LATERAL (SELECT closed FROM public.cadence_day_revisions j WHERE j.owner_id=$1 AND j.profile_id=p.id
      AND j.date=t.date ORDER BY version DESC LIMIT 1) j ON true
    WHERE t.owner_id=$1 AND t.copy_group_id=$2`,
        [owner, groupId],
      )),
    )
  if (
    entries.length !== group.occurrence_count ||
    entries.some((m) => m.version !== 1 || m.status !== 'planned' || m.deleted || m.archived || m.closed)
  ) {
    fail('Le lot a changé. Vérifiez et modifiez les portions individuellement.')
  }
  await db.query(
    'UPDATE public.cadence_meals SET deleted=true,version=version+1 WHERE owner_id=$1 AND group_id=$2',
    [owner, groupId],
  )
  await db.query(
    'UPDATE public.cadence_meal_groups SET undone_at=clock_timestamp() WHERE owner_id=$1 AND id=$2',
    [owner, groupId],
  )
  return ok('Lot annulé.')
}

async function seedDemo(db: PoolClient, owner: string, flags: Household): Promise<Feedback> {
  if (!demoEnabled()) fail('La démonstration n’est pas disponible.')
  if (flags.demo_loaded || flags.self_created || (await hasVisibleProfiles(db, owner)))
    fail('La démonstration est réservée à un foyer sans profil non initialisé.')
  const alex = await insertPerson(
    db,
    owner,
    { name: 'Alex', color: '#287464', timezone: 'Europe/Paris' },
    'demo',
  )
  const camille = await insertPerson(
    db,
    owner,
    { name: 'Camille', color: '#975373', timezone: 'Europe/Paris' },
    'demo',
  )
  const rice = await insertFood(db, owner, {
    name: 'Riz',
    aisle: 'Épicerie',
    state: 'cru',
    unit: 'g',
    allergens: [],
    values: { kcal: '350', protein: '7', carbs: '78', fat: '1', fiber: '2' },
  })
  const chicken = await insertFood(db, owner, {
    name: 'Poulet',
    aisle: 'Boucherie',
    state: 'cru',
    unit: 'g',
    allergens: [],
    values: { kcal: '120', protein: '23', carbs: '0', fat: '3', fiber: '0' },
  })
  const tofu = await insertFood(db, owner, {
    name: 'Tofu',
    aisle: 'Frais',
    state: 'égoutté',
    unit: 'g',
    allergens: ['soja'],
    values: { kcal: '140', protein: '15', carbs: '2', fat: '8', fiber: '2' },
  })
  const oil = await insertFood(db, owner, {
    name: 'Huile',
    aisle: 'Épicerie',
    state: 'tel que vendu',
    unit: 'g',
    allergens: [],
    values: { kcal: '900', protein: '0', carbs: '0', fat: '100', fiber: '0' },
  })
  const g = (ref: string, quantity: string): Line => ({ kind: 'food', ref, unit: 'g', quantity })
  const lines = [g(rice, '120'), g(chicken, '150'), g(oil, '10')]
  await insertFavorite(db, owner, {
    name: 'Dîner riz',
    lines,
    presets: {
      [alex]: lines,
      [camille]: [g(rice, '80'), g(tofu, '120'), g(oil, '10')],
    },
  })
  await db.query('UPDATE public.cadence_households SET demo_loaded=true WHERE owner_id=$1', [owner])
  return ok('Profils de démonstration et favori ajoutés.')
}

async function invite(db: PoolClient, owner: string, timezone: string, color: string): Promise<Feedback> {
  if (!(await hasVisibleProfiles(db, owner))) fail('Créez d’abord votre profil.')
  const token = randomBytes(32).toString('base64url')
  await db.query(
    `INSERT INTO public.cadence_profile_consents (owner_id,id,token_digest,purpose,notice_version,timezone,color,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '72 hours')`,
    [owner, randomUUID(), digest(token), consentPurpose, consentNoticeVersion, timezone, color],
  )
  return { message: 'Lien valable 72 heures.', consentUrl: `/consent?token=${token}` }
}

export async function acceptConsentWithRights(
  token: string,
  name: string,
  receiptProof: string,
  signedInUserId?: string,
): Promise<{ rightsUrl: string } | null> {
  const secret = consentTokenSchema.safeParse(token)
  const proof = rightsTokenSchema.safeParse(receiptProof)
  if (!secret.success || !proof.success) return null
  const hash = digest(secret.data)
  const receiptHash = digest(proof.data)
  const receipt = { rightsUrl: `/consent#droits=${proof.data}` }
  return transaction(null, false, async (db) => {
    await db.query(
      "SELECT set_config('cadence.consent_digest',$1,true),set_config('cadence.rights_digest',$2,true)",
      [hash, receiptHash],
    )
    // Sans contexte propriétaire, RLS ne révèle que l'invitation active ou l'accord lié à cette preuve.
    const candidate = await first<{ owner_id: string; id: string }>(
      db,
      'SELECT owner_id,id FROM public.cadence_profile_consents WHERE token_digest=$1',
      [hash],
    )
    if (!candidate || candidate.owner_id === signedInUserId) return null
    const owner = candidate.owner_id
    await db.query(
      "SELECT set_config('cadence.owner_id',$1,true),set_config('cadence.consent_digest','',true)",
      [owner],
    )
    await lockHousehold(db, owner, false)
    // Relire sous verrou : un autre POST a pu accepter ou effacer le profil depuis la recherche publique.
    // Une remise ne réactive rien ; l'expiration de l'invitation ne révoque pas les droits déjà acquis.
    const replay = await first(
      db,
      `SELECT 1 FROM public.cadence_profile_consents c
      JOIN public.cadence_subject_rights r ON r.owner_id=c.owner_id AND r.profile_id=c.profile_id
      WHERE c.owner_id=$1 AND c.id=$2 AND c.token_digest=$3 AND c.accepted_at IS NOT NULL AND c.revoked_at IS NULL`,
      [owner, candidate.id, hash],
    )
    if (replay) return receipt
    const profileName = workspaceNameSchema.safeParse(name)
    if (!profileName.success) return null
    const pending = await first<Pick<Person, 'timezone' | 'color'>>(
      db,
      `SELECT timezone,color FROM public.cadence_profile_consents WHERE owner_id=$1 AND id=$2 AND token_digest=$3
        AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp() AND notice_version=$4 AND purpose=$5`,
      [owner, candidate.id, hash, consentNoticeVersion, consentPurpose],
    )
    if (!pending || !(await hasVisibleProfiles(db, owner))) return null
    const profileId = await insertPerson(db, owner, { ...pending, name: profileName.data }, 'consent')
    const consumed = await db.query(
      `WITH accepted AS MATERIALIZED (SELECT clock_timestamp() AS ts)
      UPDATE public.cadence_profile_consents SET profile_id=$3,accepted_at=accepted.ts FROM accepted
      WHERE owner_id=$1 AND id=$2 AND token_digest=$4 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > accepted.ts`,
      [owner, candidate.id, profileId, hash],
    )
    if (consumed.rowCount !== 1) {
      await db.query('DELETE FROM public.cadence_profiles WHERE owner_id=$1 AND id=$2', [owner, profileId])
      return null
    }
    await db.query(
      `INSERT INTO public.cadence_subject_rights (owner_id,profile_id,token_digest) VALUES ($1,$2,$3)`,
      [owner, profileId, receiptHash],
    )
    return receipt
  })
}

// Ancien appel booléen : pas de preuve fournie ni de droit remis à l'appelant.
export async function acceptConsent(token: string, name: string): Promise<boolean> {
  const proof = `r_${randomBytes(32).toString('base64url')}`
  return (await acceptConsentWithRights(token, name, proof)) !== null
}

async function changeMeal(
  db: PoolClient,
  owner: string,
  command: Extract<Command, { type: 'actual' | 'reschedule' | 'deleteMeal' }>,
): Promise<Feedback> {
  const meal = await requireMeal(db, owner, command.id, command.version)
  await requireOpen(db, owner, meal.profileId, meal.date)
  let changed
  switch (command.type) {
    case 'actual': {
      if (meal.leftover) fail('Saisissez le réel en parts pour un reste réservé.')
      if (
        command.status === 'planned' &&
        (await first(
          db,
          `SELECT 1 FROM public.cadence_meal_history
        WHERE owner_id=$1 AND meal_id=$2 AND status IN ('done','partial') LIMIT 1`,
          [owner, meal.id],
        ))
      ) {
        fail('Un repas réalisé ne peut pas redevenir une entrée déplaçable. Corrigez le réel sur place.')
      }
      if (command.status === 'planned' || command.lines.length) {
        const settings = await settingsAt(db, owner, meal.profileId, meal.date)
        const catalog = await catalogFor(db, owner)
        const lines = command.status === 'planned' ? meal.plan : command.lines
        requireAvailableComposition(lines, inactiveCompositionRefs(catalog.foods, catalog.recipes), [
          ...meal.plan,
          ...meal.actual,
        ])
        portionTotal(lines, catalog, settings.restrictions)
      }
      changed = await db.query(
        `UPDATE public.cadence_meals SET version=version+1,status=$4,actual=$5::jsonb
        WHERE owner_id=$1 AND id=$2 AND version=$3 AND NOT deleted`,
        [owner, meal.id, meal.version, command.status, json(command.lines)],
      )
      break
    }
    case 'reschedule': {
      if (meal.status !== 'planned') fail('Seul un repas prévu peut être déplacé.')
      if (meal.date === command.date && meal.time === command.time)
        return ok('Ce repas est déjà à ce créneau.')
      await requireOpen(db, owner, meal.profileId, command.date)
      if (meal.leftover) checkPreparedOn(await requireBatch(db, owner, meal.leftover.batchId), command.date)
      if (
        await first(
          db,
          `SELECT 1 FROM public.cadence_meals WHERE owner_id=$1 AND profile_id=$2 AND date=$3
        AND (time=$4 OR (group_id=$5 AND occurrence_slot=0)) AND id<>$6 AND NOT deleted LIMIT 1`,
          [owner, meal.profileId, command.date, command.time, meal.groupId, meal.id],
        )
      ) {
        fail('Le nouveau créneau est occupé ou une occurrence de ce lot existe déjà ce jour.')
      }
      const settings = await settingsAt(db, owner, meal.profileId, command.date)
      portionTotal(meal.plan, await catalogFor(db, owner), settings.restrictions)
      changed = await db.query(
        `UPDATE public.cadence_meals SET version=version+1,date=$4,time=$5,series_exception=true
        WHERE owner_id=$1 AND id=$2 AND version=$3 AND NOT deleted AND status='planned'`,
        [owner, meal.id, meal.version, command.date, command.time],
      )
      break
    }
    case 'deleteMeal':
      changed = await db.query(
        `UPDATE public.cadence_meals SET version=version+1,deleted=true
        WHERE owner_id=$1 AND id=$2 AND version=$3 AND NOT deleted`,
        [owner, meal.id, meal.version],
      )
      break
  }
  if (changed.rowCount !== 1) fail(stale)
  return ok(
    command.type === 'deleteMeal'
      ? 'Portion supprimée.'
      : command.type === 'reschedule'
        ? 'Portion déplacée.'
        : 'Repas mis à jour.',
  )
}

async function closeDay(db: PoolClient, owner: string, command: Extract<Command, { type: 'close' }>) {
  const { profileId, date, closed, skipOpen } = command
  await person(db, owner, profileId)
  const prior = await dayAt(db, owner, profileId, date)
  if ((prior?.closed ?? false) === closed)
    return ok(closed ? 'Journée déjà clôturée.' : 'Journée déjà ouverte.')
  let summary: Summary | null = null
  if (closed) {
    if (
      !skipOpen &&
      (await first(
        db,
        `SELECT 1 FROM public.cadence_meals
      WHERE owner_id=$1 AND profile_id=$2 AND date=$3 AND status='planned' AND NOT deleted LIMIT 1`,
        [owner, profileId, date],
      ))
    ) {
      fail('Saisissez le réel ou confirmez explicitement l’ignorance des repas encore prévus.')
    }
    if (skipOpen)
      await db.query(
        `UPDATE public.cadence_meals SET version=version+1,status='skipped'
      WHERE owner_id=$1 AND profile_id=$2 AND date=$3 AND status='planned' AND NOT deleted`,
        [owner, profileId, date],
      )
    const meals = await mealsFor(db, owner, [profileId], date, date)
    const { targets } = await settingsAt(db, owner, profileId, date)
    const water = (await waterFor(db, owner, profileId, date, date))[0]?.water ?? null
    summary = daily(date, meals, await catalogFor(db, owner), targets, water, true)
  }
  await db.query(
    `INSERT INTO public.cadence_day_revisions (owner_id,profile_id,date,version,closed,summary,score_version)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [
      owner,
      profileId,
      date,
      (prior?.version ?? 0) + 1,
      closed,
      summary === null ? null : json(summary),
      scoreVersion,
    ],
  )
  return ok(closed ? 'Journée clôturée.' : 'Journée rouverte.')
}

async function saveTraining(db: PoolClient, owner: string, command: Extract<Command, { type: 'training' }>) {
  const { profileId, date, time, note, ...detail } = command.entry
  const profile = await person(db, owner, profileId)
  if (profile.withdrawnAt) fail(unavailable)
  const consent = note === undefined ? undefined : await trainingNoteConsent(db, owner, profile)
  const prior = command.id
    ? await requireTraining(db, owner, command.id, command.expectedVersion, profileId)
    : undefined
  const id = prior?.id ?? randomUUID()
  const version = (prior?.version ?? 0) + 1
  if (prior) {
    await requireOpen(db, owner, profileId, prior.date)
    if (date !== prior.date) await requireOpen(db, owner, profileId, date)
    if (
      (prior.date !== date || prior.time !== time) &&
      (prior.detail.status !== 'planned' || detail.status !== 'planned')
    ) {
      fail('Déplacez la séance pendant qu’elle est prévue, avant de saisir son résultat ou de l’annuler.')
    }
    if (prior.detail.status !== 'planned' && detail.status === 'planned')
      fail('Une séance passée ne peut pas redevenir prévue.')
    // Une annulation change seulement l’état ; le prévu d’origine reste visible et
    // le réalisé précédent, s’il existe, reste dans les révisions (hors retrait d’accord).
    const snapshot =
      detail.status === 'cancelled'
        ? {
            ...trainingPlan(prior.detail),
            status: 'cancelled',
            ...(prior.detail.targetModel && { targetModel: prior.detail.targetModel }),
          }
        : detail
    await db.query(
      `UPDATE public.cadence_training SET date=$4,time=$5,version=$6,detail=$7::jsonb
      WHERE owner_id=$1 AND id=$2 AND profile_id=$3`,
      [owner, id, profileId, date, time, version, json(snapshot)],
    )
  } else {
    const dates = draftDates(command.repeat ? { date, repeat: command.repeat } : { date })
    // Toutes les dates locales sont validées avant d’insérer la première occurrence.
    for (const occurrence of dates) await requireOpen(db, owner, profileId, occurrence)
    await db.query(
      `INSERT INTO public.cadence_training (owner_id,id,profile_id,date,time,version,detail)
      SELECT $1,d.id,$2,d.date,$3,1,$4::jsonb FROM jsonb_to_recordset($5::jsonb) d(id uuid,date date)`,
      [
        owner,
        profileId,
        time,
        json(detail),
        json(dates.map((date, index) => ({ id: index === 0 ? id : randomUUID(), date }))),
      ],
    )
    if (dates.length > 1) return { message: `${dates.length} séances prévues enregistrées.`, dates }
  }
  if (note !== undefined && consent) {
    await db.query(
      `INSERT INTO public.cadence_training_notes (owner_id,profile_id,training_id,version,consent_id,note)
      VALUES ($1,$2,$3,$4,$5,$6)`,
      [owner, profileId, id, version, consent.id, note],
    )
  }
  return ok(detail.status === 'cancelled' ? 'Séance annulée.' : 'Séance enregistrée.')
}

async function changeTrainingTemplate(
  db: PoolClient,
  owner: string,
  cmd: Extract<Command, { type: 'saveTrainingTemplate' | 'deleteTrainingTemplate' }>,
) {
  if (cmd.type === 'deleteTrainingTemplate') {
    if ((await person(db, owner, cmd.profileId)).withdrawnAt) fail(unavailable)
    const result = await db.query(
      'DELETE FROM public.cadence_training_templates WHERE owner_id=$1 AND profile_id=$2 AND id=$3',
      [owner, cmd.profileId, cmd.id],
    )
    if (!result.rowCount) fail(unavailable)
    return ok('Modèle supprimé.')
  }
  const source = await requireTraining(db, owner, cmd.id, cmd.version)
  await db.query(
    `INSERT INTO public.cadence_training_templates (owner_id,profile_id,id,time,detail)
    VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [owner, source.profileId, randomUUID(), source.time, json(trainingPlan(source.detail))],
  )
  return ok('Modèle de séance enregistré pour ce profil.')
}

async function changeTrainingGap(db: PoolClient, owner: string, profileId: string, minutes: number | null) {
  if ((await person(db, owner, profileId)).withdrawnAt) fail(unavailable)
  if (minutes === null)
    await db.query('DELETE FROM public.cadence_training_preferences WHERE owner_id=$1 AND profile_id=$2', [
      owner,
      profileId,
    ])
  else
    await db.query(
      `INSERT INTO public.cadence_training_preferences (owner_id,profile_id,gap_minutes) VALUES ($1,$2,$3)
    ON CONFLICT (owner_id,profile_id) DO UPDATE SET gap_minutes=excluded.gap_minutes`,
      [owner, profileId, minutes],
    )
  return ok('Réglage des collations enregistré.')
}

async function activeHealthConsent(db: PoolClient, owner: string, profileId: string) {
  return first<{ id: string; notice_version: string }>(
    db,
    `SELECT id,notice_version FROM public.cadence_health_consents
    WHERE owner_id=$1 AND profile_id=$2 AND active`,
    [owner, profileId],
  )
}

async function trainingNoteConsent(db: PoolClient, owner: string, profile: Person) {
  if (profile.origin !== 'self') fail(healthUnavailable)
  const consent = await activeHealthConsent(db, owner, profile.id)
  return consent?.notice_version === healthNoticeVersion ? consent : fail(healthDisabled)
}

// Les mutations de consentement et d'observations partagent le verrou du foyer.
async function changeHealthConsent(
  db: PoolClient,
  owner: string,
  command: Extract<
    Command,
    {
      type: 'enableHealthJournal' | 'withdrawHealthJournal'
    }
  >,
) {
  const { profileId } = command
  const enable = command.type === 'enableHealthJournal'
  if ((await person(db, owner, profileId, enable)).origin !== 'self') fail(healthUnavailable)
  const consent = await activeHealthConsent(db, owner, profileId)
  if (enable) {
    if (consent && consent.notice_version !== command.noticeVersion) {
      fail('Retirez l’accord précédent avant d’accepter la nouvelle notice.')
    }
    if (!consent)
      await db.query(
        `INSERT INTO public.cadence_health_consents (owner_id,profile_id,id,purpose,notice_version)
      VALUES ($1,$2,$3,$4,$5)`,
        [owner, profileId, randomUUID(), healthPurpose, command.noticeVersion],
      )
    return ok('Journal de santé activé.')
  }
  if (consent) {
    const observations = await db.query(
      'DELETE FROM public.cadence_journal WHERE owner_id=$1 AND profile_id=$2',
      [owner, profileId],
    )
    const notes = await db.query(
      'DELETE FROM public.cadence_training_notes WHERE owner_id=$1 AND profile_id=$2',
      [owner, profileId],
    )
    if (observations.rowCount || notes.rowCount) {
      // Une sauvegarde de compte peut contenir ces données, contrairement à un rapport par profil.
      await db.query("SELECT pg_advisory_xact_lock(hashtext('cadence_export_request'), hashtext($1))", [
        owner,
      ])
      await db.query(
        `WITH affected AS MATERIALIZED (
        SELECT id,ready_file_id FROM public.cadence_export_jobs WHERE owner_id=$1 AND scope='account'
          AND status NOT IN ('deleted','expired') FOR UPDATE
      ), revoked AS (
        UPDATE public.cadence_export_jobs j SET status='deleted',options=NULL,ready_file_id=NULL,
          lease_token=NULL,lease_until=NULL,failure_code=NULL FROM affected a WHERE j.id=a.id RETURNING a.id,a.ready_file_id
      ) UPDATE public.cadence_export_files f SET purge_after=statement_timestamp()
        FROM revoked r WHERE f.job_id=r.id AND f.id=r.ready_file_id`,
        [owner],
      )
    }
    await db.query(
      `UPDATE public.cadence_health_consents SET revoked_at=greatest(clock_timestamp(),accepted_at)
      WHERE owner_id=$1 AND profile_id=$2 AND id=$3`,
      [owner, profileId, consent.id],
    )
  }
  return ok('Journal désactivé. Les observations ont été supprimées.')
}

async function saveJournal(db: PoolClient, owner: string, entry: JournalEntry) {
  const { profileId, date, weight, sleep, fatigue, stress, note } = entry
  if ((await person(db, owner, profileId)).origin !== 'self') fail(healthUnavailable)
  const consent = await activeHealthConsent(db, owner, profileId)
  if (consent?.notice_version !== healthNoticeVersion) return fail(healthDisabled)
  await db.query(
    `INSERT INTO public.cadence_journal (owner_id,profile_id,id,consent_id,date,weight,sleep,fatigue,stress,note)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [owner, profileId, randomUUID(), consent.id, date, weight, sleep, fatigue, stress, note],
  )
  return ok('Observation enregistrée.')
}

async function activeSiiConsent(db: PoolClient, owner: string, profileId: string) {
  return first<{ id: string; notice_version: string }>(
    db,
    `SELECT id,notice_version FROM public.cadence_sii_consents WHERE owner_id=$1 AND profile_id=$2 AND active`,
    [owner, profileId],
  )
}

async function changeSiiConsent(
  db: PoolClient,
  owner: string,
  command: Extract<Command, { type: 'enableSiiJournal' | 'withdrawSiiJournal' }>,
) {
  const { profileId } = command
  const enable = command.type === 'enableSiiJournal'
  if ((await person(db, owner, profileId, enable)).origin !== 'self') fail(siiUnavailable)
  if (enable) {
    // runCommand détient déjà le verrou du foyer ; une activation retardée ne peut pas annuler un retrait.
    const state = await first<{ revision: string; id: string | null; notice_version: string | null }>(
      db,
      `${siiConsentState} WHERE owner_id=$1 AND profile_id=$2`,
      [owner, profileId],
    )
    if (state?.revision !== command.expectedConsentRevision) return fail(staleSiiConsent)
    if (state.id && state.notice_version !== command.noticeVersion)
      return fail('Retirez l’accord SII précédent avant d’accepter la nouvelle notice.')
    if (!state.id)
      await db.query(
        'INSERT INTO public.cadence_sii_consents (owner_id,profile_id,id,notice_version) VALUES ($1,$2,$3,$4)',
        [owner, profileId, randomUUID(), command.noticeVersion],
      )
    return ok('Journal SII activé.')
  }
  const consent = await activeSiiConsent(db, owner, profileId)
  if (consent?.id !== command.consentId) return fail(staleSiiConsent)
  // Le trigger de la migration 017 supprime les observations et révoque les exports au même COMMIT.
  await db.query(
    `UPDATE public.cadence_sii_consents SET revoked_at=greatest(clock_timestamp(),accepted_at)
    WHERE owner_id=$1 AND profile_id=$2 AND id=$3 AND active`,
    [owner, profileId, consent.id],
  )
  return ok('Journal SII désactivé. Les observations SII ont été supprimées.')
}

async function saveSiiObservation(
  db: PoolClient,
  owner: string,
  { consentId, entry }: Extract<Command, { type: 'recordSiiObservation' }>,
) {
  const { profileId, date, time, pain, bloating, bristol, urgency, incomplete, context, note } = entry
  const profile = await person(db, owner, profileId)
  if (profile.origin !== 'self') fail(siiUnavailable)
  const consent = await activeSiiConsent(db, owner, profileId)
  if (consent?.id !== consentId) return fail(staleSiiConsent)
  if (consent.notice_version !== siiNoticeVersion) return fail(siiDisabled)
  const timezone = await resolveSiiTimezone(db, profile.timezone)
  if (!timezone) return fail(siiTimezoneUnavailable)
  // Même tzdata pour résoudre et enregistrer. L’aller-retour détecte un saut vers l’avant.
  // Lors d’un repli, essayer les décalages de part et d’autre de la transition IANA
  // (échantillons à ±24 h réelles), sans supposer que le changement dure une heure.
  const result = await first<{ problem: 'missing' | 'ambiguous' | 'range' | null }>(
    db,
    `WITH civil AS (SELECT ($5::date + $6::time) AS local_time),
    resolved AS (SELECT local_time, local_time AT TIME ZONE $7 AS instant FROM civil),
    checked AS (
      SELECT instant, CASE
        WHEN instant AT TIME ZONE $7 <> local_time THEN 'missing'
        WHEN EXISTS (
          SELECT 1 FROM (VALUES (instant - interval '24 hours'), (instant + interval '24 hours')) AS samples(sample)
          CROSS JOIN LATERAL (
            SELECT (local_time - ((sample AT TIME ZONE $7) - (sample AT TIME ZONE 'UTC')))
              AT TIME ZONE 'UTC' AS alternative
          ) candidate
          WHERE alternative <> instant AND alternative AT TIME ZONE $7 = local_time
        ) THEN 'ambiguous'
        WHEN instant < TIMESTAMPTZ '0001-01-01 00:00:00Z' OR instant >= TIMESTAMPTZ '10000-01-01 00:00:00Z' THEN 'range'
      END AS problem FROM resolved
    ), saved AS (
      INSERT INTO public.cadence_sii_observations
        (owner_id,profile_id,id,consent_id,date,observed_at,timezone,pain,bloating,bristol,urgency,incomplete,context,note)
      SELECT $1,$2,$3,$4,$5,instant,$7,$8,$9,$10,$11,$12,$13,$14 FROM checked WHERE problem IS NULL
    ) SELECT problem FROM checked`,
    [
      owner,
      profileId,
      randomUUID(),
      consentId,
      date,
      time,
      timezone,
      pain,
      bloating,
      bristol,
      urgency,
      incomplete,
      context,
      note,
    ],
  )
  if (result?.problem === 'missing')
    return fail('Cette heure n’existe pas ce jour-là dans le fuseau du profil. Choisissez une autre heure.')
  if (result?.problem === 'ambiguous')
    return fail(
      'Cette heure existe deux fois ce jour-là dans le fuseau du profil. Choisissez une autre heure.',
    )
  if (!result || result.problem === 'range') return fail('Cette heure est hors période prise en charge.')
  return ok('Observation SII enregistrée.')
}

async function versionTargets(
  db: PoolClient,
  owner: string,
  profileId: string,
  date: string,
  targets: Bounds,
  restrictions: string[],
  provenance: TargetProvenance,
) {
  await db.query(
    `INSERT INTO public.cadence_profile_settings (owner_id,profile_id,date,version,targets,restrictions,provenance)
    SELECT $1,$2,$3,coalesce(max(version),0)+1,$4::jsonb,$5::jsonb,$6::jsonb FROM public.cadence_profile_settings
    WHERE owner_id=$1 AND profile_id=$2 AND date=$3`,
    [owner, profileId, date, json(targets), json(restrictions), json(provenance)],
  )
}

type AssistedCommand = Extract<Command, { type: 'previewTargets' | 'confirmTargets' }>
async function assist(db: PoolClient, owner: string, command: AssistedCommand): Promise<Feedback> {
  const { profileId, date, input } = command
  const profile = await person(db, owner, profileId)
  if (profile.origin !== 'self') return fail('Les objectifs assistés sont réservés à votre propre profil.')
  const day = await dayAt(db, owner, profileId, date)
  if (day?.closed) return fail(dayClosed)
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: profile.timezone }).format(new Date())
  const cutoff = date < today ? date : today
  let weight: { kg: string; date: string }
  let observation: string | null = null
  if (input.weight.source === 'journal') {
    const consent = await activeHealthConsent(db, owner, profileId)
    if (consent?.notice_version !== healthNoticeVersion)
      return fail('Activez votre journal ou saisissez un poids pour ce calcul uniquement.')
    const selected = await first<{ id: string; kg: string; date: string }>(
      db,
      `SELECT id,trim_scale(weight)::text AS kg,date::text
      FROM public.cadence_journal WHERE owner_id=$1 AND profile_id=$2 AND consent_id=$3 AND date <= $4 AND weight IS NOT NULL
      ORDER BY date DESC,created_at DESC,id DESC LIMIT 1`,
      [owner, profileId, consent.id, cutoff],
    )
    if (!selected)
      return fail(
        'Aucun poids disponible dans le journal à la date choisie. Saisissez une mesure ou utilisez les objectifs manuels.',
      )
    if (!assistedWeightSchema.safeParse(selected.kg).success)
      return fail(
        'Poids du journal hors plage (20–500 kg). Vérifiez la mesure ou utilisez les objectifs manuels.',
      )
    weight = { kg: selected.kg, date: selected.date }
    observation = selected.id
  } else {
    if (input.weight.date > cutoff)
      return fail('La mesure doit être datée au plus tard au jour choisi, sans date future.')
    weight = { kg: input.weight.kg, date: input.weight.date }
  }
  const session =
    input.sessionId &&
    (await first<TrainingRow>(
      db,
      `SELECT ${trainingColumns} FROM public.cadence_training t
    WHERE owner_id=$1 AND profile_id=$2 AND id=$3 AND date=$4 AND ${visibleTraining}`,
      [owner, profileId, input.sessionId, date],
    ))
  if (input.sessionId && (!session || session.detail.status === 'cancelled' || !session.detail.targetModel)) {
    return fail(
      'Ce modèle de séance n’est plus disponible. Choisissez un autre modèle ou saisissez vos cibles.',
    )
  }
  const model = session ? session.detail.targetModel : input.model
  const settings = await settingsAt(db, owner, profileId, date)
  const proposal = proposeTargets(input, weight, model, settings.targets)
  // Empreinte de concurrence, pas une autorisation. Ni empreinte ni données sources en base.
  const revision = digest(
    json([
      owner,
      profileId,
      date,
      day?.version,
      input,
      observation,
      session ? session.version : null,
      'version' in settings ? [settings.date, settings.version] : null,
      proposal,
    ]),
  )
  if (command.type === 'previewTargets')
    return { message: 'Proposition calculée.', targetPreview: { revision, ...proposal } }
  if (revision !== command.revision)
    return fail('La proposition a changé. Calculez un nouvel aperçu avant de confirmer.')
  if (!proposal.proposed.length) return fail('Aucune nouvelle cible à enregistrer.')
  await versionTargets(db, owner, profileId, date, proposal.targets, settings.restrictions, {
    mode: 'assisted',
    method: 'mifflin-st-jeor-v1',
    weightSource: input.weight.source,
    energySource: proposal.energySource,
    modelSource: session ? 'session' : model ? 'input' : 'none',
    proposed: proposal.proposed,
  })
  return ok('Objectifs assistés enregistrés. Les bilans clôturés n’ont pas été modifiés.')
}

export async function runCommand(userId: string, command: Command): Promise<Feedback> {
  const parsed = commandSchema.safeParse(command)
  if (!parsed.success) return fail('Données invalides. Vérifiez les champs et les quantités.')
  const cmd: Command = parsed.data
  if (cmd.type === 'deleteProfile')
    return fail('La suppression nécessite une nouvelle vérification du mot de passe.')
  if (cmd.type === 'preview') return transaction(userId, true, (db) => preview(db, userId, cmd.draft))
  if (cmd.type === 'previewTargets') return transaction(userId, true, (db) => assist(db, userId, cmd))
  if (cmd.type === 'previewCalendarCopy' || cmd.type === 'previewCalendarMove')
    return transaction(userId, true, (db) => previewCalendar(db, userId, cmd))
  if (cmd.type === 'demo' && !demoEnabled()) return fail('La démonstration n’est pas disponible.')
  return transaction(userId, false, async (db) => {
    const flags = await lockHousehold(db, userId)
    switch (cmd.type) {
      case 'demo':
        return seedDemo(db, userId, flags)
      case 'createProfile':
        if (await hasVisibleProfiles(db, userId)) fail('Pour un autre adulte, créez un lien d’invitation.')
        // Un ancien foyer vide peut encore avoir le drapeau et des invitations en attente.
        await revokePendingInvitations(db, userId)
        await insertPerson(db, userId, cmd, 'self')
        await db.query('UPDATE public.cadence_households SET self_created=true WHERE owner_id=$1', [userId])
        return ok('Profil créé.')
      case 'inviteProfile':
        return invite(db, userId, cmd.timezone, cmd.color)
      case 'archiveProfile': {
        const profile = await person(db, userId, cmd.profileId, false)
        if (profile.withdrawnAt) fail('Ce profil a retiré son accord et ne peut pas être restauré.')
        await db.query('UPDATE public.cadence_profiles SET archived=$3 WHERE owner_id=$1 AND id=$2', [
          userId,
          cmd.profileId,
          cmd.archived,
        ])
        return ok(cmd.archived ? 'Profil archivé.' : 'Profil restauré.')
      }
      case 'targets':
        await person(db, userId, cmd.profileId)
        await versionTargets(db, userId, cmd.profileId, cmd.date, cmd.targets, cmd.restrictions, {
          mode: 'manual',
        })
        return ok('Objectifs et restrictions enregistrés.')
      case 'confirmTargets':
        return assist(db, userId, cmd)
      case 'food':
        await insertFood(db, userId, cmd.food)
        return ok('Aliment créé.')
      case 'reviseFood':
      case 'archiveFood':
        return changeFood(db, userId, cmd)
      case 'copyCiqual':
        return copyCiqual(db, userId, cmd.catalogId)
      case 'recipe': {
        const { recipe, previousId } = cmd
        if (recipe.lines.some((item) => item.kind !== 'food'))
          fail('Une recette ne peut contenir que des aliments.')
        // Vérifier la dernière version sous le verrou foyer, avant tout INSERT.
        const catalog = await catalogFor(db, userId)
        const prior = previousId ? catalog.recipes.find(({ id }) => id === previousId) : undefined
        if (previousId && (!prior || prior.superseded))
          fail('Recette introuvable ou déjà modifiée. Rechargez la bibliothèque.')
        requireAvailableComposition(recipe.lines, inactiveCompositionRefs(catalog.foods, catalog.recipes))
        portionTotal(recipe.lines, catalog)
        // L’API photo adresse la fiche racine, pas la version ni l’identifiant du média.
        const detail: RecipeDetail = prior
          ? { ...recipe, previousId: prior.id, photoId: prior.photoId ?? prior.id }
          : recipe
        await db.query('INSERT INTO public.cadence_recipes (owner_id,id,detail) VALUES ($1,$2,$3::jsonb)', [
          userId,
          randomUUID(),
          json(detail),
        ])
        return ok(prior ? 'Nouvelle version de la recette enregistrée.' : 'Recette créée.')
      }
      case 'favorite': {
        const catalog = await catalogFor(db, userId)
        const inactive = inactiveCompositionRefs(catalog.foods, catalog.recipes)
        requireAvailableComposition(cmd.favorite.lines, inactive)
        portionTotal(cmd.favorite.lines, catalog)
        const normalized = new Set<string>()
        for (const [profileId, lines] of Object.entries(cmd.favorite.presets)) {
          if (normalized.has(profileId.toLowerCase()))
            fail('Le profil apparaît plusieurs fois dans ce favori.')
          normalized.add(profileId.toLowerCase())
          await person(db, userId, profileId)
          requireAvailableComposition(lines, inactive)
          portionTotal(lines, catalog)
        }
        await insertFavorite(db, userId, cmd.favorite)
        return ok('Favori enregistré.')
      }
      case 'plan':
        return plan(db, userId, cmd.draft, cmd.key, cmd.consumed)
      case 'confirmCalendarCopy':
        return confirmCalendarCopy(db, userId, cmd)
      case 'confirmCalendarMove':
        return confirmCalendarMove(db, userId, cmd)
      case 'declareLeftover':
        return declareLeftover(db, userId, cmd)
      case 'planLeftover':
        return planLeftover(db, userId, cmd)
      case 'consumeLeftover':
        return consumeLeftover(db, userId, cmd)
      case 'actual':
      case 'reschedule':
      case 'deleteMeal':
        return changeMeal(db, userId, cmd)
      case 'undo':
        return undo(db, userId, cmd.groupId)
      case 'water': {
        await person(db, userId, cmd.profileId)
        await requireOpen(db, userId, cmd.profileId, cmd.date)
        const existing = (await waterFor(db, userId, cmd.profileId, cmd.date, cmd.date))[0]?.water
        if (Number(existing ?? 0) + cmd.ml < 0) fail('La correction ne peut pas rendre le volume négatif.')
        await db.query(
          'INSERT INTO public.cadence_water (owner_id,id,profile_id,date,ml) VALUES ($1,$2,$3,$4,$5)',
          [userId, randomUUID(), cmd.profileId, cmd.date, cmd.ml],
        )
        return ok('Eau enregistrée.')
      }
      case 'close':
        return closeDay(db, userId, cmd)
      case 'training':
        return saveTraining(db, userId, cmd)
      case 'saveTrainingTemplate':
      case 'deleteTrainingTemplate':
        return changeTrainingTemplate(db, userId, cmd)
      case 'trainingGap':
        return changeTrainingGap(db, userId, cmd.profileId, cmd.minutes)
      case 'confirmTrainingSnack':
        return confirmTrainingSnack(db, userId, cmd)
      case 'enableHealthJournal':
      case 'withdrawHealthJournal':
        return changeHealthConsent(db, userId, cmd)
      case 'journal':
        return saveJournal(db, userId, cmd.entry)
      case 'enableSiiJournal':
      case 'withdrawSiiJournal':
        return changeSiiConsent(db, userId, cmd)
      case 'recordSiiObservation':
        return saveSiiObservation(db, userId, cmd)
      case 'shopping':
        if (
          !(await first(db, 'SELECT 1 FROM public.cadence_foods WHERE owner_id=$1 AND id=$2', [
            userId,
            cmd.key,
          ]))
        )
          fail(unavailable)
        await db.query(
          `INSERT INTO public.cadence_shopping (owner_id,food_id,checked,stock) VALUES ($1,$2,$3,$4)
          ON CONFLICT (owner_id,food_id) DO UPDATE SET checked=excluded.checked,stock=excluded.stock`,
          [userId, cmd.key, cmd.checked, cmd.stock],
        )
        return ok('Courses mises à jour.')
    }
  })
}

async function revokePendingInvitations(db: PoolClient, owner: string) {
  await db.query(
    `UPDATE public.cadence_profile_consents SET revoked_at=clock_timestamp()
    WHERE owner_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [owner],
  )
}

async function resetEmptyHousehold(db: PoolClient, owner: string) {
  if (await hasVisibleProfiles(db, owner)) return
  await revokePendingInvitations(db, owner)
  await db.query('UPDATE public.cadence_households SET self_created=false WHERE owner_id=$1', [owner])
}

async function deletePerson(db: PoolClient, owner: string, profileId: string) {
  await db.query('DELETE FROM public.cadence_profiles WHERE owner_id=$1 AND id=$2', [owner, profileId])
  await resetEmptyHousehold(db, owner)
}

// La vérification du mot de passe appartient exclusivement à l'appelant authentifié.
export async function removeProfile(
  userId: string,
  profileId: string,
  confirmation: string,
): Promise<Feedback> {
  const ref = workspaceIdSchema.safeParse(profileId)
  const name = workspaceNameSchema.safeParse(confirmation)
  if (!ref.success || !name.success) return fail(unavailable)
  return transaction(userId, false, async (db) => {
    await lockHousehold(db, userId, false)
    const profile = await person(db, userId, ref.data, false)
    if (profile.withdrawnAt) fail(unavailable)
    if (name.data !== profile.name) fail('La confirmation ne correspond pas au nom du profil.')
    await deletePerson(db, userId, ref.data)
    return ok('Profil supprimé.')
  })
}

const exportTables = {
  profiles: ['profiles', 'r.id'],
  healthConsents: ['health_consents', 'r.profile_id,r.accepted_at,r.id'],
  journal: ['journal', 'r.profile_id,r.date,r.created_at,r.id'],
  siiConsents: ['sii_consents', 'r.profile_id,r.accepted_at,r.id'],
  siiObservations: ['sii_observations', 'r.profile_id,r.date,r.observed_at,r.created_at,r.id'],
  profileSettings: ['profile_settings', 'r.profile_id,r.date,r.version'],
  foods: ['foods', 'r.id'],
  recipes: ['recipes', 'r.id'],
  favorites: ['favorites', 'r.id'],
  favoritePresets: ['favorite_presets', 'r.favorite_id,r.profile_id'],
  mealGroups: ['meal_groups', 'r.id'],
  meals: ['meals', 'r.profile_id,r.date,r.time,r.id'],
  mealHistory: ['meal_history', 'r.meal_id,r.version'],
  training: ['training', 'r.profile_id,r.date,r.time,r.id'],
  trainingHistory: ['training_history', 'r.training_id,r.version'],
  trainingTemplates: ['training_templates', 'r.profile_id,r.created_at,r.id'],
  trainingPreferences: ['training_preferences', 'r.profile_id'],
  water: ['water', 'r.profile_id,r.date,r.created_at,r.id'],
  dayHistory: ['day_revisions', 'r.profile_id,r.date,r.version'],
  shopping: ['shopping', 'r.food_id'],
  leftoverBatches: ['leftover_batches', 'r.created_at,r.id'],
} as const

// Une sauvegarde de compte n'est plus autorisée à inclure les données d'un profil retiré.
const activeExportProfiles = `SELECT id FROM public.cadence_profiles WHERE owner_id=$1 AND withdrawn_at IS NULL`
const hasExportProfile = `r.profile_id IN (${activeExportProfiles})`
const groupProfiles = `SELECT m.profile_id FROM public.cadence_meals m WHERE m.owner_id=$1 AND m.group_id=r.id
  UNION ALL SELECT t.profile_id FROM public.cadence_training t WHERE t.owner_id=$1 AND t.copy_group_id=r.id`
const exportFilters: Partial<Record<keyof typeof exportTables, string>> = {
  profiles: 'r.withdrawn_at IS NULL',
  healthConsents: hasExportProfile,
  journal: hasExportProfile,
  siiConsents: hasExportProfile,
  siiObservations: hasExportProfile,
  profileSettings: hasExportProfile,
  favoritePresets: hasExportProfile,
  meals: hasExportProfile,
  training: hasExportProfile,
  trainingTemplates: hasExportProfile,
  trainingPreferences: hasExportProfile,
  water: hasExportProfile,
  dayHistory: hasExportProfile,
  mealHistory: `r.meal_id IN (SELECT id FROM public.cadence_meals r WHERE r.owner_id=$1 AND ${hasExportProfile})`,
  trainingHistory: `r.training_id IN (SELECT id FROM public.cadence_training r WHERE r.owner_id=$1 AND ${hasExportProfile})`,
  mealGroups: `((NOT r.calendar_copy AND NOT EXISTS (${groupProfiles})) OR EXISTS
    (SELECT 1 FROM (${groupProfiles}) members WHERE members.profile_id IN (${activeExportProfiles})))`,
}

export async function exportAccountData(userId: string) {
  return transaction(userId, true, async (db) => {
    const snapshot = await first<{ timestamp: string }>(
      db,
      'SELECT transaction_timestamp()::text AS timestamp',
    )
    const account = await first<{ created_at: string; self_created: boolean; demo_loaded: boolean }>(
      db,
      'SELECT created_at::text,self_created,demo_loaded FROM public.cadence_households WHERE owner_id=$1',
      [userId],
    )
    const consents = await rows(
      db,
      `SELECT id,profile_id,purpose,notice_version,color,timezone,created_at::text,
      expires_at::text,accepted_at::text,revoked_at::text FROM public.cadence_profile_consents r
      WHERE owner_id=$1 AND (profile_id IS NULL OR ${hasExportProfile}) ORDER BY created_at,id`,
      [userId],
    )
    const entities = {} as Record<keyof typeof exportTables, Record<string, unknown>[]>
    for (const key of Object.keys(exportTables) as (keyof typeof exportTables)[]) {
      const [table, order] = exportTables[key]
      const note =
        key === 'training' || key === 'trainingHistory'
          ? `coalesce((SELECT jsonb_build_object('note',n.note)
        FROM public.cadence_training_notes n JOIN public.cadence_health_consents c
          ON c.owner_id=n.owner_id AND c.profile_id=n.profile_id AND c.id=n.consent_id AND c.active
        WHERE c.notice_version='${healthNoticeVersion}' AND n.owner_id=r.owner_id AND n.version=r.version
          AND n.training_id=r.${key === 'training' ? 'id' : 'training_id'}),'{}'::jsonb)`
          : "'{}'::jsonb"
      const fields =
        key === 'profiles'
          ? " - 'withdrawn_at'"
          : key === 'mealGroups'
            ? ` || CASE WHEN r.calendar_copy OR EXISTS (SELECT 1 FROM (${groupProfiles}) members
          WHERE members.profile_id NOT IN (${activeExportProfiles})) THEN jsonb_build_object('occurrence_count',
          (SELECT count(*) FROM (${groupProfiles}) members WHERE members.profile_id IN (${activeExportProfiles}))) ELSE '{}'::jsonb END`
            : key === 'training'
              ? ` || jsonb_build_object('detail',r.detail || ${note} || CASE WHEN r.copy_group_id IS NULL THEN '{}'::jsonb
          ELSE jsonb_build_object('calendarCopy', jsonb_build_object('groupId', r.copy_group_id, 'undone', EXISTS (
            SELECT 1 FROM public.cadence_meal_groups g WHERE g.owner_id=$1 AND g.id=r.copy_group_id AND g.undone_at IS NOT NULL))) END)`
              : key === 'trainingHistory'
                ? ` || jsonb_build_object('detail',r.detail || ${note})`
                : key === 'shopping'
                  ? " || jsonb_build_object('stock',r.stock::text)"
                  : key === 'leftoverBatches'
                    ? ` || jsonb_build_object('total_parts',trim_scale(r.total_parts)::text,
          'available_parts',trim_scale(r.available_parts)::text,'source_meal_id',${batchSource})`
                    : key === 'meals'
                      ? " || jsonb_build_object('leftover_parts',trim_scale(r.leftover_parts)::text,'leftover_consumed_parts',trim_scale(r.leftover_consumed_parts)::text)"
                      : key === 'journal'
                        ? " - 'consent_active' || jsonb_build_object('weight',trim_scale(r.weight)::text)"
                        : key === 'healthConsents' || key === 'siiConsents'
                          ? " - 'active'"
                          : key === 'siiObservations'
                            ? " - 'consent_active'"
                            : ''
      // Les seuls identifiants SQL interpolés proviennent de la liste constante ci-dessus.
      entities[key] = (
        await rows<{ record: Record<string, unknown> }>(
          db,
          `SELECT ((to_jsonb(r)-'owner_id')${fields}) AS record FROM public.cadence_${table} r
        WHERE r.owner_id=$1 AND (${exportFilters[key] ?? 'true'}) ORDER BY ${order}`,
          [userId],
        )
      ).map(({ record }) => record)
    }
    const summaries: { profileId: string; summary: Summary }[] = []
    const catalog = await catalogFor(db, userId)
    for (const p of await rows<{ id: string }>(db, `${activeExportProfiles} ORDER BY id`, [userId])) {
      const from = '0001-01-01',
        to = '9999-12-31'
      const meals = await mealsFor(db, userId, [p.id], from, to)
      for (const summary of await summariesFor(db, userId, p.id, from, to, meals, catalog))
        summaries.push({ profileId: p.id, summary })
    }
    // Pas de secrets (y compris les empreintes des liens ou clés d'idempotence).
    return {
      schemaVersion: 3,
      scoreVersion,
      exportedAt: snapshot?.timestamp,
      household: account ?? null,
      consents,
      ...entities,
      summaries,
    }
  })
}

async function profileReport(
  db: PoolClient,
  owner: string,
  profile: { id: string; timezone: string },
  from: string,
  to: string,
) {
  const catalog = await catalogFor(db, owner)
  const meals = await mealsFor(db, owner, [profile.id], from, to)
  const training = await trainingFor(db, owner, [profile.id], from, to)
  const summaries = await summariesFor(db, owner, profile.id, from, to, meals, catalog)
  // Pas de nom libre, d'identifiant partagé de groupe ou de lien vers la bibliothèque du foyer.
  const report = {
    schemaVersion: 1,
    scoreVersion,
    from,
    to,
    profile: { id: 'P1', timezone: profile.timezone },
    meals: meals.map((m, index) => ({
      id: `M${index + 1}`,
      profileId: 'P1',
      date: m.date,
      time: m.time,
      status: m.status,
      plan: calculate(m.plan, catalog.foods, catalog.recipes),
      actual: calculate(m.actual, catalog.foods, catalog.recipes),
    })),
    training: training.map((t, index) => ({
      id: `T${index + 1}`,
      profileId: 'P1',
      date: t.date,
      time: t.time,
      status: t.status,
      minutes: t.minutes,
      ...(t.actualMinutes !== undefined && { actualMinutes: t.actualMinutes }),
    })),
    summaries: summaries.map((summary) => ({ profileId: 'P1', ...summary })),
  }
  return { report, meals, training }
}

export async function exportProfileData(userId: string, profileId: string, from: string, to: string) {
  const ref = workspaceIdSchema.safeParse(profileId)
  if (!ref.success) return fail(unavailable)
  if (
    !workspaceDateSchema.safeParse(from).success ||
    !workspaceDateSchema.safeParse(to).success ||
    !rangeValid(from, to)
  )
    return fail(dateError)
  return transaction(userId, true, async (db) => {
    const profile = await person(db, userId, ref.data, false)
    if (profile.withdrawnAt) fail(unavailable)
    return (await profileReport(db, userId, profile, from, to)).report
  })
}

export type RightsAction =
  { action: 'status' | 'export' | 'withdraw' } | { action: 'purge'; confirmation: string }

export async function exerciseSubjectRights(token: string, input: RightsAction) {
  if (!rightsTokenSchema.safeParse(token).success) return null
  const mutate = input.action === 'withdraw' || input.action === 'purge'
  return transaction(null, !mutate, async (db) => {
    await db.query("SELECT set_config('cadence.rights_digest',$1,true)", [digest(token)])
    const subject = await first<{ owner_id: string; profile_id: string }>(
      db,
      'SELECT owner_id,profile_id FROM public.cadence_subject_rights',
    )
    if (!subject) return null
    const { owner_id: owner, profile_id: id } = subject
    // Jamais d'identifiant fourni par le client : ce contexte ne sert qu'aux requêtes ci-dessous.
    await db.query("SELECT set_config('cadence.owner_id',$1,true)", [owner])
    if (mutate) await lockHousehold(db, owner, false)
    const consent = await first<{
      timezone: string
      accepted: Date
      withdrawn: Date | null
      noticeVersion: string
    }>(
      db,
      `SELECT p.timezone,c.accepted_at AS accepted,p.withdrawn_at AS withdrawn,c.notice_version AS "noticeVersion"
      FROM public.cadence_subject_rights r JOIN public.cadence_profiles p ON p.owner_id=r.owner_id AND p.id=r.profile_id
      JOIN public.cadence_profile_consents c ON c.owner_id=r.owner_id AND c.profile_id=r.profile_id
      WHERE r.owner_id=$1 AND r.profile_id=$2`,
      [owner, id],
    )
    if (!consent) return null
    const withdrawnAt = consent.withdrawn?.toISOString() ?? null
    switch (input.action) {
      case 'status':
        return { kind: 'status' as const, withdrawnAt }
      case 'withdraw': {
        if (withdrawnAt) return { kind: 'status' as const, withdrawnAt }
        const changed = await first<{ withdrawn_at: Date }>(
          db,
          `UPDATE public.cadence_profiles
          SET archived=true,withdrawn_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING withdrawn_at`,
          [owner, id],
        )
        if (!changed) return fail(unavailable)
        await resetEmptyHousehold(db, owner)
        return { kind: 'status' as const, withdrawnAt: changed.withdrawn_at.toISOString() }
      }
      case 'purge':
        if (!withdrawnAt) return fail('Retirez d’abord votre accord.')
        if (input.confirmation !== purgeRightsConfirmation)
          return fail('La confirmation d’effacement ne correspond pas.')
        await deletePerson(db, owner, id)
        return { kind: 'purged' as const }
      case 'export': {
        const { report, meals, training } = await profileReport(
          db,
          owner,
          { id, timezone: consent.timezone },
          '0001-01-01',
          '9999-12-31',
        )
        const references = new Map<string, string>()
        const portions = (lines: Line[]) =>
          lines.map(({ kind, ref, quantity, unit }) => {
            const alias = references.get(ref) ?? `L${references.size + 1}`
            references.set(ref, alias)
            return { kind, ref: alias, quantity, unit }
          })
        const targets = await rows<{ date: string; version: number; targets: Bounds }>(
          db,
          `SELECT date::text,version,targets FROM public.cadence_profile_settings WHERE owner_id=$1 AND profile_id=$2
          ORDER BY date,version`,
          [owner, id],
        )
        return {
          kind: 'export' as const,
          dataset: {
            ...report,
            consent: {
              purpose: consentPurpose,
              noticeVersion: consent.noticeVersion,
              acceptedAt: consent.accepted.toISOString(),
              withdrawnAt,
            },
            meals: report.meals.map((meal, i) => ({
              ...meal,
              plannedPortion: portions(meals[i]!.plan),
              actualPortion: portions(meals[i]!.actual),
            })),
            training: report.training.map((entry, i) => {
              const {
                effort,
                distanceKm,
                elevationM,
                intensity,
                sets,
                reps,
                recoverySeconds,
                actualDistanceKm,
                actualElevationM,
                chronoSeconds,
              } = training[i]!
              return {
                ...entry,
                effort: effort ?? null,
                ...(distanceKm !== undefined && { distanceKm }),
                ...(elevationM !== undefined && { elevationM }),
                ...(intensity !== undefined && { intensity }),
                ...(sets !== undefined && { sets }),
                ...(reps !== undefined && { reps }),
                ...(recoverySeconds !== undefined && { recoverySeconds }),
                ...(actualDistanceKm !== undefined && { actualDistanceKm }),
                ...(actualElevationM !== undefined && { actualElevationM }),
                ...(chronoSeconds !== undefined && { chronoSeconds }),
              }
            }),
            targets,
          },
        }
      }
    }
  })
}
