import { createFileRoute } from '@tanstack/react-router'
import { mediaRequest } from '../../server/media.server'

const handle = ({ request, params }: { request: Request; params: { kind: string; id: string } }) =>
  mediaRequest(request, params.kind, params.id)

export const Route = createFileRoute('/api/media/$kind/$id')({
  server: { handlers: { GET: handle, PUT: handle, DELETE: handle } },
})
