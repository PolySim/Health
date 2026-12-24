import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

export const storageTimeoutMs = 12_000
const zipType = 'application/zip'
export const privateCache = 'private, no-store, max-age=0'

export class ExportStorageUnavailable extends Error {}

let shared: { signature: string; storage: ReturnType<typeof makeStorage> } | undefined
export function exportStorage() {
  const { R2_ENDPOINT, R2_EXPORT_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env
  if (!R2_ENDPOINT || !R2_EXPORT_BUCKET || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY)
    throw new ExportStorageUnavailable()
  let endpoint: URL
  try {
    endpoint = new URL(R2_ENDPOINT)
  } catch {
    throw new ExportStorageUnavailable()
  }
  if (
    (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname))) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(R2_EXPORT_BUCKET)
  )
    throw new ExportStorageUnavailable()
  const signature = JSON.stringify([endpoint.href, R2_EXPORT_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY])
  if (shared?.signature === signature) return shared.storage
  const client = new S3Client({
    endpoint: endpoint.href,
    region: 'auto',
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })
  const storage = makeStorage(client, R2_EXPORT_BUCKET)
  shared = { signature, storage }
  return storage
}

function makeStorage(client: S3Client, bucket: string) {
  return {
    async put(key: string, data: Uint8Array) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: data,
          ContentLength: data.byteLength,
          ContentType: zipType,
          CacheControl: privateCache,
        }),
        { abortSignal: AbortSignal.timeout(storageTimeoutMs) },
      )
    },
    async remove(key: string) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(storageTimeoutMs),
      })
    },
    async get(key: string, bytes: number) {
      const signal = AbortSignal.timeout(storageTimeoutMs)
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal,
        })
        if (!result.Body) throw new ExportStorageUnavailable()
        const stream = result.Body.transformToWebStream()
        const reader = stream.getReader()
        const abort = () => {
          void reader.cancel().catch(() => undefined)
        }
        signal.addEventListener('abort', abort, { once: true })
        try {
          signal.throwIfAborted()
          if (result.ContentLength !== undefined && result.ContentLength !== bytes)
            throw new ExportStorageUnavailable()
          const data = new Uint8Array(bytes)
          let offset = 0
          while (true) {
            const item = await reader.read()
            signal.throwIfAborted()
            if (item.done) break
            if (offset + item.value.byteLength > data.length) throw new ExportStorageUnavailable()
            data.set(item.value, offset)
            offset += item.value.byteLength
          }
          if (offset !== bytes) throw new ExportStorageUnavailable()
          return data.buffer
        } finally {
          signal.removeEventListener('abort', abort)
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
      } catch (error) {
        if (error instanceof Error && (error.name === 'NoSuchKey' || error.name === 'NotFound')) return null
        throw new ExportStorageUnavailable()
      }
    },
  }
}
