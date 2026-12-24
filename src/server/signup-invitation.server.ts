import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { APIError, getCurrentAdapter, type BetterAuthPlugin, type Where } from 'better-auth'
import { createAuthMiddleware, isAPIError } from 'better-auth/api'
import type { Pool } from 'pg'
import { z } from 'zod'

const model = 'signupInvitation'
const table = 'cadence_signup_invitations'
const minHours = 1
export const maxInviteHours = 168
export const defaultInviteHours = 24
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const emailSchema = z.email().max(254)

function normalizeEmail(raw: string) {
  const parsed = emailSchema.safeParse(raw.trim().toLowerCase())
  return parsed.success ? parsed.data : null
}

function binding(code: string, email: string) {
  return {
    tokenDigest: createHash('sha256').update(code).digest('hex'),
    // The address is not stored, not even as a digest that can be guessed from a database dump alone.
    emailBinding: createHmac('sha256', code).update(email).digest('hex'),
  }
}

type Binding = ReturnType<typeof binding>

function unclaimed(invite: Binding): Where[] {
  return [
    { field: 'tokenDigest', value: invite.tokenDigest },
    { field: 'emailBinding', value: invite.emailBinding },
    { field: 'usedAt', value: null },
  ]
}

async function available(db: Pool, invite: Binding) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM public.cadence_signup_invitations
     WHERE token_digest = $1 AND email_binding = $2 AND used_at IS NULL AND expires_at > statement_timestamp()`,
    [invite.tokenDigest, invite.emailBinding],
  )
  return rowCount === 1
}

function unavailable() {
  return new APIError('BAD_REQUEST', {
    code: 'SIGNUP_INVITATION_UNAVAILABLE',
    message:
      'Inscription indisponible. Vérifiez les informations ou contactez le responsable de cette instance.',
  })
}

export function signupInvitationPlugin(db: Pool): BetterAuthPlugin {
  const attempts = new WeakMap<object, { invite: Binding; email: string; claimed: boolean }>()
  return {
    id: 'cadence-signup-invitations',
    schema: {
      [model]: {
        modelName: table,
        disableMigration: true, // Owned by migration 012, not by Better Auth's schema generator.
        fields: {
          tokenDigest: { type: 'string', fieldName: 'token_digest', required: true },
          emailBinding: { type: 'string', fieldName: 'email_binding', required: true },
          expiresAt: { type: 'date', fieldName: 'expires_at', required: true },
          usedAt: { type: 'date', fieldName: 'used_at', required: false },
        },
      },
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === '/sign-up/email',
          handler: createAuthMiddleware(async (ctx) => {
            const { invitationCode, email: raw } = ctx.body ?? {}
            const email = typeof raw === 'string' ? normalizeEmail(raw) : null
            if (!email || typeof invitationCode !== 'string' || !tokenPattern.test(invitationCode))
              throw unavailable()
            const invite = binding(invitationCode, email)
            if (!(await available(db, invite))) throw unavailable()
            attempts.set(ctx.context, { invite, email, claimed: false })
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === '/sign-up/email',
          handler: createAuthMiddleware(async (ctx) => {
            const attempt = attempts.get(ctx.context)
            if (!attempt || attempt.claimed || isAPIError(ctx.context.returned)) return
            // Better Auth synthesizes success for existing emails. Preserve it without burning an
            // invitation, unless it has become unavailable while this request was running.
            if (!(await available(db, attempt.invite))) {
              const error = unavailable()
              // An explicit response replaces the synthetic success status as well as its body.
              return Response.json(error.body, { status: error.statusCode })
            }
          }),
        },
      ],
    },
    init: () => ({
      options: {
        databaseHooks: {
          user: {
            create: {
              before: async (user, ctx) => {
                const attempt = ctx && attempts.get(ctx.context)
                if (ctx?.path !== '/sign-up/email' || !attempt || user.email !== attempt.email)
                  throw unavailable()
                // The PostgreSQL adapter runs native signup in a transaction. Fail closed if that
                // changes. The row update rolls back if either user or credential creation fails.
                const adapter = await getCurrentAdapter(ctx.context.adapter)
                if (adapter === ctx.context.adapter) throw unavailable()
                if (
                  (await adapter.updateMany({
                    model,
                    where: unclaimed(attempt.invite),
                    // The PostgreSQL trigger rechecks expiration after locking and sets the actual time.
                    update: { usedAt: new Date() },
                  })) !== 1
                )
                  throw unavailable()
                attempt.claimed = true
              },
            },
          },
        },
      },
    }),
  }
}

export async function mintSignupInvitation(db: Pool, rawEmail: string, hours = defaultInviteHours) {
  const email = normalizeEmail(rawEmail)
  if (!email || !Number.isInteger(hours) || hours < minHours || hours > maxInviteHours) return null
  const code = randomBytes(32).toString('base64url')
  const { tokenDigest, emailBinding } = binding(code, email)
  const id = randomUUID()
  const { rows } = await db.query<{ expires_at: Date }>(
    `INSERT INTO public.cadence_signup_invitations (id, token_digest, email_binding, expires_at)
     VALUES ($1, $2, $3, statement_timestamp() + make_interval(hours => $4)) RETURNING expires_at`,
    [id, tokenDigest, emailBinding, hours],
  )
  return { id, code, expiresAt: rows[0]!.expires_at }
}

export async function signupInvitationStatus(db: Pool, id: string) {
  if (!z.uuid().safeParse(id).success) return 'introuvable'
  const { rows } = await db.query<{ status: 'utilisée' | 'expirée' | 'disponible' }>(
    `SELECT CASE WHEN used_at IS NOT NULL THEN 'utilisée'
      WHEN expires_at <= statement_timestamp() THEN 'expirée' ELSE 'disponible' END AS status
      FROM public.cadence_signup_invitations WHERE id = $1`,
    [id],
  )
  return rows[0]?.status ?? 'introuvable'
}
