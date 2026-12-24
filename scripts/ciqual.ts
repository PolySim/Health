import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { Client } from 'pg'

const kinds = ['foods', 'groups', 'constituents', 'compositions'] as const
const keys = ['kcal', 'protein', 'carbs', 'fat', 'fiber'] as const
type Kind = (typeof kinds)[number]
type Key = (typeof keys)[number]
type Input = Kind | 'manifest'
type Obj = Record<string, unknown>
const tags: Record<Kind, string> = {
  foods: 'ALIM',
  groups: 'ALIM_GRP',
  constituents: 'CONST',
  compositions: 'COMPO',
}
const profile = 'ciqual-xml-fr-v1'
const editionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const codePattern = /^[0-9]{1,32}$/
const maxBytes = 128 * 1024 * 1024
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

interface Manifest {
  format: typeof profile
  edition: string
  sourceUrl: string
  retrievedOn: string
  attribution: string
  license: string
  files: Record<Kind, string>
  expected: Record<Kind, number>
  nutrients: Record<Key, string>
}

interface Issue {
  code: string
  input: Input
  row?: number
  field?: string
}

type Quality = {
  kind: 'published' | 'trace' | 'bound' | 'unknown' | 'absent'
  unit: 'kcal/100 g' | 'g/100 g'
  raw?: string
  limit?: string
  operator?: string
  min?: string
  max?: string
  confidence?: string
  source?: string
}

interface Report {
  expected: Record<Kind, number> | null
  observed: Partial<Record<Kind, number>>
  normalizedFoods: number
  errors: number
  samples: Issue[]
  byCode: Record<string, number>
  quality: Record<Quality['kind'], number>
}

interface Food {
  source_code: string
  name: string
  group_code: string
  aisle: string
  state: 'cru' | 'cuit' | 'égoutté' | 'non précisé'
  kcal?: string
  protein?: string
  carbs?: string
  fat?: string
  fiber?: string
  nutrient_quality: Partial<Record<Key, Quality>>
}

interface Edition {
  manifest: Manifest
  hashes: Record<Kind, string>
  fingerprint: string
  foods: Food[]
  report: Report
}

type Validation = { ok: false; report: Report } | { ok: true; report: Report; edition: Edition }

function issue(report: Report, code: string, input: Input, row?: number, field?: string) {
  report.errors++
  report.byCode[code] = (report.byCode[code] ?? 0) + 1
  if (report.samples.length < 50)
    report.samples.push({
      code,
      input,
      ...(row === undefined ? {} : { row }),
      ...(field === undefined ? {} : { field }),
    })
}

const asObject = (value: unknown): Obj | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined
const cleanText = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length <= length && !/[\x00-\x1f\x7f-\x9f]/.test(value)
const normalizedLabel = (label: string) =>
  label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim()

async function readBounded(path: string, limit: number) {
  const info = await stat(path)
  if (!info.isFile() || info.size === 0 || info.size > limit) throw new Error('size')
  const bytes = await readFile(path)
  if (bytes.length === 0 || bytes.length > limit) throw new Error('size')
  return bytes
}

