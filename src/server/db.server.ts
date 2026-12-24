import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
})
pool.on('error', () => console.error('cadence: connexion PostgreSQL inactive perdue'))
export const database = drizzle(pool)
