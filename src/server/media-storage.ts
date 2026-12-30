import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { collectMedia, maxPhotoBytes, photoType } from './media-image'

export const mediaCache = 'private, no-store, max-age=0'
const timeout = () => AbortSignal.timeout(8_000)
let storage: { client: S3Client; bucket: string } | undefined

function privateBucket() {
  if (storage) return storage
  const { R2_ENDPOINT, R2_MEDIA_BUCKET, R2_MEDIA_ACCESS_KEY_ID, R2_MEDIA_SECRET_ACCESS_KEY } = process.env
  if (
    !R2_ENDPOINT ||
    !R2_MEDIA_BUCKET ||
    !R2_MEDIA_ACCESS_KEY_ID ||
    !R2_MEDIA_SECRET_ACCESS_KEY ||
    (R2_MEDIA_BUCKET === process.env.R2_EXPORT_BUCKET && process.env.R2_ALLOW_SHARED_BUCKET !== 'true') ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(R2_MEDIA_BUCKET)
  ) {
    throw new Error('Stockage photo indisponible')
  }
  const endpoint = new URL(R2_ENDPOINT)
  const local = ['127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if (
    (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && local)) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error('Stockage photo indisponible')
  }
  storage = {
    bucket: R2_MEDIA_BUCKET,
    client: new S3Client({
      endpoint: endpoint.href,
      region: process.env.R2_MEDIA_REGION ?? 'auto',
      forcePathStyle: true,
      maxAttempts: 1,
      credentials: { accessKeyId: R2_MEDIA_ACCESS_KEY_ID, secretAccessKey: R2_MEDIA_SECRET_ACCESS_KEY },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    }),
  }
  return storage
}

const path = (id: string) => `cadence/media/v1/${id}.webp`

export async function putMedia(id: string, image: Uint8Array) {
  const { client, bucket } = privateBucket()
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: path(id),
      Body: image,
      ContentType: photoType,
      ContentLength: image.byteLength,
      CacheControl: mediaCache,
    }),
    { abortSignal: timeout() },
  )
}

export async function getMedia(id: string, bytes: number) {
  const { client, bucket } = privateBucket()
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > maxPhotoBytes) throw new Error('Photo indisponible')
  const signal = timeout()
  const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: path(id) }), {
    abortSignal: signal,
  })
  if (!Body) throw new Error('Photo indisponible')
  const stream = Body.transformToWebStream()
  if (ContentLength !== undefined && ContentLength !== bytes) {
    void stream.cancel().catch(() => undefined)
    throw new Error('Photo indisponible')
  }
  const image = await collectMedia(stream, bytes, signal)
  if (image.byteLength !== bytes) throw new Error('Photo indisponible')
  return image
}

export async function deleteMedia(id: string) {
  const { client, bucket } = privateBucket()
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: path(id) }), { abortSignal: timeout() })
}