async function readManifest(path: string, report: Report): Promise<Manifest | undefined> {
  let input: Obj | undefined
  try {
    const bytes = await readBounded(path, 64 * 1024)
    input = asObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  } catch {
    issue(report, 'MANIFEST_READ_OR_JSON', 'manifest')
    return
  }
  if (!input) {
    issue(report, 'MANIFEST_OBJECT', 'manifest')
    return
  }
  const checkKeys = (value: Obj | undefined, allowed: readonly string[], field: string) => {
    if (!value || Object.keys(value).some((key) => !allowed.includes(key))) {
      issue(report, 'MANIFEST_KEYS', 'manifest', undefined, field)
    }
  }
  checkKeys(
    input,
    [
      'format',
      'edition',
      'sourceUrl',
      'retrievedOn',
      'attribution',
      'license',
      'files',
      'expected',
      'nutrients',
    ],
    'root',
  )
  const text = (field: string, limit: number, check: (value: string) => boolean = () => true): string => {
    const value = input[field]
    if (cleanText(value, limit) && value === value.trim() && value && check(value)) return value
    issue(report, 'MANIFEST_VALUE', 'manifest', undefined, field)
    return ''
  }
  text('format', 32, (value) => value === profile)
  const edition = text('edition', 64, (value) => editionPattern.test(value))
  const sourceUrl = text('sourceUrl', 2048, (value) => {
    try {
      const url = new URL(value)
      return (
        value.startsWith('https://') &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      )
    } catch {
      return false
    }
  })
  const retrievedOn = text('retrievedOn', 10, (value) => {
    const date = new Date(value)
    return (
      /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    )
  })
  const attribution = text('attribution', 1024)
  const license = text('license', 1024)
  const filesInput = asObject(input.files)
  const expectedInput = asObject(input.expected)
  const nutrientsInput = asObject(input.nutrients)
  checkKeys(filesInput, kinds, 'files')
  checkKeys(expectedInput, kinds, 'expected')
  checkKeys(nutrientsInput, keys, 'nutrients')
  const files = {} as Record<Kind, string>
  const expected = {} as Record<Kind, number>
  const nutrients = {} as Record<Key, string>
  for (const kind of kinds) {
    const file = filesInput?.[kind]
    if (
      typeof file === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}\.xml$/i.test(file) &&
      basename(file) === file
    ) {
      files[kind] = file
    } else issue(report, 'MANIFEST_VALUE', 'manifest', undefined, `files.${kind}`)
    const count = expectedInput?.[kind]
    if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) expected[kind] = count
    else issue(report, 'MANIFEST_VALUE', 'manifest', undefined, `expected.${kind}`)
  }
  for (const key of keys) {
    const code = nutrientsInput?.[key]
    if (typeof code === 'string' && codePattern.test(code)) nutrients[key] = code
    else issue(report, 'MANIFEST_VALUE', 'manifest', undefined, `nutrients.${key}`)
  }
  if (new Set(Object.values(files).map((file) => file.toLowerCase())).size !== Object.keys(files).length) {
    issue(report, 'MANIFEST_DUPLICATE', 'manifest', undefined, 'files')
  }
  if (new Set(Object.values(nutrients)).size !== Object.keys(nutrients).length) {
    issue(report, 'MANIFEST_DUPLICATE', 'manifest', undefined, 'nutrients')
  }
  if (report.errors) return
  return {
    format: profile,
    edition,
    sourceUrl,
    retrievedOn,
    attribution,
    license,
    files,
    expected,
    nutrients,
  }
}

function decodeXml(bytes: Buffer): string {
  const has = (prefix: number[]) => prefix.every((byte, i) => bytes[i] === byte)
  const utf16 =
    has([0xff, 0xfe]) || has([0x3c, 0x00])
      ? 'utf-16le'
      : has([0xfe, 0xff]) || has([0x00, 0x3c])
        ? 'utf-16be'
        : undefined
  const declared = (text: string) =>
    /^\uFEFF?<\?xml\s[^?]*?\bencoding\s*=\s*["']([a-z0-9-]+)["']/i.exec(text)?.[1]?.toLowerCase()
  const ascii = bytes.subarray(has([0xef, 0xbb, 0xbf]) ? 3 : 0, 1024).toString('latin1')
  const encoding = utf16 ?? declared(ascii) ?? 'utf-8'
  if (!['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-1'].includes(encoding))
    throw new Error('encoding')
  if (!utf16 && encoding.startsWith('utf-16')) throw new Error('encoding')
  if (has([0xef, 0xbb, 0xbf]) && encoding !== 'utf-8') throw new Error('encoding')
  const xml =
    encoding === 'iso-8859-1'
      ? bytes.toString('latin1')
      : new TextDecoder(encoding, { fatal: true }).decode(bytes)
  const declaration = declared(xml.slice(0, 1024))
  if (
    (declaration && declaration !== encoding && !(utf16 && declaration === 'utf-16')) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(xml)
  )
    throw new Error('encoding')
  return xml
}

async function readRows(dir: string, manifest: Manifest, kind: Kind, report: Report) {
  let bytes: Buffer
  try {
    bytes = await readBounded(resolve(dir, manifest.files[kind]), maxBytes)
  } catch {
    issue(report, 'XML_READ_OR_SIZE', kind)
    return undefined
  }
  const hash = sha256(bytes)
  let xml: string
  try {
    xml = decodeXml(bytes)
  } catch {
    issue(report, 'XML_ENCODING', kind)
    return undefined
  }
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    issue(report, 'XML_DTD_FORBIDDEN', kind)
    return undefined
  }
  let root: Obj | undefined
  try {
    if (XMLValidator.validate(xml) !== true) throw new Error('malformed')
    const parsed: unknown = new XMLParser({
      ignoreDeclaration: true,
      ignorePiTags: true,
      parseTagValue: false,
      ignoreAttributes: false,
      trimValues: true,
    }).parse(xml)
    root = asObject(parsed)
  } catch {
    issue(report, 'XML_INVALID', kind)
    return undefined
  }
  const table = asObject(root?.TABLE)
  const tag = tags[kind]
  if (
    !root ||
    Object.keys(root).length !== 1 ||
    !table ||
    !Object.hasOwn(table, tag) ||
    Object.keys(table).some((key) => key !== tag && !key.startsWith('@_'))
  ) {
    issue(report, 'XML_SHAPE', kind)
    return undefined
  }
  const nodes = table[tag]
  const rows: unknown[] = Array.isArray(nodes) ? nodes : [nodes]
  report.observed[kind] = rows.length
  if (rows.length !== manifest.expected[kind]) issue(report, 'ROW_COUNT', kind)
  return { rows, hash }
}

