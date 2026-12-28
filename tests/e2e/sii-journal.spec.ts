import { strFromU8, unzipSync } from 'fflate'
import type { Page } from '@playwright/test'
import {
  activeProfile,
  chooseOption,
  combobox,
  expect,
  go,
  profileHeading,
  register,
  signIn,
  test,
} from './fixtures'
import { appOrigin } from './loopback'

const date = '28/03/2026'
const activate = (page: Page) => page.getByRole('button', { name: 'Activer mon journal SII' })
const agreement = (page: Page) => page.getByRole('checkbox', { name: /J’accepte d’activer le journal SII/ })
const submit = (page: Page) => page.getByRole('button', { name: 'Enregistrer l’observation SII' })
const history = (page: Page) => page.getByRole('region', { name: 'Observations du jour' })
const note = 'Note digestive fictive'

async function createSelf(page: Page, timezone = 'Europe/Paris') {
  await page.getByLabel('Mon prénom ou pseudonyme').fill('Profil SII fictif')
  await page.getByLabel('Fuseau horaire').fill(timezone)
  await page.getByRole('button', { name: 'Créer mon profil', exact: true }).click()
  await expect(profileHeading(page, 'Profil SII fictif')).toBeVisible()
}

async function enable(page: Page) {
  await agreement(page).check()
  await activate(page).click()
  await expect(page.getByRole('status')).toContainText('Journal SII activé.')
}

async function withdraw(page: Page) {
  await page.getByText('Retirer mon accord SII', { exact: true }).click()
  await page.getByRole('button', { name: 'Désactiver et supprimer les observations SII' }).click()
  await expect(activate(page)).toBeVisible()
  await expect(agreement(page)).not.toBeChecked()
}

