import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { pool } from './db.server'
import {
  archiveLimits,
  buildExport,
  exportInputSchema,
  ExportTooLarge,
  type ExportOptions,
} from './export-archive'
import { exportStorage, privateCache } from './export-storage'
import { deleteMedia } from './media-storage'
import { workspaceIdSchema, workspaceUserIdSchema } from './workspace-schema'
import { exportAccountData, exportProfileData } from './workspace.server'

export type { ExportInput } from './export-archive'
type ErrorCode = 'invalid' | 'not_found' | 'quota' | 'unavailable'
const messages: Record<ErrorCode, string> = {
  invalid: 'Demande d’export invalide. Vérifiez le profil, les dates et les rubriques.',
  not_found: 'Élément introuvable ou indisponible.',
  quota: 'Limite de 8 demandes sur la période de conservation atteinte.',
  unavailable: 'Export indisponible. Réessayez dans un instant.',
}
export class ExportError extends Error {
  constructor(readonly code: ErrorCode) {
    super(messages[code])
    this.name = 'ExportError'
  }
}

type FailureCode = 'too_large' | 'generation_failed'
export type ExportJob = {
  id: string
  scope: ExportOptions['scope']
  status: 'queued' | 'running' | 'ready' | 'failed'
  createdAt: Date
  expiresAt: Date
  bytes: number | null
  error: FailureCode | null
}
type DbContext = { owner: string } | { worker: true }
const worker = { worker: true } as const
const projection = `j.id,j.scope,j.status,j.created_at AS "createdAt",j.expires_at AS "expiresAt",f.bytes,j.failure_code AS error`
const jobs = 'public.cadence_export_jobs'
const files = 'public.cadence_export_files'
const currentArchive = 'f.format_version = 2'
const protectedHeaders = {
  'Cache-Control': privateCache,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}
const notFound = () => new Response(null, { status: 404, headers: protectedHeaders })
const unavailable = () => new Response(null, { status: 503, headers: protectedHeaders })