type Field = (name: string, options?: { optional?: boolean; code?: boolean; allowEmpty?: boolean }) => string

function visit(rows: unknown[], kind: Kind, report: Report, use: (field: Field, row: number) => void) {
  for (const [index, node] of rows.entries()) {
    const row = index + 1
    const obj = asObject(node)
    if (!obj) {
      issue(report, 'XML_ROW', kind, row)
      continue
    }
    use((name, { optional = false, code = false, allowEmpty = false } = {}) => {
      const text = obj[name]
      if ((optional && text === undefined) || ((optional || allowEmpty) && text === '')) return ''
      if (cleanText(text, 1024) && text && (!code || codePattern.test(text))) return text
      issue(report, 'XML_FIELD', kind, row, name)
      return ''
    }, row)
  }
}

function foodState(name: string): Food['state'] {
  // Un qualificatif isolé décrit l'aliment ; « au lait cru » ne décrit pas l'état du plat.
  const descriptors = normalizedLabel(name)
    .split(',')
    .slice(1)
    .map((part) => part.trim())
  const states = new Set<Food['state']>()
  for (const part of descriptors) {
    if (/^crue?s?$/.test(part)) states.add('cru')
    if (/^cuite?s?$/.test(part)) states.add('cuit')
    if (/^egouttee?s?$/.test(part)) states.add('égoutté')
  }
  return states.size === 1 ? ([...states][0] ?? 'non précisé') : 'non précisé'
}

const kindsOfLabel: Record<Key, RegExp> = {
  kcal: /^energie\b.*\b1169\s*\/\s*2011\b/,
  protein: /^proteines?\b/,
  carbs: /^glucides$/,
  fat: /^lipides$/,
  fiber: /^fibres?(?: alimentaires?)?$/,
}

function selectedUnit(label: string, key: Key): Quality['unit'] | undefined {
  const parts = /^(.*?)\s*\(\s*(kcal|g)\s*\/\s*100\s*g\s*\)$/.exec(normalizedLabel(label))
  const unit = key === 'kcal' ? 'kcal' : 'g'
  return parts?.[1] && parts[2] === unit && kindsOfLabel[key].test(parts[1].trim())
    ? `${unit}/100 g`
    : undefined
}

function decimal(raw: string, limit: number): string | undefined {
  if (!/^\d{1,32}(?:[.,]\d{1,16})?$/.test(raw)) return
  const [whole = '', fractional = ''] = raw.split(/[.,]/)
  const integer = BigInt(whole)
  const fraction = fractional.replace(/0+$/, '')
  if (integer > BigInt(limit) || (integer === BigInt(limit) && fraction)) return
  return fraction ? `${integer}.${fraction}` : `${integer}`
}

function concentration(
  raw: string,
  limit: number,
): (Pick<Quality, 'kind' | 'limit' | 'operator'> & { value?: string }) | undefined {
  if (/^(?:-|–|—|nd|na|n\.d\.|)$/i.test(raw)) return { kind: 'unknown' }
  if (/^(?:trace|traces)$/i.test(raw)) return { kind: 'trace' }
  const bound = /^(<=|>=|<|>|≤|≥)\s*(.+)$/.exec(raw)
  if (bound?.[1] && bound[2]) {
    const threshold = decimal(bound[2], limit)
    if (threshold !== undefined) return { kind: 'bound', operator: bound[1], limit: threshold }
    return
  }
  const value = decimal(raw, limit)
  if (value !== undefined) return { kind: 'published', value }
  return undefined
}

