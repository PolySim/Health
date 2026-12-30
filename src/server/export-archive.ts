import { randomBytes } from 'node:crypto'
import { zip } from 'fflate'
import { z } from 'zod'
import { nutrients, type Summary, type Total } from '../contracts'
import { makeProfilePdf } from './export-pdf'
import { rangeValid, workspaceDateSchema, workspaceIdSchema } from './workspace-schema'
import type { exportAccountData, exportProfileData } from './workspace.server'

const delimiter = z.enum([',', ';']).default(',')
const sections = z.enum(['meals', 'training', 'summaries'])
export const exportInputSchema = z.union([
  z
    .strictObject({
      scope: z.literal('profile').default('profile'),
      profileId: workspaceIdSchema,
      from: workspaceDateSchema,
      to: workspaceDateSchema,
      sections: z
        .array(sections)
        .min(1)
        .max(3)
        .refine((value) => new Set(value).size === value.length),
      separator: delimiter,
    })
    .refine(({ from, to }) => rangeValid(from, to)),
  z.strictObject({ scope: z.literal('account'), separator: delimiter }),
])
export type ExportInput = z.input<typeof exportInputSchema>
export type ExportOptions = z.output<typeof exportInputSchema>

type Account = Awaited<ReturnType<typeof exportAccountData>>
type Profile = Awaited<ReturnType<typeof exportProfileData>>
type Row = Record<string, unknown>
type Separator = ExportOptions['separator']
const encoder = new TextEncoder()
export const archiveLimits = {
  uncompressedBytes: 32 * 1024 * 1024,
  zipBytes: 16 * 1024 * 1024,
  profileDays: 366,
} as const
const maxCsvRows = 250_000
export class ExportTooLarge extends Error {}

