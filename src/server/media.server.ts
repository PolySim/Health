import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { identity, origin, privacy } from './auth.server'
import { pool } from './db.server'
import { MediaError, photoType, sanitizeUpload } from './media-image'
import { getMedia, putMedia } from './media-storage'
import { workspaceIdSchema } from './workspace-schema'

const headers = { ...privacy, 'Cross-Origin-Resource-Policy': 'same-origin' }
const empty = (status: number) => new Response(null, { status, headers })
const targets = {
  food: { table: 'cadence_foods', column: 'food_id' },
  recipe: { table: 'cadence_recipes', column: 'recipe_id' },
} as const

type Target = { owner: string; id: string } & (typeof targets)[keyof typeof targets]
const args = (target: Target) => [target.owner, target.id]
const filter = (target: Target) => `owner_id=$1 AND ${target.column}=$2`

async function scoped<T>(owner: string, work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  let discard = false
  try {
    await db.query('BEGIN')
    await db.query(
      "SET LOCAL ROLE cadence_scope; SET LOCAL search_path TO pg_catalog, public; SET LOCAL lock_timeout TO '5s'",
    )
    await db.query("SELECT set_config('cadence.owner_id',$1,true)", [owner])
    // Sérialise le dernier accès/PUT et le transfert atomique des clés à la file de purge.
    const household = await db.query('SELECT 1 FROM public.cadence_households WHERE owner_id=$1 FOR SHARE', [
      owner,
    ])
    if (!household.rowCount) throw new MediaError(404)
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    try {
      await db.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    db.release(discard)
  }
}

async function read(target: Target) {
  const image = await scoped(target.owner, async (db) => {
    const {
      rows: [asset],
    } = await db.query<{ id: string; bytes: number; state: string }>(
      `SELECT id,bytes,state FROM public.media_assets WHERE ${filter(target)} FOR SHARE`,
      args(target),
    )
    if (!asset) return null
    if (asset.state !== 'ready') throw new MediaError(409)
    return getMedia(asset.id, asset.bytes)
  })
  return image
    ? new Response(new Uint8Array(image.buffer, image.byteOffset, image.byteLength), {
        headers: {
          ...headers,
          'Content-Type': photoType,
          'Content-Length': String(image.byteLength),
          'Content-Disposition': 'inline; filename="photo.webp"',
        },
      })
    : empty(404)
}

let uploads = 0
async function upload(target: Target, request: Request) {
  const owned = await scoped(
    target.owner,
    async (db) =>
      (await db.query(`SELECT 1 FROM public.${target.table} WHERE owner_id=$1 AND id=$2`, args(target)))
        .rowCount === 1,
  )
  if (!owned) return empty(404)
  if (uploads >= 2) return empty(503)
  uploads++
  try {
    const image = await sanitizeUpload(request)
    const asset = randomUUID()
    // Commit the reference before touching S3. An interrupted upload stays private and can be removed.
    const reserved = await scoped(
      target.owner,
      async (db) =>
        (
          await db.query(
            `INSERT INTO public.media_assets(owner_id,${target.column},id,bytes)
        VALUES ($1,$2,$3,$4) ON CONFLICT(owner_id,${target.column}) DO NOTHING`,
            [...args(target), asset, image.byteLength],
          )
        ).rowCount === 1,
    )
    if (!reserved) return empty(409)
    return await scoped(target.owner, async (db) => {
      const exists = await db.query(
        "SELECT 1 FROM public.media_assets WHERE owner_id=$1 AND id=$2 AND state='pending' FOR UPDATE",
        [target.owner, asset],
      )
      if (!exists.rowCount) return empty(409)
      await putMedia(asset, image)
      await db.query("UPDATE public.media_assets SET state='ready' WHERE owner_id=$1 AND id=$2", [
        target.owner,
        asset,
      ])
      return empty(201)
    })
  } finally {
    uploads--
  }
}

async function remove(target: Target) {
  return scoped(target.owner, async (db) => {
    const {
      rows: [asset],
    } = await db.query<{ id: string; cooling: boolean }>(
      `SELECT id,(state='pending' AND created_at > clock_timestamp() - interval '30 seconds') AS cooling
       FROM public.media_assets WHERE ${filter(target)} FOR UPDATE`,
      args(target),
    )
    if (!asset) return empty(404)
    // A timed-out PUT can still be settling at the object store. Do not queue its key immediately.
    if (asset.cooling) throw new MediaError(409)
    // Migration 016 atomically detaches the row and hands its key to the purge worker.
    await db.query("UPDATE public.media_assets SET state='deleting' WHERE owner_id=$1 AND id=$2", [
      target.owner,
      asset.id,
    ])
    // Fail closed on an older schema (or a disabled trigger), without leaving a stuck row.
    if (
      (
        await db.query('SELECT 1 FROM public.media_assets WHERE owner_id=$1 AND id=$2', [
          target.owner,
          asset.id,
        ])
      ).rowCount
    )
      throw new MediaError(503)
    return empty(202)
  })
}

export async function mediaRequest(request: Request, kind: string, ref: string) {
  const { method } = request
  if (method !== 'GET' && method !== 'PUT' && method !== 'DELETE') return empty(405)
  const supplied = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (
    (supplied !== null && supplied !== origin) ||
    (method !== 'GET' && supplied !== origin) ||
    (site !== null && site !== 'same-origin' && site !== 'none')
  )
    return empty(403)
  const id = workspaceIdSchema.safeParse(ref)
  if (!id.success || (kind !== 'food' && kind !== 'recipe')) return empty(404)
  try {
    const user = await identity(request.headers)
    if (!user) return empty(404)
    const target = { ...targets[kind], owner: user.id, id: id.data }
    return await (method === 'GET'
      ? read(target)
      : method === 'PUT'
        ? upload(target, request)
        : remove(target))
  } catch (error) {
    return empty(error instanceof MediaError ? error.status : 503)
  }
}
