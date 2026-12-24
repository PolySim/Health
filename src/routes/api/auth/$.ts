import { createFileRoute } from '@tanstack/react-router'
import { auth, privacy, registrationMode } from '../../../server/auth.server'

async function handle({ request }: { request: Request }) {
  if (request.method === 'GET' && new URL(request.url).pathname === '/api/auth/registration') {
    return Response.json({ mode: registrationMode }, { headers: privacy })
  }
  const response = await auth.handler(request)
  for (const [key, value] of Object.entries(privacy)) response.headers.set(key, value)
  return response
}

export const Route = createFileRoute('/api/auth/$')({ server: { handlers: { GET: handle, POST: handle } } })
