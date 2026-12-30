import { createServerFn } from '@tanstack/react-start'
import { appendResponseHeader, getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { profileExportSections, type CiqualSearch, type Command } from './contracts'
import { deleteCadenceAccount, identity, origin, verifyCurrentPassword } from './server/auth.server'
import {
  acceptConsentWithRights,
  exerciseSubjectRights,
  getWorkspace,
  removeProfile,
  runCommand,
  searchWorkspaceCiqual,
} from './server/workspace.server'
import { WorkspaceError } from './server/workspace-nutrition'
import { deleteExport, ExportError, listExports, requestExport } from './server/export.server'
import { commandSchema, rightsTokenSchema, viewSchema, workspaceIdSchema } from './server/workspace-schema'

async function protectedCall<T>(write: boolean, action: (owner: string, headers: Headers) => Promise<T>) {
  const { headers } = getRequest()
  const requestId = globalThis.crypto.randomUUID()
  try {
    if (write && headers.get('origin') !== origin)
      return { ok: false as const, code: 'origin', requestId, message: 'Origine de la requête refusée.' }
    const user = await identity(headers)
    if (!user)
      return {
        ok: false as const,
        code: 'session',
        requestId,
        message: 'Votre session a expiré. Reconnectez-vous.',
      }
    return { ok: true as const, value: await action(user.id, headers) }
  } catch (error) {
    return {
      ok: false as const,
      code: 'unavailable',
      requestId,
      message:
        error instanceof WorkspaceError || error instanceof ExportError
          ? error.message
          : 'Action impossible. Réessayez.',
    }
  }
}

async function confirmPassword(headers: Headers, password: string) {
  const response = await verifyCurrentPassword(headers, password)
  if (!response.ok) throw new WorkspaceError('Mot de passe non confirmé. Vérifiez-le ou réessayez plus tard.')
}

export const readWorkspace = createServerFn({ method: 'GET' })
  .validator(viewSchema)
  .handler(({ data }) => protectedCall(false, (id) => getWorkspace(id, data)))
// Pas de GET ni de paramètre dans l'URL. La validation métier renvoie un message sans recopier la saisie.
export const findCiqual = createServerFn({ method: 'POST' })
  .validator((input: CiqualSearch) => input)
  .handler(({ data }) => protectedCall(true, (id) => searchWorkspaceCiqual(id, data)))
export const writeWorkspace = createServerFn({ method: 'POST' })
  .validator((input: Command) => commandSchema.parse(input))
  .handler(({ data }) =>
    protectedCall(true, async (id, headers) => {
      if (data.type !== 'deleteProfile') return runCommand(id, data)
      await confirmPassword(headers, data.password)
      return removeProfile(id, data.profileId, data.confirmation)
    }),
  )
export const submitConsent = createServerFn({ method: 'POST' })
  .validator(
    z.strictObject({
      token: z.string().max(100),
      name: z.string().max(120),
      receiptProof: rightsTokenSchema,
    }),
  )
  .handler(async ({ data }) => {
    const { headers } = getRequest()
    appendResponseHeader('Cache-Control', 'private, no-store')
    if (headers.get('origin') !== origin) return null
    const user = await identity(headers)
    return acceptConsentWithRights(data.token, data.name, data.receiptProof, user?.id)
  })

const rightsRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['status', 'export', 'withdraw']), token: z.string().max(100) }),
  z.strictObject({
    action: z.literal('purge'),
    token: z.string().max(100),
    confirmation: z.string().max(16),
  }),
])

// Le fragment n'est jamais routé au serveur. Le secret n'est envoyé que dans le corps du POST.
export const submitSubjectRights = createServerFn({ method: 'POST' })
  .validator(rightsRequest)
  .handler(async ({ data }) => {
    if (getRequest().headers.get('origin') !== origin)
      return { ok: false as const, message: 'Origine de la requête refusée.' }
    try {
      const result = await exerciseSubjectRights(data.token, data)
      return result
        ? { ok: true as const, result }
        : {
            ok: false as const,
            invalid: true as const,
            message: 'Lien individuel invalide ou profil effacé.',
          }
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof WorkspaceError ? error.message : 'Action impossible. Réessayez.',
      }
    }
  })

const requestSchema = z.object({
  options: z.union([
    z.object({ scope: z.literal('account'), separator: z.enum([',', ';']) }),
    z.object({
      scope: z.literal('profile'),
      profileId: workspaceIdSchema,
      from: z.string().max(10),
      to: z.string().max(10),
      sections: z.array(z.enum(profileExportSections)).min(1).max(profileExportSections.length),
      separator: z.enum([',', ';']),
    }),
  ]),
  password: z.string().max(128).optional(),
})

export const fetchExports = createServerFn({ method: 'GET' }).handler(() => protectedCall(false, listExports))
export const makeExport = createServerFn({ method: 'POST' })
  .validator(requestSchema)
  .handler(({ data }) =>
    protectedCall(true, async (id, headers) => {
      if (data.options.scope === 'account') await confirmPassword(headers, data.password ?? '')
      return requestExport(id, data.options)
    }),
  )
export const revokeExport = createServerFn({ method: 'POST' })
  .validator(workspaceIdSchema)
  .handler(({ data }) => protectedCall(true, (id) => deleteExport(id, data)))

const accountDeletion = z.strictObject({
  password: z.string().min(1).max(1024),
  confirmation: z.literal('SUPPRIMER'),
})
export const eraseAccount = createServerFn({ method: 'POST' })
  .validator((input: z.input<typeof accountDeletion>) => accountDeletion.safeParse(input).data ?? null)
  .handler(({ data }) =>
    protectedCall(true, async (_owner, headers) => {
      if (!data) throw new WorkspaceError('Saisissez le mot de passe et la confirmation SUPPRIMER.')
      const response = await deleteCadenceAccount(headers, data.password, data.confirmation)
      if (!response.ok) {
        throw new WorkspaceError(
          response.status === 400
            ? 'Mot de passe non confirmé.'
            : response.status === 429
              ? 'Trop de tentatives. Réessayez dans un instant.'
              : 'Suppression indisponible. Réessayez dans un instant.',
        )
      }
      for (const cookie of response.headers.getSetCookie()) appendResponseHeader('Set-Cookie', cookie)
      return null
    }),
  )
