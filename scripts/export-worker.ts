import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { pool } from '../src/server/db.server'
import { processExportQueue } from '../src/server/export.server'

// Une passe, sans identifiant de compte, contenu privé ou détail d'erreur dans la sortie.
// Exemple : npx tsx scripts/export-worker.ts (à planifier dans le processus worker).
async function main() {
  const watch = process.argv[2] === '--watch' && process.argv.length === 3
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort())
  try {
    if (!watch && process.argv.length !== 2) throw new Error('arguments')
    do {
      try {
        const result = await processExportQueue()
        if (!watch || result.job !== 'idle' || result.purged || result.purgeErrors)
          console.info(JSON.stringify(result))
        if (!watch && (result.purgeErrors || result.job === 'failed')) process.exitCode = 1
      } catch {
        console.error('Worker export indisponible : vérifiez la base, la migration et la configuration R2.')
        if (!watch) process.exitCode = 1
      }
      if (watch && !stop.signal.aborted) {
        try {
          await delay(2000, undefined, { signal: stop.signal })
        } catch {
          break
        }
      }
    } while (watch && !stop.signal.aborted)
  } finally {
    try {
      await pool.end()
    } catch {
      process.exitCode = 1
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main()