test('Journal SII : accord explicite, saisies horodatées, isolées et révocables', async ({
  page,
  context,
  browser,
  request,
}, info) => {
  await signIn(page, await register(page, request, 'Compte SII fictif'))
  await createSelf(page, 'CET')
  await go(page, 'Journal SII')
  await expect(submit(page)).toHaveCount(0)
  await expect(activate(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Ouvrir les Réglages' }).click()
  await expect(agreement(page)).not.toBeChecked()
  await activate(page).click()
  await expect(agreement(page)).toBeFocused()
  await expect(activate(page)).toBeVisible()
  await enable(page)

  await go(page, 'Journal SII')
  await page.getByLabel('Date active').fill(date)
  await expect(history(page)).toContainText('Aucune observation ce jour.')
  await page.getByLabel(/Heure de l’observation/).fill('16:40')
  await submit(page).click()
  await expect(page.getByRole('alert')).toContainText('Renseignez au moins un symptôme')
  const pain = page.getByLabel('Douleur abdominale (0–10)')
  await pain.fill('11')
  await submit(page).click()
  expect(await pain.evaluate((input: HTMLInputElement) => input.validity.rangeOverflow)).toBe(true)
  await expect(history(page).getByRole('article')).toHaveCount(0)
  await pain.fill('10')
  await page.getByLabel('Ballonnements (0–10)').fill('10')
  await chooseOption(page, combobox(page, 'Selles (échelle de Bristol)'), '7 — Liquides, sans morceaux')
  await chooseOption(page, combobox(page, 'Urgence d’aller à la selle'), 'Non')
  await chooseOption(page, combobox(page, 'Sensation d’évacuation incomplète'), 'Oui')
  await page.getByLabel('Contexte', { exact: true }).fill('Contexte digestif fictif')
  await page.getByLabel('Note', { exact: true }).fill(note)
  await submit(page).click()
  await expect(history(page)).toContainText(note)
  await expect(combobox(page, 'Urgence d’aller à la selle')).toHaveText('Non renseigné')

  await page.getByLabel(/Heure de l’observation/).fill('09:05')
  await pain.fill('0')
  await submit(page).click()
  const journalUrl = page.url()
  await expect(history(page).getByRole('article')).toHaveCount(2)
  await page.reload()
  const rows = history(page).getByRole('article')
  await expect(rows.getByRole('heading')).toHaveText(['09:05', '16:40'])
  await expect(rows.nth(0)).toContainText('0 / 10')
  await expect(rows.nth(0)).toContainText('Non renseigné')
  await expect(rows.nth(1).locator('dd')).toHaveText([
    '10 / 10',
    '10 / 10',
    '7 — Liquides, sans morceaux',
    'Non',
    'Oui',
    'Contexte digestif fictif',
    note,
  ])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
  if (process.env.CADENCE_VISUAL_EVIDENCE === 'true')
    await page.screenshot({ path: info.outputPath('journal-sii.png'), fullPage: true })

  await page.getByLabel('Date active').fill('01/07/2026')
  await page.getByLabel('Heure de l’observation (Europe/Brussels)').fill('12:00')
  await pain.fill('1')
  await submit(page).click()
  await expect(history(page).getByRole('heading', { name: '12:00' }).locator('time')).toHaveAttribute(
    'datetime',
    '2026-07-01T10:00:00+00:00',
  )

  await page.getByLabel('Date active').fill('29/03/2026')
  await page.getByLabel(/Heure de l’observation/).fill('02:30')
  await pain.fill('6')
  await submit(page).click()
  await expect(page.getByRole('alert')).toContainText('Cette heure n’existe pas ce jour-là')
  await expect(pain).toHaveValue('6')
  await expect(history(page).getByRole('article')).toHaveCount(0)

  await page.getByLabel('Date active').fill('25/10/2026')
  const time = page.getByLabel(/Heure de l’observation/)
  await time.fill('02:30')
  await pain.fill('6')
  await submit(page).click()
  await expect(page.getByRole('alert')).toContainText('Cette heure existe deux fois ce jour-là')
  await expect(time).toHaveValue('02:30')
  await expect(pain).toHaveValue('6')
  await expect(history(page).getByRole('article')).toHaveCount(0)
  await time.fill('03:00')
  await submit(page).click()
  await expect(history(page).getByRole('heading', { name: '03:00' }).locator('time')).toHaveAttribute(
    'datetime',
    '2026-10-25T02:00:00+00:00',
  )

  await go(page, 'Réglages')
  await page.getByRole('button', { name: 'Créer un lien d’invitation' }).click()
  const invite = page.getByLabel('Lien individuel à transmettre en privé')
  await expect(invite).toBeVisible()
  const guest = await browser.newContext({ baseURL: appOrigin })
  try {
    const accept = await guest.newPage()
    await accept.goto(await invite.inputValue())
    await accept.getByLabel('Prénom ou pseudonyme').fill('Invité SII fictif')
    await accept.getByRole('checkbox', { name: 'Je donne mon accord pour ce suivi.' }).check()
    await accept.getByRole('button', { name: 'Autoriser le suivi' }).click()
    await expect(accept.getByRole('link', { name: 'Ouvrir mon lien de droits' })).toBeVisible()
    await page.reload()
    await chooseOption(page, activeProfile(page), 'Invité SII fictif')
    await expect(page.getByRole('region', { name: 'Réglages du journal SII' })).toHaveCount(0)
    await go(page, 'Journal SII')
    await expect(page.getByText('Le journal SII est réservé à votre propre profil.')).toBeVisible()
    await expect(submit(page)).toHaveCount(0)
    await expect(page.getByText(note)).toHaveCount(0)
  } finally {
    await guest.close()
  }

  const otherTab = await context.newPage()
  await otherTab.goto(journalUrl)
  await expect(history(otherTab)).toContainText(note)
  await page.goto(journalUrl)
  await go(page, 'Réglages')
  await withdraw(page)
  await expect(history(otherTab)).toHaveCount(0)
  await expect(otherTab.getByRole('button', { name: 'Ouvrir les Réglages' })).toBeVisible()
  await enable(page)
  await page.goto(journalUrl)
  await expect(history(page)).toContainText('Aucune observation ce jour.')
  await expect(history(page).getByRole('article')).toHaveCount(0)
})

test('Journal SII : un fuseau non résolu bloque la saisie mais pas le retrait', async ({ page, request }) => {
  await signIn(page, await register(page, request, 'Compte fuseau fictif'))
  await createSelf(page, 'EST5EDT')
  await go(page, 'Réglages')
  await enable(page)
  await go(page, 'Journal SII')
  await expect(page.getByRole('alert')).toContainText('le fuseau du profil ne peut pas être résolu')
  await expect(submit(page)).toHaveCount(0)
  await go(page, 'Réglages')
  await withdraw(page)
})

test('Journal SII : sauvegarde téléchargeable, puis ancien lien révoqué', async ({ page, request }, info) => {
  test.skip(process.env.CADENCE_EXPORT_E2E !== 'true', 'Requiert le worker et le stockage S3 de recette.')
  // Deux confirmations sur le même client fictif, sans partager le quota IP loopback des autres scénarios.
  await page.context().setExtraHTTPHeaders({
    'x-forwarded-for': info.project.name === 'chromium-mobile-360' ? '192.0.2.42' : '192.0.2.41',
  })
  const account = await register(page, request, 'Compte export SII fictif')
  await signIn(page, account)
  await createSelf(page)
  await go(page, 'Réglages')
  await enable(page)
  await go(page, 'Journal SII')
  await page.getByLabel('Date active').fill(date)
  await page.getByLabel(/Heure de l’observation/).fill('08:00')
  await page.getByLabel('Douleur abdominale (0–10)').fill('0')
  await page.getByLabel('Note', { exact: true }).fill(note)
  await submit(page).click()
  await expect(history(page)).toContainText(note)
  await go(page, 'Réglages')
  const zip = async () => {
    const form = page
      .locator('form')
      .filter({ has: page.getByRole('heading', { name: 'Préparer un fichier ZIP' }) })
    await chooseOption(page, combobox(form, 'Périmètre'), 'Sauvegarde du compte')
    await form.getByLabel('Mot de passe du compte').fill(account.password)
    await form.getByRole('button', { name: 'Demander l’export' }).click()
    const link = page.getByRole('link', { name: 'Télécharger' })
    await expect(link).toBeVisible({ timeout: 20_000 })
    const href = (await link.getAttribute('href'))!
    const response = await page.request.get(href)
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toContain('no-store')
    return { href, files: unzipSync(await response.body()) }
  }
  const old = await zip()
  expect(JSON.parse(strFromU8(old.files['data.json']!)).siiObservations).toEqual([
    expect.objectContaining({ pain: 0, bloating: null, note }),
  ])
  expect(strFromU8(old.files['sii_observations.csv']!)).toContain(note)
  await withdraw(page)
  expect((await page.request.get(old.href)).status()).toBe(404)
  const fresh = await zip()
  expect(JSON.parse(strFromU8(fresh.files['data.json']!)).siiObservations).toEqual([])
  expect(strFromU8(fresh.files['sii_observations.csv']!)).not.toContain(note)
})
