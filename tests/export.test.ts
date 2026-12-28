import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { userInfo } from 'node:os'
import { promisify } from 'node:util'
import { strFromU8, unzipSync } from 'fflate'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { healthNoticeVersion, siiNoticeVersion, type AssistedTargetRequest } from '../src/contracts'
import { csvCell, exportInputSchema } from '../src/server/export-archive'
import {
  deleteExport,
  listExports,
  processExportQueue,
  readExport,
  requestExport,
} from '../src/server/export.server'
import { pool } from '../src/server/db.server'
import {
  acceptConsent,
  acceptConsentWithRights,
  exerciseSubjectRights,
  getWorkspace,
  runCommand,
} from '../src/server/workspace.server'

// Les tests d'intégration n'utilisent ni DATABASE_URL, ni un serveur TCP PostgreSQL.
// Fournir le socket Unix d'un cluster local synthétique déjà migré (base cadence_export_test).
vi.mock('../src/server/db.server', async () => {
  const { Pool } = await import('pg')
  const socket = process.env.EXPORT_TEST_PG_SOCKET
  if (
    socket &&
    !socket.startsWith('/tmp/') &&
    !socket.startsWith('/private/tmp/') &&
    !socket.startsWith('/var/folders/')
  ) {
    throw new Error('Socket PostgreSQL de test hors dossier temporaire.')
  }
  return {
    pool: new Pool({
      host: socket ?? '/nonexistent-cadence-test',
      port: Number(process.env.CADENCE_TEST_PG_PORT ?? 5432),
      database: 'cadence_export_test',
      user: (await import('node:os')).userInfo().username,
      max: 8,
      connectionTimeoutMillis: 2_000,
    }),
  }
})

const date = '2026-12-22'
const options = (profileId: string) => ({
  profileId,
  from: date,
  to: date,
  sections: ['meals', 'summaries'],
  separator: ';',
})
const ownerId = () => `test-export-${randomUUID()}`
async function owner(id = ownerId()) {
  await pool.query(
    `INSERT INTO public."user" (id,name,email,"emailVerified")
    VALUES ($1,'Compte fictif',$2,true)`,
    [id, `${id}@example.test`],
  )
  return id
}