export async function validateEdition(manifestPath: string): Promise<Validation> {
  const report: Report = {
    expected: null,
    observed: {},
    normalizedFoods: 0,
    errors: 0,
    samples: [],
    byCode: {},
    quality: { published: 0, trace: 0, bound: 0, unknown: 0, absent: 0 },
  }
  const manifest = await readManifest(manifestPath, report)
  if (!manifest) return { ok: false, report }
  report.expected = manifest.expected
  const dir = dirname(resolve(manifestPath))
  const hashes = {} as Record<Kind, string>
  const groups = new Map<string, string>()
  const foods = new Map<string, Food>()
  const foodOrdinals = new Map<string, number>()
  const constituents = new Map<string, string>()
  const selected = new Map<string, { key: Key; unit: Quality['unit'] }>()
  const seen = new Map<string, Set<string>>()

  const groupRows = await readRows(dir, manifest, 'groups', report)
  if (groupRows) {
    hashes.groups = groupRows.hash
    visit(groupRows.rows, 'groups', report, (field, row) => {
      const code = field('alim_grp_code', { code: true })
      const name = field('alim_grp_nom_fr')
      if (!code || !name) return
      const prior = groups.get(code)
      if (prior !== undefined && prior !== name)
        issue(report, 'GROUP_LABEL_CONFLICT', 'groups', row, 'alim_grp_code')
      else groups.set(code, name)
    })
  }
  const foodRows = await readRows(dir, manifest, 'foods', report)
  if (foodRows) {
    hashes.foods = foodRows.hash
    visit(foodRows.rows, 'foods', report, (field, row) => {
      const code = field('alim_code', { code: true })
      const group_code = field('alim_grp_code', { code: true })
      const name = field('alim_nom_fr')
      if (!code || !group_code || !name) return
      const aisle = groups.get(group_code)
      if (!aisle) issue(report, 'GROUP_REFERENCE', 'foods', row, 'alim_grp_code')
      else if (foods.has(code)) issue(report, 'FOOD_DUPLICATE', 'foods', row, 'alim_code')
      else {
        foods.set(code, {
          source_code: code,
          group_code,
          name,
          aisle,
          state: foodState(name),
          nutrient_quality: {},
        })
        foodOrdinals.set(code, row)
      }
    })
  }
  const labels = await readRows(dir, manifest, 'constituents', report)
  if (labels) {
    hashes.constituents = labels.hash
    visit(labels.rows, 'constituents', report, (field, row) => {
      const code = field('const_code', { code: true })
      const name = field('const_nom_fr')
      if (!code || !name) return
      if (constituents.has(code)) issue(report, 'CONSTITUENT_DUPLICATE', 'constituents', row, 'const_code')
      else constituents.set(code, name)
    })
    for (const key of keys) {
      const code = manifest.nutrients[key]
      const label = constituents.get(code)
      const unit = label && selectedUnit(label, key)
      if (!label) issue(report, 'CONSTITUENT_NOT_FOUND', 'constituents', undefined, key)
      else if (!unit) issue(report, 'CONSTITUENT_LABEL_OR_UNIT', 'constituents', undefined, key)
      else selected.set(code, { key, unit })
    }
  }
  const compositions = await readRows(dir, manifest, 'compositions', report)
  if (compositions) {
    hashes.compositions = compositions.hash
    visit(compositions.rows, 'compositions', report, (field, row) => {
      const foodCode = field('alim_code', { code: true })
      const code = field('const_code', { code: true })
      if (!foodCode || !code) return
      const food = foods.get(foodCode)
      const knownConstituent = constituents.has(code)
      if (!food) issue(report, 'FOOD_REFERENCE', 'compositions', row, 'alim_code')
      if (!knownConstituent) issue(report, 'CONSTITUENT_REFERENCE', 'compositions', row, 'const_code')
      if (!food || !knownConstituent) return
      const foodCodes = seen.get(foodCode) ?? new Set<string>()
      if (foodCodes.has(code)) {
        issue(report, 'COMPOSITION_DUPLICATE', 'compositions', row, 'const_code')
        return
      }
      foodCodes.add(code)
      seen.set(foodCode, foodCodes)
      const selection = selected.get(code)
      if (!selection) return
      const { key, unit } = selection
      const raw = field('teneur', { allowEmpty: true })
      const parsed = concentration(raw, key === 'kcal' ? 1000 : 100)
      if (!parsed) {
        issue(report, 'CONCENTRATION_VALUE', 'compositions', row, 'teneur')
        return
      }
      const { value, ...qualifier } = parsed
      if (value !== undefined) food[key] = value
      const min = field('min', { optional: true })
      const max = field('max', { optional: true })
      const confidence = field('code_confiance', { optional: true })
      const source = field('source_code', { optional: true })
      food.nutrient_quality[key] = { ...qualifier, unit, raw, min, max, confidence, source }
      report.quality[parsed.kind]++
    })
  }
  for (const food of foods.values()) {
    if (compositions && !seen.has(food.source_code))
      issue(report, 'FOOD_WITHOUT_COMPOSITION', 'foods', foodOrdinals.get(food.source_code), 'alim_code')
    for (const { key, unit } of selected.values()) {
      if (!food.nutrient_quality[key]) {
        food.nutrient_quality[key] = { unit, kind: 'absent' }
        report.quality.absent++
      }
    }
  }
  report.normalizedFoods = foods.size
  if (foods.size !== manifest.expected.foods) issue(report, 'NORMALIZED_FOOD_COUNT', 'foods')
  if (report.errors) return { ok: false, report }
  // La première date de récupération est conservée lors d'un réimport identique.
  const { retrievedOn: _retrievedOn, ...identity } = manifest
  const fingerprint = sha256(JSON.stringify([identity, kinds.map((kind) => hashes[kind])]))
  return { ok: true, report, edition: { manifest, hashes, fingerprint, foods: [...foods.values()], report } }
}

