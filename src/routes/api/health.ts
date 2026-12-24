import { createFileRoute } from '@tanstack/react-router'
import { sql } from 'drizzle-orm'
import { database } from '../../server/db.server'

export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: async () => {
        try {
          await database.execute(sql`select 1 from public.cadence_schema_migrations limit 1`)
          return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
        } catch {
          return Response.json(
            { status: 'unavailable' },
            { status: 503, headers: { 'Cache-Control': 'no-store' } },
          )
        }
      },
    },
  },
})