describe('contrat et CSV', () => {
  it('choisit un profil par défaut, exige dates et rubriques, et rejette les champs hors contrat', () => {
    const input = options(randomUUID())
    expect(exportInputSchema.parse(input)).toMatchObject({ scope: 'profile', separator: ';' })
    expect(exportInputSchema.parse({ scope: 'account' })).toEqual({ scope: 'account', separator: ',' })
    for (const object of [
      {},
      { ...input, owner: 'forgé' },
      { ...input, scope: 'account' },
      { ...input, from: '2025-02-29' },
      { ...input, to: '2025-01-01' },
      { ...input, to: '2027-12-23' },
      { ...input, sections: [] },
      { ...input, sections: ['meals', 'meals'] },
      { ...input, sections: ['journal'] },
    ])
      expect(exportInputSchema.safeParse(object).success).toBe(false)
  })

  it('neutralise les formules CSV, y compris derrière des blancs invisibles, sans confondre zéro et absence', () => {
    for (const input of ['=1+1', ' +2', '\t-2', '\r@X', '\uFEFF=1', '\u200B＋1', '＠TEST']) {
      expect(csvCell(input, ';').replace(/^"/, '')).toContain(`'${input}`)
    }
    expect(csvCell('Plat; « soir » "A"', ';')).toBe('"Plat; « soir » ""A"""')
    expect(csvCell('rouge,vert', ',')).toBe('"rouge,vert"')
    expect(csvCell({ text: '=2' }, ';')).toBe('"{""text"":""=2""}"')
    expect(csvCell(0, ';')).toBe('0')
    expect(csvCell(-1, ';')).toBe('-1')
    expect(csvCell(null, ';')).toBe('')
  })
})

function gate() {
  let notify!: () => void
  let resume!: () => void
  const entered = new Promise<void>((resolve) => {
    notify = resolve
  })
  const release = new Promise<void>((resolve) => {
    resume = resolve
  })
  return {
    entered,
    resume,
    hold: async () => {
      notify()
      await release
    },
  }
}

const objects = new Map<string, Buffer>()
let putGate: ReturnType<typeof gate> | undefined
let getGate: ReturnType<typeof gate> | undefined
let failPut = false
let failDelete = false
const requests = { put: 0, get: 0, delete: 0 }
const r2 = createServer(async (req, res) => {
  const key = req.url?.split('?')[0] ?? ''
  if (
    !key.startsWith('/synthetic-exports/cadence/exports/v1/') &&
    !key.startsWith('/synthetic-media/cadence/media/v1/')
  ) {
    res.writeHead(400).end()
    return
  }
  if (req.method === 'PUT') {
    requests.put++
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    if (failPut) {
      res.writeHead(503).end()
      return
    }
    const hold = putGate
    putGate = undefined
    if (hold) await hold.hold()
    objects.set(key, Buffer.concat(chunks))
    res.writeHead(200).end()
  } else if (req.method === 'GET') {
    requests.get++
    const body = objects.get(key)
    if (!body) {
      res.writeHead(404, { 'Content-Type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>')
      return
    }
    const hold = getGate
    getGate = undefined
    if (hold) await hold.hold()
    res.writeHead(200, { 'Content-Length': body.byteLength }).end(body)
  } else if (req.method === 'DELETE') {
    requests.delete++
    if (failDelete) {
      res.writeHead(503).end()
      return
    }
    objects.delete(key)
    res.writeHead(204).end()
  } else res.writeHead(405).end()
})

const download = async (account: string, id: string) => {
  const result = await readExport(account, id)
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toContain('private, no-store')
  expect(result.headers.get('content-disposition')).toBe('attachment; filename="cadence-export.zip"')
  expect(result.headers.get('content-type')).toBe('application/zip')
  return unzipSync(new Uint8Array(await result.arrayBuffer()))
}
const text = (zip: ReturnType<typeof unzipSync>, name: string) => strFromU8(zip[name]!)
const json = (zip: ReturnType<typeof unzipSync>, name = 'data.json') => JSON.parse(text(zip, name))
const responseShape = (response: Response) => ({
  status: response.status,
  headers: Array.from(response.headers),
  body: response.body,
})

const before = async () => {
  await pool.query('SELECT 1 FROM public.cadence_export_jobs LIMIT 1')
  await new Promise<void>((resolve) => r2.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(r2.address() as AddressInfo).port}`)
  vi.stubEnv('R2_EXPORT_BUCKET', 'synthetic-exports')
  vi.stubEnv('R2_ACCESS_KEY_ID', 'fixture-key')
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'fixture-secret')
  vi.stubEnv('R2_MEDIA_BUCKET', 'synthetic-media')
  vi.stubEnv('R2_MEDIA_ACCESS_KEY_ID', 'fixture-key')
  vi.stubEnv('R2_MEDIA_SECRET_ACCESS_KEY', 'fixture-secret')
  vi.stubEnv('BETTER_AUTH_URL', 'http://127.0.0.1:3121')
  vi.stubEnv('BETTER_AUTH_SECRET', 'synthetic-account-ops-test-fixture-only')
}

async function self(account: string, name: string) {
  await runCommand(account, { type: 'createProfile', name, timezone: 'Europe/Paris', color: '#334455' })
  return (await getWorkspace(account, { date })).profiles[0]!
}

describe.skipIf(!process.env.EXPORT_TEST_PG_SOCKET)('PostgreSQL et S3 local, scénarios synthétiques', () => {
  beforeAll(before)
  afterAll(async () => {
    r2.closeAllConnections()
    if (r2.listening) await new Promise<void>((resolve) => r2.close(() => resolve()))
    await pool.end()
    vi.unstubAllEnvs()
  })

  it('SII : ZIP du compte seulement, retrait des anciens exports et purge de leurs objets', async () => {
    const account = await owner()
    const { id: profileId, siiConsentRevision } = await self(account, 'Profil SII fictif')
    const note = '=Note SII fictive'
    const context = 'Contexte SII fictif'
    await runCommand(account, { type: 'enableHealthJournal', profileId, noticeVersion: healthNoticeVersion })
    await runCommand(account, { type: 'journal', entry: { profileId, date, weight: '64.125' } })
    await runCommand(account, {
      type: 'training',
      noteConsent: true,
      entry: {
        profileId,
        date,
        time: '08:30',
        name: 'Séance fictive',
        sport: 'Course',
        minutes: 25,
        status: 'done',
        actualMinutes: 23,
        note: 'Ressenti historique fictif',
      },
    })
    await runCommand(account, {
      type: 'enableSiiJournal',
      profileId,
      accepted: true,
      noticeVersion: siiNoticeVersion,
      expectedConsentRevision: siiConsentRevision!,
    })
    const consentId = (await getWorkspace(account, { date, profileId })).profiles[0]!.siiConsentId!
    await runCommand(account, {
      type: 'recordSiiObservation',
      consentId,
      entry: {
        profileId,
        date,
        time: '10:24',
        pain: 0,
        bristol: 7,
        urgency: false,
        note,
        context,
      },
    })
    const profileJob = await requestExport(account, { ...options(profileId), sections: ['training'] })
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const profileZip = await download(account, profileJob.id)
    expect(Object.keys(profileZip)).not.toContain('sii_observations.csv')
    expect(Object.keys(profileZip)).not.toContain('sii_consents.csv')
    for (const file of Object.keys(profileZip)) {
      expect(text(profileZip, file)).not.toContain(note)
      expect(text(profileZip, file)).not.toContain(context)
      expect(text(profileZip, file)).not.toContain('Ressenti historique fictif')
    }

    const full = { scope: 'account', separator: ';' } as const
    const old = await requestExport(account, full)
    const oldObjectKeys = new Set(objects.keys())
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const oldObject = [...objects.keys()].find((key) => !oldObjectKeys.has(key))!
    expect(oldObject).toBeTruthy()
    const oldZip = await download(account, old.id)
    const data = json(oldZip)
    const consent = data.siiConsents[0]
    expect(data.schemaVersion).toBe(3)
    expect(data.siiConsents).toEqual([
      {
        id: expect.any(String),
        profile_id: profileId,
        purpose: 'personal_sii_journal',
        notice_version: siiNoticeVersion,
        accepted_at: expect.stringMatching(/Z$/),
        revoked_at: null,
      },
    ])
    const entry = data.siiObservations[0]
    expect(data.siiObservations).toEqual([
      {
        id: expect.any(String),
        profile_id: profileId,
        consent_id: consent.id,
        date,
        observed_at: `${date}T09:24:00Z`,
        timezone: 'Europe/Paris',
        pain: 0,
        bristol: 7,
        bloating: null,
        urgency: false,
        incomplete: null,
        note,
        context,
        created_at: expect.stringMatching(/Z$/),
      },
    ])
    expect(text(oldZip, 'sii_observations.csv')).toContain(
      `;${consent.id};${date};${entry.observed_at};Europe/Paris;0;;7;false;;${context};'${note};`,
    )
    expect(text(oldZip, 'sii_consents.csv')).toContain(
      `${consent.id};${profileId};personal_sii_journal;${siiNoticeVersion};`,
    )

    const running = await requestExport(account, full)
    const holdingPut = gate(),
      holdingGet = gate()
    putGate = holdingPut
    getGate = holdingGet
    const publishing = processExportQueue(),
      downloading = readExport(account, old.id)
    try {
      await Promise.all([holdingPut.entered, holdingGet.entered])
      const queued = await requestExport(account, full)
      await runCommand(account, { type: 'withdrawSiiJournal', profileId, consentId })
      expect((await listExports(account)).map(({ id }) => id)).toEqual([profileJob.id])
      for (const id of [old.id, running.id, queued.id])
        expect((await readExport(account, id)).status).toBe(404)
    } finally {
      holdingPut.resume()
      holdingGet.resume()
    }
    expect(await publishing).toMatchObject({ job: 'abandoned' })
    expect((await downloading).status).toBe(404)
    expect(await processExportQueue()).toMatchObject({ job: 'idle', purged: 1, purgeErrors: 0 })
    expect(objects.has(oldObject)).toBe(false)
    expect(objects.size).toBe(oldObjectKeys.size)
    expect((await readExport(account, profileJob.id)).status).toBe(200)
    const fresh = await requestExport(account, full)
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const freshZip = await download(account, fresh.id)
    const updated = json(freshZip)
    expect(updated.siiObservations).toEqual([])
    expect(updated.siiConsents).toEqual([{ ...consent, revoked_at: expect.stringMatching(/Z$/) }])
    expect(updated.journal).toEqual(data.journal)
    expect(updated.healthConsents).toEqual(data.healthConsents)
    expect(updated.trainingHistory).toEqual(data.trainingHistory)
    expect(text(freshZip, 'training_history.csv')).toContain('Ressenti historique fictif')
    expect(text(freshZip, 'sii_observations.csv')).not.toContain(note)
    expect(await deleteExport(account, profileJob.id)).toBe(true)
    expect(await deleteExport(account, fresh.id)).toBe(true)
  }, 20_000)

  it('dîner partagé : portions indépendantes, bilans distincts, courses consolidées et ZIP cloisonnés', async () => {
    const alice = await owner(),
      other = await owner()
    const p1 = await self(alice, 'Alpha-confidentiel')
    const outsider = await self(other, 'Hors-foyer-confidentiel')
    const invitation = await runCommand(alice, {
      type: 'inviteProfile',
      timezone: 'Europe/Paris',
      color: '#556677',
    })
    const token = invitation.consentUrl!.split('=')[1]!
    expect(await acceptConsent(token, 'Bêta-confidentiel')).toBe(true)
    const p2 = (await getWorkspace(alice, { date })).profiles.find(({ id }) => id !== p1.id)!
    await runCommand(alice, {
      type: 'food',
      food: {
        name: 'Riz fictif',
        aisle: 'Sec',
        state: 'cru',
        unit: 'g',
        values: { kcal: '100', protein: '10', carbs: '20', fat: '3', fiber: '4' },
        allergens: [],
      },
    })
    const food = (await getWorkspace(alice, { date })).foods[0]!
    await runCommand(alice, {
      type: 'recipe',
      recipe: {
        name: 'Recette-confidentielle',
        instructions: 'Note-confidentielle',
        servings: '2',
        lines: [{ kind: 'food', ref: food.id, unit: 'g', quantity: '300' }],
      },
    })
    const recipe = (await getWorkspace(alice, { date })).recipes[0]!
    const mediaId = randomUUID()
    // Référence synthétique : l'export ne doit ni la parcourir, ni demander son objet S3.
    await pool.query(
      `INSERT INTO public.media_assets(owner_id,id,recipe_id,bytes,state)
      VALUES ($1,$2,$3,123,'ready')`,
      [alice, mediaId, recipe.id],
    )
    const serving = (quantity: string) => ({
      kind: 'recipe' as const,
      ref: recipe.id,
      unit: 'part' as const,
      quantity,
    })
    await runCommand(alice, {
      type: 'plan',
      key: 'idempotence-confidentielle',
      draft: {
        name: '=2+2',
        date,
        time: '19:30',
        allowExisting: false,
        portions: [
          { profileId: p1.id, lines: [serving('1')] },
          { profileId: p2.id, lines: [serving('1.5')] },
        ],
      },
    })
    const planned = await getWorkspace(alice, { date })
    expect(planned.shopping[0]).toMatchObject({
      key: food.id,
      quantity: '375',
      contributions: [expect.anything(), expect.anything()],
    })
    expect(new Set(planned.meals.map((m) => m.groupId)).size).toBe(1)
    const m1 = planned.meals.find((m) => m.profileId === p1.id)!,
      m2 = planned.meals.find((m) => m.profileId === p2.id)!
    await runCommand(alice, {
      type: 'actual',
      id: m1.id,
      version: m1.version,
      status: 'partial',
      lines: [serving('0.5')],
    })
    await runCommand(alice, {
      type: 'actual',
      id: m2.id,
      version: m2.version,
      status: 'done',
      lines: [serving('1')],
    })
    expect((await getWorkspace(alice, { date, profileId: p1.id })).summary?.actual.values.kcal).toBe('75')
    expect((await getWorkspace(alice, { date, profileId: p2.id })).summary?.actual.values.kcal).toBe('150')
    await runCommand(alice, {
      type: 'targets',
      date,
      profileId: p1.id,
      targets: { kcal: { low: '75' }, protein: { low: '7.5' }, carbs: { low: '15' } },
      restrictions: ['Texte-confidentiel'],
    })
    await runCommand(alice, { type: 'close', date, profileId: p1.id, closed: true, skipOpen: false })
    await runCommand(alice, {
      type: 'training',
      entry: {
        name: 'Séance-confidentielle',
        profileId: p2.id,
        date,
        time: '15:30',
        minutes: 45,
        sport: 'Sport-confidentiel',
        status: 'planned',
      },
    })
    await runCommand(alice, {
      type: 'shopping',
      key: food.id,
      checked: true,
      stock: '123456789012.123456789',
    })
    const health = { profileId: p1.id, noticeVersion: healthNoticeVersion } as const
    await runCommand(alice, { type: 'enableHealthJournal', ...health })
    await runCommand(alice, { type: 'withdrawHealthJournal', profileId: p1.id })
    await runCommand(alice, { type: 'enableHealthJournal', ...health })
    const weight = '68.123456789',
      note = '=Note-santé-confidentielle'
    const observationDate = '2025-12-22'
    await runCommand(alice, {
      type: 'journal',
      entry: { profileId: p1.id, date: observationDate, weight, sleep: 421, fatigue: 0, note },
    })
    await runCommand(other, {
      type: 'enableHealthJournal',
      profileId: outsider.id,
      noticeVersion: healthNoticeVersion,
    })
    await runCommand(other, {
      type: 'journal',
      entry: { profileId: outsider.id, date, note: 'Journal Hors-foyer-confidentiel' },
    })
    const input: AssistedTargetRequest = {
      population: 'applicable-adult',
      calculateConsent: true,
      sex: 'femme',
      age: 30,
      heightCm: '170',
      weight: { source: 'journal' },
      model: { proteinPerKg: '1.6', carbsPerKg: '5', fatG: '90' },
    }
    const draft = { profileId: p1.id, date: '2026-12-23', input }
    const { targetPreview } = await runCommand(alice, { type: 'previewTargets', ...draft })
    await runCommand(alice, { type: 'confirmTargets', ...draft, revision: targetPreview!.revision })

    await expect(requestExport(other, options(p1.id))).rejects.toMatchObject({ code: 'not_found' })
    await expect(requestExport(other, options(randomUUID()))).rejects.toMatchObject({ code: 'not_found' })
    const partial = await requestExport(alice, options(p1.id))
    expect(await listExports(other)).toEqual([])
    expect((await readExport(alice, partial.id)).status).toBe(404)
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    expect(await listExports(alice)).toEqual([
      expect.objectContaining({ id: partial.id, status: 'ready', bytes: expect.any(Number) }),
    ])
    const gets = requests.get
    expect(responseShape(await readExport(other, partial.id))).toEqual(
      responseShape(await readExport(other, randomUUID())),
    )
    expect(responseShape(await readExport(alice, 'malformé'))).toEqual(
      responseShape(await readExport(other, partial.id)),
    )
    expect(requests.get).toBe(gets)
    expect(await deleteExport(other, partial.id)).toBe(false)
    expect(await deleteExport(other, randomUUID())).toBe(false)
    const zip = await download(alice, partial.id)
    const profile = json(zip)
    expect(profile.profile.id).not.toBe(p1.id)
    expect(profile.meals).toEqual([
      expect.objectContaining({
        profileId: profile.profile.id,
        date,
        plan: expect.objectContaining({ values: expect.objectContaining({ kcal: '150' }) }),
        actual: expect.objectContaining({ values: expect.objectContaining({ kcal: '75' }) }),
      }),
    ])
    expect(profile.summaries[0]).toMatchObject({ profileId: profile.profile.id, score: 100, closed: true })
    expect(text(zip, 'daily_summary.csv')).toContain(`${profile.profile.id};${date};Europe/Paris;true;75;`)
    expect(profile).not.toHaveProperty('training')
    for (const [file, field] of [
      ['journal.csv', 'journal'],
      ['health_consents.csv', 'healthConsents'],
      ['profile_settings.csv', 'profileSettings'],
    ] as const) {
      expect(zip[file]).toBeUndefined()
      expect(profile).not.toHaveProperty(field)
    }
    const clearFiles = Object.keys(zip)
      .filter((file) => !file.endsWith('.pdf'))
      .map((file) => text(zip, file))
      .join('\n')
    for (const forbidden of [
      alice,
      other,
      p1.id,
      p2.id,
      outsider.id,
      m1.id,
      m2.id,
      m1.groupId,
      recipe.id,
      food.id,
      mediaId,
      token,
      '=2+2',
      'confidentiel',
      weight,
      'mifflin-st-jeor-v1',
    ])
      expect(clearFiles).not.toContain(forbidden)
    expect(Object.keys(zip).every((file) => /\.(json|csv|pdf)$/.test(file))).toBe(true)
    expect(text(zip, 'rapport.pdf').slice(0, 5)).toBe('%PDF-')
    const pdfOut = process.env.EXPORT_TEST_PDF_OUT
    if (pdfOut) await writeFile(pdfOut, zip['rapport.pdf']!)
    expect(json(zip, 'manifest.json')).toMatchObject({
      scope: 'profile',
      period: { from: date, to: date },
      csv: { separator: ';', dictionary: { 'meals.csv': { rows: 1 } } },
    })

    const again = await requestExport(alice, { ...options(p1.id), sections: ['meals'] })
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const otherZip = await download(alice, again.id)
    expect(json(otherZip).profile.id).not.toBe(profile.profile.id)
    expect(otherZip['daily_summary.csv']).toBeUndefined()
    expect(otherZip['rapport.pdf']).toBeUndefined()

    const full = await requestExport(alice, { scope: 'account', separator: ';' })
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const accountZip = await download(alice, full.id)
    const account = json(accountZip)
    expect(account.profiles.map((p: { id: string }) => p.id).sort()).toEqual([p1.id, p2.id].sort())
    expect(account.meals.map((m: { name: string }) => m.name)).toEqual(['=2+2', '=2+2'])
    expect(account.mealHistory).toHaveLength(4)
    expect(account.mealGroups[0]).toMatchObject({ calendar_copy: false })
    expect(account.meals[0]).toMatchObject({ occurrence_slot: 0, series_exception: null })
    expect(text(accountZip, 'meals.csv')).toContain('occurrence_slot;series_exception')
    expect(text(accountZip, 'meal_groups.csv')).toContain('calendar_copy')
    expect(account.shopping).toEqual([{ food_id: food.id, checked: true, stock: '123456789012.123456789' }])
    expect(account.healthConsents).toEqual([
      {
        id: expect.any(String),
        profile_id: p1.id,
        purpose: 'personal_health_journal',
        notice_version: healthNoticeVersion,
        accepted_at: expect.stringMatching(/T.*Z$/),
        revoked_at: expect.stringMatching(/T.*Z$/),
      },
      {
        id: expect.any(String),
        profile_id: p1.id,
        purpose: 'personal_health_journal',
        notice_version: healthNoticeVersion,
        accepted_at: expect.stringMatching(/T.*Z$/),
        revoked_at: null,
      },
    ])
    const consent = account.healthConsents[1]
    const entry = account.journal[0]
    expect(account.journal).toEqual([
      {
        id: expect.any(String),
        profile_id: p1.id,
        consent_id: consent.id,
        date: observationDate,
        weight,
        sleep: 421,
        fatigue: 0,
        stress: null,
        note,
        created_at: expect.stringMatching(/T.*Z$/),
      },
    ])
    expect(account.profileSettings).toEqual([
      expect.objectContaining({ profile_id: p1.id, date, provenance: { mode: 'manual' } }),
      expect.objectContaining({
        profile_id: p1.id,
        date: draft.date,
        targets: targetPreview!.targets,
        provenance: {
          mode: 'assisted',
          method: 'mifflin-st-jeor-v1',
          weightSource: 'journal',
          energySource: 'macros',
          modelSource: 'input',
          proposed: ['kcal', 'protein', 'carbs', 'fat'],
        },
      }),
    ])
    expect(text(accountZip, 'health_consents.csv')).toContain(
      `${consent.id};${p1.id};personal_health_journal;${healthNoticeVersion};`,
    )
    expect(text(accountZip, 'journal.csv')).toContain(
      `${entry.id};${p1.id};${consent.id};${observationDate};${weight};421;0;;'${note};`,
    )
    expect(text(accountZip, 'profile_settings.csv')).toContain('""weightSource"":""journal""')
    expect(text(accountZip, 'shopping.csv')).toContain('123456789012.123456789')
    expect(JSON.stringify(account)).not.toContain(targetPreview!.revision)
    expect(json(accountZip, 'manifest.json').csv.dictionary).toMatchObject({
      'journal.csv': { rows: 1 },
      'health_consents.csv': { rows: 2 },
      'profile_settings.csv': { rows: 2 },
    })
    expect(text(accountZip, 'meals.csv')).toContain(";'=2+2;")
    expect(text(accountZip, 'meal_lines.csv')).toContain(`${m1.id};actual;1;recipe;${recipe.id};0.5;part`)
    expect(text(accountZip, 'recipe_ingredients.csv')).toContain(`${recipe.id};1;food;${food.id};300;g`)
    expect(JSON.stringify(account)).not.toMatch(
      /token_digest|request_digest|idempotence-confidentielle|Hors-foyer-confidentiel/,
    )
    expect(JSON.stringify(account)).not.toContain(token)
    expect(json(accountZip, 'manifest.json')).toMatchObject({
      partialBackup: true,
      limits: { deliveryHoursFromRequest: 24 },
      omissions: expect.arrayContaining([expect.stringMatching(/médias.*non fournis/)]),
    })
    expect(JSON.stringify(account)).not.toContain(mediaId)
    expect(Object.keys(accountZip).every((file) => /\.(json|csv)$/.test(file))).toBe(true)
    await pool.query(
      `UPDATE public.cadence_export_jobs SET created_at=now()-interval '25 hours',expires_at=now()-interval '1 minute' WHERE id=$1`,
      [full.id],
    )
    await pool.query(
      `UPDATE public.cadence_export_files SET purge_after=now()-interval '1 minute' WHERE job_id=$1`,
      [full.id],
    )
    expect(responseShape(await readExport(alice, full.id))).toEqual(
      responseShape(await readExport(alice, randomUUID())),
    )
    expect((await listExports(alice)).map(({ id }) => id)).not.toContain(full.id)
    expect(await processExportQueue()).toMatchObject({ purged: 1, job: 'idle' })
    expect(await deleteExport(alice, partial.id)).toBe(true)
    expect(await deleteExport(alice, again.id)).toBe(true)
    expect(objects.size).toBe(0)
  })

  it('rejoue une erreur de stockage puis révoque pendant un GET qui a déjà reçu les octets', async () => {
    const account = await owner()
    const job = await requestExport(account, { scope: 'account' })
    failPut = true
    try {
      expect(await processExportQueue()).toMatchObject({ job: 'retry' })
    } finally {
      failPut = false
    }
    expect((await listExports(account))[0]).toMatchObject({ status: 'queued', error: null })
    expect(await processExportQueue()).toMatchObject({ job: 'idle' })
    await pool.query(
      "UPDATE public.cadence_export_jobs SET available_at=now()-interval '1 second' WHERE id=$1",
      [job.id],
    )
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const g = gate()
    getGate = g
    const loading = readExport(account, job.id)
    await g.entered
    failDelete = true
    try {
      expect(await deleteExport(account, job.id)).toBe(true)
    } finally {
      failDelete = false
      g.resume()
    }
    expect((await loading).status).toBe(404)
    expect((await listExports(account)).length).toBe(0)
    expect(objects.size).toBe(1)
    expect(await processExportQueue()).toMatchObject({ purged: 1, job: 'idle' })
    expect(objects.size).toBe(0)
  })

  it('n’attribue jamais le même bail à deux workers, puis neutralise le PUT d’un worker périmé', async () => {
    const account = await owner()
    const job = await requestExport(account, { scope: 'account' })
    const g = gate()
    putGate = g
    const slow = processExportQueue()
    await g.entered
    try {
      expect(await processExportQueue()).toMatchObject({ job: 'idle' })
      await pool.query(
        "UPDATE public.cadence_export_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",
        [job.id],
      )
      expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    } finally {
      g.resume()
    }
    expect(await slow).toMatchObject({ job: 'abandoned' })
    expect(objects.size).toBe(1)
    expect((await download(account, job.id))['data.json']).toBeDefined()
    expect(await deleteExport(account, job.id)).toBe(true)
    expect(objects.size).toBe(0)
  })

  it('rend le troisième échec terminal et ne divulgue pas la réponse du stockage', async () => {
    const account = await owner()
    const job = await requestExport(account, { scope: 'account' })
    await pool.query('UPDATE public.cadence_export_jobs SET attempts=2 WHERE id=$1', [job.id])
    failPut = true
    try {
      expect(await processExportQueue()).toMatchObject({ job: 'failed' })
    } finally {
      failPut = false
    }
    expect(await listExports(account)).toEqual([
      expect.objectContaining({ status: 'failed', error: 'generation_failed' }),
    ])
    expect((await readExport(account, job.id)).status).toBe(404)
    expect(await processExportQueue()).toMatchObject({ job: 'idle' })
    expect(await deleteExport(account, job.id)).toBe(true)
  })

  it('révoque une photo côté foyer et reprend sa purge après panne S3 dans un nouveau processus', async () => {
    const { auth, origin } = await import('../src/server/auth.server')
    const { mediaRequest } = await import('../src/server/media.server')
    await pool.query('TRUNCATE public."rateLimit"')
    const account = await owner(),
      stranger = await owner()
    await self(account, 'Foyer de la photo')
    await self(stranger, 'Autre foyer')
    const password = randomUUID()
    const hash = await (await auth.$context).password.hash(password)
    const signIn = async (id: string) => {
      await pool.query(
        `INSERT INTO public.account (id,"accountId","providerId","userId",password,"updatedAt")
        VALUES ($1,$2,'credential',$2,$3,now())`,
        [randomUUID(), id, hash],
      )
      const response = await auth.handler(
        new Request(`${origin}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ email: `${id}@example.test`, password }),
        }),
      )
      expect(response.status).toBe(200)
      return response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; ')
    }
    const cookie = await signIn(account),
      otherCookie = await signIn(stranger)
    await runCommand(account, {
      type: 'food',
      food: {
        name: 'Riz photo fictif',
        aisle: 'Sec',
        state: 'cru',
        unit: 'g',
        values: { kcal: '100' },
        allergens: [],
      },
    })
    const foodId = (await getWorkspace(account, { date })).foods[0]!.id
    const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#53a78d' } })
      .png()
      .toBuffer()
    const call = (method: string, session?: string, ref = foodId) =>
      mediaRequest(
        new Request(`${origin}/api/media/food/${ref}`, {
          method,
          headers: {
            origin,
            ...(session ? { cookie: session } : {}),
            ...(method === 'PUT' ? { 'content-type': 'image/png' } : {}),
          },
          ...(method === 'PUT' ? { body: new Uint8Array(png) } : {}),
        }),
        'food',
        ref,
      )
    const mediaKey = (id: string) => `/synthetic-media/cadence/media/v1/${id}.webp`
    const asset = async () =>
      (await pool.query<{ id: string }>('SELECT id FROM public.media_assets WHERE food_id=$1', [foodId]))
        .rows[0]?.id
    const ticket = async (id: string) =>
      (
        await pool.query<{ purge_after: Date }>(
          'SELECT purge_after FROM public.cadence_media_purge WHERE id=$1',
          [id],
        )
      ).rows[0]?.purge_after

    const old = randomUUID()
    await pool.query('INSERT INTO public.media_assets(owner_id,id,food_id,bytes) VALUES($1,$2,$3,3)', [
      account,
      old,
      foodId,
    ])
    // Un PUT ambigu peut encore aboutir : aucune purge ne doit commencer pendant la réserve.
    objects.set(mediaKey(old), Buffer.from('img'))
    const beforeDelete = requests.delete
    const unknown = await call('DELETE', otherCookie, randomUUID())
    expect(responseShape(unknown)).toMatchObject({ status: 404, body: null })
    expect(responseShape(await call('DELETE', otherCookie))).toEqual(responseShape(unknown))
    expect(responseShape(await call('DELETE'))).toEqual(responseShape(unknown))
    expect((await call('DELETE', cookie)).status).toBe(409)
    expect(await ticket(old)).toBeUndefined()
    expect(requests.delete).toBe(beforeDelete)
    await pool.query("UPDATE public.media_assets SET created_at=now()-interval '31 seconds' WHERE id=$1", [
      old,
    ])
    failDelete = true
    try {
      const removed = await Promise.all([call('DELETE', cookie), call('DELETE', cookie)])
      expect(removed.map(({ status }) => status).sort()).toEqual([202, 404])
      expect((await call('GET', cookie)).status).toBe(404)
      expect(await asset()).toBeUndefined()
      expect((await ticket(old))!.getTime()).toBeGreaterThan(Date.now())
      expect(await processExportQueue()).toMatchObject({ job: 'idle', purged: 0, purgeErrors: 0 })
      expect(requests.delete).toBe(beforeDelete)
      const makeDue = await pool.query(
        'UPDATE public.cadence_media_purge SET purge_after=now() WHERE id=$1',
        [old],
      )
      expect(makeDue.rowCount).toBe(1)
      expect(await processExportQueue()).toMatchObject({ job: 'idle', purged: 0, purgeErrors: 1 })
      expect(objects.has(mediaKey(old))).toBe(true)
      expect((await ticket(old))!.getTime()).toBeGreaterThan(Date.now())
    } finally {
      failDelete = false
    }

    expect((await call('PUT', cookie)).status).toBe(201)
    const replacement = (await asset())!
    expect(replacement).not.toBe(old)
    expect(objects.has(mediaKey(replacement))).toBe(true)
    const restartWorker = async () => {
      const url = new URL('postgresql://localhost/cadence_export_test')
      url.username = userInfo().username
      url.searchParams.set('host', process.env.EXPORT_TEST_PG_SOCKET!)
      url.port = process.env.CADENCE_TEST_PG_PORT ?? '5432'
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', 'scripts/export-worker.ts'],
        {
          env: { ...process.env, DATABASE_URL: url.href },
          timeout: 15_000,
        },
      )
      return JSON.parse(stdout)
    }
    await pool.query('UPDATE public.cadence_media_purge SET purge_after=now() WHERE id=$1', [old])
    expect(await restartWorker()).toMatchObject({ job: 'idle', purged: 1, purgeErrors: 0 })
    expect(objects.has(mediaKey(old))).toBe(false)
    expect(await ticket(old)).toBeUndefined()
    expect((await call('GET', cookie)).status).toBe(200)

    // Une purge individuelle déjà détachée survit à la suppression du foyer ; le compte
    // enfile séparément la photo suivante même si la clé précédente a déjà disparu de S3.
    expect((await call('DELETE', cookie)).status).toBe(202)
    objects.delete(mediaKey(replacement))
    expect((await call('PUT', cookie)).status).toBe(201)
    const last = (await asset())!
    await pool.query('DELETE FROM public."user" WHERE id=$1', [account])
    expect(await asset()).toBeUndefined()
    expect(await ticket(replacement)).toBeInstanceOf(Date)
    expect(await ticket(last)).toBeInstanceOf(Date)
    expect(await processExportQueue()).toMatchObject({ job: 'idle', purged: 2, purgeErrors: 0 })
    expect(await ticket(replacement)).toBeUndefined()
    expect(await ticket(last)).toBeUndefined()
    expect(objects.has(mediaKey(last))).toBe(false)
  }, 30_000)

  it('efface compte et sessions atomiquement, neutralise le GET et le PUT en vol et reprend les purges', async () => {
    const { auth, deleteCadenceAccount, identity, origin } = await import('../src/server/auth.server')
    const { mediaRequest } = await import('../src/server/media.server')
    await pool.query('TRUNCATE public."rateLimit"')
    const account = await owner(),
      stranger = await owner()
    const p = await self(account, 'Profil à effacer'),
      retained = await self(stranger, 'Profil à conserver')
    const password = randomUUID()
    const passwordHash = await (await auth.$context).password.hash(password)
    await pool.query(
      `INSERT INTO public.account (id,"accountId","providerId","userId",password,"updatedAt")
      VALUES ($1,$2,'credential',$2,$3,now())`,
      [randomUUID(), account, passwordHash],
    )
    await pool.query(
      `INSERT INTO public.verification (id,identifier,value,"expiresAt")
      VALUES ($1,$2,$3,now()+interval '10 minutes')`,
      [randomUUID(), `reset-password:${randomUUID()}`, account],
    )
    const post = (path: string, data: object, headers?: HeadersInit) =>
      auth.handler(
        new Request(new URL(`/api/auth/${path}`, origin), {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', ...headers },
          body: JSON.stringify(data),
        }),
      )
    const signIn = async () => {
      const response = await post('sign-in/email', { email: `${account}@example.test`, password })
      expect(response.status).toBe(200)
      return response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; ')
    }
    const cookie = await signIn(),
      secondCookie = await signIn()
    const session = (value: string) => identity(new Headers({ cookie: value }))
    const erase = (input: string, confirmation = '', suppliedOrigin = origin) =>
      deleteCadenceAccount(new Headers({ cookie, origin: suppliedOrigin }), input, confirmation)
    expect(cookie).not.toBe(secondCookie)
    expect(await session(cookie)).toMatchObject({ id: account })
    expect((await post('verify-password', { password }, { cookie })).status).toBe(200)
    expect((await post('delete-user', { password }, { cookie })).status).toBe(404)
    expect((await erase(password)).status).toBe(400)
    expect((await erase('', 'SUPPRIMER')).status).toBe(400)
    expect((await erase('mot-de-passe-incorrect', 'SUPPRIMER')).status).toBe(400)
    expect((await erase(password, 'SUPPRIMER', 'https://other.example.test')).status).toBe(403)
    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await erase('mot-de-passe-incorrect', 'SUPPRIMER')).status).toBe(400)
    }
    expect((await erase(password, 'SUPPRIMER')).status).toBe(429)
    expect(await session(secondCookie)).toMatchObject({ id: account })
    await pool.query('TRUNCATE public."rateLimit"')

    const invite = await runCommand(account, {
      type: 'inviteProfile',
      timezone: 'Europe/Paris',
      color: '#334455',
    })
    const token = `r_${randomBytes(32).toString('base64url')}`
    expect(
      await acceptConsentWithRights(invite.consentUrl!.split('=')[1]!, 'Profil retiré', token),
    ).not.toBeNull()
    expect(await exerciseSubjectRights(token, { action: 'withdraw' })).toMatchObject({ kind: 'status' })
    await runCommand(account, {
      type: 'enableHealthJournal',
      profileId: p.id,
      noticeVersion: healthNoticeVersion,
    })
    await runCommand(account, { type: 'journal', entry: { profileId: p.id, date, weight: '68.123456789' } })
    await runCommand(account, {
      type: 'enableSiiJournal',
      profileId: p.id,
      accepted: true,
      noticeVersion: siiNoticeVersion,
      expectedConsentRevision: p.siiConsentRevision!,
    })
    const consentId = (await getWorkspace(account, { date, profileId: p.id })).profiles[0]!.siiConsentId!
    await runCommand(account, {
      type: 'recordSiiObservation',
      consentId,
      entry: { profileId: p.id, date, time: '10:24', pain: 0 },
    })
    await runCommand(account, {
      type: 'food',
      food: {
        name: 'Riz fictif',
        aisle: 'Sec',
        state: 'cru',
        unit: 'g',
        values: { kcal: '100' },
        allergens: [],
      },
    })
    const food = (await getWorkspace(account, { date })).foods[0]!
    const lines = [{ kind: 'food' as const, ref: food.id, unit: 'g' as const, quantity: '150' }]
    await runCommand(account, {
      type: 'plan',
      key: 'fictive-source',
      draft: {
        name: 'Dîner fictif',
        date,
        time: '19:30',
        allowExisting: false,
        portions: [{ profileId: p.id, lines }],
      },
    })
    const meal = (await getWorkspace(account, { date })).meals[0]!
    await runCommand(account, { type: 'actual', id: meal.id, version: meal.version, status: 'done', lines })
    await runCommand(account, { type: 'declareLeftover', id: meal.id, version: meal.version + 1, parts: '2' })
    const batch = (await getWorkspace(account, { date })).leftovers[0]!
    await runCommand(account, {
      type: 'planLeftover',
      batchId: batch.id,
      profileId: p.id,
      date,
      time: '21:00',
      parts: '1',
      key: 'fictive-leftover',
    })
    const mediaId = randomUUID(),
      mediaKey = `/synthetic-media/cadence/media/v1/${mediaId}.webp`
    await pool.query(
      `INSERT INTO public.media_assets(owner_id,id,food_id,bytes,state)
      VALUES ($1,$2,$3,3,'ready')`,
      [account, mediaId, food.id],
    )
    objects.set(mediaKey, Buffer.from('img'))
    const readMedia = (sessionCookie: string) =>
      mediaRequest(
        new Request(`${origin}/api/media/food/${food.id}`, {
          headers: { cookie: sessionCookie },
        }),
        'food',
        food.id,
      )
    expect((await readMedia(cookie)).status).toBe(200)
    const ready = await requestExport(account, { scope: 'account' })
    expect(await processExportQueue()).toMatchObject({ job: 'ready' })
    const backup = json(await download(account, ready.id))
    expect(backup.siiConsents).toEqual([expect.objectContaining({ id: consentId, revoked_at: null })])
    expect(backup.siiObservations).toEqual([expect.objectContaining({ consent_id: consentId, pain: 0 })])

    // Faire échouer le DELETE après le trigger métier : Better Auth ne doit pas avoir déjà commis ses propres DELETE.
    await pool.query(`CREATE FUNCTION public.synthetic_abort_account_delete() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
      CREATE TRIGGER synthetic_abort_account_delete AFTER DELETE ON public."user"
      FOR EACH ROW EXECUTE FUNCTION public.synthetic_abort_account_delete()`)
    try {
      const failed = await erase(password, 'SUPPRIMER')
      expect(failed.status).toBe(500)
      expect(await failed.text()).toBe('')
    } finally {
      await pool.query(
        'DROP TRIGGER synthetic_abort_account_delete ON public."user"; DROP FUNCTION public.synthetic_abort_account_delete()',
      )
    }
    expect(await session(secondCookie)).toMatchObject({ id: account })
    expect(await listExports(account)).toEqual([expect.objectContaining({ id: ready.id, status: 'ready' })])
    expect(
      (await getWorkspace(account, { date, profileId: p.id, siiJournal: true })).siiObservations,
    ).toEqual([expect.objectContaining({ pain: 0 })])
    expect((await readMedia(cookie)).status).toBe(200)
    expect(
      (await pool.query('SELECT id FROM public.cadence_media_purge WHERE id=$1', [mediaId])).rowCount,
    ).toBe(0)

    const downloading = gate(),
      writing = gate()
    const running = await requestExport(account, { scope: 'account' })
    getGate = downloading
    putGate = writing
    const reading = readExport(account, ready.id),
      processing = processExportQueue()
    await Promise.all([downloading.entered, writing.entered])
    failDelete = true
    let oldDownload: Response | undefined
    let abandoned: string | undefined
    try {
      const queued = await requestExport(account, { scope: 'account' })
      const response = await erase(password, 'SUPPRIMER')
      expect(response.status).toBe(200)
      expect(response.headers.getSetCookie()).toEqual(
        expect.arrayContaining([expect.stringMatching(/session_token=.*Max-Age=0/i)]),
      )
      expect(await session(cookie)).toBeNull()
      expect(await session(secondCookie)).toBeNull()
      expect(await exerciseSubjectRights(token, { action: 'status' })).toBeNull()
      expect((await readMedia(secondCookie)).status).toBe(404)
      expect(responseShape(await readExport(stranger, ready.id))).toEqual(
        responseShape(await readExport(stranger, randomUUID())),
      )
      expect(await listExports(account)).toEqual([])
      expect(await getWorkspace(stranger, { date })).toMatchObject({
        profiles: [expect.objectContaining({ id: retained.id })],
      })
      expect(
        (
          await pool.query(
            `SELECT owner_id, status, options, lease_token, ready_file_id FROM public.cadence_export_jobs
        WHERE id=ANY($1::uuid[])`,
            [[ready.id, running.id, queued.id]],
          )
        ).rows,
      ).toEqual(
        Array(3).fill({
          owner_id: null,
          status: 'deleted',
          options: null,
          lease_token: null,
          ready_file_id: null,
        }),
      )
      for (const [table, column] of [
        ['"user"', 'id'],
        ['session', '"userId"'],
        ['account', '"userId"'],
        ['verification', 'value'],
        ['cadence_households', 'owner_id'],
        ['cadence_profiles', 'owner_id'],
        ['cadence_journal', 'owner_id'],
        ['cadence_sii_consents', 'owner_id'],
        ['cadence_sii_observations', 'owner_id'],
        ['cadence_leftover_batches', 'owner_id'],
        ['media_assets', 'owner_id'],
      ]) {
        expect(
          (await pool.query(`SELECT 1 FROM public.${table} WHERE ${column}=$1`, [account])).rowCount,
        ).toBe(0)
      }
      await expect(
        runCommand(account, {
          type: 'createProfile',
          name: 'Profil périmé',
          timezone: 'Europe/Paris',
          color: '#334455',
        }),
      ).rejects.toThrow()
      await expect(requestExport(account, { scope: 'account' })).rejects.toThrow()
    } finally {
      downloading.resume()
      writing.resume()
      try {
        const [download, worker] = await Promise.all([reading, processing])
        oldDownload = download
        abandoned = worker.job
      } finally {
        failDelete = false
      }
    }
    expect(oldDownload?.status).toBe(404)
    expect(abandoned).toBe('abandoned')
    failDelete = true
    try {
      expect(await processExportQueue()).toMatchObject({ job: 'idle', purged: 0, purgeErrors: 2 })
    } finally {
      failDelete = false
    }
    expect(objects.size).toBe(3)
    expect(
      (await pool.query('SELECT id FROM public.cadence_media_purge WHERE id=$1', [mediaId])).rowCount,
    ).toBe(1)
    await pool.query('UPDATE public.cadence_media_purge SET purge_after=now() WHERE id=$1', [mediaId])
    await pool.query(
      'UPDATE public.cadence_export_files SET purge_after=now() WHERE job_id=ANY($1::uuid[])',
      [[ready.id, running.id]],
    )
    expect(await processExportQueue()).toMatchObject({ job: 'idle', purged: 3, purgeErrors: 0 })
    expect(objects.size).toBe(0)
  }, 20_000)

  it('applique la limite sous concurrence et le rôle HTTP ne voit aucune ligne de l’autre compte', async () => {
    const account = await owner()
    const answers = await Promise.allSettled(
      Array.from({ length: 9 }, () => requestExport(account, { scope: 'account' })),
    )
    const accepted = answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : []))
    expect(accepted).toHaveLength(8)
    expect(answers.filter(({ status }) => status === 'rejected')).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: 'quota' }) }),
    ])
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL ROLE cadence_scope')
      await client.query("SELECT set_config('cadence.owner_id', $1, true)", [ownerId()])
      expect((await client.query('SELECT id FROM public.cadence_export_jobs')).rowCount).toBe(0)
      expect((await client.query('SELECT id FROM public.cadence_export_files')).rowCount).toBe(0)
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    for (const job of accepted) expect(await deleteExport(account, job.id)).toBe(true)
  })
})
