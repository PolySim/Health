import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import { mintSignupInvitation, signupInvitationStatus } from '../src/server/signup-invitation.server'

const smtp = vi.hoisted(() => ({ sendMail: vi.fn() }))
vi.mock('nodemailer', () => ({ default: { createTransport: () => smtp } }))

const databaseURL = process.env.CADENCE_AUTH_TEST_DATABASE_URL
const origin = 'http://127.0.0.1:3121'
const password = 'Mot de passe fictif uniquement !'
const signupPath = '/api/auth/sign-up/email'
const syntheticEmail = () => `cadence-invite-${randomUUID()}@example.test`

describe.skipIf(!databaseURL)('invitations – PostgreSQL local jetable, migration 012', () => {
  const pools: Pool[] = []
  let db: Pool
  let auth: typeof import('../src/server/auth.server').auth

  async function loadAuth(mode: 'invite' | 'closed' | undefined) {
    vi.stubEnv('REGISTRATION', mode)
    vi.resetModules()
    const { pool } = await import('../src/server/db.server')
    pools.push(pool)
    return { pool, ...(await import('../src/server/auth.server')) }
  }

  beforeAll(async () => {
    const url = new URL(databaseURL!)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/cadence_invite_test' ||
      !url.port ||
      url.search ||
      url.hash
    ) {
      throw new Error('Choisir une base locale jetable cadence_invite_test déjà migrée.')
    }
    vi.stubEnv('DATABASE_URL', url.href)
    vi.stubEnv('BETTER_AUTH_URL', origin)
    vi.stubEnv('BETTER_AUTH_SECRET', randomBytes(32).toString('base64url'))
    vi.stubEnv('AUTH_TRUST_PROXY_IP', undefined)
    const loaded = await loadAuth('invite')
    db = loaded.pool
    auth = loaded.auth
  })

  beforeEach(async () => {
    await db.query('DELETE FROM public."rateLimit"')
    smtp.sendMail.mockReset().mockResolvedValue(undefined)
  })

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()))
    vi.unstubAllEnvs()
  })

  function post(path: string, body: object, headers?: Record<string, string>, instance = auth) {
    return instance.handler(
      new Request(new URL(path, origin), {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    )
  }

  function signup(email: string, invitationCode?: string, overrides?: object, instance = auth) {
    return post(
      signupPath,
      { email, invitationCode, name: 'Compte fictif', password, callbackURL: '/', ...overrides },
      undefined,
      instance,
    )
  }

  async function mint(email: string) {
    const invitation = await mintSignupInvitation(db, email)
    if (!invitation) throw new Error('Invitation synthétique non créée.')
    return invitation
  }

  async function accounts(...emails: string[]) {
    const { rowCount } = await db.query('SELECT 1 FROM public."user" WHERE email = ANY($1)', [emails])
    return rowCount
  }

  async function waitForLock(query: string) {
    await expect
      .poll(
        async () =>
          (
            await db.query(
              `SELECT 1 FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1`,
              [query],
            )
          ).rowCount,
        { timeout: 1750 },
      )
      .toBe(1)
  }

  it('refuse sans compte les codes manquants, inconnus, expirés et liés à une autre adresse', async () => {
    const email = syntheticEmail()
    const wrongEmail = syntheticEmail()
    const invite = await mint(email)
    const expired = await mint(email)
    await db.query(
      `UPDATE public.cadence_signup_invitations
      SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE id = $1`,
      [expired.id],
    )
    const errors = []
    for (const [address, code] of [
      [email, undefined],
      [email, randomBytes(32).toString('base64url')],
      [email, expired.code],
      [wrongEmail, invite.code],
    ] as const) {
      const denied = await signup(address, code)
      expect(denied.status).toBe(400)
      errors.push(await denied.json())
    }
    expect(new Set(errors.map((value) => JSON.stringify(value))).size).toBe(1)
    expect(await accounts(email, wrongEmail)).toBe(0)
    expect(smtp.sendMail).not.toHaveBeenCalled()
    expect(await signupInvitationStatus(db, invite.id)).toBe('disponible')
    expect(await signupInvitationStatus(db, expired.id)).toBe('expirée')
    expect(await signupInvitationStatus(db, randomUUID())).toBe('introuvable')
  })

  it('stocke seulement des empreintes, exige vérification courriel et refuse la relecture', async () => {
    const email = syntheticEmail()
    const invite = await mint(` ${email.toUpperCase()} `)
    const row = (await db.query('SELECT * FROM public.cadence_signup_invitations WHERE id = $1', [invite.id]))
      .rows[0]
    expect(!JSON.stringify(row).includes(invite.code) && !JSON.stringify(row).includes(email)).toBe(true)
    expect(row.token_digest).toMatch(/^[a-f0-9]{64}$/)
    expect(row.email_binding).toMatch(/^[a-f0-9]{64}$/)
    const created = await signup(email.toUpperCase(), invite.code)
    expect(created.status).toBe(200)
    expect((await created.json()).token).toBeNull()
    expect(created.headers.has('set-cookie')).toBe(false)
    expect(await accounts(email)).toBe(1)
    expect(await signupInvitationStatus(db, invite.id)).toBe('utilisée')
    expect((await signup(email, invite.code)).status).toBe(400)
    expect(await accounts(email)).toBe(1)
    expect(smtp.sendMail).toHaveBeenCalledTimes(1)
    const link = String(smtp.sendMail.mock.calls[0]?.[0].text).split('\n').at(-1)!
    const signIn = () => post('/api/auth/sign-in/email', { email, password })
    expect((await signIn()).status).toBe(403)
    expect((await auth.handler(new Request(link))).status).toBe(302)
    expect((await signIn()).status).toBe(200)
  })

  it('n’autorise qu’une création lorsque deux requêtes utilisent simultanément le même code', async () => {
    const email = syntheticEmail()
    const invite = await mint(email)
    const responses = await Promise.all([signup(email, invite.code), signup(email, invite.code)])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400])
    expect(await accounts(email)).toBe(1)
    expect(smtp.sendMail).toHaveBeenCalledTimes(1)
    expect(await signupInvitationStatus(db, invite.id)).toBe('utilisée')
  })

  it('ne prolonge pas un code qui expire pendant l’attente du verrou PostgreSQL', async () => {
    const email = syntheticEmail()
    const invite = await mint(email)
    const lock = await db.connect()
    let pending: Promise<Response> | undefined
    try {
      await db.query(
        `UPDATE public.cadence_signup_invitations
        SET expires_at = clock_timestamp() + interval '2 seconds' WHERE id = $1`,
        [invite.id],
      )
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM public.cadence_signup_invitations WHERE id = $1 FOR UPDATE', [
        invite.id,
      ])
      pending = signup(email, invite.code)
      await waitForLock('update %cadence_signup_invitations%')
      await lock.query(
        `SELECT pg_sleep(GREATEST(0, extract(epoch FROM expires_at - clock_timestamp())) + 0.02)
        FROM public.cadence_signup_invitations WHERE id = $1`,
        [invite.id],
      )
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
      // Do not leave an in-flight signup writing to the next test's database state.
      if (pending) await pending
    }
    expect((await pending!).status).toBe(400)
    expect(await accounts(email)).toBe(0)
    expect(await signupInvitationStatus(db, invite.id)).toBe('expirée')
  })

  it('conserve le code après un mot de passe invalide puis une erreur PostgreSQL sur l’identifiant', async () => {
    const email = syntheticEmail()
    const invite = await mint(email)
    expect((await signup(email, invite.code, { password: 'court' })).status).toBe(400)
    expect(await signupInvitationStatus(db, invite.id)).toBe('disponible')
    await db.query(
      'ALTER TABLE public.account ADD CONSTRAINT cadence_invite_test_fault CHECK (false) NOT VALID',
    )
    try {
      expect((await signup(email, invite.code)).ok).toBe(false)
      expect(await accounts(email)).toBe(0)
      expect(await signupInvitationStatus(db, invite.id)).toBe('disponible')
      expect(smtp.sendMail).not.toHaveBeenCalled()
    } finally {
      await db.query('ALTER TABLE public.account DROP CONSTRAINT cadence_invite_test_fault')
    }
    expect((await signup(email, invite.code)).status).toBe(200)
    expect(await signupInvitationStatus(db, invite.id)).toBe('utilisée')
  })

  it('refuse le succès synthétique si le code est consommé après le contrôle initial', async () => {
    const email = syntheticEmail()
    const open = await loadAuth(undefined)
    expect((await signup(email, undefined, {}, open.auth)).status).toBe(200)
    const invite = await mint(email)
    const lock = await db.connect()
    let pending: Promise<Response> | undefined
    try {
      await lock.query('BEGIN')
      await lock.query('LOCK TABLE public."user" IN ACCESS EXCLUSIVE MODE')
      pending = signup(email, invite.code)
      await waitForLock('select %"user"%')
      await lock.query('UPDATE public.cadence_signup_invitations SET used_at = now() WHERE id = $1', [
        invite.id,
      ])
      await lock.query('COMMIT')
    } catch (error) {
      await lock.query('ROLLBACK')
      throw error
    } finally {
      lock.release()
      if (pending) await pending
    }
    expect((await pending!).status).toBe(400)
    expect(await accounts(email)).toBe(1)
    expect(smtp.sendMail).toHaveBeenCalledTimes(1)
  })

  it('peut renvoyer le courriel à la connexion si le transport a échoué après la validation SQL', async () => {
    const email = syntheticEmail()
    const invite = await mint(email)
    smtp.sendMail.mockRejectedValueOnce(new Error('Panne SMTP synthétique.'))
    expect((await signup(email, invite.code)).status).toBe(200)
    expect(await signupInvitationStatus(db, invite.id)).toBe('utilisée')
    const signIn = () => post('/api/auth/sign-in/email', { email, password })
    expect((await signIn()).status).toBe(403)
    expect(smtp.sendMail).toHaveBeenCalledTimes(2)
    const link = String(smtp.sendMail.mock.calls[1]?.[0].text).split('\n').at(-1)!
    expect((await auth.handler(new Request(link))).status).toBe(302)
    expect((await signIn()).status).toBe(200)
  })

  it('applique une limite HTTP aussi aux échecs sans faire confiance aux en-têtes par défaut', async () => {
    const email = syntheticEmail()
    for (let i = 1; i <= 6; i++) {
      const response = await post(
        signupPath,
        { email, name: 'Compte fictif', password },
        { 'x-forwarded-for': `192.0.2.${i}` },
      )
      expect(response.status).toBe(i <= 5 ? 400 : 429)
    }
    expect(await accounts(email)).toBe(0)
  })

  it('préserve l’inscription par défaut et la réponse neutre aux doublons; ferme en mode closed', async () => {
    const email = syntheticEmail()
    const open = await loadAuth(undefined)
    expect(open.registrationMode).toBe('open')
    const registered = await signup(email, undefined, {}, open.auth)
    expect(registered.status).toBe(200)
    expect(await accounts(email)).toBe(1)
    const invite = await mint(email)
    const duplicate = await signup(email, invite.code)
    expect(duplicate.status).toBe(200)
    expect(Object.keys(await duplicate.json())).toEqual(Object.keys(await registered.json()))
    expect(await signupInvitationStatus(db, invite.id)).toBe('disponible')
    expect(smtp.sendMail).toHaveBeenCalledTimes(1)
    await db.query('DELETE FROM public."rateLimit"')
    const closed = await loadAuth('closed')
    expect(closed.registrationMode).toBe('closed')
    const newEmail = syntheticEmail()
    const newInvite = await mint(newEmail)
    expect((await signup(newEmail, newInvite.code, {}, closed.auth)).status).toBe(400)
    expect(await accounts(newEmail)).toBe(0)
    expect(await signupInvitationStatus(db, newInvite.id)).toBe('disponible')
  })
})