// Rien n'est pris de la requête HTTP ici : owner est l'identité de session fournie par l'appelant.
async function tx<T>(context: DbContext, run: (db: PoolClient) => Promise<T>): Promise<T> {
  let db: PoolClient | undefined
  let discard = false
  try {
    db = await pool.connect()
    await db.query('BEGIN')
    await db.query(
      'owner' in context ? 'SET LOCAL ROLE cadence_scope' : 'SET LOCAL ROLE cadence_export_worker',
    )
    await db.query(
      "SET LOCAL search_path TO pg_catalog, public; SET LOCAL lock_timeout TO '5s'; SET LOCAL statement_timeout TO '15s'",
    )
    if ('owner' in context) await db.query("SELECT set_config('cadence.owner_id', $1, true)", [context.owner])
    const result = await run(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    if (db)
      try {
        await db.query('ROLLBACK')
      } catch {
        discard = true
      }
    if (error instanceof ExportError) throw error
    // Les erreurs SQL/SDK peuvent contenir identifiants, détails de requête ou configuration.
    throw new ExportError('unavailable')
  } finally {
    db?.release(discard)
  }
}

export async function requestExport(owner: string, input: unknown): Promise<ExportJob> {
  if (!workspaceUserIdSchema.safeParse(owner).success) throw new ExportError('not_found')
  const parsed = exportInputSchema.safeParse(input)
  if (!parsed.success) throw new ExportError('invalid')
  const options = parsed.data
  try {
    exportStorage()
  } catch {
    throw new ExportError('unavailable')
  }
  return tx({ owner }, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('cadence_export_request'), hashtext($1))", [owner])
    if (options.scope === 'profile') {
      const profile = await db.query('SELECT 1 FROM public.cadence_profiles WHERE owner_id=$1 AND id=$2', [
        owner,
        options.profileId,
      ])
      if (!profile.rowCount) throw new ExportError('not_found')
    }
    const quota = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${jobs}
      WHERE owner_id=$1 AND expires_at > statement_timestamp()`,
      [owner],
    )
    if ((quota.rows[0]?.count ?? 0) >= 8) throw new ExportError('quota')
    const result = await db.query<ExportJob>(
      `INSERT INTO ${jobs} (id,owner_id,scope,options,profile_id) VALUES ($1,$2,$3,$4,$5)
      RETURNING id,scope,status,created_at AS "createdAt",expires_at AS "expiresAt",NULL::int AS bytes,failure_code AS error`,
      [
        randomUUID(),
        owner,
        options.scope,
        JSON.stringify(options),
        options.scope === 'profile' ? options.profileId : null,
      ],
    )
    return result.rows[0]!
  })
}

export async function listExports(owner: string): Promise<ExportJob[]> {
  if (!workspaceUserIdSchema.safeParse(owner).success) return []
  return tx(
    { owner },
    async (db) =>
      (
        await db.query<ExportJob>(
          `SELECT ${projection} FROM ${jobs} j
      LEFT JOIN ${files} f ON f.job_id=j.id AND f.id=j.ready_file_id
      WHERE j.owner_id=$1 AND j.expires_at > statement_timestamp() AND j.status NOT IN ('deleted','expired')
        AND (j.status <> 'ready' OR ${currentArchive})
      ORDER BY j.created_at DESC,j.id DESC LIMIT 8`,
          [owner],
        )
      ).rows,
  )
}

type ObjectRef = { id: string; object_key: string }
type ReadyObject = ObjectRef & { bytes: number }
const readyObject = (owner: string, id: string) =>
  tx(
    { owner },
    async (db) =>
      (
        await db.query<ReadyObject>(
          `SELECT f.id,f.object_key,f.bytes
  FROM ${jobs} j JOIN ${files} f ON f.job_id=j.id AND f.id=j.ready_file_id
  WHERE j.owner_id=$1 AND j.id=$2 AND j.status='ready' AND j.expires_at > statement_timestamp()
  AND ${currentArchive} AND f.bytes BETWEEN 1 AND $3`,
          [owner, id, archiveLimits.zipBytes],
        )
      ).rows[0],
  )

export async function readExport(owner: string, id: string): Promise<Response> {
  const ref = workspaceIdSchema.safeParse(id)
  if (!ref.success || !workspaceUserIdSchema.safeParse(owner).success) return notFound()
  try {
    const file = await readyObject(owner, ref.data)
    if (!file) return notFound()
    let body: ArrayBuffer | null
    try {
      body = await exportStorage().get(file.object_key, file.bytes)
    } catch {
      return (await readyObject(owner, ref.data))?.id === file.id ? unavailable() : notFound()
    }
    // Réautoriser après l'accès réseau en cas de révocation/expiration pendant la lecture.
    if (!body || (await readyObject(owner, ref.data))?.id !== file.id) return notFound()
    return new Response(body, {
      headers: {
        ...protectedHeaders,
        'Content-Type': 'application/zip',
        'Content-Length': String(file.bytes),
        'Content-Disposition': 'attachment; filename="cadence-export.zip"',
      },
    })
  } catch {
    return unavailable()
  }
}

async function purgeObject(context: DbContext, file: ObjectRef) {
  await exportStorage().remove(file.object_key)
  await tx(context, async (db) => {
    await db.query(`DELETE FROM ${files} WHERE id=$1`, [file.id])
  })
}

export async function deleteExport(owner: string, id: string): Promise<boolean> {
  const ref = workspaceIdSchema.safeParse(id)
  if (!ref.success || !workspaceUserIdSchema.safeParse(owner).success) return false
  const context = { owner }
  const deleted = await tx(context, async (db) => {
    const found = (
      await db.query<{ ready_file_id: string | null }>(
        `SELECT ready_file_id FROM ${jobs}
      WHERE owner_id=$1 AND id=$2 AND expires_at > statement_timestamp() AND status NOT IN ('deleted','expired') FOR UPDATE`,
        [owner, ref.data],
      )
    ).rows[0]
    if (!found) return null
    await db.query(
      `UPDATE ${jobs} SET status='deleted', options=NULL, lease_token=NULL, lease_until=NULL, ready_file_id=NULL,
      failure_code=NULL WHERE owner_id=$1 AND id=$2`,
      [owner, ref.data],
    )
    const file = found.ready_file_id
      ? (
          await db.query<ObjectRef>(
            `UPDATE ${files} SET purge_after=statement_timestamp()
      WHERE job_id=$1 AND id=$2 RETURNING id,object_key`,
            [ref.data, found.ready_file_id],
          )
        ).rows[0]
      : undefined
    return { file }
  })
  if (!deleted) return false
  // Révocation engagée en SQL avant l'appel réseau. En cas d'échec, la purge reste due.
  if (deleted.file)
    try {
      await purgeObject(context, deleted.file)
    } catch {
      /* le worker réessaiera */
    }
  return true
}

type Claim = {
  id: string
  owner_id: string
  scope: ExportOptions['scope']
  options: unknown
  token: string
  object_key: string
}
async function claimExport(): Promise<Claim | undefined> {
  return tx(worker, async (db) => {
    const token = randomUUID()
    const claim = (
      await db.query<Omit<Claim, 'token' | 'object_key'>>(
        `WITH candidate AS (
      SELECT id FROM ${jobs} WHERE expires_at > statement_timestamp() AND attempts < 3
        AND ((status='queued' AND available_at <= statement_timestamp()) OR (status='running' AND lease_until <= statement_timestamp()))
      ORDER BY CASE WHEN status='queued' THEN available_at ELSE lease_until END,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE ${jobs} j SET status='running', attempts=attempts+1, lease_token=$1, lease_until=statement_timestamp()+interval '2 minutes'
      FROM candidate WHERE j.id=candidate.id RETURNING j.id,j.owner_id,j.scope,j.options`,
        [token],
      )
    ).rows[0]
    if (!claim) return undefined
    // Une clé distincte par tentative. Sa trace est commise avant tout PUT, même si le worker disparaît.
    const { object_key } = (
      await db.query<ObjectRef>(
        `INSERT INTO ${files} (job_id,id,format_version,purge_after)
      VALUES ($1,$2,2,statement_timestamp()+interval '5 minutes') RETURNING object_key`,
        [claim.id, token],
      )
    ).rows[0]!
    return { ...claim, token, object_key }
  })
}

async function reapExports() {
  const due = await tx(worker, async (db) => {
    await db.query(`WITH expired AS (SELECT id FROM ${jobs} WHERE expires_at <= statement_timestamp()
      AND status NOT IN ('deleted','expired') ORDER BY expires_at,id LIMIT 50 FOR UPDATE SKIP LOCKED)
      UPDATE ${jobs} j SET status='expired',options=NULL,lease_token=NULL,lease_until=NULL,ready_file_id=NULL,failure_code=NULL
      FROM expired WHERE j.id=expired.id`)
    await db.query(`WITH spent AS (SELECT id FROM ${jobs} WHERE status='running' AND attempts=3 AND lease_until <= statement_timestamp()
      ORDER BY lease_until,id LIMIT 50 FOR UPDATE SKIP LOCKED)
      UPDATE ${jobs} j SET status='failed',options=NULL,lease_token=NULL,lease_until=NULL,failure_code='generation_failed'
      FROM spent WHERE j.id=spent.id`)
    await db.query(`WITH stale AS (SELECT j.id FROM ${jobs} j WHERE (j.owner_id IS NULL OR j.expires_at <= statement_timestamp())
      AND j.status IN ('deleted','expired') AND NOT EXISTS (SELECT 1 FROM ${files} f WHERE f.job_id=j.id)
      ORDER BY j.expires_at,j.id LIMIT 50 FOR UPDATE SKIP LOCKED)
      DELETE FROM ${jobs} j USING stale WHERE j.id=stale.id`)
    return (
      await db.query<ObjectRef>(`WITH due AS (SELECT f.id FROM ${files} f JOIN ${jobs} j ON j.id=f.job_id
      WHERE f.purge_after <= statement_timestamp() AND j.ready_file_id IS DISTINCT FROM f.id
      ORDER BY f.purge_after,f.id LIMIT 10 FOR UPDATE OF f SKIP LOCKED)
      UPDATE ${files} f SET purge_after=statement_timestamp()+interval '1 minute' FROM due WHERE f.id=due.id
      RETURNING f.id,f.object_key`)
    ).rows
  })
  const results = await Promise.allSettled(due.map((file) => purgeObject(worker, file)))
  return {
    purged: results.filter((result) => result.status === 'fulfilled').length,
    purgeErrors: results.filter((result) => result.status === 'rejected').length,
  }
}

async function markFailure(claim: Claim, failure: FailureCode) {
  return tx(worker, async (db) => {
    const result = (
      await db.query<{ status: 'queued' | 'failed' }>(
        `UPDATE ${jobs} SET
      status=CASE WHEN attempts=3 OR $3='too_large' THEN 'failed' ELSE 'queued' END,
      options=CASE WHEN attempts=3 OR $3='too_large' THEN NULL ELSE options END,
      failure_code=CASE WHEN attempts=3 OR $3='too_large' THEN $3 ELSE NULL END,
      available_at=statement_timestamp()+attempts*interval '30 seconds', lease_token=NULL, lease_until=NULL
      WHERE id=$1 AND lease_token=$2 AND lease_until > statement_timestamp() AND expires_at > statement_timestamp() RETURNING status`,
        [claim.id, claim.token, failure],
      )
    ).rows[0]
    return !result ? 'abandoned' : result.status === 'failed' ? 'failed' : 'retry'
  })
}

async function publish(claim: Claim, bytes: number) {
  return tx(worker, async (db) => {
    const row = (
      await db.query<{ expires_at: Date }>(
        `UPDATE ${jobs} SET status='ready',options=NULL,ready_file_id=$2,
      lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2 AND lease_until > statement_timestamp()
      AND expires_at > statement_timestamp() RETURNING expires_at`,
        [claim.id, claim.token],
      )
    ).rows[0]
    if (!row) return false
    await db.query(`UPDATE ${files} SET bytes=$3,purge_after=$4 WHERE job_id=$1 AND id=$2`, [
      claim.id,
      claim.token,
      bytes,
      row.expires_at,
    ])
    return true
  })
}

async function processClaim(claim: Claim) {
  const { id, owner_id, token } = claim
  let bytes: Uint8Array
  try {
    const options = exportInputSchema.parse(claim.options)
    if (options.scope !== claim.scope) throw new ExportError('invalid')
    bytes =
      options.scope === 'profile'
        ? await buildExport({
            scope: 'profile',
            options,
            data: await exportProfileData(owner_id, options.profileId, options.from, options.to),
          })
        : await buildExport({ scope: 'account', options, data: await exportAccountData(owner_id) })
  } catch (error) {
    return markFailure(claim, error instanceof ExportTooLarge ? 'too_large' : 'generation_failed')
  }

  const canWrite = await tx(worker, async (db) =>
    Boolean(
      (
        await db.query(
          `SELECT 1 FROM ${jobs} WHERE id=$1 AND lease_token=$2
    AND lease_until > statement_timestamp()+interval '15 seconds' AND expires_at > statement_timestamp()+interval '15 seconds'`,
          [id, token],
        )
      ).rowCount,
    ),
  )
  if (!canWrite) return 'abandoned'
  try {
    await exportStorage().put(claim.object_key, bytes)
  } catch {
    return markFailure(claim, 'generation_failed')
  }
  // Deliberately do not delete on an ambiguous DB commit: the now-ready file might be referenced.
  if (await publish(claim, bytes.byteLength)) return 'ready'
  try {
    await purgeObject(worker, { id: token, object_key: claim.object_key })
  } catch {
    /* durable delayed purge */
  }
  return 'abandoned'
}

// Les suppressions de photos et de comptes alimentent la même file sans références au foyer.
async function reapMedia() {
  const due = await tx(
    worker,
    async (db) =>
      (
        await db.query<{ id: string }>(`WITH due AS (
    SELECT id FROM public.cadence_media_purge WHERE purge_after <= statement_timestamp()
    ORDER BY purge_after,id LIMIT 10 FOR UPDATE SKIP LOCKED
  ) UPDATE public.cadence_media_purge m SET purge_after=statement_timestamp()+interval '1 minute'
    FROM due WHERE m.id=due.id RETURNING m.id`)
      ).rows,
  )
  const results = await Promise.allSettled(
    due.map(async ({ id }) => {
      await deleteMedia(id)
      await tx(worker, async (db) => {
        await db.query('DELETE FROM public.cadence_media_purge WHERE id=$1', [id])
      })
    }),
  )
  const purged = results.filter((result) => result.status === 'fulfilled').length
  return { purged, purgeErrors: results.length - purged }
}

/** Une itération bornée : entretien des deux espaces privés, puis au plus une génération de ZIP. */
export async function processExportQueue() {
  const media = await reapMedia()
  try {
    exportStorage()
  } catch {
    throw new ExportError('unavailable')
  }
  const exports = await reapExports()
  const claim = await claimExport()
  return {
    purged: exports.purged + media.purged,
    purgeErrors: exports.purgeErrors + media.purgeErrors,
    job: claim ? await processClaim(claim) : ('idle' as const),
  }
}