export class PublicationError extends Error {}

async function transaction<T>(client: Client, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}

type Outcome = { status: 'imported' | 'unchanged' | 'published' | 'rolled_back'; edition: string }
interface Head {
  publication_id: string | null
  edition: string | null
  previous_publication: string | null
}

async function lockHead(client: Client): Promise<Head> {
  const head = await client.query<{ publication_id: string | null }>(`
    SELECT publication_id FROM public.ciqual_head WHERE singleton FOR UPDATE
  `)
  const row = head.rows[0]
  if (!row) throw new PublicationError('CIQUAL_HEAD_MISSING')
  if (row.publication_id === null) return { publication_id: null, edition: null, previous_publication: null }
  // Lire l'entrée après l'acquisition du verrou, y compris si un autre import vient de publier.
  const publication = await client.query<Head>(
    `
    SELECT publication_id, edition, previous_publication FROM public.ciqual_publication WHERE publication_id = $1
  `,
    [row.publication_id],
  )
  const current = publication.rows[0]
  if (!current) throw new PublicationError('CIQUAL_HEAD_MISSING')
  return current
}

async function publishHead(client: Client, target: string, head: Head) {
  await client.query(
    `
    WITH next AS (
      INSERT INTO public.ciqual_publication (edition, previous_publication) VALUES ($1, $2) RETURNING publication_id
    )
    UPDATE public.ciqual_head SET publication_id = next.publication_id FROM next WHERE singleton
  `,
    [target, head.publication_id],
  )
}

const stagedColumns = `edition, source_code, name, group_code, aisle, state, unit, basis_quantity,
  kcal, protein, carbs, fat, fiber, nutrient_quality`

export async function importEdition(client: Client, data: Edition): Promise<Outcome> {
  const { manifest, fingerprint, report, hashes, foods } = data
  return transaction(client, async () => {
    const head = await lockHead(client)
    const existing = await client.query<{ fingerprint: string }>(
      `
      SELECT fingerprint FROM public.ciqual_edition WHERE edition = $1
    `,
      [manifest.edition],
    )
    if (existing.rows[0]) {
      if (existing.rows[0].fingerprint !== fingerprint) throw new PublicationError('CIQUAL_EDITION_CONFLICT')
      return { status: 'unchanged', edition: manifest.edition }
    }
    await client.query(
      'CREATE TEMP TABLE ciqual_stage (LIKE public.ciqual_food INCLUDING ALL) ON COMMIT DROP',
    )
    for (let i = 0; i < foods.length; i += 500) {
      await client.query(
        `
        INSERT INTO pg_temp.ciqual_stage (${stagedColumns})
        SELECT $1, source_code, name, group_code, aisle, state, 'g', 100, kcal, protein, carbs, fat, fiber, nutrient_quality
        FROM jsonb_to_recordset($2::jsonb) AS r(source_code text, name text, group_code text, aisle text, state text,
          kcal numeric, protein numeric, carbs numeric, fat numeric, fiber numeric, nutrient_quality jsonb)
      `,
        [manifest.edition, JSON.stringify(foods.slice(i, i + 500))],
      )
    }
    const staged = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM pg_temp.ciqual_stage',
    )
    if (staged.rows[0]?.count !== String(manifest.expected.foods))
      throw new PublicationError('CIQUAL_STAGE_ROW_COUNT')
    await client.query(
      `
      INSERT INTO public.ciqual_edition (edition, source_url, retrieved_on, attribution, license, fingerprint, manifest, report)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
    `,
      [
        manifest.edition,
        manifest.sourceUrl,
        manifest.retrievedOn,
        manifest.attribution,
        manifest.license,
        fingerprint,
        JSON.stringify({ ...manifest, sha256: hashes }),
        JSON.stringify(report),
      ],
    )
    const inserted = await client.query(`
      INSERT INTO public.ciqual_food (${stagedColumns}) SELECT ${stagedColumns} FROM pg_temp.ciqual_stage
    `)
    if (inserted.rowCount !== manifest.expected.foods)
      throw new PublicationError('CIQUAL_PUBLISHED_ROW_COUNT')
    await publishHead(client, manifest.edition, head)
    return { status: 'imported', edition: manifest.edition }
  })
}

