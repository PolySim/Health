import { readdir, readFile } from 'node:fs/promises'
import { getMigrations } from 'better-auth/db/migration'
import { auth } from '../src/server/auth.server'
import { pool } from '../src/server/db.server'

const db = await pool.connect()
try {
  await db.query("SELECT pg_advisory_lock(hashtext('cadence_migrations'))")
  await (await getMigrations(auth.options)).runMigrations()
  await db.query(
    'CREATE TABLE IF NOT EXISTS public.cadence_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  )
  const dir = new URL('../migrations/', import.meta.url)
  for (const name of (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort()) {
    if ((await db.query('SELECT name FROM public.cadence_schema_migrations WHERE name=$1', [name])).rowCount)
      continue
    // Certains scripts sont aussi utilisables directement avec psql.
    const source = (await readFile(new URL(name, dir), 'utf8'))
      .replace(/^BEGIN;\s*$/m, '')
      .replace(/^COMMIT;\s*$/m, '')
    await db.query('BEGIN')
    try {
      await db.query(source)
      await db.query('INSERT INTO public.cadence_schema_migrations(name) VALUES ($1)', [name])
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
    console.log('Migration appliquée :', name)
  }
} finally {
  await db.query("SELECT pg_advisory_unlock(hashtext('cadence_migrations'))")
  db.release()
  await pool.end()
}
