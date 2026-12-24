import sharp from 'sharp'

export const maxUploadBytes = 10 * 1024 * 1024
export const maxPhotoBytes = 2 * 1024 * 1024
export const photoType = 'image/webp'
const maxSide = 4096
const renderedSide = 1280
const formats = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
])

export class MediaError extends Error {
  constructor(readonly status: number) {
    super('Photo indisponible')
  }
}

// Neither Fetch's arrayBuffer() nor the S3 SDK's unbounded collection is used.
export async function collectMedia(
  stream: ReadableStream<Uint8Array>,
  max: number,
  signal: AbortSignal,
): Promise<Buffer<ArrayBuffer>> {
  const reader = stream.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  const data = Buffer.allocUnsafe(max)
  let length = 0
  let done = false
  try {
    while (true) {
      signal.throwIfAborted()
      const item = await reader.read()
      signal.throwIfAborted()
      if (item.done) {
        done = true
        return data.subarray(0, length)
      }
      if (item.value.byteLength > max - length) throw new MediaError(413)
      data.set(item.value, length)
      length += item.value.byteLength
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!done) cancel()
    reader.releaseLock()
  }
}

function signature(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return null
}

export async function sanitizeUpload(request: Request) {
  const format = formats.get(request.headers.get('content-type')?.toLowerCase() ?? '')
  const encoding = request.headers.get('content-encoding')?.toLowerCase()
  if (!format || (encoding && encoding !== 'identity')) throw new MediaError(415)
  const header = request.headers.get('content-length')
  if (header !== null && !/^\d+$/.test(header)) throw new MediaError(400)
  if (header !== null && Number(header) > maxUploadBytes) throw new MediaError(413)
  if (!request.body) throw new MediaError(400)

  const deadline = AbortSignal.timeout(12_000)
  let bytes: Buffer
  try {
    bytes = await collectMedia(
      request.body,
      header === null ? maxUploadBytes : Number(header),
      AbortSignal.any([request.signal, deadline]),
    )
  } catch (error) {
    if (error instanceof MediaError) throw error
    throw new MediaError(deadline.aborted ? 408 : 400)
  }
  if (header !== null && Number(header) !== bytes.byteLength) throw new MediaError(400)
  if (signature(bytes) !== format) throw new MediaError(415)

  let output: Buffer<ArrayBufferLike>
  try {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: maxSide ** 2 }).timeout({ seconds: 5 })
    const info = await image.metadata()
    if (
      info.format !== format ||
      !info.width ||
      !info.height ||
      info.width > maxSide ||
      info.height > maxSide ||
      (info.pages ?? 1) !== 1
    )
      throw new MediaError(422)
    // Re-encode pixels only (no EXIF, ICC, XMP, filename, or original file).
    output = await image
      .autoOrient()
      .resize(renderedSide, renderedSide, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82, effort: 3 })
      .toBuffer()
  } catch {
    throw new MediaError(422)
  }
  if (!output.byteLength || output.byteLength > maxPhotoBytes) throw new MediaError(413)
  return output
}
