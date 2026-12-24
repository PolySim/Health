import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  expect,
  test as base,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
  type Response,
} from '@playwright/test'
import { appOrigin, mailpitOrigin } from './loopback'

type Account = { name: string; email: string; password: string }
type Mail = { ID: string; Subject: string; To: { Address: string }[] }

export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route(
      (url) => url.origin !== appOrigin,
      (route) => route.abort(),
    )
    await use(context)
  },
})
export { expect }

async function verificationLink(request: APIRequestContext, email: string): Promise<URL> {
  const subject = 'Confirmer votre adresse Cadence'
  let id: string | undefined
  await expect
    .poll(
      async () => {
        const response = await request.get(`${mailpitOrigin}/api/v1/search`, {
          params: { query: `to:${email}` },
          maxRedirects: 0,
        })
        expect(response.status(), 'Recherche Mailpit').toBe(200)
        const { messages } = (await response.json()) as { messages?: Mail[] }
        id = messages?.find(
          (message) => message.Subject === subject && message.To.some((to) => to.Address === email),
        )?.ID
        return Boolean(id)
      },
      { message: 'Courriel de confirmation pour le destinataire synthétique exact', timeout: 10_000 },
    )
    .toBe(true)
  if (!id) throw new Error('Courriel synthétique introuvable.')
  const response = await request.get(`${mailpitOrigin}/api/v1/message/${encodeURIComponent(id)}`, {
    maxRedirects: 0,
  })
  expect(response.status(), 'Lecture du courriel synthétique Mailpit').toBe(200)
  const { Text } = (await response.json()) as { Text: string }
  const link = Text.match(/^https?:\/\/\S+$/m)?.[0]
  if (!link || !URL.canParse(link)) throw new Error('Lien de vérification manquant dans le courriel.')
  const url = new URL(link)
  if (
    url.origin !== appOrigin ||
    url.username ||
    url.password ||
    url.pathname !== '/api/auth/verify-email' ||
    !url.searchParams.has('token')
  )
    throw new Error('Le courriel ne cible pas la vérification Better Auth de cette instance.')
  return url
}

export async function withAuthCooldown<T extends APIResponse | Response>(
  attempt: () => Promise<T>,
): Promise<T> {
  const response = await attempt()
  if (response.status() !== 429) return response
  const header = response.headers()['x-retry-after'] ?? response.headers()['retry-after']
  const seconds = Number(header)
  // Respect the instance's limiter. Only repeat a request explicitly rejected before processing.
  if (!header || !Number.isInteger(seconds) || seconds < 0 || seconds > 15) return response
  await delay((seconds + 1) * 1_000)
  return attempt()
}

export async function register(page: Page, request: APIRequestContext, name: string): Promise<Account> {
  return test.step(`Inscrire et vérifier le compte synthétique ${name}`, async () => {
    const account = { name, email: `cadence-e2e-${randomUUID()}@example.test`, password: randomUUID() }
    const signup = await withAuthCooldown(() =>
      page.request.post('/api/auth/sign-up/email', {
        headers: { origin: appOrigin },
        data: { ...account, callbackURL: '/' },
        maxRedirects: 0,
      }),
    )
    expect(signup.status(), 'Inscription Better Auth').toBe(200)
    // The test-scoped request context has the app base URL; Mailpit calls use an explicit origin.
    const link = await verificationLink(request, account.email)
    const verified = await page.request.get(link.href, { maxRedirects: 0 }).catch(() => {
      throw new Error('Requête de vérification Better Auth impossible.')
    })
    expect(verified.status(), 'Redirection après vérification Better Auth').toBe(302)
    const destination = verified.headers().location
    expect(
      Boolean(destination) && new URL(destination!, appOrigin).href === `${appOrigin}/`,
      'La vérification redirige vers l’accueil sans erreur',
    ).toBe(true)
    return account
  })
}

export async function signIn(page: Page, account: Account) {
  await test.step(`Ouvrir le foyer du compte synthétique ${account.name}`, async () => {
    if (!page.url().startsWith(`${appOrigin}/`)) await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Votre carnet de bord' })).toBeVisible()
    await page.getByLabel('Adresse courriel').fill(account.email)
    await page.getByLabel('Mot de passe', { exact: true }).fill(account.password)
    const signin = await withAuthCooldown(async () => {
      const [response] = await Promise.all([
        page.waitForResponse((res) => new URL(res.url()).pathname === '/api/auth/sign-in/email'),
        page.getByRole('button', { name: 'Se connecter', exact: true }).click(),
      ])
      return response
    })
    expect(signin.status(), 'Connexion Better Auth après vérification').toBe(200)
    const landing = page.getByRole('heading', { name: 'Bienvenue dans votre foyer', exact: true })
    const alert = page.getByRole('alert')
    await expect(landing.or(alert).first(), 'Attendre le foyer ou son erreur après connexion').toBeVisible()
    if (await alert.isVisible()) throw new Error(`Le foyer ne s’ouvre pas : ${await alert.innerText()}`)
    await expect(landing, 'Le foyer vide doit être lisible après connexion').toBeVisible()
    // The account label is intentionally hidden visually at the mobile breakpoint.
    await expect(page.getByText(account.name, { exact: true })).toBeAttached()
  })
}

export const combobox = (scope: Page | Locator, name: string) =>
  scope.getByRole('combobox', { name, exact: true })
export const activeProfile = (page: Page) => combobox(page, 'Profil actif')

export async function chooseOption(page: Page, trigger: Locator, label: string) {
  await trigger.click()
  await page.getByRole('listbox').getByRole('option', { name: label, exact: true }).click()
}

const nav = (page: Page) => page.getByRole('navigation')
export const go = (page: Page, name: string) => nav(page).getByRole('button', { name, exact: true }).click()
export const profileHeading = (page: Page, name: string) =>
  page.getByRole('heading', { name: `Repas de ${name}`, exact: true })

export async function seedDemo(page: Page) {
  await page.getByRole('button', { name: 'Charger les données de démonstration' }).click()
  const trigger = activeProfile(page)
  await trigger.click()
  const profiles = page.getByRole('listbox')
  await expect(profiles.getByRole('option', { name: 'Alex', exact: true })).toBeVisible()
  await expect(profiles.getByRole('option', { name: 'Camille', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(profiles).toBeHidden()
  await go(page, 'Aujourd’hui')
}

export async function selectProfile(page: Page, name: string) {
  const trigger = activeProfile(page)
  await chooseOption(page, trigger, name)
  await expect(trigger).toHaveText(name)
  await expect(profileHeading(page, name)).toBeVisible()
}
