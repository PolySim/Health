import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { maxUploadBytes, sanitizeUpload } from '../src/server/media-image'

const image = (width = 30, height = 20) =>
  sharp({ create: { width, height, channels: 3, background: '#8a6e57' } })
const upload = (body: Buffer<ArrayBufferLike>, type: string, extra?: Record<string, string>) =>
  new Request('http://127.0.0.1/api/media/fixture', {
    method: 'PUT',
    body: new Uint8Array(body),
    headers: { 'Content-Type': type, ...extra },
  })

describe('normalisation des photos', () => {
  it.each(['jpeg', 'png', 'webp'] as const)(
    'décode et réencode %s, sans métadonnées ni agrandissement',
    async (format) => {
      const source = await image().withMetadata({ orientation: 6 }).toFormat(format).toBuffer()
      expect((await sharp(source).metadata()).exif).toBeDefined()
      const result = await sanitizeUpload(upload(source, `image/${format}`))
      const metadata = await sharp(result).metadata()
      expect(metadata).toMatchObject({ format: 'webp', width: 20, height: 30, hasProfile: false })
      for (const key of ['exif', 'xmp', 'iptc', 'icc', 'orientation'] as const)
        expect(metadata[key]).toBeUndefined()
    },
  )

  it('borne les dimensions et produit une version adaptée à l’affichage', async () => {
    const large = await image(2048, 1024).png().toBuffer()
    await expect(sharp(await sanitizeUpload(upload(large, 'image/png'))).metadata()).resolves.toMatchObject({
      width: 1280,
      height: 640,
    })
    for (const [width, height] of [
      [4097, 10],
      [5000, 5000],
    ] as const) {
      const oversized = await image(width, height).png().toBuffer()
      await expect(sanitizeUpload(upload(oversized, 'image/png'))).rejects.toMatchObject({ status: 422 })
    }
  })

  it('vérifie les octets, la déclaration et le décodage complet', async () => {
    const png = await image().png().toBuffer()
    await expect(sanitizeUpload(upload(png, 'image/jpeg'))).rejects.toMatchObject({ status: 415 })
    await expect(sanitizeUpload(upload(Buffer.from('<svg/>'), 'image/png'))).rejects.toMatchObject({
      status: 415,
    })
    await expect(sanitizeUpload(upload(png.subarray(0, 40), 'image/png'))).rejects.toMatchObject({
      status: 422,
    })
    await expect(
      sanitizeUpload(upload(png, 'image/png', { 'Content-Encoding': 'gzip' })),
    ).rejects.toMatchObject({ status: 415 })
    await expect(
      sanitizeUpload(upload(png, 'image/png', { 'Content-Length': String(png.length + 1) })),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('refuse la taille annoncée ou reçue et annule le flux excédentaire', async () => {
    const png = await image().png().toBuffer()
    await expect(
      sanitizeUpload(upload(png, 'image/png', { 'Content-Length': String(maxUploadBytes + 1) })),
    ).rejects.toMatchObject({ status: 413 })
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(png)
        controller.enqueue(new Uint8Array(maxUploadBytes))
      },
      cancel() {
        cancelled = true
      },
    })
    const init: RequestInit & { duplex: 'half' } = {
      method: 'PUT',
      body: stream,
      duplex: 'half',
      headers: { 'Content-Type': 'image/png' },
    }
    const request = new Request('http://127.0.0.1/api/media/fixture', init)
    await expect(sanitizeUpload(request)).rejects.toMatchObject({ status: 413 })
    expect(cancelled).toBe(true)
  })
})
