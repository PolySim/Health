import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { strFromU8, unzipSync } from 'fflate'
import { Client, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  calendarRange,
  healthNoticeVersion,
  siiNoticeVersion,
  siiTimezoneUnavailable,
  type CalendarCopy,
  type CalendarMove,
  type AssistedTargetRequest,
  type Command,
  type Draft,
  type Food,
  type Line,
  type Training,
} from '../src/contracts'
import { pool } from '../src/server/db.server'
import { buildExport } from '../src/server/export-archive'
import { listExports, readExport } from '../src/server/export.server'
import {
  acceptConsent,
  acceptConsentWithRights,
  exerciseSubjectRights,
  exportAccountData,
  exportProfileData,
  getWorkspace,
  removeProfile,
  runCommand,
  searchWorkspaceCiqual,
} from '../src/server/workspace.server'

// Contrat de lancement : cluster jetable dédié, socket Unix dans un dossier temporaire, port 5432.
// Aucun accès à DATABASE_URL, Better Auth, au réseau ou au stockage objet.
const pg = vi.hoisted(() => ({
  socket: process.env.WORKSPACE_TEST_PG_SOCKET,
  database: '',
  login: '',
}))

vi.mock('../src/server/db.server', async () => {
  const { Pool } = await import('pg')
  const suffix = (await import('node:crypto')).randomUUID().replaceAll('-', '')
  pg.database = `workspace_test_${suffix}`
  pg.login = `workspace_login_${suffix}`
  return {
    pool: new Pool({
      host: pg.socket || '/nonexistent-workspace-test',
      port: Number(process.env.CADENCE_TEST_PG_PORT ?? 5432),
      database: pg.database,
      user: pg.login,
      password: 'synthetic-workspace-fixture',
      application_name: pg.login,
      ssl: false,
      max: 2,
      connectionTimeoutMillis: 2_000,
    }),
  }
})

const date = '2026-03-28'
const tomorrow = '2026-03-29'
const timezone = 'Europe/Paris'
const color = '#334455'
const dinner = 'Dîner fictif'
const unavailable = 'Élément introuvable ou indisponible.'
const invalidGuest = 'Au moins un profil est introuvable ou archivé. Aucune portion enregistrée.'
const stale = 'Le repas a changé. Rechargez la page et créez un nouvel aperçu.'
const closed = 'Cette journée est clôturée. Rouvrez-la avant de la modifier.'
const food: Omit<Food, 'id'> = {
  name: 'Riz fictif',
  aisle: 'Sec',
  state: 'cru',
  unit: 'g',
  allergens: [],
  values: { kcal: '100', protein: '10', carbs: '20', fat: '3', fiber: '4', water: '0' },
}
const legacyOwner = 'fixture-before-food-revisions'
const legacyFoodId = randomUUID()
const legacyProfileId = randomUUID()
const legacyHealthConsent = randomUUID()
const legacyJournalId = randomUUID()
const legacyCet = {
  owner: 'fixture-before-sii-timezone',
  profileId: randomUUID(),
  consentId: randomUUID(),
  observationId: randomUUID(),
  date: '2026-07-01',
  observedAt: '2026-07-01T22:30:00+00:00',
}
const inactiveFood = 'ancienne fiche ou un aliment archivé'
const newProof = () => `r_${randomBytes(32).toString('base64url')}`
const grams = (ref: string, quantity: string): Line[] => [{ kind: 'food', ref, unit: 'g', quantity }]
const draftFor = (portions: Draft['portions'], overrides: Partial<Draft> = {}): Draft => ({
  date,
  time: '19:00',
  name: dinner,
  allowExisting: false,
  portions,
  ...overrides,
})
const confirm = (owner: string, draft: Draft, key = 'confirm') =>
  runCommand(owner, { type: 'plan', draft, key })
const preview = (owner: string, draft: Draft) => runCommand(owner, { type: 'preview', draft })
const view = (owner: string) => getWorkspace(owner, { date })
const assistedInput: AssistedTargetRequest = {
  population: 'applicable-adult',
  calculateConsent: true,
  sex: 'femme',
  age: 30,
  heightCm: '170',
  weight: { source: 'input', kg: '64', date },
  model: { proteinPerKg: '1,6', carbsPerKg: '5', fatG: '90' },
}
const targetDraft = (profileId: string, input = assistedInput, effective = date) => ({
  profileId,
  date: effective,
  input,
})
async function previewTargets(owner: string, draft: ReturnType<typeof targetDraft>) {
  const { targetPreview } = await runCommand(owner, { type: 'previewTargets', ...draft })
  if (!targetPreview) throw new Error('Aperçu des cibles absent.')
  return targetPreview
}
const confirmTargets = (owner: string, draft: ReturnType<typeof targetDraft>, revision: string) =>
  runCommand(owner, { type: 'confirmTargets', ...draft, revision })

async function household(label: string, duo = false) {
  const owner = `test-${label}-${randomUUID()}`
  await runCommand(owner, { type: 'createProfile', name: 'Profil A', timezone, color })
  const [first] = (await view(owner)).profiles
  if (!first) throw new Error('Profil A absent après création.')
  await runCommand(owner, { type: 'food', food })
  const [ingredient] = (await view(owner)).foods
  if (!ingredient) throw new Error('Aliment absent après création.')
  let other = first.id
  if (duo) {
    const { consentUrl } = await runCommand(owner, { type: 'inviteProfile', timezone, color })
    const token = consentUrl && new URLSearchParams(consentUrl.split('?')[1]).get('token')
    if (!token) throw new Error('Jeton synthétique absent.')
    expect(await acceptConsent(token, 'Profil B')).toBe(true)
    const second = (await view(owner)).profiles.find(({ id }) => id !== first.id)
    if (!second) throw new Error('Profil B absent après consentement.')
    other = second.id
  }
  const lines = (quantity: string) => grams(ingredient.id, quantity)
  const portions = [
    { profileId: first.id, lines: lines('100') },
    { profileId: other, lines: lines('150') },
  ]
  return { owner, first: first.id, other, ingredient: ingredient.id, lines, portions }
}

async function mealFor(owner: string, profileId: string) {
  const meal = (await view(owner)).meals.find((meal) => meal.profileId === profileId)
  if (!meal) throw new Error('Portion attendue absente.')
  return meal
}

let maintenance: Client | undefined
let admin: Client
let databaseCreated = false
let loginCreated = false