export async function switchEdition(
  client: Client,
  action: { publish: string } | { rollback: true },
): Promise<Outcome> {
  return transaction(client, async () => {
    const head = await lockHead(client)
    if ('publish' in action) {
      const target = action.publish
      if (target === head.edition) return { status: 'unchanged', edition: target }
      const edition = await client.query('SELECT 1 FROM public.ciqual_edition WHERE edition = $1', [target])
      if (!edition.rowCount) throw new PublicationError('CIQUAL_EDITION_NOT_FOUND')
      await publishHead(client, target, head)
      return { status: 'published', edition: target }
    }
    if (head.previous_publication === null) throw new PublicationError('CIQUAL_NO_PREVIOUS_EDITION')
    const previous = await client.query<{ edition: string }>(
      `
      UPDATE public.ciqual_head h SET publication_id = p.publication_id
      FROM public.ciqual_publication p WHERE h.singleton AND p.publication_id = $1 RETURNING p.edition
    `,
      [head.previous_publication],
    )
    if (!previous.rows[0]) throw new PublicationError('CIQUAL_HEAD_MISSING')
    return { status: 'rolled_back', edition: previous.rows[0].edition }
  })
}

async function cli(args: string[]) {
  const usage =
    'Usage : node scripts/ciqual.ts validate <manifest.json> | import <manifest.json> | publish <édition> | rollback'
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(usage)
    return 0
  }
  const [command, arg] = args
  if (!(
    (args.length === 2 &&
      arg &&
      (command === 'validate' ||
        command === 'import' ||
        (command === 'publish' && editionPattern.test(arg)))) ||
    (args.length === 1 && command === 'rollback')
  )) {
    console.error(usage)
    return 2
  }
  const validation =
    arg && (command === 'validate' || command === 'import') ? await validateEdition(arg) : undefined
  if (validation && (!validation.ok || command === 'validate')) {
    console.log(JSON.stringify({ status: validation.ok ? 'valid' : 'invalid', ...validation.report }))
    return validation.ok ? 0 : 2
  }
  if (!process.env.CIQUAL_DATABASE_URL && !(process.env.PGHOST && process.env.PGDATABASE)) {
    console.error(JSON.stringify({ status: 'failed', code: 'CIQUAL_DB_CONFIG_REQUIRED' }))
    return 1
  }
  const url = process.env.CIQUAL_DATABASE_URL
  const client = new Client({ ...(url ? { connectionString: url } : {}), connectionTimeoutMillis: 5000 })
  try {
    await client.connect()
    const outcome = validation?.ok
      ? await importEdition(client, validation.edition)
      : await switchEdition(client, command === 'publish' && arg ? { publish: arg } : { rollback: true })
    console.log(JSON.stringify({ ...outcome, ...(validation?.ok ? { report: validation.report } : {}) }))
    return 0
  } finally {
    await client.end().catch(() => undefined)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  cli(process.argv.slice(2))
    .then((status) => {
      process.exitCode = status
    })
    .catch((error: unknown) => {
      const details = asObject(error)
      const code = details?.code
      console.error(
        JSON.stringify({
          status: 'failed',
          code: error instanceof PublicationError ? error.message : 'CIQUAL_OPERATION_FAILED',
          ...(typeof details?.severity === 'string' && typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)
            ? { sqlstate: code }
            : {}),
        }),
      )
      process.exitCode = 1
    })
}
