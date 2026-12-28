import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { CreateBucketCommand, ListBucketsCommand, S3Client } from '@aws-sdk/client-s3'

const createEnv = process.argv[2] !== '--buckets-only'
if (createEnv) {
  const example = await readFile(new URL('../.env.example', import.meta.url), 'utf8')
  try {
    await writeFile(
      new URL('../.env', import.meta.url),
      example.replace(
        /^BETTER_AUTH_SECRET=$/m,
        'BETTER_AUTH_SECRET=' + randomBytes(48).toString('base64url'),
      ),
      { flag: 'wx', mode: 0o600 },
    )
    console.log('.env généré.')
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
  }
}

// Uniquement S3 sur loopback et identifiants fictifs. La recette peut isoler son propre port.
const port = createEnv ? '5833' : (process.argv[3] ?? '5833')
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 || port === '3121')
  throw new Error('Port S3 de fixture invalide.')
const endpoint = `http://127.0.0.1:${port}`
const s3 = new S3Client({
  endpoint,
  region: 'us-east-1',
  forcePathStyle: true,
  maxAttempts: 1,
  credentials: {
    accessKeyId: 'cadence-fixture-admin',
    secretAccessKey: 'cadence-fixture-admin-secret',
  },
  requestChecksumCalculation: 'WHEN_REQUIRED',
})
try {
  let existing: string[] | undefined
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const result = await s3.send(new ListBucketsCommand({}), { abortSignal: AbortSignal.timeout(2000) })
      existing = result.Buckets?.flatMap((bucket) => bucket.Name ?? []) ?? []
      break
    } catch {
      await delay(400)
    }
  }
  if (!existing)
    throw new Error('Démarrez d’abord le stockage de développement : docker compose up -d --wait.')
  for (const Bucket of ['cadence-exports-local', 'cadence-media-local']) {
    if (!existing.includes(Bucket))
      await s3.send(new CreateBucketCommand({ Bucket }), { abortSignal: AbortSignal.timeout(5000) })
  }
  console.log('Buckets de développement prêts.')
} finally {
  s3.destroy()
}