async function startDb() {
  // Refuser TCP, chemins relatifs et chemins temporaires qui résolvent hors de ces dossiers.
  const temporary = /^\/(?:private\/)?(?:tmp|var\/folders)\//
  if (!pg.socket || !temporary.test(pg.socket)) throw new Error('Socket PostgreSQL temporaire requis.')
  const host = await realpath(pg.socket)
  if (!temporary.test(host)) throw new Error('Socket PostgreSQL hors dossier temporaire.')
  const options = {
    host,
    port: Number(process.env.CADENCE_TEST_PG_PORT ?? 5432),
    user: userInfo().username,
    password: 'synthetic-workspace-fixture',
    ssl: false,
    connectionTimeoutMillis: 2_000,
  }
  maintenance = new Client({ ...options, database: 'postgres' })
  await maintenance.connect()
  await maintenance.query(`CREATE DATABASE "${pg.database}" TEMPLATE template0`)
  databaseCreated = true
  admin = new Client({ ...options, database: pg.database })
  await admin.connect()
  for (const migration of [
    '001_workspace.sql',
    '002_exports.sql',
    '003_export_subject.sql',
    '004_catalog_search.sql',
    '005_consent_journal.sql',
    '006_leftovers.sql',
    '007_consent_rights.sql',
    '008_target_provenance.sql',
    '011_calendar.sql',
  ]) {
    await admin.query(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'))
  }
  await admin.query('INSERT INTO public.cadence_households (owner_id) VALUES ($1)', [legacyOwner])
  await admin.query('INSERT INTO public.cadence_foods (owner_id,id,detail) VALUES ($1,$2,$3)', [
    legacyOwner,
    legacyFoodId,
    food,
  ])
  await admin.query(
    'INSERT INTO public.cadence_shopping (owner_id,food_id,checked,stock) VALUES ($1,$2,true,12)',
    [legacyOwner, legacyFoodId],
  )
  await admin.query(await readFile(new URL('../migrations/013_food_revisions.sql', import.meta.url), 'utf8'))
  await admin.query(await readFile(new URL('../migrations/014_manual_training.sql', import.meta.url), 'utf8'))
  await admin.query(
    await readFile(new URL('../migrations/015_consent_receipt_retry.sql', import.meta.url), 'utf8'),
  )
  await admin.query(
    `INSERT INTO public.cadence_profiles (owner_id,id,name,timezone,color,origin)
    VALUES ($1,$2,'Profil historique',$3,$4,'self')`,
    [legacyOwner, legacyProfileId, timezone, color],
  )
  await admin.query(
    `INSERT INTO public.cadence_health_consents (owner_id,profile_id,id,purpose,notice_version)
    VALUES ($1,$2,$3,'personal_health_journal',$4)`,
    [legacyOwner, legacyProfileId, legacyHealthConsent, healthNoticeVersion],
  )
  await admin.query(
    `INSERT INTO public.cadence_journal (owner_id,profile_id,id,consent_id,date,weight,sleep)
    VALUES ($1,$2,$3,$4,$5,64.125,0)`,
    [legacyOwner, legacyProfileId, legacyJournalId, legacyHealthConsent, date],
  )
  await admin.query(await readFile(new URL('../migrations/017_sii_journal.sql', import.meta.url), 'utf8'))
  const { owner, profileId, consentId, observationId, date: recordedOn, observedAt } = legacyCet
  await admin.query('INSERT INTO public.cadence_households (owner_id) VALUES ($1)', [owner])
  await admin.query(
    `INSERT INTO public.cadence_profiles (owner_id,id,name,timezone,color,origin)
    VALUES ($1,$2,'Profil CET historique','CET',$3,'self')`,
    [owner, profileId, color],
  )
  await admin.query(
    `INSERT INTO public.cadence_sii_consents (owner_id,profile_id,id,notice_version) VALUES ($1,$2,$3,$4)`,
    [owner, profileId, consentId, siiNoticeVersion],
  )
  await admin.query(
    `INSERT INTO public.cadence_sii_observations (owner_id,profile_id,id,consent_id,date,observed_at,timezone,pain)
    VALUES ($1,$2,$3,$4,$5,$6,'CET',1)`,
    [owner, profileId, observationId, consentId, recordedOn, observedAt],
  )
  await admin.query(await readFile(new URL('../migrations/018_sii_timezone.sql', import.meta.url), 'utf8'))
  await maintenance.query(`CREATE ROLE "${pg.login}" LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS`)
  loginCreated = true
  await maintenance.query(`GRANT cadence_scope TO "${pg.login}"`)
  await maintenance.query(
    `ALTER ROLE "${pg.login}" IN DATABASE "${pg.database}" SET log_parameter_max_length = 0`,
  )
  await pool.query('SELECT 1')
}

async function asScope<T>(db: PoolClient, owner: string | null, action: () => Promise<T>) {
  await db.query('BEGIN')
  try {
    await db.query('SET LOCAL ROLE cadence_scope')
    if (owner !== null) await db.query("SELECT set_config('cadence.owner_id',$1,true)", [owner])
    return await action()
  } finally {
    await db.query('ROLLBACK')
  }
}

async function counts(owner: string) {
  const { rows } = await admin.query(
    `SELECT
    (SELECT count(*)::int FROM public.cadence_meal_groups WHERE owner_id=$1) AS groups,
    (SELECT count(*)::int FROM public.cadence_meals WHERE owner_id=$1) AS meals,
    (SELECT count(*)::int FROM public.cadence_meal_history WHERE owner_id=$1) AS history,
    (SELECT count(*)::int FROM public.cadence_plan_keys WHERE owner_id=$1) AS keys`,
    [owner],
  )
  return rows[0]
}

// Preuve partielle T01 (domaine, pas HTTP/Better Auth ni médias) et T18 (SQL, pas de bucket).
// T07 : une correction d’aliment est une nouvelle référence ; une observation de poids
// ne recalcule jamais les cibles enregistrées ni les bilans clôturés.
describe.skipIf(!pg.socket)('Domaine workspace sur PostgreSQL isolé', () => {
  beforeAll(startDb, 15_000)
  afterAll(async () => {
    try {
      await pool.end()
      await admin?.end()
      if (databaseCreated) await maintenance?.query(`DROP DATABASE "${pg.database}" WITH (FORCE)`)
      if (loginCreated) await maintenance?.query(`DROP ROLE "${pg.login}"`)
    } finally {
      await maintenance?.end()
    }
  }, 15_000)

  it('Migration 013 : conserve UUID, valeurs et stock des fiches antérieures', async () => {
    expect((await view(legacyOwner)).foods).toEqual([
      { ...food, id: legacyFoodId, familyId: legacyFoodId, version: 1, status: 'active' },
    ])
    expect((await exportAccountData(legacyOwner)).shopping).toEqual([
      { food_id: legacyFoodId, checked: true, stock: '12.000000000' },
    ])
  })

  it('Migration 017 : aucune conversion du poids ni du consentement antérieurs', async () => {
    const view = { date, profileId: legacyProfileId, siiJournal: true } as const
    const before = await exportAccountData(legacyOwner)
    expect(before.journal).toEqual([
      expect.objectContaining({ id: legacyJournalId, weight: '64.125', sleep: 0 }),
    ])
    expect(before.healthConsents).toEqual([
      expect.objectContaining({ id: legacyHealthConsent, revoked_at: null }),
    ])
    expect(before.siiConsents).toEqual([])
    const profile = (await getWorkspace(legacyOwner, view)).profiles[0]!
    expect(profile).toMatchObject({ healthJournal: 'enabled', siiJournal: 'disabled' })
    await runCommand(legacyOwner, {
      type: 'enableSiiJournal',
      profileId: legacyProfileId,
      accepted: true,
      noticeVersion: siiNoticeVersion,
      expectedConsentRevision: profile.siiConsentRevision!,
    })
    expect(await getWorkspace(legacyOwner, view)).toMatchObject({ journal: [], siiObservations: [] })
    expect((await getWorkspace(legacyOwner, { ...view, healthJournal: true })).journal).toEqual([
      expect.objectContaining({ id: legacyJournalId, weight: '64.125', sleep: 0 }),
    ])
    const { journal, healthConsents, shopping } = await exportAccountData(legacyOwner)
    expect({ journal, healthConsents, shopping }).toEqual({
      journal: before.journal,
      healthConsents: before.healthConsents,
      shopping: before.shopping,
    })
  })

  it('SII : refuse une activation préparée avant le retrait et permet une nouvelle acceptation', async () => {
    const { owner, first: profileId } = await household('sii-replay-enable')
    const settings = async () => (await view(owner)).profiles.find(({ id }) => id === profileId)!
    const accept = ({ siiConsentRevision }: Awaited<ReturnType<typeof settings>>) =>
      ({
        type: 'enableSiiJournal',
        profileId,
        noticeVersion: siiNoticeVersion,
        accepted: true,
        expectedConsentRevision: siiConsentRevision!,
      }) as const
    const firstActivation = accept(await settings())
    const delayedActivation = accept(await settings())
    expect(delayedActivation).toEqual(firstActivation)
    await runCommand(owner, firstActivation)
    const active = await settings()
    await runCommand(owner, { type: 'withdrawSiiJournal', profileId, consentId: active.siiConsentId! })
    const withdrawn = await settings()
    expect(withdrawn).toMatchObject({ siiJournal: 'disabled', siiConsentId: null })
    expect(withdrawn.siiConsentRevision).not.toBe(delayedActivation.expectedConsentRevision)

    const beforeReplay = (await exportAccountData(owner)).siiConsents
    expect(beforeReplay).toEqual([expect.objectContaining({ revoked_at: expect.any(String) })])
    await expect(runCommand(owner, delayedActivation)).rejects.toThrow('L’accord SII a changé')
    expect(await settings()).toEqual(withdrawn)
    expect((await exportAccountData(owner)).siiConsents).toEqual(beforeReplay)

    await runCommand(owner, accept(withdrawn))
    expect(await settings()).toMatchObject({ siiJournal: 'enabled' })
    const consents = (await exportAccountData(owner)).siiConsents
    expect(consents).toHaveLength(2)
    expect(consents.filter(({ revoked_at }) => revoked_at === null)).toEqual([
      expect.objectContaining({ id: (await settings()).siiConsentId, revoked_at: null }),
    ])
  })

  it('SII : accord indépendant, jours/heures, zéros, profils tiers, retrait atomique et réactivation', async () => {
    const h = await household('sii', true)
    const outsider = await household('sii-outsider')
    const profileId = h.first
    const read = (owner = h.owner, id = profileId, on = date) =>
      getWorkspace(owner, { date: on, profileId: id, siiJournal: true })
    const settings = async () => (await read()).profiles.find(({ id }) => id === profileId)!
    const enable = {
      type: 'enableSiiJournal',
      profileId,
      noticeVersion: siiNoticeVersion,
      accepted: true,
      expectedConsentRevision: (await settings()).siiConsentRevision!,
    } as const
    const record = (
      consentId: string,
      entry: Partial<Extract<Command, { type: 'recordSiiObservation' }>['entry']> = {},
    ): Command => ({
      type: 'recordSiiObservation',
      consentId,
      entry: { profileId, date, time: '09:15', pain: 0, ...entry },
    })
    const previousConsent = randomUUID()
    const staleConsent = 'L’accord SII a changé ou a été retiré.'
    await expect(runCommand(h.owner, record(previousConsent))).rejects.toThrow(staleConsent)
    await expect(runCommand(h.owner, { ...enable, profileId: h.other })).rejects.toThrow(
      'votre propre profil',
    )
    await expect(runCommand(outsider.owner, enable)).rejects.toThrow(unavailable)
    await runCommand(h.owner, enable)
    const deviceA = await settings()
    await expect(runCommand(h.owner, enable)).rejects.toThrow(staleConsent)
    const deviceB = await settings()
    const consentA = deviceA.siiConsentId!
    expect(deviceB).toMatchObject({
      healthJournal: 'disabled',
      siiJournal: 'enabled',
      siiConsentId: consentA,
    })
    expect(consentA).toEqual(expect.any(String))
    const withdraw = { type: 'withdrawSiiJournal', profileId, consentId: consentA } as const
    const save = (entry?: Parameters<typeof record>[1]) => runCommand(h.owner, record(consentA, entry))
    await expect(save({ profileId: h.other })).rejects.toThrow('votre propre profil')
    await expect(runCommand(h.owner, { ...withdraw, profileId: h.other })).rejects.toThrow(
      'votre propre profil',
    )
    await expect(runCommand(outsider.owner, withdraw)).rejects.toThrow(unavailable)
    await expect(runCommand(outsider.owner, record(consentA))).rejects.toThrow(unavailable)
    await expect(save({ date: tomorrow, time: '02:30' })).rejects.toThrow('Cette heure n’existe pas')
    const autumn = '2026-10-25'
    await expect(save({ date: autumn, time: '02:30' })).rejects.toThrow('Cette heure existe deux fois')
    expect((await read(h.owner, profileId, autumn)).siiObservations).toEqual([])
    await expect(save({ date: '0001-01-01', time: '00:00' })).rejects.toThrow('hors période prise en charge')
    await save({ time: '19:50', bloating: 10, urgency: false, incomplete: true, bristol: 7 })
    await save({ bristol: 1, context: 'Contexte fictif', note: 'Observation fictive' })
    await save({ date: tomorrow, time: '04:50' })
    const entries = (await read()).siiObservations
    expect(entries).toEqual([
      expect.objectContaining({
        pain: 0,
        bristol: 1,
        timezone,
        observedAt: '2026-03-28T08:15:00+00:00',
        createdAt: expect.any(String),
      }),
      expect.objectContaining({
        pain: 0,
        bloating: 10,
        urgency: false,
        incomplete: true,
        bristol: 7,
        observedAt: '2026-03-28T18:50:00+00:00',
      }),
    ])
    expect(entries[0]).not.toHaveProperty('urgency')
    expect((await read(h.owner, profileId, tomorrow)).siiObservations[0]?.observedAt).toBe(
      '2026-03-29T02:50:00+00:00',
    )
    expect((await view(h.owner)).siiObservations).toEqual([])
    const guestView = await read(h.owner, h.other)
    expect(guestView.siiObservations).toEqual([])
    expect(guestView.profiles.find(({ id }) => id === h.other)).toMatchObject({
      siiConsentId: null,
      siiConsentRevision: null,
    })
    const outsiderView = await read(outsider.owner)
    expect(outsiderView.siiObservations).toEqual([])
    expect(outsiderView.profiles.some(({ siiConsentId }) => siiConsentId === consentA)).toBe(false)
    const before = await exportAccountData(h.owner)
    expect(before.siiConsents).toHaveLength(1)
    expect(before.siiObservations).toHaveLength(3)
    expect((await exportAccountData(outsider.owner)).siiObservations).toEqual([])

    const job = randomUUID()
    await admin.query(
      `INSERT INTO public.cadence_export_jobs (id,owner_id,scope,options)
      VALUES ($1,$2,'account','{"scope":"account","separator":","}')`,
      [job, h.owner],
    )
    await admin.query(`CREATE FUNCTION public.synthetic_abort_sii_withdrawal() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
      CREATE TRIGGER synthetic_abort_sii_withdrawal AFTER UPDATE ON public.cadence_export_jobs
      FOR EACH ROW EXECUTE FUNCTION public.synthetic_abort_sii_withdrawal()`)
    try {
      await expect(runCommand(h.owner, withdraw)).rejects.toThrow('Opération indisponible')
      expect((await read()).siiObservations).toEqual(entries)
      expect((await listExports(h.owner)).map(({ id }) => id)).toContain(job)
    } finally {
      await admin.query(`DROP TRIGGER synthetic_abort_sii_withdrawal ON public.cadence_export_jobs;
        DROP FUNCTION public.synthetic_abort_sii_withdrawal()`)
    }
    await runCommand(h.owner, { type: 'archiveProfile', profileId, archived: true })
    await expect(save()).rejects.toThrow('Ce profil est archivé.')
    await runCommand(h.owner, withdraw)
    expect(await listExports(h.owner)).toEqual([])
    const after = await exportAccountData(h.owner)
    expect(after.siiObservations).toEqual([])
    expect(after.siiConsents).toEqual([{ ...before.siiConsents[0], revoked_at: expect.any(String) }])
    expect(Date.parse(String(after.siiConsents[0]?.revoked_at))).toBeGreaterThanOrEqual(
      Date.parse(String(after.siiConsents[0]?.accepted_at)),
    )
    await runCommand(h.owner, { type: 'archiveProfile', profileId, archived: false })
    await expect(save()).rejects.toThrow(staleConsent)
    await expect(runCommand(h.owner, withdraw)).rejects.toThrow(staleConsent)
    await runCommand(h.owner, { ...enable, expectedConsentRevision: (await settings()).siiConsentRevision! })
    const renewed = await read()
    const consentB = renewed.profiles.find(({ id }) => id === profileId)!.siiConsentId!
    expect(consentB).toEqual(expect.any(String))
    expect(consentB).not.toBe(consentA)
    expect(renewed.siiObservations).toEqual([])
    await runCommand(h.owner, record(consentB, { pain: 4 }))
    const currentJob = randomUUID()
    await admin.query(
      `INSERT INTO public.cadence_export_jobs (id,owner_id,scope,options)
      VALUES ($1,$2,'account','{"scope":"account","separator":","}')`,
      [currentJob, h.owner],
    )
    const current = await exportAccountData(h.owner)
    expect(current.siiConsents).toHaveLength(2)
    expect(current.siiObservations).toEqual([expect.objectContaining({ consent_id: consentB, pain: 4 })])

    // Les deux commandes du second appareil ont été préparées avec A. Elles doivent
    // attendre le verrou du foyer avant de vérifier l’accord, puis laisser B intact.
    await admin.query('BEGIN')
    await admin.query('SELECT 1 FROM public.cadence_households WHERE owner_id=$1 FOR UPDATE', [h.owner])
    const replays = Promise.allSettled([
      runCommand(h.owner, record(deviceB.siiConsentId!)),
      runCommand(h.owner, { ...withdraw, consentId: deviceB.siiConsentId! }),
    ])
    let waiting = 0
    try {
      const deadline = performance.now() + 2_000
      while (performance.now() < deadline) {
        await admin.query('SELECT pg_stat_clear_snapshot()')
        const { rows } = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock'`,
          [pg.login],
        )
        waiting = rows[0]!.n
        if (waiting === 2) break
        await pause(10)
      }
    } finally {
      await admin.query('ROLLBACK')
      await replays
    }
    expect(waiting).toBe(2)
    for (const result of await replays)
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { message: expect.stringContaining(staleConsent) },
      })
    expect(await exportAccountData(h.owner)).toMatchObject({
      siiConsents: current.siiConsents,
      siiObservations: current.siiObservations,
    })
    expect((await listExports(h.owner)).map(({ id }) => id)).toEqual([currentJob])
    await removeProfile(h.owner, profileId, 'Profil A')
    expect(await exportAccountData(h.owner)).toMatchObject({ siiConsents: [], siiObservations: [] })
  })

  it('SII : résout un ancien profil CET pour l’été et le DST sans déplacer son historique', async () => {
    const { owner, profileId, consentId, observationId, date, observedAt } = legacyCet
    const read = (on = date) => getWorkspace(owner, { date: on, profileId, siiJournal: true })
    const save = (on: string, time: string) =>
      runCommand(owner, {
        type: 'recordSiiObservation',
        consentId,
        entry: { profileId, date: on, time, pain: 0 },
      })
    const historic = { id: observationId, date, timezone: 'CET', observedAt, localTime: '23:30' }
    expect(await read()).toMatchObject({
      profiles: [expect.objectContaining({ timezone: 'CET' })],
      siiTimezone: 'Europe/Brussels',
      siiObservations: [historic],
    })
    const db = await pool.connect()
    try {
      await expect(
        asScope(db, owner, () =>
          db.query(
            `INSERT INTO public.cadence_sii_observations (owner_id,profile_id,id,consent_id,date,observed_at,timezone,pain)
            VALUES ($1,$2,$3,$4,$5,'2026-07-01 11:00:00+00','CET',0)`,
            [owner, profileId, randomUUID(), consentId, date],
          ),
        ),
      ).rejects.toMatchObject({ code: '42501' })
    } finally {
      db.release()
    }
    await expect(save('2026-03-29', '02:30')).rejects.toThrow('Cette heure n’existe pas')
    await expect(save('2026-10-25', '02:30')).rejects.toThrow('Cette heure existe deux fois')
    await save(date, '12:00')
    await save(date, '00:15')
    const { siiObservations: entries } = await read()
    expect(entries).toMatchObject([
      { date, timezone: 'Europe/Brussels', observedAt: '2026-06-30T22:15:00+00:00', localTime: '00:15' },
      { date, timezone: 'Europe/Brussels', observedAt: '2026-07-01T10:00:00+00:00', localTime: '12:00' },
      historic,
    ])
    const noon = entries[1]!
    const clock = new Intl.DateTimeFormat('fr-FR', { timeZone: noon.timezone, timeStyle: 'short' })
    expect(clock.format(new Date(noon.observedAt))).toBe('12:00')
    expect((await read('2026-07-02')).siiObservations).toEqual([])
    expect((await exportAccountData(owner)).siiObservations).toContainEqual(
      expect.objectContaining({ id: observationId, date, observed_at: observedAt, timezone: 'CET' }),
    )
  })

  it.each([
    ['Europe/Paris', 'Europe/Paris', '2026-07-01T10:00:00+00:00'],
    ['UTC', 'Etc/UTC', '2026-07-01T12:00:00+00:00'],
    ['Japan', 'Japan', '2026-07-01T03:00:00+00:00'],
    ['EST5EDT', null, undefined],
  ])('SII : vérifie la résolution du fuseau de profil %s', async (timezone, resolved, observedAt) => {
    const owner = `test-sii-zone-${randomUUID()}`
    await runCommand(owner, { type: 'createProfile', name: 'Profil fictif', timezone, color })
    const { id: profileId, siiConsentRevision } = (await view(owner)).profiles[0]!
    await runCommand(owner, {
      type: 'enableSiiJournal',
      profileId,
      noticeVersion: siiNoticeVersion,
      accepted: true,
      expectedConsentRevision: siiConsentRevision!,
    })
    const on = '2026-07-01'
    const read = () => getWorkspace(owner, { date: on, profileId, siiJournal: true })
    const settings = await read()
    expect(settings.siiTimezone).toBe(resolved)
    const write = runCommand(owner, {
      type: 'recordSiiObservation',
      consentId: settings.profiles[0]!.siiConsentId!,
      entry: { profileId, date: on, time: '12:00', pain: 0 },
    })
    if (!resolved) {
      await expect(write).rejects.toThrow(siiTimezoneUnavailable)
      expect((await exportAccountData(owner)).siiObservations).toEqual([])
    } else {
      await write
      expect((await read()).siiObservations).toMatchObject([
        { timezone: resolved, observedAt, localTime: '12:00' },
      ])
    }
  })

  it('SII : distingue les heures normales des transitions de trente minutes', async () => {
    const owner = `test-sii-lord-howe-${randomUUID()}`
    await runCommand(owner, {
      type: 'createProfile',
      name: 'Profil fictif',
      timezone: 'Australia/Lord_Howe',
      color,
    })
    const { id: profileId, siiConsentRevision } = (await view(owner)).profiles[0]!
    await runCommand(owner, {
      type: 'enableSiiJournal',
      profileId,
      noticeVersion: siiNoticeVersion,
      accepted: true,
      expectedConsentRevision: siiConsentRevision!,
    })
    const consentId = (await view(owner)).profiles[0]!.siiConsentId!
    const save = (date: string, time: string) =>
      runCommand(owner, {
        type: 'recordSiiObservation',
        consentId,
        entry: { profileId, date, time, pain: 0 },
      })
    await expect(save('2026-04-05', '01:45')).rejects.toThrow('Cette heure existe deux fois')
    await expect(save('2026-10-04', '02:15')).rejects.toThrow('Cette heure n’existe pas')
    await save('2026-04-05', '02:00')
    await save('2026-10-04', '02:30')
    expect((await exportAccountData(owner)).siiObservations).toEqual([
      expect.objectContaining({ observed_at: '2026-04-04T15:30:00+00:00' }),
      expect.objectContaining({ observed_at: '2026-10-03T15:30:00+00:00' }),
    ])
  })

  it('SII : RLS forcée sous cadence_scope, écritures interdites sans profil propre et accord actif', async () => {
    const h = await household('sii-rls', true)
    const foreign = await household('sii-rls-other')
    const { rows } = await admin.query(`SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid IN
      ('public.cadence_sii_consents'::regclass,'public.cadence_sii_observations'::regclass)`)
    expect(rows).toEqual(Array(2).fill({ relrowsecurity: true, relforcerowsecurity: true }))
    const db = await pool.connect()
    const consent = randomUUID()
    const record = (owner: string, profileId: string, proof: string = consent, pain: number | null = 0) =>
      db.query(
        `INSERT INTO public.cadence_sii_observations (owner_id,profile_id,id,consent_id,date,observed_at,timezone,pain)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [owner, profileId, randomUUID(), proof, date, `${date}T08:15:00Z`, timezone, pain],
      )
    const addConsent = (owner: string, profileId: string) =>
      db.query(
        'INSERT INTO public.cadence_sii_consents (owner_id,profile_id,id,notice_version) VALUES ($1,$2,$3,$4)',
        [owner, profileId, consent, siiNoticeVersion],
      )
    try {
      await expect(asScope(db, h.owner, () => record(h.owner, h.first))).rejects.toMatchObject({
        code: '23503',
      })
      await expect(asScope(db, h.owner, () => addConsent(h.owner, h.other))).rejects.toMatchObject({
        code: '42501',
      })
      await expect(asScope(db, foreign.owner, () => addConsent(h.owner, h.first))).rejects.toMatchObject({
        code: '42501',
      })
      await expect(asScope(db, null, () => addConsent(h.owner, h.first))).rejects.toMatchObject({
        code: '42501',
      })
      await expect(
        asScope(db, h.owner, async () => {
          await addConsent(h.owner, h.first)
          await record(h.owner, h.first, consent, null)
        }),
      ).rejects.toMatchObject({ code: '23514' })
      await expect(
        asScope(db, h.owner, async () => {
          await addConsent(h.owner, h.first)
          await record(h.owner, h.first, consent, 11)
        }),
      ).rejects.toMatchObject({ code: '23514' })
      const profile = (await view(h.owner)).profiles.find(({ id }) => id === h.first)!
      await runCommand(h.owner, {
        type: 'enableSiiJournal',
        profileId: h.first,
        accepted: true,
        noticeVersion: siiNoticeVersion,
        expectedConsentRevision: profile.siiConsentRevision!,
      })
      const proof = (await view(h.owner)).profiles.find(({ id }) => id === h.first)!.siiConsentId!
      await runCommand(h.owner, {
        type: 'recordSiiObservation',
        consentId: proof,
        entry: { profileId: h.first, date, time: '09:15', pain: 0 },
      })
      await expect(asScope(db, h.owner, () => record(h.owner, h.other, proof))).rejects.toMatchObject({
        code: '42501',
      })
      await expect(asScope(db, foreign.owner, () => record(h.owner, h.first, proof))).rejects.toMatchObject({
        code: '42501',
      })
      for (const owner of [foreign.owner, null])
        await asScope(db, owner, async () => {
          expect((await db.query('SELECT id FROM public.cadence_sii_consents')).rows).toEqual([])
          expect((await db.query('SELECT id FROM public.cadence_sii_observations')).rows).toEqual([])
          expect(
            (await db.query('UPDATE public.cadence_sii_consents SET revoked_at=now() RETURNING id')).rows,
          ).toEqual([])
          expect((await db.query('DELETE FROM public.cadence_sii_observations RETURNING id')).rows).toEqual(
            [],
          )
        })
      await asScope(db, h.owner, async () => {
        await db.query('UPDATE public.cadence_sii_consents SET revoked_at=now() WHERE id=$1', [proof])
        expect((await db.query('SELECT id FROM public.cadence_sii_observations')).rows).toEqual([])
        await expect(record(h.owner, h.first, proof)).rejects.toMatchObject({ code: '23503' })
      })
    } finally {
      db.release()
    }
  })

  it('CIQUAL : catalogue facultatif, recherche bornée et copie privée stable après publication', async () => {
    const h = await household('ciqual')
    const search = (query: string, page = 1, edition?: string) =>
      searchWorkspaceCiqual(h.owner, { query, page, ...(edition ? { edition } : {}) })
    await expect(search('graine')).rejects.toThrow('Catalogue CIQUAL indisponible')
    expect((await view(h.owner)).foods).toHaveLength(1)
    await admin.query(await readFile(new URL('../scripts/ciqual.sql', import.meta.url), 'utf8'))
    await expect(search('graine')).rejects.toThrow('Catalogue CIQUAL indisponible')
    await admin.query(`GRANT SELECT ON public.ciqual_current TO cadence_scope;
      GRANT SELECT (id, edition, source_code, group_code, basis_quantity, nutrient_quality)
        ON public.ciqual_food TO cadence_scope;
      GRANT SELECT (edition, source_url, retrieved_on, attribution, license, fingerprint)
        ON public.ciqual_edition TO cadence_scope;`)
    expect((await view(h.owner)).ciqualAvailable).toBe(true)
    await expect(search('graine')).resolves.toEqual({
      edition: null,
      items: [],
      hasNext: false,
      capped: false,
    })
    for (const query of ['   ', ' %_ ', 'a b', 'a'.repeat(101)]) {
      await expect(search(query)).rejects.toThrow('Recherche CIQUAL invalide')
    }
    await expect(search('graine', 11, 'test-a')).rejects.toThrow('Recherche CIQUAL invalide')
    await expect(search('graine', 2)).rejects.toThrow('Recherche CIQUAL invalide')

    await admin.query(`INSERT INTO public.ciqual_edition
      (edition,source_url,retrieved_on,attribution,license,fingerprint,manifest,report)
      SELECT 'test-' || suffix, 'https://example.invalid/synthetic', '2026-01-02', 'Données fictives',
        'CC0-1.0', repeat(suffix,64), '{}', '{}' FROM unnest(ARRAY['a','b']) AS suffix;
      INSERT INTO public.ciqual_food
      (edition,source_code,name,group_code,aisle,state,unit,basis_quantity,kcal,protein,nutrient_quality)
      VALUES ('test-a','0001',U&'Graine \\00C9toil\\00E9e','01','Rayon fictif','cru','g',100,114.007,0,
        '{"carbs":{"kind":"trace","unit":"g/100 g"}}'),
        ('test-a','0002','Abricot inventé','02','Autre catégorie','cru','g',100,32,1,'{}'),
        ('test-b','0001','Nouvelle graine fictive','01','Rayon fictif','cuit','g',100,321,7,'{}');
      INSERT INTO public.ciqual_food
      (edition,source_code,name,group_code,aisle,state,unit,basis_quantity,nutrient_quality)
      SELECT 'test-a',n,'Graine étoilée ' || n,'01','Rayon fictif','cru','g',100,'{}' FROM generate_series(3,207) AS n;`)
    const publish = async (edition: string) =>
      admin.query(
        `WITH p AS (
      INSERT INTO public.ciqual_publication(edition) VALUES ($1) RETURNING publication_id
    ) UPDATE public.ciqual_head SET publication_id = p.publication_id FROM p WHERE singleton`,
        [edition],
      )
    await publish('test-a')
    const exact = await search('  GRAINE E\u0301TOILEE ')
    expect(exact).toMatchObject({ edition: 'test-a', hasNext: true, capped: false })
    expect(exact.items[0]).toMatchObject({
      id: 'ciqual:test-a:0001',
      allergens: null,
      values: { kcal: '114.007', protein: '0' },
    })
    expect(exact.items[0]?.values).not.toHaveProperty('carbs')
    expect((await search('autre CATEGORIE')).items.map((item) => item.id)).toEqual(['ciqual:test-a:0002'])
    const first = await search('graine')
    const second = await search('graine', 2, 'test-a')
    expect(first.items).toHaveLength(20)
    expect(second.items).toHaveLength(20)
    expect(first.items.some(({ id }) => second.items.some((item) => item.id === id))).toBe(false)
    expect(await search('graine', 10, 'test-a')).toMatchObject({ hasNext: false, capped: true })
    expect((await search('abricto')).items).toEqual([])
    await admin.query('CREATE EXTENSION pg_trgm WITH SCHEMA public')
    expect((await search('abricto')).items.map((item) => item.id)).toContain('ciqual:test-a:0002')

    const other = await household('ciqual-other')
    const catalogId = 'ciqual:test-a:0001'
    const copy = () => runCommand(h.owner, { type: 'copyCiqual', catalogId })
    await expect(
      runCommand(h.owner, { type: 'copyCiqual', catalogId: 'ciqual:test-b:0001' }),
    ).rejects.toThrow('plus disponible')
    await Promise.all([copy(), copy()])
    const copies = (await view(h.owner)).foods.filter((item) => item.provenance)
    expect(copies).toHaveLength(1)
    const saved = copies[0]!
    expect(saved).toMatchObject({
      name: 'Graine Étoilée',
      allergens: null,
      values: { kcal: '114.007', protein: '0' },
      provenance: {
        catalogId,
        edition: 'test-a',
        sourceCode: '0001',
        groupCode: '01',
        basisQuantity: 100,
        sourceUrl: 'https://example.invalid/synthetic',
        retrievedOn: '2026-01-02',
        attribution: 'Données fictives',
        license: 'CC0-1.0',
        fingerprint: 'a'.repeat(64),
        nutrientQuality: { carbs: { kind: 'trace' } },
      },
    })
    expect((await view(other.owner)).foods.some(({ id }) => id === saved.id)).toBe(false)
    const db = await pool.connect()
    try {
      await asScope(db, h.owner, () =>
        expect(
          db.query('UPDATE public.cadence_foods SET detail=detail WHERE id=$1', [saved.id]),
        ).rejects.toMatchObject({ code: '42501' }),
      )
    } finally {
      db.release()
    }
    await expect(
      confirm(h.owner, draftFor([{ profileId: h.first, lines: grams(catalogId, '100') }])),
    ).rejects.toThrow('Données invalides')
    await confirm(h.owner, draftFor([{ profileId: h.first, lines: grams(saved.id, '100') }]))
    const initial = await getWorkspace(h.owner, { date, profileId: h.first })
    expect(initial.summary?.projected.values.kcal).toBe('114.007')
    await publish('test-b')
    await expect(search('graine', 2, 'test-a')).rejects.toThrow('édition CIQUAL a changé')
    expect((await search('graine')).items.map(({ id }) => id)).toEqual(['ciqual:test-b:0001'])
    await expect(runCommand(other.owner, { type: 'copyCiqual', catalogId })).rejects.toThrow(
      'plus disponible',
    )
    await runCommand(h.owner, { type: 'copyCiqual', catalogId: 'ciqual:test-b:0001' })
    const after = await getWorkspace(h.owner, { date, profileId: h.first })
    expect(after.foods.find(({ id }) => id === saved.id)).toEqual(saved)
    expect(after.foods.find((food) => food.provenance?.edition === 'test-b')).toMatchObject({
      values: { kcal: '321' },
    })
    expect(after.summary).toEqual(initial.summary)
    expect(after.shopping).toEqual(initial.shopping)
    await runCommand(h.owner, {
      type: 'reviseFood',
      id: saved.id,
      expectedVersion: saved.version,
      food: { ...food, name: 'Correction privée fictive' },
    })
    const revised = (await view(h.owner)).foods.find((f) => f.familyId === saved.id && f.status === 'active')!
    expect(revised).toMatchObject({ version: 2, provenance: saved.provenance, values: food.values })
    expect((await view(h.owner)).summary).toEqual(initial.summary)
    await runCommand(h.owner, { type: 'archiveFood', id: revised.id, expectedVersion: revised.version })
    await publish('test-a')
    expect(await copy()).toMatchObject({ message: 'Cette copie privée CIQUAL est archivée.' })
    expect((await view(h.owner)).foods.filter((f) => f.provenance?.catalogId === catalogId)).toHaveLength(2)
  })

  it('T01 : profil, repas et données exportables privés ; un UUID étranger vaut un UUID inconnu', async () => {
    const a = await household('boundary-a')
    const b = await household('boundary-b')
    await confirm(a.owner, draftFor(a.portions.slice(0, 1)))
    await confirm(b.owner, draftFor(b.portions.slice(0, 1)))
    const meal = await mealFor(a.owner, a.first)
    const bMeal = await mealFor(b.owner, b.first)
    const unknown = randomUUID()
    const bView = await view(b.owner)
    const { trainingDetails: ownDetails, ...withoutTrainingDetails } = bView
    expect(ownDetails?.profileId).toBe(b.first)
    expect(bView.profiles.map(({ id }) => id)).toEqual([b.first])
    expect(bView.meals).toEqual([bMeal])
    expect(bView.foods.map(({ id }) => id)).toEqual([b.ingredient])
    for (const profileId of [a.first, unknown]) {
      expect(await getWorkspace(b.owner, { date, profileId, profileIds: [profileId] })).toEqual({
        ...withoutTrainingDetails,
        meals: [],
        shopping: [],
        summary: null,
        insights: [],
        analysis: null,
      })
      await expect(
        runCommand(b.owner, { type: 'archiveProfile', profileId, archived: true }),
      ).rejects.toMatchObject({ message: unavailable })
      await expect(exportProfileData(b.owner, profileId, date, date)).rejects.toMatchObject({
        message: unavailable,
      })
    }
    for (const id of [meal.id, unknown]) {
      await expect(
        runCommand(b.owner, { type: 'deleteMeal', id, version: meal.version }),
      ).rejects.toMatchObject({ message: unavailable })
    }
    expect(await view(b.owner)).toEqual(bView)
    expect(await mealFor(a.owner, a.first)).toEqual(meal)
    expect((await view(a.owner)).profiles[0]?.archived).toBe(false)
  })

  it('T01 : RLS sans filtre applicatif, avec rôle réel et réutilisation de la connexion du pool', async () => {
    const a = await household('rls-a')
    const b = await household('rls-b')
    await confirm(a.owner, draftFor(a.portions.slice(0, 1)))
    await confirm(b.owner, draftFor(b.portions.slice(0, 1)))
    const aMeal = await mealFor(a.owner, a.first)
    const bMeal = await mealFor(b.owner, b.first)
    const db = await pool.connect()
    const backend = async (client: PoolClient) =>
      (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid
    let pid: number | undefined
    try {
      pid = await backend(db)
      await asScope(db, b.owner, async () => {
        expect(
          (
            await db.query(`SELECT current_user AS role, rolsuper, rolbypassrls
          FROM pg_roles WHERE rolname=current_user`)
          ).rows,
        ).toEqual([{ role: 'cadence_scope', rolsuper: false, rolbypassrls: false }])
        expect((await db.query('SELECT id FROM public.cadence_profiles')).rows).toEqual([{ id: b.first }])
        expect((await db.query('SELECT id FROM public.cadence_meals')).rows).toEqual([{ id: bMeal.id }])
        expect((await db.query('SELECT meal_id FROM public.cadence_meal_history')).rows).toEqual([
          { meal_id: bMeal.id },
        ])
        expect(
          (await db.query('UPDATE public.cadence_profiles SET archived=true WHERE id=$1', [a.first]))
            .rowCount,
        ).toBe(0)
        expect(
          (
            await db.query('UPDATE public.cadence_meals SET deleted=true,version=version+1 WHERE id=$1', [
              aMeal.id,
            ])
          ).rowCount,
        ).toBe(0)
        await expect(
          db.query(
            `INSERT INTO public.cadence_profiles (owner_id,id,origin,name,timezone,color)
          VALUES ($1,$2,'consent','Insertion fictive',$3,$4)`,
            [a.owner, randomUUID(), timezone, color],
          ),
        ).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('row-level security') })
      })
    } finally {
      db.release()
    }
    const reused = await pool.connect()
    try {
      expect(await backend(reused)).toBe(pid)
      expect(
        (
          await reused.query(`SELECT current_user AS role,
        nullif(current_setting('cadence.owner_id',true),'') AS owner`)
        ).rows,
      ).toEqual([{ role: pg.login, owner: null }])
      await asScope(reused, null, async () => {
        expect((await reused.query('SELECT id FROM public.cadence_profiles')).rows).toEqual([])
        expect((await reused.query('SELECT id FROM public.cadence_meals')).rows).toEqual([])
      })
      await asScope(reused, a.owner, async () => {
        expect((await reused.query('SELECT id,archived FROM public.cadence_profiles')).rows).toEqual([
          { id: a.first, archived: false },
        ])
        expect((await reused.query('SELECT id,deleted FROM public.cadence_meals')).rows).toEqual([
          { id: aMeal.id, deleted: false },
        ])
      })
    } finally {
      reused.release()
    }
  })

  it('Journal SELF : opt-in versionné, observations privées, retrait et réactivation sans restauration', async () => {
    const h = await household('journal', true)
    const outsider = await household('journal-outsider')
    const enable: Command = {
      type: 'enableHealthJournal',
      profileId: h.first,
      noticeVersion: healthNoticeVersion,
    }
    const withdraw: Command = { type: 'withdrawHealthJournal', profileId: h.first }
    const observation = {
      date,
      weight: '123456789012,123456789',
      sleep: 433,
      fatigue: 0,
      stress: 10,
      note: 'Note fictive',
    }
    const save = (owner = h.owner, profileId = h.first) =>
      runCommand(owner, {
        type: 'journal',
        entry: { profileId, ...observation },
      })
    const readJournal = (owner = h.owner, options: { profileId?: string; date?: string } = {}) =>
      getWorkspace(owner, { date, healthJournal: true, ...options })
    const initial = await readJournal()
    expect(initial.profiles.map(({ healthJournal }) => healthJournal)).toEqual(['disabled', 'unavailable'])
    expect(initial.journal).toEqual([])
    await expect(save()).rejects.toThrow('Activez le journal')
    await expect(
      runCommand(h.owner, { ...enable, noticeVersion: 'ancienne' } as unknown as Command),
    ).rejects.toThrow('Données invalides')
    await expect(runCommand(h.owner, { ...enable, profileId: h.other })).rejects.toThrow(
      'réservé à votre propre profil',
    )
    await expect(runCommand(outsider.owner, enable)).rejects.toThrow(unavailable)
    await expect(save(h.owner, h.other)).rejects.toThrow('réservé à votre propre profil')
    expect((await exportAccountData(h.owner)).healthConsents).toEqual([])

    const profileExport = await exportProfileData(h.owner, h.first, date, date)
    await runCommand(h.owner, enable)
    await runCommand(h.owner, enable)
    const entry = { profileId: h.first, date }
    for (const fields of [{}, { fatigue: 11 }, { sleep: 1441 }, { note: ' ' }, { pain: 9 }]) {
      await expect(runCommand(h.owner, { type: 'journal', entry: { ...entry, ...fields } })).rejects.toThrow(
        'Données invalides',
      )
    }
    await save()
    await expect(save(outsider.owner)).rejects.toThrow(unavailable)
    expect((await view(h.owner)).journal).toEqual([])
    const enabled = await readJournal()
    expect(enabled.profiles[0]?.healthJournal).toBe('enabled')
    expect(enabled.journal).toEqual([
      {
        ...observation,
        weight: '123456789012.123456789',
        profileId: h.first,
        id: expect.any(String),
        createdAt: expect.any(String),
      },
    ])
    expect(enabled.summary).toEqual(initial.summary)
    expect((await readJournal(h.owner, { profileId: h.other })).journal).toEqual([])
    expect((await readJournal(h.owner, { profileId: h.first, date: tomorrow })).journal).toEqual([])
    expect((await readJournal(outsider.owner, { profileId: h.first })).journal).toEqual([])
    expect(await exportProfileData(h.owner, h.first, date, date)).toEqual(profileExport)
    const backup = await exportAccountData(h.owner)
    expect(backup.healthConsents).toEqual([
      {
        profile_id: h.first,
        id: expect.any(String),
        notice_version: healthNoticeVersion,
        purpose: 'personal_health_journal',
        accepted_at: expect.any(String),
        revoked_at: null,
      },
    ])
    expect(backup.journal).toEqual([
      expect.objectContaining({
        ...observation,
        weight: '123456789012.123456789',
        id: enabled.journal[0]?.id,
        consent_id: backup.healthConsents[0]?.id,
        profile_id: h.first,
        created_at: expect.any(String),
      }),
    ])
    expect((await exportAccountData(outsider.owner)).journal).toEqual([])

    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.first, archived: true })
    expect((await readJournal()).journal).toEqual([])
    await expect(save()).rejects.toThrow('archivé')
    await runCommand(h.owner, withdraw)
    await runCommand(h.owner, withdraw)
    const withdrawn = await exportAccountData(h.owner)
    expect(withdrawn.journal).toEqual([])
    expect(withdrawn.healthConsents).toEqual([
      { ...backup.healthConsents[0], revoked_at: expect.any(String) },
    ])
    expect(
      (await admin.query('SELECT id FROM public.cadence_journal WHERE owner_id=$1', [h.owner])).rows,
    ).toEqual([])
    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.first, archived: false })
    expect((await view(h.owner)).profiles[0]?.healthJournal).toBe('disabled')
    await expect(save()).rejects.toThrow('Activez le journal')
    await runCommand(h.owner, enable)
    expect((await readJournal()).journal).toEqual([])
    expect((await exportAccountData(h.owner)).healthConsents).toHaveLength(2)
    await runCommand(h.owner, { type: 'journal', entry: { ...entry, fatigue: 0 } })
    expect((await readJournal()).journal).toEqual([expect.objectContaining({ fatigue: 0 })])
    await removeProfile(h.owner, h.first, 'Profil A')
    const removed = await exportAccountData(h.owner)
    expect(removed.journal).toEqual([])
    expect(removed.healthConsents).toEqual([])
    expect(removed.profiles.map(({ id }) => id)).toEqual([h.other])
  })

  it('Journal : RLS forcée sous le rôle applicatif, aucun opt-in invité ou démo', async () => {
    const h = await household('journal-rls', true)
    const demo = `test-journal-demo-${randomUUID()}`
    vi.stubEnv('ALLOW_DEMO', 'true')
    try {
      await runCommand(demo, { type: 'demo' })
    } finally {
      vi.unstubAllEnvs()
    }
    const demoView = await view(demo)
    expect(demoView.profiles.map(({ healthJournal }) => healthJournal)).toEqual([
      'unavailable',
      'unavailable',
    ])
    expect(demoView.journal).toEqual([])
    const demoId = demoView.profiles[0]!.id
    await expect(
      runCommand(demo, {
        type: 'enableHealthJournal',
        profileId: demoId,
        noticeVersion: healthNoticeVersion,
      }),
    ).rejects.toThrow('réservé à votre propre profil')
    await expect(
      runCommand(demo, { type: 'journal', entry: { profileId: demoId, date, sleep: 0 } }),
    ).rejects.toThrow('réservé à votre propre profil')
    expect(
      (
        await admin.query(`SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
      WHERE oid IN ('public.cadence_journal'::regclass, 'public.cadence_health_consents'::regclass) ORDER BY relname`)
      ).rows,
    ).toEqual(
      ['cadence_health_consents', 'cadence_journal'].map((relname) => ({
        relname,
        relrowsecurity: true,
        relforcerowsecurity: true,
      })),
    )

    const db = await pool.connect()
    const insertConsent = (owner: string, profileId: string) =>
      db.query(
        `INSERT INTO public.cadence_health_consents
      (owner_id,profile_id,id,notice_version,purpose) VALUES ($1,$2,$3,$4,'personal_health_journal')`,
        [owner, profileId, randomUUID(), healthNoticeVersion],
      )
    const insertObservation = (owner: string, consentId: string) =>
      db.query(
        `INSERT INTO public.cadence_journal
      (owner_id,profile_id,id,consent_id,date,sleep) VALUES ($1,$2,$3,$4,$5,0)`,
        [owner, h.first, randomUUID(), consentId, date],
      )
    try {
      await asScope(db, h.owner, () =>
        expect(insertObservation(h.owner, randomUUID())).rejects.toMatchObject({ code: '23503' }),
      )
      await asScope(db, h.owner, () =>
        expect(insertConsent(h.owner, h.other)).rejects.toMatchObject({ code: '42501' }),
      )
      await asScope(db, demo, () =>
        expect(insertConsent(demo, demoId)).rejects.toMatchObject({ code: '42501' }),
      )
    } finally {
      db.release()
    }
    await runCommand(h.owner, {
      type: 'enableHealthJournal',
      profileId: h.first,
      noticeVersion: healthNoticeVersion,
    })
    await runCommand(h.owner, { type: 'journal', entry: { profileId: h.first, date, stress: 2 } })
    const scoped = await pool.connect()
    try {
      const consentId = await asScope(scoped, h.owner, async () => {
        expect((await scoped.query('SELECT stress FROM public.cadence_journal')).rows).toEqual([
          { stress: 2 },
        ])
        const { rows } = await scoped.query<{ id: string }>('SELECT id FROM public.cadence_health_consents')
        return rows[0]!.id
      })
      for (const owner of [demo, null])
        await asScope(scoped, owner, async () => {
          expect((await scoped.query('SELECT * FROM public.cadence_health_consents')).rows).toEqual([])
          expect((await scoped.query('DELETE FROM public.cadence_journal RETURNING id')).rows).toEqual([])
          expect((await scoped.query('SELECT * FROM public.cadence_journal')).rows).toEqual([])
        })
      await asScope(scoped, h.owner, () =>
        expect(
          scoped.query(
            `UPDATE public.cadence_health_consents
        SET revoked_at=clock_timestamp() WHERE id=$1`,
            [consentId],
          ),
        ).rejects.toMatchObject({ code: '23503' }),
      )
    } finally {
      scoped.release()
    }
  })

  it('T04 : une destination inconnue, étrangère ou archivée ne laisse aucun lot ni clé', async () => {
    const h = await household('atomic', true)
    const outsider = await household('atomic-outsider')
    await confirm(h.owner, draftFor(h.portions.slice(0, 1)), 'source')
    const source = await mealFor(h.owner, h.first)
    const before = await counts(h.owner)
    expect(before).toEqual({ groups: 1, meals: 1, history: 1, keys: 1 })
    const copy = (profileId: string) =>
      draftFor([h.portions[0]!, { profileId, lines: h.lines('150') }], {
        date: tomorrow,
        source: { id: source.id, version: source.version },
        repeat: { count: 2, days: 1 },
      })
    const key = 'copy-atomic'
    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.other, archived: true })
    for (const profileId of [randomUUID(), outsider.first, h.other]) {
      const draft = copy(profileId)
      expect(await preview(h.owner, draft)).toMatchObject({ conflicts: [invalidGuest] })
      await expect(confirm(h.owner, draft, key)).rejects.toMatchObject({ message: invalidGuest })
      expect(await counts(h.owner)).toEqual(before)
    }
    expect(await mealFor(h.owner, h.first)).toEqual(source)
    expect((await view(outsider.owner)).meals).toEqual([])
    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.other, archived: false })
    expect(await confirm(h.owner, copy(h.other), key)).toHaveProperty('groupId', expect.any(String))
    expect(await counts(h.owner)).toEqual({ groups: 2, meals: 5, history: 5, keys: 2 })
  })

  it('Saisie directe : une portion unique, sans doublon ni consommation future ou collective', async () => {
    const h = await household('quick', true)
    const draft = draftFor(h.portions.slice(0, 1), { date: '2020-03-28' })
    const save = (value: Draft) =>
      runCommand(h.owner, { type: 'plan', consumed: true, key: 'direct', draft: value })
    await expect(save({ ...draft, date: '2099-01-02' })).rejects.toThrow('Un repas à venir')
    await expect(save({ ...draft, portions: h.portions })).rejects.toThrow('un seul profil')
    await expect(save({ ...draft, repeat: { count: 2, days: 1 } })).rejects.toThrow('un seul repas')
    await save(draft)
    await save(draft)
    await expect(confirm(h.owner, draft, 'direct')).rejects.toThrow('Cette clé')
    expect(await counts(h.owner)).toEqual({ groups: 1, meals: 1, history: 1, keys: 1 })
    const saved = await getWorkspace(h.owner, { date: draft.date, profileId: h.first })
    expect(saved.meals).toMatchObject([{ status: 'done', actual: draft.portions[0]!.lines }])
    expect(saved.summary?.projected).toEqual(saved.summary?.actual)
  })

  it('T05 : deux confirmations réellement concurrentes d’une copie retournent le même lot', async () => {
    const h = await household('retry', true)
    await confirm(h.owner, draftFor(h.portions.slice(0, 1)), 'source')
    const source = await mealFor(h.owner, h.first)
    const draft = draftFor(h.portions, { date: tomorrow, source: { id: source.id, version: source.version } })
    expect(await preview(h.owner, draft)).toMatchObject({ conflicts: [] })
    await admin.query('BEGIN')
    await admin.query('SELECT 1 FROM public.cadence_households WHERE owner_id=$1 FOR UPDATE', [h.owner])
    const result = Promise.allSettled([confirm(h.owner, draft, 'copy'), confirm(h.owner, draft, 'copy')])
    let waiting = 0
    try {
      const deadline = performance.now() + 2_000
      // Observer les deux attentes, sans supposer qu'un délai arbitraire crée le chevauchement.
      while (performance.now() < deadline) {
        await admin.query('SELECT pg_stat_clear_snapshot()')
        const { rows } = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock'`,
          [pg.login],
        )
        waiting = rows[0]!.n
        if (waiting === 2) break
        await pause(10)
      }
    } finally {
      await admin.query('ROLLBACK')
      await result
    }
    expect(waiting, 'les deux connexions doivent avoir attendu le verrou').toBe(2)
    const [left, right] = await result
    expect(left).toMatchObject({ status: 'fulfilled', value: { groupId: expect.any(String) } })
    if (left.status !== 'fulfilled') throw left.reason
    const groupId = left.value.groupId
    expect(right).toMatchObject({ status: 'fulfilled', value: { groupId } })
    const saved = await getWorkspace(h.owner, { date: tomorrow })
    expect(saved.meals).toHaveLength(2)
    expect(saved.meals.map((m) => ({ profileId: m.profileId, lines: m.plan }))).toEqual(
      expect.arrayContaining(h.portions),
    )
    expect(new Set(saved.meals.map((m) => m.groupId))).toEqual(new Set([groupId]))
    await expect(confirm(h.owner, { ...draft, name: 'Contenu différent' }, 'copy')).rejects.toMatchObject({
      message: 'Cette clé a déjà servi pour un autre lot. Créez un nouvel aperçu.',
    })
    expect(await counts(h.owner)).toEqual({ groups: 2, meals: 3, history: 3, keys: 2 })
    expect(await getWorkspace(h.owner, { date: tomorrow })).toEqual(saved)
  })

  it('T06 : une modification de la source invalide l’aperçu sans écrire ; un nouvel aperçu confirme', async () => {
    const h = await household('stale', true)
    await confirm(h.owner, draftFor(h.portions.slice(0, 1)), 'source')
    const source = await mealFor(h.owner, h.first)
    const draft = draftFor([h.portions[1]!], {
      date: tomorrow,
      source: { id: source.id, version: source.version },
    })
    expect(await preview(h.owner, draft)).toMatchObject({ conflicts: [] })
    await runCommand(h.owner, {
      type: 'actual',
      id: source.id,
      version: source.version,
      status: 'partial',
      lines: h.lines('70'),
    })
    const changed = await mealFor(h.owner, h.first)
    expect(changed).toMatchObject({ version: source.version + 1, actual: h.lines('70'), plan: source.plan })
    const before = await counts(h.owner)
    await expect(confirm(h.owner, draft, 'stale-copy')).rejects.toMatchObject({ message: stale })
    expect(await preview(h.owner, draft)).toMatchObject({ conflicts: [stale] })
    expect(await counts(h.owner)).toEqual(before)
    expect((await getWorkspace(h.owner, { date: tomorrow })).meals).toEqual([])
    expect(await mealFor(h.owner, h.first)).toEqual(changed)
    const refreshed = { ...draft, source: { id: changed.id, version: changed.version } }
    expect(await preview(h.owner, refreshed)).toMatchObject({ conflicts: [] })
    const { groupId } = await confirm(h.owner, refreshed, 'fresh-copy')
    expect((await getWorkspace(h.owner, { date: tomorrow })).meals).toEqual([
      expect.objectContaining({ groupId, profileId: h.other, status: 'planned', plan: h.lines('150') }),
    ])
  })

  it('T13/T21 : sept jours civils, instantanés historiques et retrait de la tendance après correction', async () => {
    const h = await household('weekly', true)
    const end = '2026-03-31'
    const targets = { kcal: { low: '100' }, protein: { low: '10' }, carbs: { low: '20' } }
    await runCommand(h.owner, {
      type: 'targets',
      date: '2026-03-18',
      profileId: h.first,
      targets,
      restrictions: [],
    })
    const close = (day: string, closed = true) =>
      runCommand(h.owner, { type: 'close', date: day, profileId: h.first, closed, skipOpen: false })
    const record = async (day: string, quantity: string) => {
      await confirm(h.owner, draftFor(h.portions.slice(0, 1), { date: day }), day)
      const meal = (await getWorkspace(h.owner, { date: day })).meals.find((m) => m.profileId === h.first)!
      await runCommand(h.owner, {
        type: 'actual',
        id: meal.id,
        version: meal.version,
        status: 'partial',
        lines: h.lines(quantity),
      })
      await close(day)
      return { id: meal.id, version: meal.version + 1, day }
    }
    await record('2026-03-24', '100')
    const corrections = [await record('2026-03-25', '80'), await record('2026-03-26', '80')]
    await record('2026-03-27', '80')
    const analysis = async () =>
      (await getWorkspace(h.owner, { date: end, profileId: h.first, from: date, to: date })).analysis!
    const insufficient = await analysis()
    expect(insufficient.current).toMatchObject({
      from: '2026-03-25',
      to: end,
      eligibleDays: 3,
      averageScore: 80,
      nutrients: { protein: { eligibleDays: 3, average: '8', averageTarget: { low: '10' } } },
    })
    expect(insufficient.current.days.map(({ date }) => date)).toEqual([
      '2026-03-25',
      '2026-03-26',
      '2026-03-27',
    ])
    expect(insufficient.current.warnings.filter(({ nutrient }) => nutrient === 'protein')).toEqual([
      { nutrient: 'protein', kind: 'insufficient-data' },
    ])
    expect(insufficient.previous).toMatchObject({
      from: '2026-03-18',
      to: '2026-03-24',
      eligibleDays: 1,
      averageScore: 100,
    })
    await record('2026-03-29', '80')
    await record('2026-03-30', '100')
    expect((await analysis()).current).toMatchObject({ eligibleDays: 5, averageScore: 84 })
    expect((await analysis()).current.warnings).toContainEqual({ nutrient: 'protein', kind: 'below-target' })

    await runCommand(h.owner, {
      type: 'targets',
      date: end,
      profileId: h.first,
      targets: { protein: { low: '50' } },
      restrictions: [],
    })
    expect((await analysis()).current.nutrients.protein.averageTarget).toEqual({ low: '10' })
    for (const { day, id, version } of corrections) {
      await close(day, false)
      await runCommand(h.owner, { type: 'actual', id, version, status: 'done', lines: h.lines('100') })
      await close(day)
    }
    const corrected = (await analysis()).current
    expect(corrected).toMatchObject({
      eligibleDays: 5,
      averageScore: 92,
      nutrients: { protein: { average: '9.2' } },
    })
    expect(corrected.warnings.some(({ nutrient }) => nutrient === 'protein')).toBe(false)
    const other = (await getWorkspace(h.owner, { date: end, profileId: h.other })).analysis!
    expect(other.profileId).toBe(h.other)
    expect(other.current).toMatchObject({
      eligibleDays: 0,
      averageScore: null,
      nutrients: { protein: { average: null } },
    })
  })

  it('T19 : filtrage des aliments, recettes et portions favorites ; aperçu et confirmation pour un seul profil', async () => {
    const h = await household('suggestions', true)
    await confirm(h.owner, draftFor(h.portions))
    const firstView = () => getWorkspace(h.owner, { date, profileId: h.first })
    const secondView = () => getWorkspace(h.owner, { date, profileId: h.other })
    const originalSecond = await secondView()
    expect((await firstView()).analysis?.suggestions).toEqual({ kind: 'unknown' })
    const targets = { protein: { low: '40' }, kcal: { high: '250' }, carbs: { high: '70' } }
    const settings = (date: string, restrictions: string[]) =>
      runCommand(h.owner, {
        type: 'targets',
        profileId: h.first,
        date,
        restrictions,
        targets,
      })
    await settings(date, ['Làctose'])
    const addFood = async (name: string, allergens: Food['allergens'], values = food.values) => {
      await runCommand(h.owner, { type: 'food', food: { ...food, name, allergens, values } })
      return (await view(h.owner)).foods.find((f) => f.name === name)!.id
    }
    const incompatible = await addFood('Poudre fictive', ['Produits laitiers'])
    const unknown = await addFood('Graine inconnue', null)
    const ambiguous = await addFood('Extrait inconnu', ['Origine indéterminée'])
    await addFood('Boisson incomplète', [], { protein: '40' })
    await addFood('Pâte concentrée', [], { ...food.values, kcal: '200', protein: '40' })
    for (const [name, ref] of [
      ['Bol incompatible', incompatible],
      ['Bol inconnu', unknown],
      ['Bol vérifié', h.ingredient],
    ] as const) {
      await runCommand(h.owner, {
        type: 'recipe',
        recipe: { name, servings: '2', instructions: '', lines: grams(ref, '100') },
      })
    }
    await runCommand(h.owner, {
      type: 'favorite',
      favorite: {
        name: 'Portion habituelle',
        lines: h.lines('10'),
        presets: { [h.first]: h.lines('130'), [h.other]: h.lines('400') },
      },
    })
    await runCommand(h.owner, {
      type: 'favorite',
      favorite: {
        name: 'Portion incompatible',
        lines: h.lines('100'),
        presets: { [h.first]: grams(incompatible, '140') },
      },
    })
    const before = await firstView()
    const suggestions = before.analysis?.suggestions
    expect(suggestions?.kind).toBe('available')
    if (suggestions?.kind !== 'available') throw new Error('Suggestion admissible manquante.')
    expect(suggestions.items.map(({ name }) => name)).toEqual([
      'Portion habituelle',
      food.name,
      'Bol vérifié',
    ])
    const item = suggestions.items[0]!
    expect(item.lines).toEqual(h.lines('130'))
    const next = () => getWorkspace(h.owner, { date: tomorrow, profileId: h.first })
    expect((await next()).analysis?.suggestions).toEqual({ kind: 'unknown' })
    await confirm(h.owner, draftFor(h.portions.slice(0, 1), { date: tomorrow }), 'suite')
    expect((await next()).analysis?.suggestions.kind).toBe('available')
    await settings(tomorrow, [])
    const staleDraft = draftFor([{ profileId: h.first, lines: grams(ambiguous, '100') }], {
      date: tomorrow,
      time: '16:00',
      name: 'Extrait inconnu',
      mode: 'suggestion',
    })
    expect((await preview(h.owner, staleDraft)).conflicts).toEqual([])
    await settings(tomorrow, ['Lactose'])
    await expect(confirm(h.owner, staleDraft, 'suggestion-perimee')).rejects.toThrow('Composition à vérifier')
    expect((await next()).meals).toHaveLength(1)
    await settings(tomorrow, ['restriction inconnue'])
    expect((await next()).analysis?.suggestions).toEqual({ kind: 'no-candidate' })
    expect((await firstView()).analysis?.suggestions).toEqual(suggestions)

    for (const ref of [incompatible, unknown]) {
      const blocked = draftFor([{ profileId: h.first, lines: grams(ref, '100') }], { time: '16:00' })
      expect((await preview(h.owner, blocked)).conflicts).toHaveLength(1)
    }
    const draft = draftFor([{ profileId: h.first, lines: item.lines }], {
      time: '16:00',
      name: item.name,
      mode: 'suggestion',
    })
    await expect(confirm(h.owner, { ...draft, portions: h.portions }, 'suggestion-deux')).rejects.toThrow(
      'Données invalides',
    )
    expect(await preview(h.owner, draft)).toMatchObject({
      conflicts: [],
      totals: [{ profileId: h.first, total: item.total }],
    })
    expect((await firstView()).meals).toEqual(before.meals)
    await confirm(h.owner, draft, 'suggestion')
    expect((await firstView()).summary?.projected.values.protein).toBe('23')
    const afterSecond = await secondView()
    expect(afterSecond.summary).toEqual(originalSecond.summary)
    expect(afterSecond.meals.filter((meal) => meal.profileId === h.other)).toEqual(
      originalSecond.meals.filter((meal) => meal.profileId === h.other),
    )
  })

  it('T10 : dîner partagé, portions indépendantes, bilans distincts et courses consolidées', async () => {
    const h = await household('dinner', true)
    const { groupId } = await confirm(h.owner, draftFor(h.portions))
    const a = await mealFor(h.owner, h.first)
    const b = await mealFor(h.owner, h.other)
    expect(a).toMatchObject({ groupId, plan: h.lines('100'), actual: [], status: 'planned' })
    expect(b).toMatchObject({ groupId, plan: h.lines('150'), actual: [], status: 'planned' })
    expect(a.id).not.toBe(b.id)
    const planned = (await view(h.owner)).shopping
    expect(planned).toEqual([expect.objectContaining({ key: h.ingredient, quantity: '250', unit: 'g' })])
    expect(planned[0]?.contributions.map((c) => c.quantity).sort()).toEqual(['100', '150'])
    await confirm(
      h.owner,
      draftFor([{ profileId: h.first, lines: h.lines('30') }], { time: '12:00' }),
      'lunch',
    )
    const lunch = (await view(h.owner)).meals.find((m) => m.time === '12:00')!
    await runCommand(h.owner, {
      type: 'actual',
      id: a.id,
      version: a.version,
      status: 'partial',
      lines: h.lines('70'),
    })
    await runCommand(h.owner, {
      type: 'actual',
      id: lunch.id,
      version: lunch.version,
      status: 'skipped',
      lines: [],
    })
    expect(await mealFor(h.owner, h.other)).toEqual(b)
    expect((await view(h.owner)).shopping).toEqual([
      expect.objectContaining({ key: h.ingredient, quantity: '150' }),
    ])
    await runCommand(h.owner, {
      type: 'actual',
      id: b.id,
      version: b.version,
      status: 'done',
      lines: h.lines('120'),
    })
    const [va, vb] = await Promise.all(
      [h.first, h.other].map((profileId) => getWorkspace(h.owner, { date, profileId })),
    )
    expect(va?.summary).toMatchObject({
      actual: { values: { kcal: '70', protein: '7', carbs: '14' } },
      projected: { values: { kcal: '70', protein: '7', carbs: '14' } },
    })
    expect(va?.summary?.remaining).toEqual({ values: {}, incomplete: [] })
    expect(vb?.summary).toMatchObject({
      actual: { values: { kcal: '120', protein: '12' } },
      projected: { values: { kcal: '120' } },
    })
    const meals = (await view(h.owner)).meals
    expect(meals.find((m) => m.id === lunch.id)).toMatchObject({
      status: 'skipped',
      plan: h.lines('30'),
      actual: [],
    })
    expect(meals.find((m) => m.id === a.id)).toMatchObject({
      status: 'partial',
      plan: h.lines('100'),
      actual: h.lines('70'),
    })
    expect(meals.find((m) => m.id === b.id)).toMatchObject({
      status: 'done',
      plan: h.lines('150'),
      actual: h.lines('120'),
    })
    expect((await view(h.owner)).shopping).toEqual([])
    expect((await getWorkspace(h.owner, { date, original: true })).shopping).toEqual([
      expect.objectContaining({ key: h.ingredient, quantity: '280' }),
    ])
    const consumed = meals.find((m) => m.id === a.id)!
    const sibling = meals.find((m) => m.id === b.id)!
    await runCommand(h.owner, { type: 'deleteMeal', id: consumed.id, version: consumed.version })
    expect((await view(h.owner)).meals).toEqual(
      [lunch.id, sibling.id].map((id) => meals.find((m) => m.id === id)),
    )
    expect((await getWorkspace(h.owner, { date, original: true })).shopping).toEqual([
      expect.objectContaining({ key: h.ingredient, quantity: '180' }),
    ])
  })

  it('T20 : deux recalculs persistants, réservation concurrente exacte et aucun achat pour un reste', async () => {
    const h = await household('leftover-shopping', true)
    await runCommand(h.owner, {
      type: 'recipe',
      recipe: { name: 'Riz cuisiné fictif', servings: '3', instructions: '', lines: h.lines('300') },
    })
    const [recipe] = (await view(h.owner)).recipes
    const recipeParts = (quantity: string): Line[] => [
      { kind: 'recipe', ref: recipe!.id, unit: 'part', quantity },
    ]
    await confirm(h.owner, draftFor([{ profileId: h.first, lines: recipeParts('2') }]))
    const source = await mealFor(h.owner, h.first)
    const record = (version: number, quantity: string) =>
      runCommand(h.owner, {
        type: 'actual',
        id: source.id,
        version,
        status: 'partial',
        lines: recipeParts(quantity),
      })
    const declare = {
      type: 'declareLeftover',
      id: source.id,
      version: 2,
      parts: '1,3',
      preparedOn: date,
    } as const
    await expect(runCommand(h.owner, { ...declare, version: 1 })).rejects.toThrow('à partir du réel')
    await record(1, '0.8')
    await runCommand(h.owner, declare)
    await expect(runCommand(h.owner, declare)).rejects.toThrow('déjà été déclaré')
    await record(2, '0.5') // Corriger la portion d'origine ne réécrit pas le lot cuisiné.
    const [batch] = (await view(h.owner)).leftovers
    expect(batch).toMatchObject({ totalParts: '1.3', availableParts: '1.3', preparedOn: date })
    await confirm(
      h.owner,
      draftFor(
        [
          { profileId: h.first, lines: h.lines('30') },
          { profileId: h.other, lines: h.lines('55') },
        ],
        { date: tomorrow, time: '12:00' },
      ),
      'achats',
    )
    await runCommand(h.owner, { type: 'shopping', key: h.ingredient, checked: true, stock: '5' })
    const shop = (original = false) => getWorkspace(h.owner, { date: tomorrow, original })
    const before = (await shop()).shopping
    expect(before).toEqual([
      expect.objectContaining({ key: h.ingredient, quantity: '80', checked: true, stock: '5' }),
    ])
    const countsBefore = await counts(h.owner)
    const commands = [h.first, h.other].map(
      (profileId, i) =>
        ({
          type: 'planLeftover',
          batchId: batch!.id,
          profileId,
          date: tomorrow,
          time: '19:00',
          parts: '0.8',
          key: `reste-${i}`,
        }) as const,
    )
    const results = await Promise.allSettled(commands.map((cmd) => runCommand(h.owner, cmd)))
    const winner = results.findIndex((r) => r.status === 'fulfilled')
    expect(winner).toBeGreaterThanOrEqual(0)
    expect(results[1 - winner]).toMatchObject({
      status: 'rejected',
      reason: { message: expect.stringContaining('Stock insuffisant') },
    })
    expect(await counts(h.owner)).toEqual({
      groups: countsBefore.groups + 1,
      meals: countsBefore.meals + 1,
      history: countsBefore.history + 1,
      keys: countsBefore.keys + 1,
    })
    await expect(runCommand(h.owner, commands[winner]!)).resolves.toMatchObject({
      message: 'Ce reste a déjà été planifié.',
    })
    for (const original of [false, true]) {
      for (let recalculation = 0; recalculation < 2; recalculation++) {
        const result = await shop(original)
        expect(result.shopping).toEqual(before)
        expect(result.leftovers).toEqual([expect.objectContaining({ id: batch!.id, availableParts: '0.5' })])
      }
    }
    const allocation = (await shop()).meals.find((meal) => meal.leftover)!
    expect(allocation).toMatchObject({
      profileId: commands[winner]!.profileId,
      plan: h.lines('64'),
      actual: [],
      leftover: { batchId: batch!.id, parts: '0.8', consumedParts: '0' },
    })
    await runCommand(h.owner, {
      type: 'consumeLeftover',
      id: allocation.id,
      version: allocation.version,
      parts: '0.8',
    })
    const consumer = await getWorkspace(h.owner, { date: tomorrow, profileId: allocation.profileId })
    const nonConsumer = await getWorkspace(h.owner, {
      date: tomorrow,
      profileId: commands[1 - winner]!.profileId,
    })
    expect(consumer.summary?.actual.values.kcal).toBe('64')
    expect(nonConsumer.summary?.actual.values).toEqual({})
    expect((await shop(true)).shopping).toEqual(before)
    expect((await shop()).leftovers[0]?.availableParts).toBe('0.5')
    const snapshot = await exportAccountData(h.owner)
    expect(snapshot.leftoverBatches).toEqual([
      expect.objectContaining({ id: batch!.id, ingredients: h.lines('80'), available_parts: '0.5' }),
    ])
    expect(snapshot.meals.find((meal) => meal.id === allocation.id)).toMatchObject({
      leftover_parts: '0.8',
      leftover_consumed_parts: '0.8',
    })
    expect(
      JSON.stringify(await exportProfileData(h.owner, allocation.profileId, tomorrow, tomorrow)),
    ).not.toContain(batch!.id)
    const files = unzipSync(
      await buildExport({ scope: 'account', options: { scope: 'account', separator: ',' }, data: snapshot }),
    )
    expect(strFromU8(files['leftover_batches.csv']!)).toContain(batch!.id)
    expect(JSON.parse(strFromU8(files['data.json']!)).leftoverBatches).toEqual([
      expect.objectContaining({ id: batch!.id, available_parts: '0.5', ingredients: h.lines('80') }),
    ])
  })

  it('Restes : libération exacte du non-consommé (partiel, retrait, annulation, clôture, suppression de profil)', async () => {
    const h = await household('leftover-release', true)
    await confirm(h.owner, draftFor([{ profileId: h.first, lines: h.lines('100') }]))
    const source = await mealFor(h.owner, h.first)
    await runCommand(h.owner, {
      type: 'actual',
      id: source.id,
      version: 1,
      status: 'done',
      lines: h.lines('100'),
    })
    await runCommand(h.owner, {
      type: 'declareLeftover',
      id: source.id,
      version: 2,
      parts: '1.000000001',
      preparedOn: tomorrow,
    })
    const next = () => getWorkspace(h.owner, { date: tomorrow, profileId: h.other })
    const [batch] = (await next()).leftovers
    const available = async () => (await next()).leftovers[0]?.availableParts
    const spec = {
      type: 'planLeftover',
      batchId: batch!.id,
      profileId: h.other,
      date: tomorrow,
      time: '12:00',
      parts: '0.6',
    } as const
    await expect(runCommand(h.owner, { ...spec, date, key: 'too-early' })).rejects.toThrow(
      'date à partir de la préparation',
    )
    await expect(runCommand(h.owner, { ...spec, parts: '1.000000002', key: 'too-big' })).rejects.toThrow(
      'Stock insuffisant',
    )
    expect(await available()).toBe('1.000000001')
    const reserve = async (key: string, time: string = spec.time) => {
      const { groupId } = await runCommand(h.owner, { ...spec, time, key })
      return (await next()).meals.find((meal) => meal.groupId === groupId)!
    }
    const used = await reserve('partial')
    const ref = { id: used.id, version: used.version }
    await expect(runCommand(h.owner, { type: 'reschedule', ...ref, date, time: '12:00' })).rejects.toThrow(
      'date à partir de la préparation',
    )
    await expect(
      runCommand(h.owner, { type: 'actual', ...ref, status: 'done', lines: h.lines('500') }),
    ).rejects.toThrow('en parts')
    await expect(
      runCommand(h.owner, { type: 'consumeLeftover', ...ref, parts: '0.600000001' }),
    ).rejects.toThrow('dépasser')
    expect(await available()).toBe('0.400000001')
    await runCommand(h.owner, { type: 'consumeLeftover', ...ref, parts: '0,4' })
    expect((await next()).meals[0]).toMatchObject({
      status: 'partial',
      plan: h.lines('60'),
      actual: h.lines('40'),
    })
    expect(await available()).toBe('0.600000001')
    await expect(
      runCommand(h.owner, { type: 'consumeLeftover', ...ref, version: 2, parts: '0' }),
    ).rejects.toThrow('déjà été traité')
    await runCommand(h.owner, { type: 'deleteMeal', ...ref, version: 2 })
    expect(await available()).toBe('0.600000001')
    const undone = await reserve('undo')
    expect(await available()).toBe('0.000000001')
    await runCommand(h.owner, { type: 'undo', groupId: undone.groupId })
    expect(await available()).toBe('0.600000001')
    const deleted = await reserve('delete')
    await runCommand(h.owner, { type: 'deleteMeal', id: deleted.id, version: deleted.version })
    expect(await available()).toBe('0.600000001')
    const closedMeal = await reserve('close')
    const close = { type: 'close', profileId: h.other, date: tomorrow, closed: true, skipOpen: true } as const
    await runCommand(h.owner, close)
    expect((await next()).meals.find((meal) => meal.id === closedMeal.id)?.status).toBe('skipped')
    expect(await available()).toBe('0.600000001')
    await expect(runCommand(h.owner, { ...spec, key: 'closed' })).rejects.toThrow(closed)
    await runCommand(h.owner, { ...close, closed: false })
    const ignored = await reserve('ignore', '12:30')
    await runCommand(h.owner, {
      type: 'consumeLeftover',
      id: ignored.id,
      version: ignored.version,
      parts: '0',
    })
    expect(await available()).toBe('0.600000001')
    await reserve('profil', '13:00')
    await removeProfile(h.owner, h.other, 'Profil B')
    expect(await available()).toBe('0.600000001')
    await removeProfile(h.owner, h.first, 'Profil A')
    expect((await next()).leftovers[0]).toMatchObject({ sourceMealId: null, availableParts: '0.600000001' })
  })

  it('Restes : restrictions, identité du foyer, RLS et contrainte SQL de stock non négatif', async () => {
    const h = await household('leftover-private', true)
    const outsider = await household('leftover-outsider')
    await confirm(h.owner, draftFor([{ profileId: h.first, lines: h.lines('100') }]))
    const meal = await mealFor(h.owner, h.first)
    await runCommand(h.owner, {
      type: 'actual',
      id: meal.id,
      version: 1,
      status: 'done',
      lines: h.lines('100'),
    })
    await runCommand(h.owner, { type: 'declareLeftover', id: meal.id, version: 2, parts: '1' })
    const [batch] = (await view(h.owner)).leftovers
    const spec = {
      type: 'planLeftover',
      batchId: batch!.id,
      profileId: h.other,
      date: tomorrow,
      time: '12:00',
      parts: '1',
      key: 'one',
    } as const
    expect((await view(outsider.owner)).leftovers).toEqual([])
    await expect(runCommand(outsider.owner, { ...spec, profileId: outsider.first })).rejects.toThrow(
      unavailable,
    )
    await expect(runCommand(h.owner, { ...spec, profileId: outsider.first })).rejects.toThrow(invalidGuest)
    await runCommand(h.owner, {
      type: 'targets',
      profileId: h.other,
      date: tomorrow,
      targets: {},
      restrictions: ['fiction'],
    })
    await expect(runCommand(h.owner, spec)).rejects.toThrow('Restriction stricte non reconnue')
    await runCommand(h.owner, {
      type: 'targets',
      profileId: h.other,
      date: tomorrow,
      targets: {},
      restrictions: [],
    })
    const prior = await counts(h.owner)
    // Provoquer un échec d'insertion après le débit, dans la base de test uniquement.
    await admin.query(`ALTER TABLE public.cadence_meals ADD CONSTRAINT fixture_leftover_failure
      CHECK (leftover_batch_id IS NULL OR time <> '23:59')`)
    try {
      await expect(runCommand(h.owner, { ...spec, time: '23:59' })).rejects.toThrow('Opération indisponible')
    } finally {
      await admin.query('ALTER TABLE public.cadence_meals DROP CONSTRAINT fixture_leftover_failure')
    }
    expect(await counts(h.owner)).toEqual(prior)
    expect((await view(h.owner)).leftovers).toEqual([
      expect.objectContaining({ availableParts: '1', preparedOn: null }),
    ])
    const db = await pool.connect()
    try {
      for (const owner of [null, outsider.owner]) {
        await asScope(db, owner, async () => {
          expect(await db.query('SELECT id FROM public.cadence_leftover_batches')).toMatchObject({
            rowCount: 0,
          })
          expect(
            await db.query('UPDATE public.cadence_leftover_batches SET available_parts=0 WHERE id=$1', [
              batch!.id,
            ]),
          ).toMatchObject({ rowCount: 0 })
        })
      }
      await asScope(db, h.owner, () =>
        expect(
          db.query('UPDATE public.cadence_leftover_batches SET available_parts=-0.000000001 WHERE id=$1', [
            batch!.id,
          ]),
        ).rejects.toMatchObject({ code: '23514' }),
      )
      await asScope(db, h.owner, () =>
        expect(
          db.query("UPDATE public.cadence_leftover_batches SET ingredients='[]'::jsonb WHERE id=$1", [
            batch!.id,
          ]),
        ).rejects.toMatchObject({ code: '42501' }),
      )
    } finally {
      db.release()
    }
  })

  it('T07 : révisions d’aliment et de poids après clôture, sans changement du repas, des cibles ni de la note', async () => {
    const h = await household('history')
    await runCommand(h.owner, {
      type: 'enableHealthJournal',
      profileId: h.first,
      noticeVersion: healthNoticeVersion,
    })
    const weigh = (weight: string) =>
      runCommand(h.owner, { type: 'journal', entry: { profileId: h.first, date, weight } })
    await weigh('64')
    const targets = { kcal: { low: '70' }, protein: { low: '7' }, carbs: { low: '14' } }
    const setTargets = (next: typeof targets) =>
      runCommand(h.owner, {
        type: 'targets',
        date,
        profileId: h.first,
        targets: next,
        restrictions: [],
      })
    await setTargets(targets)
    await confirm(h.owner, draftFor(h.portions.slice(0, 1)))
    const meal = await mealFor(h.owner, h.first)
    await runCommand(h.owner, {
      type: 'actual',
      id: meal.id,
      version: meal.version,
      status: 'partial',
      lines: h.lines('70'),
    })
    await runCommand(h.owner, { type: 'close', date, profileId: h.first, closed: true, skipOpen: false })
    const before = await exportProfileData(h.owner, h.first, date, date)
    expect(before.meals).toEqual([
      expect.objectContaining({
        status: 'partial',
        plan: expect.objectContaining({ values: expect.objectContaining({ kcal: '100' }) }),
        actual: expect.objectContaining({ values: expect.objectContaining({ kcal: '70' }) }),
      }),
    ])
    expect(before.summaries).toEqual([
      expect.objectContaining({ closed: true, targets, score: 100, coverage: 100 }),
    ])
    const history = (await exportAccountData(h.owner)).mealHistory
    expect(history).toEqual([
      expect.objectContaining({
        meal_id: meal.id,
        version: 1,
        status: 'planned',
        actual: [],
        deleted: false,
      }),
      expect.objectContaining({
        meal_id: meal.id,
        version: 2,
        status: 'partial',
        actual: h.lines('70'),
        deleted: false,
      }),
    ])
    await expect(
      runCommand(h.owner, { type: 'actual', id: meal.id, version: 2, status: 'done', lines: h.lines('100') }),
    ).rejects.toMatchObject({ message: closed })
    await runCommand(h.owner, {
      type: 'reviseFood',
      id: h.ingredient,
      expectedVersion: 1,
      food: { ...food, name: 'Riz fictif corrigé', values: { ...food.values, kcal: '250' } },
    })
    await weigh('66')
    const next = { kcal: { low: '140' }, protein: { low: '14' }, carbs: { low: '28' } }
    await setTargets(next)
    const revised = await view(h.owner)
    expect(revised.profiles[0]?.targets).toEqual(next)
    expect(revised.foods).toHaveLength(2)
    expect(revised.foods.find(({ id }) => id === h.ingredient)).toMatchObject({
      ...food,
      status: 'superseded',
      version: 1,
    })
    const active = revised.foods.find((f) => f.status === 'active')!
    expect(active).toMatchObject({ familyId: h.ingredient, version: 2, values: { kcal: '250' } })
    expect(active.id).not.toBe(h.ingredient)
    expect(revised.meals[0]).toMatchObject({ plan: h.lines('100'), actual: h.lines('70'), version: 2 })
    expect(revised.journal).toEqual([])
    expect(
      (await getWorkspace(h.owner, { date, healthJournal: true })).journal
        .map((entry) => entry.weight)
        .sort(),
    ).toEqual(['64', '66'])
    expect(revised.summary).not.toBeNull()
    expect([{ ...revised.summary, profileId: 'P1' }]).toEqual(before.summaries)
    expect(await exportProfileData(h.owner, h.first, date, date)).toEqual(before)
    const account = await exportAccountData(h.owner)
    expect(account.mealHistory).toEqual(history)
    expect(account.dayHistory).toEqual([
      expect.objectContaining({
        profile_id: h.first,
        date,
        version: 1,
        closed: true,
        summary: revised.summary,
      }),
    ])
    const zip = unzipSync(
      await buildExport({ scope: 'account', options: { scope: 'account', separator: ',' }, data: account }),
    )
    const exported = JSON.parse(strFromU8(zip['data.json']!))
    expect(exported).toMatchObject({
      schemaVersion: 3,
      foods: account.foods.map(({ created_at: _createdAt, ...row }) => ({
        ...row,
        created_at: expect.stringMatching(/Z$/),
      })),
    })
    expect(strFromU8(zip['foods.csv']!)).toContain('id,family_id,version,status,detail,created_at')
    const fresh = draftFor([{ profileId: h.first, lines: grams(active.id, '100') }], { date: tomorrow })
    expect(await confirm(h.owner, fresh, 'fresh')).toMatchObject({
      totals: [{ total: { values: { kcal: '250' } } }],
    })
  })

  it('Fiches privées : mutations concurrentes sérialisées, archive courante uniquement, aucun écrasement', async () => {
    const h = await household('food-race')
    const outsider = await household('food-race-other')
    const revise = { type: 'reviseFood', id: h.ingredient, expectedVersion: 1, food } as const
    const archive = { type: 'archiveFood', id: h.ingredient, expectedVersion: 1 } as const
    const outdated = 'Fiche alimentaire introuvable ou modifiée'
    await expect(runCommand(outsider.owner, revise)).rejects.toThrow(outdated)
    await expect(runCommand(outsider.owner, archive)).rejects.toThrow(outdated)
    await expect(runCommand(h.owner, { ...revise, expectedVersion: 2 })).rejects.toThrow(outdated)
    await expect(runCommand(h.owner, { ...revise, expectedVersion: 0 })).rejects.toThrow('Données invalides')
    await expect(
      runCommand(h.owner, { ...revise, food: { ...food, values: { kcal: '-1' } } }),
    ).rejects.toThrow('Données invalides')
    await admin.query(`ALTER TABLE public.cadence_foods ADD CONSTRAINT fixture_revision_insert_failure
      CHECK (version = 1 OR detail->>'name' <> 'Échec fictif')`)
    try {
      await expect(
        runCommand(h.owner, { ...revise, food: { ...food, name: 'Échec fictif' } }),
      ).rejects.toThrow('Opération indisponible')
      expect((await view(h.owner)).foods).toEqual([
        { ...food, id: h.ingredient, familyId: h.ingredient, version: 1, status: 'active' },
      ])
    } finally {
      await admin.query('ALTER TABLE public.cadence_foods DROP CONSTRAINT fixture_revision_insert_failure')
    }
    const results = await Promise.allSettled(
      ['A', 'B'].map((suffix) =>
        runCommand(h.owner, { ...revise, food: { ...food, name: `Révision fictive ${suffix}` } }),
      ),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected')).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({ message: expect.stringContaining(outdated) }),
      }),
    ])
    await expect(runCommand(h.owner, archive)).rejects.toThrow(outdated)
    const active = (await view(h.owner)).foods.find((f) => f.status === 'active')!
    const archiveActive = { ...archive, id: active.id, expectedVersion: active.version }
    await runCommand(h.owner, archiveActive)
    await expect(runCommand(h.owner, archiveActive)).rejects.toThrow(outdated)
    await expect(
      runCommand(h.owner, { ...revise, id: active.id, expectedVersion: active.version }),
    ).rejects.toThrow(outdated)
    expect((await view(h.owner)).foods.map(({ version, status }) => [version, status])).toEqual([
      [1, 'superseded'],
      [2, 'archived'],
    ])
    const db = await pool.connect()
    try {
      await asScope(db, h.owner, () =>
        expect(
          db.query('UPDATE public.cadence_foods SET version=3 WHERE id=$1', [active.id]),
        ).rejects.toMatchObject({ code: '42501' }),
      )
      await asScope(db, h.owner, () =>
        expect(
          db.query("UPDATE public.cadence_foods SET status='active' WHERE id=$1", [active.id]),
        ).rejects.toMatchObject({ code: '23514' }),
      )
      await asScope(db, outsider.owner, () =>
        expect(
          db.query(
            "INSERT INTO public.cadence_foods (owner_id,id,family_id,version,detail) VALUES ($1,$2,$3,3,'{}')",
            [outsider.owner, randomUUID(), h.ingredient],
          ),
        ).rejects.toMatchObject({ code: '23503' }),
      )
    } finally {
      db.release()
    }
  })

  it('Révision de recette : versions et photo racine, sans réécriture des repas', async () => {
    const h = await household('recipe-revisions')
    const original = {
      name: 'Recette fictive',
      servings: '2',
      yieldG: '400',
      instructions: 'V1',
      lines: h.lines('200'),
    }
    await runCommand(h.owner, { type: 'recipe', recipe: original })
    const [root] = (await view(h.owner)).recipes
    expect(root).toEqual({ id: expect.any(String), ...original })
    const part = (ref: string): Line[] => [{ kind: 'recipe', ref, unit: 'part', quantity: '1' }]
    const portion = (ref: string) => [{ profileId: h.first, lines: part(ref) }]
    await confirm(h.owner, draftFor(portion(root!.id)), 'recipe-eaten')
    const eaten = await mealFor(h.owner, h.first)
    await runCommand(h.owner, {
      type: 'actual',
      id: eaten.id,
      version: eaten.version,
      status: 'done',
      lines: eaten.plan,
    })
    await confirm(h.owner, draftFor(portion(root!.id), { time: '20:00' }), 'recipe-planned')
    const before = await view(h.owner)
    expect(before.meals).toHaveLength(2)
    expect(before.summary).toMatchObject({
      actual: { values: { kcal: '100' } },
      remaining: { values: { kcal: '100' } },
    })

    const second = { ...original, name: 'Recette corrigée', servings: '4', instructions: 'V2' }
    await runCommand(h.owner, { type: 'recipe', previousId: root!.id, recipe: second })
    const v2 = (await view(h.owner)).recipes.find((r) => r.id !== root!.id)!
    expect(v2).toEqual({ id: expect.any(String), ...second, previousId: root!.id, photoId: root!.id })
    const third = { ...second, instructions: 'V3', lines: h.lines('600') }
    await runCommand(h.owner, { type: 'recipe', previousId: v2.id, recipe: third })
    const after = await view(h.owner)
    expect(after.recipes).toHaveLength(3)
    const v3 = after.recipes.find((r) => r.id !== root!.id && r.id !== v2.id)!
    expect(after.recipes.find((r) => r.id === root!.id)).toEqual({ ...root, superseded: true })
    expect(after.recipes.find((r) => r.id === v2.id)).toEqual({ ...v2, superseded: true })
    expect(v3).toEqual({ id: expect.any(String), ...third, previousId: v2.id, photoId: root!.id })
    expect(after.meals).toEqual(before.meals)
    expect(after.summary).toEqual(before.summary)

    const next = (ref: string) => draftFor(portion(ref), { date: tomorrow })
    await expect(confirm(h.owner, next(root!.id), 'recipe-old')).rejects.toThrow(inactiveFood)
    await confirm(h.owner, next(v3.id), 'recipe-current')
    const future = await getWorkspace(h.owner, { date: tomorrow, profileId: h.first })
    expect(future.meals).toMatchObject([{ plan: part(v3.id) }])
    expect(future.summary?.remaining.values.kcal).toBe('150')
  })

  it('Révision de recette : refuse une version périmée ou inconnue sans créer de branche', async () => {
    const h = await household('recipe-stale')
    const recipe = { name: 'Recette fictive', servings: '1', instructions: '', lines: h.lines('100') }
    await runCommand(h.owner, { type: 'recipe', recipe })
    const [root] = (await view(h.owner)).recipes
    await runCommand(h.owner, { type: 'recipe', previousId: root!.id, recipe: { ...recipe, servings: '2' } })
    const before = (await view(h.owner)).recipes
    expect(before).toHaveLength(2)
    for (const previousId of [root!.id, randomUUID()]) {
      await expect(
        runCommand(h.owner, { type: 'recipe', previousId, recipe: { ...recipe, servings: '3' } }),
      ).rejects.toThrow('Recette introuvable ou déjà modifiée. Rechargez la bibliothèque.')
    }
    expect((await view(h.owner)).recipes).toEqual(before)
  })

  it('Anciennes fiches : pas de composition libre, copie explicite et réservations intactes', async () => {
    const h = await household('food-snapshots', true)
    await runCommand(h.owner, { type: 'food', food: { ...food, name: 'Autre aliment fictif' } })
    const otherFood = (await view(h.owner)).foods.find((f) => f.id !== h.ingredient)!
    await runCommand(h.owner, {
      type: 'recipe',
      recipe: {
        name: 'Recette fictive',
        servings: '1',
        instructions: '',
        lines: h.lines('100'),
      },
    })
    const recipe = (await view(h.owner)).recipes[0]!
    const recipeLines: Line[] = [{ kind: 'recipe', ref: recipe.id, unit: 'part', quantity: '1' }]
    const favorite = { name: 'Favori fictif', lines: recipeLines, presets: { [h.other]: h.lines('120') } }
    await runCommand(h.owner, { type: 'favorite', favorite })
    const savedFavorite = (await view(h.owner)).favorites[0]!
    await confirm(h.owner, draftFor([{ profileId: h.first, lines: recipeLines }, h.portions[1]!]))
    const source = await mealFor(h.owner, h.first)
    const planned = await mealFor(h.owner, h.other)
    const actual = [...h.lines('80'), ...grams(otherFood.id, '20')]
    await runCommand(h.owner, {
      type: 'actual',
      id: source.id,
      version: source.version,
      status: 'done',
      lines: actual,
    })
    await runCommand(h.owner, { type: 'declareLeftover', id: source.id, version: 2, parts: '2' })
    const batch = (await view(h.owner)).leftovers[0]!
    const reserve = {
      type: 'planLeftover',
      batchId: batch.id,
      profileId: h.first,
      date: tomorrow,
      time: '13:00',
      parts: '1',
      key: 'reserved-before',
    } as const
    const future = () => getWorkspace(h.owner, { date: tomorrow, profileId: h.first })
    await runCommand(h.owner, reserve)
    const reserved = (await future()).meals[0]!
    const free = draftFor([{ profileId: h.first, lines: h.lines('100') }], { date: tomorrow })
    expect(await preview(h.owner, free)).toMatchObject({ conflicts: [] })
    const shopping = (await view(h.owner)).shopping
    await runCommand(h.owner, {
      type: 'reviseFood',
      id: h.ingredient,
      expectedVersion: 1,
      food: { ...food, unit: 'ml' },
    })
    await runCommand(h.owner, { type: 'archiveFood', id: otherFood.id, expectedVersion: otherFood.version })
    expect((await view(h.owner)).shopping).toEqual(shopping)
    expect((await view(h.owner)).recipes).toEqual([recipe])
    expect((await view(h.owner)).favorites).toEqual([savedFavorite])
    expect((await future()).meals).toEqual([reserved])
    expect((await future()).summary?.projected.values.kcal).toBe('100')
    expect((await future()).leftovers[0]?.availableParts).toBe('1')
    await runCommand(h.owner, {
      type: 'targets',
      profileId: h.first,
      date: tomorrow,
      targets: { kcal: { low: '500' } },
      restrictions: [],
    })
    const candidates = (await future()).analysis?.suggestions
    const active = (await future()).foods.find((f) => f.status === 'active')!
    expect(candidates).toMatchObject({
      kind: 'available',
      items: [{ id: active.id, lines: [{ kind: 'food', ref: active.id, quantity: '100', unit: 'ml' }] }],
    })
    expect(await preview(h.owner, free)).toMatchObject({ conflicts: [expect.stringContaining(inactiveFood)] })
    await expect(confirm(h.owner, free, 'stale-preview')).rejects.toThrow(inactiveFood)
    await expect(
      confirm(h.owner, { ...free, portions: [{ profileId: h.first, lines: recipeLines }] }, 'stale-recipe'),
    ).rejects.toThrow(inactiveFood)
    const { id: _recipeId, ...recipeDetail } = recipe
    await expect(runCommand(h.owner, { type: 'recipe', recipe: recipeDetail })).rejects.toThrow(inactiveFood)
    await expect(runCommand(h.owner, { type: 'favorite', favorite })).rejects.toThrow(inactiveFood)
    const record = { type: 'actual', id: planned.id, version: planned.version, status: 'partial' } as const
    await expect(runCommand(h.owner, { ...record, lines: actual })).rejects.toThrow(inactiveFood)
    await runCommand(h.owner, { ...record, lines: h.lines('135') })
    expect((await mealFor(h.owner, h.other)).actual).toEqual(h.lines('135'))
    const fromSource = {
      ...free,
      portions: [{ profileId: h.first, lines: actual }],
      source: { id: source.id, version: 2 },
    }
    await expect(confirm(h.owner, fromSource, 'wrong-phase')).rejects.toThrow(inactiveFood)
    await confirm(h.owner, { ...fromSource, source: { ...fromSource.source, phase: 'actual' } }, 'from-real')
    await confirm(
      h.owner,
      {
        ...free,
        time: '20:00',
        favoriteId: savedFavorite.id,
        portions: [{ profileId: h.first, lines: recipeLines }],
      },
      'from-favorite',
    )
    await expect(
      confirm(h.owner, { ...free, portions: fromSource.portions }, 'free-with-archived'),
    ).rejects.toThrow(inactiveFood)
    await runCommand(h.owner, { ...reserve, key: 'reserved-after', time: '14:00' })
    await runCommand(h.owner, {
      type: 'consumeLeftover',
      id: reserved.id,
      version: reserved.version,
      parts: '1',
    })
    expect((await future()).meals.find((m) => m.id === reserved.id)?.actual).toEqual(actual)
    expect((await future()).leftovers[0]?.availableParts).toBe('0')
  })

  it('Objectifs assistés : référence 2499,6, confirmation seule, versionnement et aucune mesure persistée', async () => {
    const h = await household('assisted-reference', true)
    const manual = {
      type: 'targets',
      date,
      profileId: h.first,
      targets: {
        fiber: { low: '20', high: '30' },
        protein: { low: '40', high: '60' },
        carbs: { low: '100' },
      },
      restrictions: ['sésame'],
    } as const
    await runCommand(h.owner, { ...manual, restrictions: [...manual.restrictions] })
    const nextDay = () => getWorkspace(h.owner, { date: tomorrow, profileId: h.first })
    await confirm(h.owner, draftFor([{ profileId: h.first, lines: h.lines('500') }], { date: tomorrow }))
    const meal = (await nextDay()).meals[0]!
    await runCommand(h.owner, {
      type: 'actual',
      id: meal.id,
      version: meal.version,
      status: 'done',
      lines: meal.plan,
    })
    await runCommand(h.owner, {
      type: 'close',
      profileId: h.first,
      date: tomorrow,
      closed: true,
      skipOpen: false,
    })
    const closedSummary = (await nextDay()).summary
    expect(closedSummary).toMatchObject({ closed: true, targets: manual.targets, score: 100 })
    const draft = targetDraft(h.first)
    const proposal = await previewTargets(h.owner, draft)
    const targets = {
      fiber: { low: '20', high: '30' },
      kcal: { low: '2499.6', high: '2499.6' },
      protein: { low: '102.4', high: '102.4' },
      carbs: { low: '320', high: '320' },
      fat: { low: '90', high: '90' },
    }
    expect(proposal).toMatchObject({
      targets,
      restingKcal: '1391.5',
      energySource: 'macros',
      weight: { kg: '64', date },
    })
    const settings = () => exportAccountData(h.owner).then((account) => account.profileSettings)
    expect(await settings()).toMatchObject([{ version: 1, provenance: { mode: 'manual' } }])
    expect((await view(h.owner)).summary?.targets).toEqual(manual.targets)
    const tampered = targetDraft(h.first, { ...assistedInput, activityFactor: '1.1' })
    await expect(confirmTargets(h.owner, tampered, proposal.revision)).rejects.toThrow('nouvel aperçu')
    const attempts = await Promise.allSettled([
      confirmTargets(h.owner, draft, proposal.revision),
      confirmTargets(h.owner, draft, proposal.revision),
    ])
    expect(attempts.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    const provenance = {
      mode: 'assisted',
      method: 'mifflin-st-jeor-v1',
      weightSource: 'input',
      energySource: 'macros',
      modelSource: 'input',
      proposed: ['kcal', 'protein', 'carbs', 'fat'],
    }
    const effective = await view(h.owner)
    expect(effective.profiles.find((p) => p.id === h.first)).toMatchObject({
      targets,
      restrictions: ['sésame'],
      targetProvenance: provenance,
      healthJournal: 'disabled',
    })
    expect(effective.profiles.find((p) => p.id === h.other)?.targets).toEqual({})
    expect((await nextDay()).summary).toEqual(closedSummary)
    expect(await settings()).toHaveLength(2)
    expect((await settings())[1]).toMatchObject({ targets, restrictions: ['sésame'], version: 2 })
    expect((await settings())[1]?.provenance).toEqual(provenance)
    expect((await exportAccountData(h.owner)).journal).toEqual([])
  })

  it('Objectifs assistés : journal opt-in, poids à la date, révision/consentement contrôlés et historique figé', async () => {
    const h = await household('assisted-journal')
    const profileId = h.first
    const useJournal = { ...assistedInput, weight: { source: 'journal' } } as const
    const draft = targetDraft(profileId, useJournal)
    await expect(previewTargets(h.owner, draft)).rejects.toThrow('Activez votre journal')
    await runCommand(h.owner, { type: 'enableHealthJournal', profileId, noticeVersion: healthNoticeVersion })
    await expect(previewTargets(h.owner, draft)).rejects.toThrow('Aucun poids disponible')
    const weigh = (on: string, weight: string) =>
      runCommand(h.owner, { type: 'journal', entry: { profileId, date: on, weight } })
    await weigh(date, '64')
    await weigh(tomorrow, '65')
    const review = await previewTargets(h.owner, draft)
    expect(review.weight).toEqual({ kg: '64', date })
    expect((await previewTargets(h.owner, targetDraft(profileId, assistedInput, tomorrow))).weight).toEqual({
      kg: '64',
      date,
    })
    expect((await previewTargets(h.owner, targetDraft(profileId, useJournal, tomorrow))).weight).toEqual({
      kg: '65',
      date: tomorrow,
    })
    await weigh(date, '66')
    await expect(confirmTargets(h.owner, draft, review.revision)).rejects.toThrow('nouvel aperçu')
    const revised = await previewTargets(h.owner, draft)
    expect(revised.weight.kg).toBe('66')
    await confirmTargets(h.owner, draft, revised.revision)
    await runCommand(h.owner, { type: 'close', profileId, date, closed: true, skipOpen: false })
    const snapshot = (await view(h.owner)).summary
    expect(snapshot).toMatchObject({ closed: true, targets: revised.targets })
    const later = targetDraft(profileId, useJournal, tomorrow)
    const laterPreview = await previewTargets(h.owner, later)
    expect(laterPreview.targets.kcal?.low).not.toBe(revised.targets.kcal?.low)
    await confirmTargets(h.owner, later, laterPreview.revision)
    expect((await getWorkspace(h.owner, { date: tomorrow })).summary?.targets).toEqual(laterPreview.targets)
    await expect(previewTargets(h.owner, draft)).rejects.toThrow(closed)
    await expect(confirmTargets(h.owner, draft, revised.revision)).rejects.toThrow(closed)
    const stillOpen = await previewTargets(h.owner, later)
    await runCommand(h.owner, { type: 'withdrawHealthJournal', profileId })
    await expect(confirmTargets(h.owner, later, stillOpen.revision)).rejects.toThrow('Activez votre journal')
    expect((await view(h.owner)).summary).toEqual(snapshot)
    const account = await exportAccountData(h.owner)
    expect(account.journal).toEqual([])
    expect(account.profileSettings).toHaveLength(2)
    expect(account.profileSettings[0]?.provenance).toEqual({
      mode: 'assisted',
      method: 'mifflin-st-jeor-v1',
      weightSource: 'journal',
      energySource: 'macros',
      modelSource: 'input',
      proposed: ['kcal', 'protein', 'carbs', 'fat'],
    })
  })

  it('Objectifs assistés : autorisations, éligibilité et énergie sans coefficient implicite', async () => {
    const h = await household('assisted-guards', true)
    const foreign = await household('assisted-foreign')
    const draft = targetDraft(h.first)
    await expect(previewTargets(foreign.owner, draft)).rejects.toThrow(unavailable)
    await expect(previewTargets(h.owner, targetDraft(h.other))).rejects.toThrow('propre profil')
    await expect(
      previewTargets(h.owner, targetDraft(h.first, { ...assistedInput, age: 17 })),
    ).rejects.toThrow('Données invalides')
    const { model: _model, ...ageAndWeight } = assistedInput
    const missingConsent = { ...ageAndWeight, calculateConsent: false } as unknown as AssistedTargetRequest
    await expect(previewTargets(h.owner, targetDraft(h.first, missingConsent))).rejects.toThrow(
      'Données invalides',
    )
    const ineligible = { ...ageAndWeight, population: 'ineligible' } as unknown as AssistedTargetRequest
    await expect(previewTargets(h.owner, targetDraft(h.first, ineligible))).rejects.toThrow(
      'Données invalides',
    )
    const future = { ...ageAndWeight, weight: { source: 'input', kg: '64', date: tomorrow } } as const
    await expect(previewTargets(h.owner, targetDraft(h.first, future))).rejects.toThrow(
      'au plus tard au jour choisi',
    )
    const noFactor = targetDraft(h.first, ageAndWeight)
    const restOnly = await previewTargets(h.owner, noFactor)
    expect(restOnly).toMatchObject({
      restingKcal: '1391.5',
      energySource: 'unchanged',
      targets: {},
      proposed: [],
    })
    await expect(confirmTargets(h.owner, noFactor, restOnly.revision)).rejects.toThrow(
      'Aucune nouvelle cible',
    )
    expect(
      (await previewTargets(h.owner, targetDraft(h.first, { ...ageAndWeight, model: { carbsPerKg: '2' } })))
        .targets,
    ).toEqual({ carbs: { low: '128', high: '128' } })
    expect(
      (await previewTargets(h.owner, targetDraft(h.first, { ...ageAndWeight, activityFactor: '1,5' })))
        .targets.kcal?.low,
    ).toBe('2087.25')
    expect(
      (
        await previewTargets(
          h.owner,
          targetDraft(h.first, { ...ageAndWeight, activityFactor: '1.5', energyKcal: '2100' }),
        )
      ).targets.kcal?.low,
    ).toBe('2100')
    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.first, archived: true })
    await expect(previewTargets(h.owner, draft)).rejects.toThrow('archivé')
  })

  it('Objectifs assistés : un modèle de séance choisi, ni application ni calories automatiques', async () => {
    const h = await household('assisted-sport', true)
    const { model: targetModel, ...base } = assistedInput
    const entry = {
      profileId: h.first,
      date,
      name: 'Footing fictif',
      sport: 'Course',
      time: '10:00',
      minutes: 45,
      status: 'planned',
      targetModel: { ...targetModel, waterMl: '1500' },
    } as const
    await runCommand(h.owner, { type: 'training', entry: { ...entry, profileId: h.other } })
    await runCommand(h.owner, { type: 'training', entry })
    const data = await view(h.owner)
    const sessionId = data.training.find((t) => t.profileId === h.first)!.id
    const otherId = data.training.find((t) => t.profileId === h.other)!.id
    expect(data.summary?.targets).toEqual({})
    await expect(
      previewTargets(h.owner, targetDraft(h.first, { ...base, sessionId: otherId })),
    ).rejects.toThrow('modèle de séance')
    await expect(
      previewTargets(h.owner, targetDraft(h.first, { ...base, sessionId }, tomorrow)),
    ).rejects.toThrow('modèle de séance')
    const draft = targetDraft(h.first, { ...base, sessionId })
    const preview = await previewTargets(h.owner, draft)
    expect(preview.targets).toMatchObject({ kcal: { low: '2499.6' }, water: { low: '1500' } })
    await runCommand(h.owner, { type: 'training', id: sessionId, entry: { ...entry, status: 'cancelled' } })
    await expect(confirmTargets(h.owner, draft, preview.revision)).rejects.toThrow('modèle de séance')
    expect((await view(h.owner)).summary?.targets).toEqual({})
    await runCommand(h.owner, { type: 'training', entry: { ...entry, time: '12:00' } })
    const freshId = (await view(h.owner)).training.find(
      (t) => t.profileId === h.first && t.status === 'planned',
    )!.id
    const fresh = targetDraft(h.first, { ...base, sessionId: freshId })
    const updated = await previewTargets(h.owner, fresh)
    await confirmTargets(h.owner, fresh, updated.revision)
    await runCommand(h.owner, {
      type: 'training',
      id: freshId,
      entry: { ...entry, time: '12:00', status: 'cancelled' },
    })
    expect((await view(h.owner)).summary?.targets).toEqual(updated.targets)
    expect((await exportAccountData(h.owner)).profileSettings[0]?.provenance).toMatchObject({
      modelSource: 'session',
    })
  })

  it('T15 annulation : aucun réglage, bilan ou historique clôturé ne change en PostgreSQL', async () => {
    const h = await household('t15', true)
    const earlier = {
      profileId: h.first,
      date,
      time: '10:00',
      name: 'Course fictive',
      sport: 'Course',
      minutes: 45,
      status: 'planned',
      targetModel: { waterMl: '1200' },
    } as const
    const later = { ...earlier, date: tomorrow }
    await runCommand(h.owner, {
      type: 'targets',
      profileId: h.first,
      date,
      targets: { kcal: { low: '1800' } },
      restrictions: [],
    })
    await confirm(h.owner, draftFor(h.portions))
    const meal = await mealFor(h.owner, h.first)
    await runCommand(h.owner, {
      type: 'actual',
      id: meal.id,
      version: meal.version,
      status: 'done',
      lines: h.lines('110'),
    })
    await runCommand(h.owner, { type: 'training', entry: earlier })
    await runCommand(h.owner, { type: 'training', entry: later })
    await runCommand(h.owner, { type: 'close', profileId: h.first, date, closed: true, skipOpen: false })
    const readDay = (day: string) => getWorkspace(h.owner, { date: day, profileId: h.first })
    const past = await readDay(date)
    const current = await readDay(tomorrow)
    const ownSession = current.training[0]!
    const priorData = await exportAccountData(h.owner)
    await runCommand(h.owner, {
      type: 'training',
      id: ownSession.id,
      expectedVersion: ownSession.version,
      entry: { ...later, status: 'cancelled' },
    })
    const after = await readDay(tomorrow)
    expect(after.training[0]).toMatchObject({ status: 'cancelled', minutes: 45, version: 2 })
    expect(after.summary).toEqual(current.summary)
    expect(after.summary?.targets.kcal).toEqual({ low: '1800' })
    await expect(
      runCommand(h.owner, {
        type: 'training',
        id: past.training[0]!.id,
        entry: { ...earlier, status: 'cancelled' },
      }),
    ).rejects.toThrow(closed)
    const nextData = await exportAccountData(h.owner)
    expect(nextData.profileSettings).toEqual(priorData.profileSettings)
    expect(nextData.dayHistory).toEqual(priorData.dayHistory)
    expect(nextData.mealHistory).toEqual(priorData.mealHistory)
    expect(nextData.trainingHistory.filter((r) => r.training_id === past.training[0]!.id)).toEqual(
      priorData.trainingHistory.filter((r) => r.training_id === past.training[0]!.id),
    )
    expect((await readDay(date)).summary).toEqual(past.summary)
  })

  it('Séances : prévu/réalisé versionnés, note réservée au profil propre et effaçable à tout moment', async () => {
    const h = await household('sport-history', true)
    const planned: Omit<Training, 'id'> = {
      profileId: h.first,
      date,
      time: '10:00',
      name: 'Sortie fictive',
      sport: 'Course',
      minutes: 40,
      status: 'planned',
      sessionType: 'Fractionné',
      distanceKm: '5,6',
      elevationM: 0,
      intensity: 'high',
      sets: 3,
      reps: 6,
      recoverySeconds: 30,
    }
    await runCommand(h.owner, { type: 'training', entry: planned })
    const read = () => getWorkspace(h.owner, { date, profileId: h.first })
    const { id } = (await read()).training[0]!
    const actual = {
      ...planned,
      status: 'adapted',
      actualMinutes: 46,
      actualDistanceKm: '6.3',
      actualElevationM: 16,
      chronoSeconds: 2721,
      effort: 7,
      note: 'Ressenti fictif',
    } as const
    await expect(runCommand(h.owner, { type: 'training', id, entry: actual })).rejects.toThrow(
      'Données invalides',
    )
    await expect(
      runCommand(h.owner, { type: 'training', id, entry: actual, noteConsent: true }),
    ).rejects.toThrow('Activez le journal')
    await expect(
      runCommand(h.owner, { type: 'training', entry: { ...actual, profileId: h.other }, noteConsent: true }),
    ).rejects.toThrow('votre propre profil')
    await expect(
      runCommand(h.owner, { type: 'training', entry: { ...planned, chronoSeconds: 1 } }),
    ).rejects.toThrow('Données invalides')
    await runCommand(h.owner, {
      type: 'enableHealthJournal',
      profileId: h.first,
      noticeVersion: healthNoticeVersion,
    })
    await runCommand(h.owner, { type: 'training', id, expectedVersion: 1, entry: actual, noteConsent: true })
    await expect(
      runCommand(h.owner, {
        type: 'training',
        id,
        expectedVersion: 1,
        entry: { ...planned, status: 'cancelled' },
      }),
    ).rejects.toThrow('La séance a changé')
    const history = (await read()).trainingDetails!.history[id]!
    expect(history).toMatchObject([
      {
        version: 2,
        status: 'adapted',
        distanceKm: '5.6',
        minutes: 40,
        actualMinutes: 46,
        actualDistanceKm: '6.3',
        actualElevationM: 16,
        chronoSeconds: 2721,
        effort: 7,
        note: actual.note,
      },
      {
        version: 1,
        status: 'planned',
        distanceKm: '5.6',
        elevationM: 0,
        intensity: 'high',
        sessionType: 'Fractionné',
        sets: 3,
        reps: 6,
        recoverySeconds: 30,
      },
    ])
    expect(history[1]).not.toHaveProperty('actualMinutes')
    expect((await view(h.owner)).training[0]).not.toHaveProperty('note')
    const foreign = await household('foreign-training')
    expect((await view(foreign.owner)).trainingDetails?.history).toEqual({})
    await expect(runCommand(foreign.owner, { type: 'saveTrainingTemplate', id, version: 2 })).rejects.toThrow(
      unavailable,
    )
    await runCommand(h.owner, {
      type: 'training',
      id,
      expectedVersion: 2,
      entry: { ...planned, minutes: 99, status: 'cancelled' },
    })
    expect((await read()).training[0]).toMatchObject({ status: 'cancelled', minutes: 40 })
    expect((await read()).training[0]).not.toHaveProperty('actualMinutes')
    const account = await exportAccountData(h.owner)
    const zip = unzipSync(
      await buildExport({ scope: 'account', options: { scope: 'account', separator: ',' }, data: account }),
    )
    expect(strFromU8(zip['training_history.csv']!)).toContain(actual.note)
    const job = randomUUID()
    await admin.query(
      `INSERT INTO public.cadence_export_jobs (id,owner_id,scope,options)
      VALUES ($1,$2,'account','{"scope":"account","separator":","}')`,
      [job, h.owner],
    )
    expect((await listExports(h.owner)).some(({ id }) => id === job)).toBe(true)
    await runCommand(h.owner, { type: 'withdrawHealthJournal', profileId: h.first })
    expect((await listExports(h.owner)).some(({ id }) => id === job)).toBe(false)
    expect((await readExport(h.owner, job)).status).toBe(404)
    await runCommand(h.owner, {
      type: 'enableHealthJournal',
      profileId: h.first,
      noticeVersion: healthNoticeVersion,
    })
    const restored = (await read()).trainingDetails!.history[id]!
    expect(restored).toMatchObject([
      { version: 3, status: 'cancelled', minutes: 40 },
      { version: 2, status: 'adapted', actualMinutes: 46 },
      { version: 1, status: 'planned', minutes: 40 },
    ])
    expect(restored.every((revision) => !Object.hasOwn(revision, 'note'))).toBe(true)
    expect(JSON.stringify(await exportAccountData(h.owner))).not.toContain(actual.note)
  })

  it('Séances : répétition civile atomique, déplacement et modèle réservé au profil', async () => {
    const h = await household('training-template', true)
    const entry = {
      profileId: h.first,
      date,
      time: '09:15',
      name: 'Sortie à vélo',
      sport: 'Vélo fictif',
      minutes: 50,
      distanceKm: '12',
      status: 'planned',
    } as const
    const repeat = { count: 3, days: 1 }
    await runCommand(h.owner, {
      type: 'close',
      profileId: h.first,
      date: tomorrow,
      closed: true,
      skipOpen: false,
    })
    await expect(runCommand(h.owner, { type: 'training', entry, repeat })).rejects.toThrow(closed)
    const read = () => getWorkspace(h.owner, { date, to: '2026-03-31', profileId: h.first })
    expect((await read()).training).toEqual([])
    await runCommand(h.owner, {
      type: 'close',
      profileId: h.first,
      date: tomorrow,
      closed: false,
      skipOpen: false,
    })
    const expected = [date, tomorrow, '2026-03-30']
    expect((await runCommand(h.owner, { type: 'training', entry, repeat })).dates).toEqual(expected)
    const created = (await read()).training
    expect(created.map((t) => `${t.date} ${t.time}`)).toEqual(expected.map((day) => `${day} 09:15`))
    const { id, version } = created[0]!
    await runCommand(h.owner, {
      type: 'training',
      id,
      expectedVersion: version,
      entry: { ...entry, date: tomorrow, time: '14:00' },
    })
    expect((await read()).training.filter((t) => t.date === tomorrow).map(({ time }) => time)).toEqual([
      '09:15',
      '14:00',
    ])
    await runCommand(h.owner, { type: 'saveTrainingTemplate', id, version: version + 1 })
    const [template] = (await read()).trainingDetails!.templates
    expect(template).toMatchObject({
      profileId: h.first,
      time: '14:00',
      distanceKm: '12',
      name: entry.name,
      minutes: 50,
    })
    expect(template).not.toHaveProperty('status')
    expect(template).not.toHaveProperty('date')
    expect((await getWorkspace(h.owner, { date, profileId: h.other })).trainingDetails?.templates).toEqual([])
    await expect(
      runCommand(h.owner, { type: 'deleteTrainingTemplate', profileId: h.other, id: template!.id }),
    ).rejects.toThrow(unavailable)
    await runCommand(h.owner, { type: 'deleteTrainingTemplate', profileId: h.first, id: template!.id })
    expect((await read()).trainingDetails!.templates).toEqual([])
    await expect(
      runCommand(h.owner, { type: 'training', entry: { ...entry, date: '9999-12-31' }, repeat }),
    ).rejects.toThrow('Période invalide')
  })

  it('Séances : repas du même profil, collation compatible et portion favorite seulement sur confirmation', async () => {
    const h = await household('training-snack', true)
    const your = h.portions.slice(0, 1)
    await confirm(
      h.owner,
      draftFor(your, { date: '2026-03-27', time: '23:00', name: 'Repas veille fictif' }),
      'previous',
    )
    await confirm(h.owner, draftFor(your, { time: '05:00', name: 'Petit-déjeuner fictif' }), 'next')
    await confirm(
      h.owner,
      draftFor(h.portions.slice(1), { time: '01:00', name: 'Repas autre profil' }),
      'other',
    )
    await runCommand(h.owner, {
      type: 'food',
      food: { ...food, name: 'Produit fictif inconnu', allergens: null },
    })
    const unknown = (await view(h.owner)).foods.find(({ name }) => name === 'Produit fictif inconnu')!
    await runCommand(h.owner, {
      type: 'favorite',
      favorite: { name: 'Favori inconnu', lines: grams(unknown.id, '50'), presets: {} },
    })
    await runCommand(h.owner, {
      type: 'favorite',
      favorite: { name: 'Collation fictive', lines: h.lines('50'), presets: { [h.first]: h.lines('75') } },
    })
    await runCommand(h.owner, {
      type: 'training',
      entry: {
        profileId: h.first,
        date,
        time: '01:00',
        name: 'Sortie nocturne fictive',
        sport: 'Vélo',
        minutes: 30,
        status: 'planned',
      },
    })
    const read = () => getWorkspace(h.owner, { date, profileId: h.first })
    const session = (await read()).training[0]!
    const context = async () => (await read()).trainingDetails!.context[session.id]!
    expect(await context()).toMatchObject({
      previous: { date: '2026-03-27', time: '23:00' },
      next: { time: '05:00' },
    })
    expect((await context()).snack).toBeUndefined()
    await runCommand(h.owner, { type: 'trainingGap', profileId: h.first, minutes: 361 })
    expect((await context()).snack).toBeUndefined()
    await runCommand(h.owner, { type: 'trainingGap', profileId: h.first, minutes: 210 })
    const { snack } = await context()
    expect(snack).toMatchObject({ name: 'Collation fictive', date, time: '03:15', lines: h.lines('75') })
    expect((await read()).meals).toHaveLength(2)
    const command = {
      type: 'confirmTrainingSnack',
      id: session.id,
      version: session.version,
      revision: snack!.revision,
      key: 'sport-snack',
    } as const
    const restrict = (restrictions: string[]) =>
      runCommand(h.owner, { type: 'targets', profileId: h.first, date, targets: {}, restrictions })
    await restrict(['restriction inconnue'])
    await expect(runCommand(h.owner, command)).rejects.toThrow('La collation proposée a changé')
    expect((await read()).meals).toHaveLength(2)
    await restrict([])
    await runCommand(h.owner, command)
    expect((await read()).meals.find((meal) => meal.name === 'Collation fictive')).toMatchObject({
      profileId: h.first,
      plan: h.lines('75'),
      actual: [],
      status: 'planned',
      time: '03:15',
    })
    await expect(runCommand(h.owner, command)).rejects.toThrow('La collation proposée a changé')
    expect((await read()).meals).toHaveLength(3)
  })

  it('Calendrier : plages lundi–dimanche et mois civil, filtres foyer par profil et type', async () => {
    const h = await household('calendar-view', true)
    const monday = '2026-03-23'
    await confirm(h.owner, draftFor(h.portions, { date: monday }), 'monday')
    await confirm(h.owner, draftFor(h.portions, { date: '2026-03-30' }), 'next-monday')
    await runCommand(h.owner, {
      type: 'training',
      entry: {
        profileId: h.other,
        date: tomorrow,
        time: '09:30',
        name: 'Course fictive',
        sport: 'Course',
        minutes: 45,
        status: 'planned',
      },
    })
    const day = await getWorkspace(h.owner, { date: tomorrow, calendarMode: 'day' })
    expect(day.meals).toEqual([])
    expect(day.training).toHaveLength(1)
    const week = await getWorkspace(h.owner, { date: tomorrow, calendarMode: 'week' })
    expect(week.meals.map((entry) => entry.date)).toEqual([monday, monday])
    expect(week.training.map((entry) => entry.date)).toEqual([tomorrow])
    const month = await getWorkspace(h.owner, {
      date,
      calendarMode: 'month',
      calendarKind: 'meal',
      profileIds: [h.first],
    })
    expect(month.meals.map((entry) => [entry.date, entry.profileId])).toEqual([
      [monday, h.first],
      ['2026-03-30', h.first],
    ])
    expect(month.training).toEqual([])
    expect((await getWorkspace(h.owner, { date, calendarMode: 'month', profileIds: [] })).meals).toEqual([])
  })

  it('Calendrier : copie atomique et idempotente de repas et séances, heures locales, puis annulation', async () => {
    const h = await household('calendar-copy', true)
    await confirm(h.owner, draftFor(h.portions), 'dinner')
    await confirm(
      h.owner,
      draftFor(h.portions.slice(0, 1), { name: 'Collation fictive', time: '17:00' }),
      'snack',
    )
    const sport = {
      profileId: h.first,
      date: tomorrow,
      time: '19:00',
      name: 'Course fictive',
      sport: 'Course',
      minutes: 40,
      distanceKm: '7',
      intensity: 'moderate',
      status: 'planned',
      targetModel: { waterMl: '1200' },
    } as const
    await runCommand(h.owner, { type: 'training', entry: sport })
    const source = await getWorkspace(h.owner, { date, calendarMode: 'week' })
    const draft: CalendarCopy = {
      from: '2026-03-23',
      to: '2026-03-30',
      allowExisting: false,
      entries: [
        ...source.meals.map(({ id, version }) => ({ id, version, kind: 'meal' as const })),
        ...source.training.map(({ id, version }) => ({ id, version, kind: 'training' as const })),
      ],
    }
    const read = () => getWorkspace(h.owner, { date: draft.to, calendarMode: 'week' })
    const result = await runCommand(h.owner, { type: 'previewCalendarCopy', draft })
    expect(result.conflicts).toEqual([])
    expect(result.calendarPreview?.entries.map((m) => [m.kind, m.date, m.time])).toEqual([
      ['meal', '2026-04-04', '17:00'],
      ['meal', '2026-04-04', '19:00'],
      ['meal', '2026-04-04', '19:00'],
      ['training', '2026-04-05', '19:00'],
    ])
    expect((await read()).meals).toEqual([])
    const cmd = {
      type: 'confirmCalendarCopy',
      draft,
      revision: result.calendarPreview!.revision,
      key: 'one-copy',
    } as const
    const [first, retry] = await Promise.all([runCommand(h.owner, cmd), runCommand(h.owner, cmd)])
    expect(first.groupId).toBe(retry.groupId)
    const destination = await read()
    expect(destination.meals).toHaveLength(3)
    expect(destination.meals.every((m) => m.status === 'planned' && m.actual.length === 0)).toBe(true)
    expect(destination.meals.map((m) => m.plan[0]!.quantity).sort()).toEqual(['100', '100', '150'])
    expect(destination.training).toEqual([
      {
        id: expect.any(String),
        version: 1,
        profileId: h.first,
        date: '2026-04-05',
        time: '19:00',
        name: sport.name,
        sport: sport.sport,
        minutes: sport.minutes,
        status: 'planned',
        distanceKm: '7',
        intensity: 'moderate',
      },
    ])
    await runCommand(h.owner, { type: 'undo', groupId: first.groupId! })
    expect((await read()).meals).toEqual([])
    expect((await read()).training).toEqual([])
    await expect(
      runCommand(h.owner, {
        type: 'training',
        id: destination.training[0]!.id,
        entry: { ...sport, date: '2026-04-05' },
      }),
    ).rejects.toThrow(unavailable)
    const data = await exportAccountData(h.owner)
    expect(data.trainingHistory).toHaveLength(2)
    const archive = unzipSync(
      await buildExport({ scope: 'account', options: { scope: 'account', separator: ',' }, data }),
    )
    const snapshot = JSON.parse(strFromU8(archive['data.json']!))
    expect(
      snapshot.training.find((entry: { id: string }) => entry.id === destination.training[0]!.id).detail
        .calendarCopy,
    ).toEqual({ groupId: first.groupId, undone: true })
  })

  it('Calendrier : copie renvoyée si source périmée, profil fermé/archivé, ou arrivée d’un occupant', async () => {
    const h = await household('calendar-conflicts', true)
    await confirm(h.owner, draftFor(h.portions))
    const source = (await view(h.owner)).meals
    const refs = source.map(({ id, version }) => ({ id, version, kind: 'meal' as const }))
    const draft: CalendarCopy = { entries: refs, from: date, to: tomorrow, allowExisting: false }
    const previewCopy = (input = draft) => runCommand(h.owner, { type: 'previewCalendarCopy', draft: input })
    const revision = (await previewCopy()).calendarPreview!.revision
    const save = (input = draft, value = revision) =>
      runCommand(h.owner, { type: 'confirmCalendarCopy', draft: input, revision: value, key: 'conflicts' })
    const foreign = await household('calendar-foreign')
    expect((await previewCopy({ ...draft, profileId: foreign.first })).conflicts).toEqual([unavailable])
    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.other, archived: true })
    await expect(save()).rejects.toThrow('archivé')
    await runCommand(h.owner, { type: 'archiveProfile', profileId: h.other, archived: false })
    await runCommand(h.owner, {
      type: 'close',
      profileId: h.other,
      date: tomorrow,
      closed: true,
      skipOpen: false,
    })
    await expect(save()).rejects.toThrow(closed)
    expect((await getWorkspace(h.owner, { date: tomorrow })).meals).toEqual([])
    await runCommand(h.owner, {
      type: 'close',
      profileId: h.other,
      date: tomorrow,
      closed: false,
      skipOpen: false,
    })
    await runCommand(h.owner, {
      type: 'targets',
      profileId: h.other,
      date: tomorrow,
      targets: {},
      restrictions: ['restriction inconnue'],
    })
    await expect(save()).rejects.toThrow('Restriction stricte non reconnue')
    expect((await getWorkspace(h.owner, { date: tomorrow })).meals).toEqual([])
    await runCommand(h.owner, {
      type: 'targets',
      profileId: h.other,
      date: tomorrow,
      targets: {},
      restrictions: [],
    })
    const [first] = source
    await runCommand(h.owner, {
      type: 'actual',
      id: first!.id,
      version: first!.version,
      status: 'planned',
      lines: [],
    })
    await expect(save()).rejects.toThrow(stale)
    const refreshed = {
      ...draft,
      entries: (await view(h.owner)).meals.map(({ id, version }) => ({ id, version, kind: 'meal' as const })),
    }
    const prior = (await previewCopy(refreshed)).calendarPreview!.revision
    await confirm(h.owner, draftFor(h.portions.slice(0, 1), { date: tomorrow }), 'occupant')
    await expect(save(refreshed, prior)).rejects.toThrow('Le calendrier a changé')
    expect((await getWorkspace(h.owner, { date: tomorrow })).meals).toHaveLength(1)
    const occupied = await previewCopy(refreshed)
    expect(occupied.conflicts).toHaveLength(1)
    expect(occupied.calendarPreview?.entries.filter((e) => e.occupied)).toHaveLength(1)
    const adding = { ...refreshed, allowExisting: true }
    await save(adding, (await previewCopy(adding)).calendarPreview!.revision)
    expect((await getWorkspace(h.owner, { date: tomorrow })).meals).toHaveLength(3)
  })

  it('Calendrier : récurrence par jours et intervalle, déplacement du profil seul en préservant réalisé et exception', async () => {
    const h = await household('calendar-series', true)
    const start = '2026-03-23'
    const draft: Extract<Command, { type: 'plan' }>['draft'] = {
      ...draftFor(h.portions),
      date: start,
      repeat: { weekdays: [1, 7], interval: 2, limit: { until: '2026-04-12' } },
    }
    const { dates } = await runCommand(h.owner, { type: 'preview', draft })
    expect(dates).toEqual([start, '2026-03-29', '2026-04-06', '2026-04-12'])
    await runCommand(h.owner, { type: 'plan', draft, key: 'weekdays' })
    const read = () => getWorkspace(h.owner, { date, from: start, to: '2026-04-30' })
    const ours = (await read()).meals.filter((m) => m.profileId === h.first)
    const [done, exception, anchor, last] = ours
    const move = async (input: CalendarMove) => {
      const p = await runCommand(h.owner, { type: 'previewCalendarMove', draft: input })
      expect(p.conflicts).toEqual([])
      await runCommand(h.owner, {
        type: 'confirmCalendarMove',
        draft: input,
        revision: p.calendarPreview!.revision,
      })
    }
    await runCommand(h.owner, {
      type: 'actual',
      id: done!.id,
      version: 1,
      status: 'done',
      lines: h.lines('70'),
    })
    await move({ id: exception!.id, version: 1, scope: 'occurrence', date: '2026-03-30', time: '20:00' })
    const following: CalendarMove = {
      id: anchor!.id,
      version: 1,
      scope: 'following',
      date: '2026-04-07',
      time: '19:00',
    }
    const previewMove = () => runCommand(h.owner, { type: 'previewCalendarMove', draft: following })
    const review = await previewMove()
    expect(review.calendarPreview?.entries.map((m) => [m.id, m.date, m.time])).toEqual([
      [anchor!.id, '2026-04-07', '19:00'],
      [last!.id, '2026-04-13', '19:00'],
    ])
    await confirm(h.owner, draftFor(h.portions.slice(0, 1), { date: '2026-04-13' }), 'blocking')
    await expect(
      runCommand(h.owner, {
        type: 'confirmCalendarMove',
        draft: following,
        revision: review.calendarPreview!.revision,
      }),
    ).rejects.toThrow('Le calendrier a changé')
    expect((await previewMove()).conflicts).toHaveLength(1)
    expect((await read()).meals.find((m) => m.id === anchor!.id)).toEqual(anchor)
    const blocker = (await read()).meals.find((m) => m.date === '2026-04-13')!
    await runCommand(h.owner, { type: 'deleteMeal', id: blocker.id, version: blocker.version })
    await move(following)
    await move({ ...following, scope: 'series', version: 2, date: '2026-04-08' })
    const final = (await read()).meals
    expect(final.filter((m) => m.profileId === h.first).map((m) => [m.id, m.date, m.time, m.status])).toEqual(
      [
        [done!.id, start, '19:00', 'done'],
        [exception!.id, '2026-03-30', '20:00', 'planned'],
        [anchor!.id, '2026-04-08', '19:00', 'planned'],
        [last!.id, '2026-04-14', '19:00', 'planned'],
      ],
    )
    expect(final.filter((m) => m.profileId === h.other).map((m) => [m.date, m.time, m.version])).toEqual(
      dates!.map((date) => [date, '19:00', 1]),
    )
    expect(calendarRange('2024-02-29', 'month')).toEqual({ from: '2024-02-01', to: '2024-02-29' })
  })

  it('T14 : 19 h Europe/Paris de part et d’autre du passage à l’heure d’été, une exception sans doublon', async () => {
    const h = await household('dst')
    const after = '2026-03-30'
    const moved = '2026-03-31'
    const { groupId } = await confirm(
      h.owner,
      draftFor(h.portions.slice(0, 1), { repeat: { count: 3, days: 1 } }),
    )
    const range = () => getWorkspace(h.owner, { date, from: date, to: moved })
    const before = await range()
    expect(before.profiles[0]?.timezone).toBe(timezone)
    expect(before.meals.map((m) => [m.date, m.time, m.groupId])).toEqual([
      [date, '19:00', groupId],
      [tomorrow, '19:00', groupId],
      [after, '19:00', groupId],
    ])
    const [first, exception, last] = before.meals
    expect(exception).toBeDefined()
    await runCommand(h.owner, {
      type: 'reschedule',
      id: exception!.id,
      version: exception!.version,
      date: moved,
      time: '20:15',
    })
    expect((await range()).meals).toEqual([
      first,
      last,
      {
        ...exception,
        date: moved,
        time: '20:15',
        version: exception!.version + 1,
      },
    ])
    const account = await exportAccountData(h.owner)
    expect(account.meals.find((m) => m.id === exception!.id)).toMatchObject({
      occurrence_date: tomorrow,
      date: moved,
    })
    expect(account.mealHistory.filter((m) => m.meal_id === exception!.id)).toEqual([
      expect.objectContaining({ date: tomorrow, time: '19:00:00', version: 1 }),
      expect.objectContaining({ date: moved, time: '20:15:00', version: 2 }),
    ])
    expect(await counts(h.owner)).toEqual({ groups: 1, meals: 3, history: 4, keys: 1 })
  })

  it('T18 SQL : profil et historiques purgés ; l’autre portion du même dîner est intacte', async () => {
    const h = await household('delete', true)
    await confirm(h.owner, draftFor(h.portions))
    const retained = await mealFor(h.owner, h.first)
    const doomed = await mealFor(h.owner, h.other)
    await runCommand(h.owner, {
      type: 'actual',
      id: doomed.id,
      version: doomed.version,
      status: 'done',
      lines: h.lines('120'),
    })
    await runCommand(h.owner, { type: 'water', date, profileId: h.other, ml: 200 })
    await runCommand(h.owner, { type: 'close', date, profileId: h.other, closed: true, skipOpen: false })
    const before = await exportAccountData(h.owner)
    expect(before.consents).toEqual([expect.objectContaining({ profile_id: h.other })])
    expect(before.mealHistory.filter((m) => m.meal_id === doomed.id)).toHaveLength(2)
    expect(before.dayHistory).toEqual([expect.objectContaining({ profile_id: h.other })])
    expect(before.water).toEqual([expect.objectContaining({ profile_id: h.other })])
    await removeProfile(h.owner, h.other, 'Profil B')
    await expect(removeProfile(h.owner, h.other, 'Profil B')).rejects.toMatchObject({ message: unavailable })
    await expect(
      runCommand(h.owner, { type: 'deleteMeal', id: doomed.id, version: doomed.version + 1 }),
    ).rejects.toMatchObject({ message: unavailable })
    await expect(exportProfileData(h.owner, h.other, date, date)).rejects.toMatchObject({
      message: unavailable,
    })
    const workspace = await getWorkspace(h.owner, { date, profileId: h.other, profileIds: [h.other] })
    expect(workspace).toMatchObject({
      profiles: [expect.objectContaining({ id: h.first })],
      meals: [],
      summary: null,
    })
    expect((await view(h.owner)).meals).toEqual([retained])
    const after = await exportAccountData(h.owner)
    expect(after.meals).toEqual(before.meals.filter((m) => m.id === retained.id))
    expect(after.mealHistory).toEqual(before.mealHistory.filter((m) => m.meal_id === retained.id))
    expect(after.mealGroups).toEqual(before.mealGroups)
    expect(after.consents).toEqual([])
    expect(after.dayHistory).toEqual([])
    expect(after.water).toEqual([])
  })

  it.each(['retrait en premier', 'suppression en premier'])(
    'recrée le profil propriétaire sans réactiver les profils retirés (%s)',
    async (order) => {
      const h = await household('recreate-self')
      const invite = async () => {
        const { consentUrl } = await runCommand(h.owner, { type: 'inviteProfile', timezone, color })
        return new URL(consentUrl!, 'https://cadence.example.test').searchParams.get('token')!
      }
      const invitation = await invite()
      const proof = newProof()
      const receipt = await acceptConsentWithRights(invitation, 'Invité retiré', proof)
      expect(receipt).not.toBeNull()
      const pending = await invite()
      if (order === 'suppression en premier') await removeProfile(h.owner, h.first, 'Profil A')
      const withdrawal = await exerciseSubjectRights(proof, { action: 'withdraw' })
      expect(withdrawal).toMatchObject({ kind: 'status', withdrawnAt: expect.any(String) })
      if (order === 'retrait en premier') await removeProfile(h.owner, h.first, 'Profil A')
      expect((await view(h.owner)).profiles).toEqual([])
      await expect(invite()).rejects.toThrow('Créez d’abord votre profil')
      expect(await acceptConsent(pending, 'Invitation antérieure')).toBe(false)
      expect(
        (await admin.query('SELECT self_created FROM public.cadence_households WHERE owner_id=$1', [h.owner]))
          .rows,
      ).toEqual([{ self_created: false }])

      const create = { type: 'createProfile', name: 'Nouveau titulaire', timezone, color } as const
      // Ancien état : le drapeau et les invitations en attente subsistaient après le retrait et la suppression.
      if (order === 'retrait en premier') {
        await admin.query('UPDATE public.cadence_households SET self_created=true WHERE owner_id=$1', [
          h.owner,
        ])
        await admin.query(
          'UPDATE public.cadence_profile_consents SET revoked_at=NULL WHERE owner_id=$1 AND accepted_at IS NULL',
          [h.owner],
        )
        expect(await acceptConsent(pending, 'Invitation antérieure')).toBe(false)
      }
      await expect(runCommand(h.owner, create)).resolves.toMatchObject({ message: 'Profil créé.' })
      const [replacement] = (await view(h.owner)).profiles
      expect((await view(h.owner)).profiles).toEqual([expect.objectContaining({ name: create.name })])
      await runCommand(h.owner, { type: 'archiveProfile', profileId: replacement!.id, archived: true })
      await expect(runCommand(h.owner, create)).rejects.toThrow('lien d’invitation')
      await runCommand(h.owner, { type: 'archiveProfile', profileId: replacement!.id, archived: false })
      expect(await acceptConsent(pending, 'Invitation antérieure')).toBe(false)
      expect(await exerciseSubjectRights(proof, { action: 'status' })).toEqual(withdrawal)
      expect(await acceptConsentWithRights(invitation, 'Sans réactivation', proof)).toEqual(receipt)
      expect(await exerciseSubjectRights(proof, { action: 'status' })).toEqual(withdrawal)
      expect(await exerciseSubjectRights(proof, { action: 'purge', confirmation: 'EFFACER' })).toEqual({
        kind: 'purged',
      })
      expect(await acceptConsentWithRights(invitation, 'Profil effacé', proof)).toBeNull()
      expect((await view(h.owner)).profiles).toEqual([expect.objectContaining({ name: create.name })])
    },
  )

  it('lie le rejeu public à la paire invitation-preuve, même après expiration de l’invitation', async () => {
    const h = await household('receipt-pair')
    const invite = async () => {
      const { consentUrl } = await runCommand(h.owner, { type: 'inviteProfile', timezone, color })
      return new URL(consentUrl!, 'https://cadence.example.test').searchParams.get('token')!
    }
    const first = await invite()
    const proofs = [newProof(), newProof()]
    const results = await Promise.all(
      proofs.map((proof) => acceptConsentWithRights(first, 'Invité 1', proof)),
    )
    expect(results.filter(Boolean)).toHaveLength(1)
    const winner = proofs[results.findIndex(Boolean)]!
    const second = await invite()
    const other = newProof()
    expect(await acceptConsentWithRights(second, 'Invité 2', other)).not.toBeNull()
    expect(await acceptConsentWithRights(first, 'Paire incorrecte', other)).toBeNull()
    expect(await acceptConsentWithRights(second, 'Paire incorrecte', winner)).toBeNull()

    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const db = await pool.connect()
    try {
      for (const [proof, visible] of [
        ['', 0],
        [hash(other), 0],
        [hash(winner), 1],
      ] as const) {
        await asScope(db, null, async () => {
          await db.query(
            "SELECT set_config('cadence.consent_digest',$1,true),set_config('cadence.rights_digest',$2,true)",
            [hash(first), proof],
          )
          expect((await db.query('SELECT id FROM public.cadence_profile_consents')).rowCount).toBe(visible)
        })
      }
    } finally {
      db.release()
    }
    const legacy = await invite()
    expect(await acceptConsent(legacy, 'Appel booléen')).toBe(true)
    expect(await acceptConsent(legacy, 'Appel booléen répété')).toBe(false)
    expect(await acceptConsentWithRights(legacy, 'Nouvelle preuve', newProof())).toBeNull()

    const expiredPending = await invite()
    await admin.query(
      `UPDATE public.cadence_profile_consents SET
      created_at=clock_timestamp()-interval '4 days',
      expires_at=clock_timestamp()-interval '1 day',
      accepted_at=CASE WHEN accepted_at IS NOT NULL THEN clock_timestamp()-interval '2 days' END
      WHERE token_digest=ANY($1::text[])`,
      [[hash(first), hash(expiredPending)]],
    )
    expect(await acceptConsentWithRights(expiredPending, 'Nouveau profil refusé', newProof())).toBeNull()
    expect(await acceptConsentWithRights(first, '', winner)).toEqual({
      rightsUrl: `/consent#droits=${winner}`,
    })
    expect((await view(h.owner)).profiles).toHaveLength(4)
  })

  it('accord et reçu uniques : rejeu avec la même preuve, export isolé, retrait durable et purge ciblée', async () => {
    const h = await household('subject-rights')
    const firstInvite = await runCommand(h.owner, { type: 'inviteProfile', timezone, color })
    const invitation = new URL(firstInvite.consentUrl!, 'https://cadence.example.test').searchParams.get(
      'token',
    )!
    const token = newProof()
    expect(await acceptConsentWithRights(invitation, 'Titulaire synthétique', token, h.owner)).toBeNull()
    const attempts = await Promise.all([
      acceptConsentWithRights(invitation, 'Sujet synthétique B', token),
      acceptConsentWithRights(invitation, 'Sujet synthétique B', token),
    ])
    const receipt = { rightsUrl: `/consent#droits=${token}` }
    expect(attempts.every((attempt) => attempt?.rightsUrl === receipt.rightsUrl)).toBe(true)
    const link = new URL(receipt.rightsUrl, 'https://cadence.example.test')
    expect(link.search).toBe('')
    expect(await acceptConsentWithRights(invitation, 'Autre nom', token)).toEqual(receipt)
    expect(await acceptConsentWithRights(invitation, 'Autre preuve', newProof())).toBeNull()
    expect(await acceptConsentWithRights(invitation, 'Titulaire synthétique', token, h.owner)).toBeNull()
    expect(await acceptConsent(invitation, 'Rejeu booléen refusé')).toBe(false)
    expect(await acceptConsent(token, 'Mauvais usage')).toBe(false)
    for (const invalid of [invitation, newProof()]) {
      expect(await exerciseSubjectRights(invalid, { action: 'status' })).toBeNull()
      expect(await exerciseSubjectRights(invalid, { action: 'export' })).toBeNull()
      expect(await exerciseSubjectRights(invalid, { action: 'withdraw' })).toBeNull()
      expect(await exerciseSubjectRights(invalid, { action: 'purge', confirmation: 'EFFACER' })).toBeNull()
    }
    const otherProfiles = (await view(h.owner)).profiles.filter(({ id }) => id !== h.first)
    expect(otherProfiles).toEqual([expect.objectContaining({ name: 'Sujet synthétique B' })])
    const other = otherProfiles[0]!
    expect(other.healthJournal).toBe('unavailable')
    const records = await admin.query(
      `SELECT owner_id,profile_id,token_digest FROM public.cadence_subject_rights
      WHERE owner_id=$1`,
      [h.owner],
    )
    const hash = createHash('sha256').update(token).digest('hex')
    expect(records.rows).toEqual([{ owner_id: h.owner, profile_id: other.id, token_digest: hash }])
    const db = await pool.connect()
    try {
      await asScope(db, h.owner, async () => {
        expect((await db.query('SELECT profile_id FROM public.cadence_subject_rights')).rows).toEqual([])
        await expect(
          db.query('SELECT token_digest FROM public.cadence_subject_rights'),
        ).rejects.toMatchObject({ code: '42501' })
      })
      await asScope(db, null, async () => {
        expect(
          (await db.query(`SELECT nullif(current_setting('cadence.rights_digest',true),'') AS digest`)).rows,
        ).toEqual([{ digest: null }])
        expect((await db.query('SELECT profile_id FROM public.cadence_subject_rights')).rows).toEqual([])
      })
    } finally {
      db.release()
    }

    const { groupId } = await confirm(
      h.owner,
      draftFor([h.portions[0]!, { profileId: other.id, lines: h.lines('150') }]),
    )
    expect((await view(h.owner)).shopping[0]?.quantity).toBe('250')
    const ownPlannedMeal = await mealFor(h.owner, h.first)
    const subjectMeal = await mealFor(h.owner, other.id)
    await runCommand(h.owner, {
      type: 'actual',
      id: ownPlannedMeal.id,
      version: ownPlannedMeal.version,
      status: 'done',
      lines: h.lines('83'),
    })
    const ownMeal = await mealFor(h.owner, h.first)
    await runCommand(h.owner, {
      type: 'actual',
      id: subjectMeal.id,
      version: subjectMeal.version,
      status: 'partial',
      lines: h.lines('137'),
    })
    await runCommand(h.owner, { type: 'water', date, profileId: other.id, ml: 200 })
    await runCommand(h.owner, {
      type: 'targets',
      date,
      profileId: other.id,
      targets: { kcal: { low: '100' } },
      restrictions: [],
    })
    await runCommand(h.owner, {
      type: 'training',
      entry: {
        date,
        time: '12:00',
        profileId: h.first,
        name: 'Séance privée A',
        sport: 'Course fictive',
        minutes: 41,
        status: 'planned',
      },
    })
    await runCommand(h.owner, {
      type: 'training',
      entry: {
        date,
        time: '12:00',
        profileId: other.id,
        name: 'Séance privée B',
        sport: 'Course fictive',
        minutes: 23,
        status: 'done',
        effort: 3,
      },
    })
    await runCommand(h.owner, {
      type: 'favorite',
      favorite: { name: 'Favori fictif', lines: h.lines('100'), presets: { [other.id]: h.lines('150') } },
    })
    expect((await getWorkspace(h.owner, { date, profileId: h.first })).summary?.actual.values.kcal).toBe('83')
    expect((await getWorkspace(h.owner, { date, profileId: other.id })).summary?.actual.values.kcal).toBe(
      '137',
    )
    expect(await exerciseSubjectRights(token, { action: 'status' })).toEqual({
      kind: 'status',
      withdrawnAt: null,
    })
    await expect(exerciseSubjectRights(token, { action: 'purge', confirmation: 'EFFACER' })).rejects.toThrow(
      'Retirez d’abord',
    )
    const exported = await exerciseSubjectRights(token, { action: 'export' })
    expect(exported).toMatchObject({
      kind: 'export',
      dataset: {
        profile: { id: 'P1', timezone },
        meals: [
          {
            profileId: 'P1',
            status: 'partial',
            plannedPortion: [{ ref: 'L1', quantity: '150', unit: 'g' }],
            actualPortion: [{ ref: 'L1', quantity: '137', unit: 'g' }],
          },
        ],
        training: [{ profileId: 'P1', minutes: 23, effort: 3 }],
        summaries: [{ profileId: 'P1', water: '200', actual: { values: { kcal: '137' } } }],
        targets: [{ date, targets: { kcal: { low: '100' } } }],
      },
    })
    const subjectJson = JSON.stringify(exported)
    for (const privateValue of [
      h.owner,
      h.first,
      other.id,
      h.ingredient,
      ownMeal.id,
      subjectMeal.id,
      groupId!,
      dinner,
      'Profil A',
      other.name,
      'Séance privée A',
      'Séance privée B',
      token,
      invitation,
      hash,
    ])
      expect(subjectJson).not.toContain(privateValue)
    const ownerJson = JSON.stringify([await view(h.owner), await exportAccountData(h.owner)])
    for (const secret of [token, hash, invitation, link.hash]) expect(ownerJson).not.toContain(secret)

    async function job(profileId: string | null, status: 'queued' | 'running' | 'ready') {
      const id = randomUUID()
      const scope = profileId === null ? 'account' : 'profile'
      await admin.query(
        `INSERT INTO public.cadence_export_jobs (id,owner_id,scope,options,profile_id) VALUES ($1,$2,$3,$4,$5)`,
        [
          id,
          h.owner,
          scope,
          profileId === null
            ? { scope }
            : { scope, profileId, from: date, to: date, sections: ['meals'], separator: ',' },
          profileId,
        ],
      )
      const file = randomUUID()
      if (status === 'ready') {
        await admin.query(
          `INSERT INTO public.cadence_export_files (job_id,id,bytes,purge_after)
          SELECT id,$2,100,expires_at FROM public.cadence_export_jobs WHERE id=$1`,
          [id, file],
        )
        await admin.query(
          `UPDATE public.cadence_export_jobs SET status='ready',options=NULL,ready_file_id=$2 WHERE id=$1`,
          [id, file],
        )
      } else if (status === 'running') {
        await admin.query(
          `UPDATE public.cadence_export_jobs SET status='running',lease_token=$2,
          lease_until=statement_timestamp()+interval '2 minutes' WHERE id=$1`,
          [id, file],
        )
      }
      return { id, file }
    }
    const ready = await job(other.id, 'ready')
    const queued = await job(other.id, 'queued')
    const running = await job(null, 'running')
    const retained = await job(h.first, 'queued')
    const withdrawal = await exerciseSubjectRights(token, { action: 'withdraw' })
    expect(withdrawal).toEqual({ kind: 'status', withdrawnAt: expect.any(String) })
    expect(await exerciseSubjectRights(token, { action: 'withdraw' })).toEqual(withdrawal)
    expect(await exerciseSubjectRights(token, { action: 'status' })).toEqual(withdrawal)
    expect(await exerciseSubjectRights(token, { action: 'export' })).toMatchObject({
      kind: 'export',
      dataset: {
        consent: { withdrawnAt: withdrawal?.kind === 'status' ? withdrawal.withdrawnAt : null },
        meals: [{ actualPortion: [{ quantity: '137' }] }],
      },
    })
    const stored = await admin.query(
      `SELECT archived,withdrawn_at IS NOT NULL AS withdrawn
      FROM public.cadence_profiles WHERE owner_id=$1 AND id=$2`,
      [h.owner, other.id],
    )
    expect(stored.rows).toEqual([{ archived: true, withdrawn: true }])
    const visible = await view(h.owner)
    expect(visible.profiles.map(({ id }) => id)).toEqual([h.first])
    expect(visible.meals).toEqual([ownMeal])
    expect((await getWorkspace(h.owner, { date, original: true })).shopping[0]?.quantity).toBe('100')
    expect(visible.favorites[0]?.presets).toEqual({})
    const accountAfterWithdrawal = await exportAccountData(h.owner)
    expect(JSON.stringify(accountAfterWithdrawal)).not.toContain(other.id)
    expect(accountAfterWithdrawal.mealGroups).toMatchObject([{ id: groupId, occurrence_count: 1 }])
    await expect(exportProfileData(h.owner, other.id, date, date)).rejects.toThrow(unavailable)
    await expect(
      runCommand(h.owner, { type: 'archiveProfile', profileId: other.id, archived: false }),
    ).rejects.toThrow('retiré son accord')
    await expect(removeProfile(h.owner, other.id, other.name)).rejects.toThrow(unavailable)
    expect(await listExports(h.owner)).toMatchObject([{ id: retained.id, status: 'queued' }])
    expect((await readExport(h.owner, ready.id)).status).toBe(404)
    const revoked = await admin.query(
      `SELECT status,ready_file_id,lease_token FROM public.cadence_export_jobs
      WHERE id=ANY($1::uuid[])`,
      [[ready.id, queued.id, running.id]],
    )
    expect(revoked.rows).toEqual(
      Array.from({ length: 3 }, () => ({ status: 'deleted', ready_file_id: null, lease_token: null })),
    )
    expect(
      (
        await admin.query(
          `SELECT purge_after <= clock_timestamp() AS due FROM public.cadence_export_files
      WHERE job_id=$1 AND id=$2`,
          [ready.id, ready.file],
        )
      ).rows,
    ).toEqual([{ due: true }])
    const scope = await pool.connect()
    try {
      await asScope(scope, h.owner, async () => {
        await expect(
          scope.query(`UPDATE public.cadence_profiles SET archived=false WHERE id=$1`, [other.id]),
        ).rejects.toMatchObject({ code: '23514' })
      })
      await asScope(scope, h.owner, async () => {
        await expect(
          scope.query(`UPDATE public.cadence_profiles SET archived=false,withdrawn_at=NULL WHERE id=$1`, [
            other.id,
          ]),
        ).rejects.toMatchObject({ code: '42501' })
      })
      await asScope(scope, h.owner, async () => {
        await expect(
          scope.query(
            `INSERT INTO public.cadence_export_jobs (id,owner_id,scope,options,profile_id)
          VALUES ($1,$2,'profile','{}',$3)`,
            [randomUUID(), h.owner, other.id],
          ),
        ).rejects.toMatchObject({ code: '42501' })
      })
    } finally {
      scope.release()
    }
    await expect(exerciseSubjectRights(token, { action: 'purge', confirmation: 'NON' })).rejects.toThrow(
      'confirmation',
    )
    expect(await exerciseSubjectRights(token, { action: 'purge', confirmation: 'EFFACER' })).toEqual({
      kind: 'purged',
    })
    expect(await exerciseSubjectRights(token, { action: 'export' })).toBeNull()
    expect(await view(h.owner)).toEqual(visible)
    expect(await counts(h.owner)).toMatchObject({ meals: 1, history: 2 })
    expect(
      (await admin.query(`SELECT 1 FROM public.cadence_subject_rights WHERE owner_id=$1`, [h.owner])).rows,
    ).toEqual([])
  })

  it('T18 SQL : supprimer un profil révoque son export déjà prêt, sans révoquer celui de l’autre profil', async () => {
    const h = await household('delete-export', true)
    // États SQL synthétiques identiques à deux résultats du worker, sans produire ni lire un ZIP.
    const ready = async (profileId: string) => {
      const job = randomUUID()
      const file = randomUUID()
      await admin.query(
        `INSERT INTO public.cadence_export_jobs (id,owner_id,scope,options,profile_id)
        VALUES ($1,$2,'profile',$3,$4)`,
        [
          job,
          h.owner,
          { scope: 'profile', profileId, from: date, to: date, sections: ['meals'], separator: ',' },
          profileId,
        ],
      )
      await admin.query(
        `INSERT INTO public.cadence_export_files (job_id,id,bytes,purge_after)
        SELECT id,$2,100,expires_at FROM public.cadence_export_jobs WHERE id=$1`,
        [job, file],
      )
      await admin.query(
        `UPDATE public.cadence_export_jobs SET status='ready',options=NULL,ready_file_id=$2 WHERE id=$1`,
        [job, file],
      )
      return job
    }
    const removed = await ready(h.other)
    const sibling = await ready(h.first)
    expect((await listExports(h.owner)).map(({ id, status }) => `${id}:${status}`).sort()).toEqual(
      [`${removed}:ready`, `${sibling}:ready`].sort(),
    )
    await removeProfile(h.owner, h.other, 'Profil B')
    await expect(exportProfileData(h.owner, h.other, date, date)).rejects.toMatchObject({
      message: unavailable,
    })
    const visible = await listExports(h.owner)
    expect(visible).toContainEqual(expect.objectContaining({ id: sibling, status: 'ready' }))
    expect(visible).not.toContainEqual(expect.objectContaining({ id: removed }))
  })
})
