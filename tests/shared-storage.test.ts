import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, vi } from 'vitest'
import { exportStorage } from '../src/server/export-storage'
import { deleteMedia, getMedia, putMedia } from '../src/server/media-storage'

it('exige un accord explicite pour partager le bucket et sépare les suppressions par préfixe', async () => {
  const objects = new Map<string, Buffer>()
  let requests = 0
  const r2 = createServer(async (req, res) => {
    requests++
    const key = req.url?.split('?')[0] ?? ''
    if (req.method === 'PUT') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      objects.set(key, Buffer.concat(chunks))
      res.writeHead(200).end()
    } else if (req.method === 'GET') {
      const body = objects.get(key)
      if (body) res.writeHead(200, { 'Content-Length': body.length }).end(body)
      else res.writeHead(404).end()
    } else if (req.method === 'DELETE') {
      objects.delete(key)
      res.writeHead(204).end()
    } else res.writeHead(405).end()
  })
  await new Promise<void>((resolve) => r2.listen(0, '127.0.0.1', resolve))
  try {
    vi.stubEnv('R2_ENDPOINT', `http://127.0.0.1:${(r2.address() as AddressInfo).port}`)
    vi.stubEnv('R2_MEDIA_BUCKET', 'fixture-private')
    vi.stubEnv('R2_EXPORT_BUCKET', 'fixture-private')
    vi.stubEnv('R2_MEDIA_ACCESS_KEY_ID', 'fixture-key')
    vi.stubEnv('R2_MEDIA_SECRET_ACCESS_KEY', 'fixture-secret')
    vi.stubEnv('R2_ACCESS_KEY_ID', 'fixture-key')
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'fixture-secret')

    const id = randomUUID()
    const photo = new Uint8Array([5, 6, 7])
    for (const optIn of [undefined, 'false', 'TRUE']) {
      vi.stubEnv('R2_ALLOW_SHARED_BUCKET', optIn)
      await expect(putMedia(id, photo)).rejects.toThrow('Stockage photo indisponible')
    }
    expect(requests).toBe(0)

    vi.stubEnv('R2_ALLOW_SHARED_BUCKET', 'true')
    const exports = exportStorage()
    const zip = new Uint8Array([80, 75, 3, 4])
    const zipKey = `cadence/exports/v1/${id}.zip`
    const photoKey = `/fixture-private/cadence/media/v1/${id}.webp`
    await putMedia(id, photo)
    await exports.put(zipKey, zip)
    const keys = [photoKey, `/fixture-private/${zipKey}`]
    expect([...objects.keys()]).toEqual(keys)

    await exports.remove(zipKey)
    expect([...objects.keys()]).toEqual([photoKey])
    expect(new Uint8Array(await getMedia(id, photo.length))).toEqual(photo)
    await exports.put(zipKey, zip)
    await deleteMedia(id)
    expect([...objects.keys()]).toEqual([`/fixture-private/${zipKey}`])
    expect(new Uint8Array((await exports.get(zipKey, zip.length))!)).toEqual(zip)
    await exports.remove(zipKey)
    expect(objects.size).toBe(0)
  } finally {
    r2.closeAllConnections()
    await new Promise<void>((resolve) => r2.close(() => resolve()))
    vi.unstubAllEnvs()
  }
})