export function csvCell(value: unknown, separator: Separator): string {
  if (value === null || value === undefined) return ''
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  // Tableurs : opérateur après blancs/caractères invisibles, ou tabulation/saut en tête.
  const safe =
    typeof value === 'string' && (/^[\t\r\n]/u.test(text) || /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(text))
      ? `'${text}`
      : text
  return safe.includes(separator) || /["\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

// Les projections se fondent sur la liste blanche des seules valeurs nutritionnelles V1.
const projectTotal = ({ values, incomplete }: Total): Total => ({
  values: Object.fromEntries(
    nutrients.flatMap((key) => (values[key] === undefined ? [] : [[key, values[key]]])),
  ),
  incomplete: nutrients.filter((key) => incomplete.includes(key)),
})
const projectSummary = ({
  date,
  planned,
  actual,
  remaining,
  projected,
  water,
  closed,
  targets,
  score,
  coverage,
}: Summary): Summary => ({
  date,
  planned: projectTotal(planned),
  actual: projectTotal(actual),
  remaining: projectTotal(remaining),
  projected: projectTotal(projected),
  water,
  closed,
  targets: Object.fromEntries(
    nutrients.flatMap((key) => {
      const bound = targets[key]
      return bound ? [[key, { low: bound.low, high: bound.high }]] : []
    }),
  ),
  score,
  coverage,
})

// PostgreSQL ::text (en UTC) et to_jsonb n'ont pas la même écriture. Conserver les microsecondes.
const isoTime = (value: unknown) =>
  typeof value === 'string'
    ? value.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(?:\+00(?::00)?)$/, '$1T$2Z')
    : value
const accountTables = {
  consents: [
    'consents',
    'id,profile_id,purpose,notice_version,color,timezone,created_at,expires_at,accepted_at,revoked_at',
  ],
  profiles: ['profiles', 'id,origin,name,color,timezone,archived,created_at'],
  healthConsents: ['health_consents', 'id,profile_id,purpose,notice_version,accepted_at,revoked_at'],
  journal: ['journal', 'id,profile_id,consent_id,date,weight,sleep,fatigue,stress,note,created_at'],
  siiConsents: ['sii_consents', 'id,profile_id,purpose,notice_version,accepted_at,revoked_at'],
  siiObservations: [
    'sii_observations',
    'id,profile_id,consent_id,date,observed_at,timezone,pain,bloating,bristol,urgency,incomplete,context,note,created_at',
  ],
  profileSettings: ['profile_settings', 'profile_id,date,version,targets,restrictions,created_at,provenance'],
  foods: ['foods', 'id,family_id,version,status,detail,created_at'],
  recipes: ['recipes', 'id,version,detail,created_at'],
  favorites: ['favorites', 'id,name,lines,created_at'],
  favoritePresets: ['favorite_presets', 'favorite_id,profile_id,lines'],
  mealGroups: ['meal_groups', 'id,occurrence_count,created_at,undone_at,calendar_copy'],
  meals: [
    'meals',
    'id,profile_id,group_id,occurrence_date,occurrence_slot,series_exception,date,time,name,version,status,deleted,plan,actual,leftover_batch_id,leftover_parts,leftover_consumed_parts',
  ],
  mealHistory: ['meal_history', 'meal_id,version,date,time,status,actual,deleted,recorded_at'],
  training: ['training', 'id,profile_id,date,time,version,detail'],
  trainingHistory: ['training_history', 'training_id,version,date,time,detail,recorded_at'],
  trainingTemplates: ['training_templates', 'id,profile_id,time,detail,created_at'],
  trainingPreferences: ['training_preferences', 'profile_id,gap_minutes'],
  water: ['water', 'id,profile_id,date,ml,created_at'],
  dayHistory: ['day_history', 'profile_id,date,version,closed,summary,score_version,created_at'],
  shopping: ['shopping', 'food_id,checked,stock'],
  leftoverBatches: [
    'leftover_batches',
    'id,source_meal_id,name,prepared_on,total_parts,available_parts,ingredients,created_at',
  ],
} as const
function accountRow(row: Row, headers: string): Row {
  return Object.fromEntries(
    headers
      .split(',')
      .filter((key) => Object.hasOwn(row, key))
      .map((key) => [key, key.endsWith('_at') ? isoTime(row[key]) : row[key]]),
  )
}
const householdColumns = 'created_at,self_created,demo_loaded'
const summaryColumns =
  'profile_ref,date_local,timezone,closed,kcal_actual,protein_g,carb_g,fat_g,fiber_g,water_ml,score,coverage_pct,score_version,actual_incomplete,remaining,projected,targets'
const totalsRow = ({ values, incomplete }: Total) => ({
  kcal_actual: values.kcal,
  protein_g: values.protein,
  carb_g: values.carbs,
  fat_g: values.fat,
  fiber_g: values.fiber,
  actual_incomplete: incomplete,
})
const summaryRow = (profile_ref: unknown, timezone: unknown, score_version: string, summary: Summary) => ({
  profile_ref,
  timezone,
  score_version,
  date_local: summary.date,
  closed: summary.closed,
  ...totalsRow(summary.actual),
  water_ml: summary.water,
  score: summary.score,
  coverage_pct: summary.coverage,
  remaining: summary.remaining,
  projected: summary.projected,
  targets: summary.targets,
})
function* linesRows(parent: Row, field: string, relation: Row) {
  const lines = parent[field]
  if (!Array.isArray(lines)) return
  for (const [index, raw] of lines.entries()) {
    const { kind, ref, quantity, unit } = raw as Row
    yield { ...relation, position: index + 1, kind, ref, quantity, unit }
  }
}
const lineColumns = 'position,kind,ref,quantity,unit'

class Archive {
  readonly files: Record<string, Uint8Array> = {}
  readonly dictionary: Record<string, { columns: string[]; rows: number }> = {}
  private size = 0
  private rows = 0
  constructor(private separator: Separator) {}

  add(name: string, contents: string | Uint8Array) {
    const bytes = typeof contents === 'string' ? encoder.encode(contents) : contents
    this.size += bytes.byteLength
    this.check()
    this.files[name] = bytes
  }
  check() {
    if (this.size > archiveLimits.uncompressedBytes || this.rows > maxCsvRows) throw new ExportTooLarge()
  }
  csv(entity: string, headers: string, rows: Iterable<Row>) {
    const name = `${entity}.csv`
    const columns = headers.split(',')
    const records = [columns.join(this.separator)]
    let byteLength = records[0]!.length + 2
    for (const row of rows) {
      const record = columns.map((col) => csvCell(row[col], this.separator)).join(this.separator)
      byteLength += Buffer.byteLength(record, 'utf8') + 2
      this.rows++
      if (this.size + byteLength > archiveLimits.uncompressedBytes || this.rows > maxCsvRows)
        throw new ExportTooLarge()
      records.push(record)
    }
    this.add(name, `${records.join('\r\n')}\r\n`)
    this.dictionary[name] = { columns, rows: records.length - 1 }
  }
}

async function profileFiles(
  archive: Archive,
  options: Extract<ExportOptions, { scope: 'profile' }>,
  source: Profile,
) {
  const allowed = new Set(options.sections)
  const profile = { id: `P-${randomBytes(8).toString('hex')}`, timezone: source.profile.timezone }
  const { from, to } = options
  const scoreVersion = source.scoreVersion
  const meals = allowed.has('meals')
    ? source.meals.map(({ date, time, status, plan, actual }, i) => ({
        id: `${profile.id}-M${i + 1}`,
        profileId: profile.id,
        date,
        time,
        status,
        plan: projectTotal(plan),
        actual: projectTotal(actual),
      }))
    : undefined
  const training = allowed.has('training')
    ? source.training.map(({ date, time, status, minutes, actualMinutes }, i) => ({
        id: `${profile.id}-T${i + 1}`,
        profileId: profile.id,
        date,
        time,
        status,
        minutes,
        actualMinutes,
      }))
    : undefined
  const summaries = allowed.has('summaries')
    ? source.summaries.map((row) => ({ profileId: profile.id, ...projectSummary(row) }))
    : undefined
  archive.csv('profiles', 'id,timezone', [profile])
  if (meals)
    archive.csv(
      'meals',
      'id,profile_ref,date_local,time_local,timezone,status,plan,actual',
      meals.map(({ id, profileId, date, time, status, plan, actual }) => ({
        id,
        profile_ref: profileId,
        date_local: date,
        time_local: time,
        timezone: profile.timezone,
        status,
        plan,
        actual,
      })),
    )
  if (training)
    archive.csv(
      'training',
      'id,profile_ref,date_local,time_local,timezone,status,minutes,actual_minutes',
      training.map(({ id, profileId, date, time, status, minutes, actualMinutes }) => ({
        id,
        profile_ref: profileId,
        date_local: date,
        time_local: time,
        timezone: profile.timezone,
        status,
        minutes,
        actual_minutes: actualMinutes,
      })),
    )
  if (summaries) {
    archive.csv(
      'daily_summary',
      summaryColumns,
      summaries.map((summary) => summaryRow(profile.id, profile.timezone, scoreVersion, summary)),
    )
    archive.add(
      'rapport.pdf',
      await makeProfilePdf({ from, to, timezone: profile.timezone, scoreVersion, summaries }),
    )
  }
  return { schemaVersion: source.schemaVersion, scoreVersion, from, to, profile, meals, training, summaries }
}

function accountFiles(archive: Archive, source: Account) {
  // Pas d'inclusion automatique de nouvelles collections de la source, ni de métadonnées d'authentification.
  const { schemaVersion, scoreVersion, household, summaries } = source
  const householdRow = household ? accountRow(household, householdColumns) : null
  archive.csv('household', householdColumns, householdRow ? [householdRow] : [])
  const keys = Object.keys(accountTables) as (keyof typeof accountTables)[]
  const entities = Object.fromEntries(
    keys.map((key) => {
      const [entity, headers] = accountTables[key]
      const rows = source[key].map((row) => accountRow(row, headers))
      archive.csv(entity, headers, rows)
      return [key, rows]
    }),
  ) as Record<keyof typeof accountTables, Row[]>
  const snapshot = {
    schemaVersion,
    scoreVersion,
    exportedAt: isoTime(source.exportedAt),
    household: householdRow,
    summaries,
    ...entities,
  }
  const timezone = new Map(entities.profiles.map((profile) => [profile.id, profile.timezone]))
  archive.csv(
    'daily_summary',
    summaryColumns,
    summaries.map(({ profileId, summary }) =>
      summaryRow(profileId, timezone.get(profileId), scoreVersion, summary),
    ),
  )
  archive.csv(
    'meal_lines',
    `meal_id,phase,${lineColumns}`,
    (function* () {
      for (const meal of snapshot.meals)
        for (const phase of ['plan', 'actual']) yield* linesRows(meal, phase, { meal_id: meal.id, phase })
    })(),
  )
  archive.csv(
    'recipe_ingredients',
    `recipe_id,${lineColumns}`,
    (function* () {
      for (const recipe of snapshot.recipes) {
        if (recipe.detail && typeof recipe.detail === 'object')
          yield* linesRows(recipe.detail as Row, 'lines', { recipe_id: recipe.id })
      }
    })(),
  )
  return snapshot
}

export type ArchiveSource =
  | { scope: 'profile'; options: Extract<ExportOptions, { scope: 'profile' }>; data: Profile }
  | { scope: 'account'; options: Extract<ExportOptions, { scope: 'account' }>; data: Account }

export async function buildExport(source: ArchiveSource): Promise<Uint8Array> {
  const archive = new Archive(source.options.separator)
  const data =
    source.scope === 'profile'
      ? await profileFiles(archive, source.options, source.data)
      : accountFiles(archive, source.data)
  archive.add('data.json', JSON.stringify(data))
  const omissions =
    source.scope === 'profile'
      ? [
          'Identité, identifiants internes, autres profils, médias, notes, symptômes et localisation exclus.',
          'Repas : totaux uniquement, sans noms de plat ni ingrédients. Séances : statut, horaires et durées uniquement.',
          'La pseudonymisation ne prévient pas toute réidentification (dates, habitudes et cibles restent révélatrices).',
          ...(source.options.sections.includes('summaries')
            ? []
            : ['Rapport PDF absent : rubrique bilans non sélectionnée.']),
        ]
      : [
          'Sauvegarde partielle : domaine nutrition V1 uniquement. Profil et paramètres du compte d’authentification, médias, données d’audit, imports et références de catalogue public séparé non fournis.',
          'Courses : état enregistré (stock et coches), pas de listes calculées pour chaque période.',
          'Secrets, sessions, jetons, empreintes et liens signés exclus. Aucun rapport PDF dans la sauvegarde du compte.',
        ]
  archive.add(
    'manifest.json',
    JSON.stringify(
      {
        format: 'cadence-export',
        version: 1,
        schemaVersion: data.schemaVersion,
        scoreVersion: data.scoreVersion,
        scope: source.scope,
        partialBackup: source.scope === 'account',
        source: 'Cadence / PostgreSQL, lecture cohérente au traitement',
        period:
          source.scope === 'profile'
            ? { from: source.options.from, to: source.options.to, inclusive: true }
            : null,
        sections: source.scope === 'profile' ? source.options.sections : Object.keys(accountTables),
        omissions,
        limits: { ...archiveLimits, csvRows: maxCsvRows, deliveryHoursFromRequest: 24, truncated: false },
        files: [...Object.keys(archive.files), 'manifest.json'],
        csv: {
          encoding: 'UTF-8',
          lineEnd: 'CRLF',
          separator: source.options.separator,
          dictionary: archive.dictionary,
          empty: 'Cellule vide : valeur absente, nulle ou texte vide ; data.json conserve la distinction.',
          structures: 'Les cellules complexes contiennent du JSON.',
          formulaProtection: 'Apostrophe ajoutée devant les textes à risque ; JSON inchangé.',
        },
        dictionary: {
          dates:
            'ISO 8601 ; dates et heures de service locales, fuseau IANA du profil (jointure par profile_id ou profile_ref). Horodatages techniques UTC.',
          units: {
            kcal: 'kcal',
            protein: 'g',
            carbs: 'g',
            fat: 'g',
            fiber: 'g',
            water: 'ml',
            weight: 'kg',
            sleep: 'min',
            fatigue: 'sur 10',
            stress: 'sur 10',
            minutes: 'min',
            score: 'sur 100',
            coverage: '%',
          },
          quantity:
            'Les portions et stocks suivent unit ou l’unité de référence de l’aliment ; composition des aliments pour 100 g ou 100 ml.',
          joins:
            'Compte : *_id -> table correspondante ; kind + ref -> foods.id/recipes.id ; lignes repas -> meals.id, ingrédients -> recipes.id ; journal.(profile_id, consent_id) -> health_consents.(profile_id, id) ; sii_observations.(profile_id, consent_id) -> sii_consents.(profile_id, id). Profil : profile_ref -> profiles.id. Les pseudonymes ne sont valides que dans ce ZIP.',
          ...(source.scope === 'account'
            ? {
                siiObservations:
                  'Observations individuelles : date et fuseau IANA à la saisie ; observed_at (heure observée) et created_at (enregistrement) en UTC. Douleur et ballonnements : 0–10 ; Bristol : 1–7 ; urgence et évacuation incomplète : true/false. Zéro et false sont des valeurs renseignées, distinctes de null.',
                foods:
                  'id identifie une version immuable ; family_id pointe sur foods.id de la version 1. status : active, superseded (remplacée), archived (archivée). Pour une version privée > 1, la provenance CIQUAL éventuelle décrit la fiche d’origine, pas les valeurs révisées.',
              }
            : {}),
        },
      },
      null,
      2,
    ),
  )
  // Compression asynchrone : ne monopolise pas la boucle évènementielle du worker.
  const bytes = await new Promise<Uint8Array>((resolve, reject) =>
    zip(archive.files, { level: 4, mtime: new Date('2000-01-01T00:00:00Z') }, (error, result) =>
      error ? reject(error) : resolve(result),
    ),
  )
  if (bytes.byteLength > archiveLimits.zipBytes) throw new ExportTooLarge()
  return bytes
}
