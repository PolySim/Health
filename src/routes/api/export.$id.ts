import { createFileRoute } from '@tanstack/react-router'
import { identity, privacy } from '../../server/auth.server'
import { readExport } from '../../server/export.server'

export const Route = createFileRoute('/api/export/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const user = await identity(request.headers)
        return user ? readExport(user.id, params.id) : new Response(null, { status: 404, headers: privacy })
      },
    },
  },
})
