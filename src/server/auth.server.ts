import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import nodemailer from 'nodemailer'
import { isRegistrationMode } from '../signup-registration'
import { pool } from './db.server'
import { signupInvitationPlugin } from './signup-invitation.server'

const registration = process.env.REGISTRATION ?? 'open'
if (!isRegistrationMode(registration)) throw new Error('REGISTRATION : choisir open, closed ou invite.')
export const registrationMode = registration

export const origin = new URL(process.env.BETTER_AUTH_URL ?? 'http://127.0.0.1:3121').origin
const secret = process.env.BETTER_AUTH_SECRET
if (!secret || secret.length < 32) throw new Error('BETTER_AUTH_SECRET : 32 caractères minimum.')
const secure = origin.startsWith('https://')
if (process.env.NODE_ENV === 'production' && !secure && new URL(origin).hostname !== '127.0.0.1')
  throw new Error('BETTER_AUTH_URL doit utiliser HTTPS.')
const smtp = nodemailer.createTransport(process.env.SMTP_URL ?? 'smtp://127.0.0.1:1025')
async function mail(to: string, subject: string, url: string) {
  try {
    await smtp.sendMail({
      from: process.env.SMTP_FROM ?? 'Cadence <cadence@example.test>',
      to,
      subject,
      text: subject + ' :\n' + url,
    })
  } catch {
    // Ne jamais écrire dans les logs l’adresse ou le lien de vérification.
    console.error('cadence: livraison du courriel impossible')
    throw new Error('Courriel indisponible.')
  }
}

export const auth = betterAuth({
  baseURL: origin,
  secret,
  database: pool,
  trustedOrigins: [origin],
  advanced: {
    useSecureCookies: secure,
    // In invite mode, default to the shared per-route bucket, not to client-controlled headers.
    ...(registrationMode === 'invite' && process.env.AUTH_TRUST_PROXY_IP !== 'true'
      ? { ipAddress: { ipAddressHeaders: [] } }
      : {}),
  },
  rateLimit: {
    enabled: true,
    storage: 'database',
    customRules: {
      '/verify-password': { window: 60, max: 5 },
      ...(registrationMode === 'invite' ? { '/sign-up/email': { window: 60, max: 5 } } : {}),
    },
  },
  // Better Auth diagnostics can include addresses and database errors. Keep them out of logs.
  logger: {
    level: 'warn',
    log: (level) => {
      console[level === 'error' ? 'error' : 'warn']('cadence: incident Better Auth')
    },
  },
  plugins: registrationMode === 'invite' ? [signupInvitationPlugin(pool)] : [],
  session: { cookieCache: { enabled: false } },
  user: { deleteUser: { enabled: true } },
  disabledPaths: ['/delete-user', '/delete-user/callback'],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/delete-user') return
      // Ne jamais autoriser le handler standard sur un schéma antérieur à la purge atomique.
      const trigger = await pool.query(`SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public."user"'::regclass AND tgname = 'cadence_purge_account'
          AND tgenabled IN ('O','A')`)
      if (!trigger.rowCount)
        throw new APIError('SERVICE_UNAVAILABLE', { message: 'Suppression indisponible.' })
    }),
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    autoSignIn: false,
    disableSignUp: registrationMode === 'closed',
    minPasswordLength: 12,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: ({ user, url }) => mail(user.email, 'Réinitialiser votre mot de passe Cadence', url),
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: false,
    sendVerificationEmail: ({ user, url }) => mail(user.email, 'Confirmer votre adresse Cadence', url),
  },
})
export const privacy = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
export async function identity(headers: Headers) {
  const session = await auth.api.getSession({ headers })
  return session?.user.emailVerified ? session.user : null
}

export function verifyCurrentPassword(headers: Headers, password: string) {
  // Passer par le handler HTTP applique aussi le limiteur Better Auth.
  const safe = new Headers(headers)
  safe.delete('content-length')
  safe.set('content-type', 'application/json')
  return auth.handler(
    new Request(new URL('/api/auth/verify-password', origin), {
      method: 'POST',
      headers: safe,
      body: JSON.stringify({ password }),
    }),
  )
}

export async function deleteCadenceAccount(headers: Headers, password: string, confirmation: string) {
  const empty = (status: number) => new Response(null, { status, headers: privacy })
  if (headers.get('origin') !== origin) return empty(403)
  if (confirmation !== 'SUPPRIMER' || !password || password.length > 1024) return empty(400)
  try {
    const confirmed = await verifyCurrentPassword(headers, password)
    if (!confirmed.ok) return empty(confirmed.status)
    // L’API serveur revalide le mot de passe et la session, puis supprime les identifiants
    // Better Auth dans la même transaction PostgreSQL que le trigger métier.
    return await auth.api.deleteUser({ headers, body: { password }, asResponse: true })
  } catch {
    return empty(500)
  }
}
