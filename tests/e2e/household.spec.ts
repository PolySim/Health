import { realpath } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import type { Page } from '@playwright/test'
import {
  activeProfile,
  chooseOption,
  combobox,
  expect,
  go,
  profileHeading,
  register,
  seedDemo,
  selectProfile,
  signIn,
  test,
} from './fixtures'

const isoDate = '2024-06-15'
const date = '15/06/2024'
const favorite = 'Dîner riz' // seedDemo in src/server/workspace.server.ts
const dinner = (page: Page) =>
  page.getByRole('article').filter({ has: page.getByRole('heading', { name: favorite, exact: true }) })
const alexPlan = 'Riz 120 g · Poulet 150 g · Huile 10 g'
const camillePlan = 'Riz 80 g · Tofu 120 g · Huile 10 g'

async function checkDinner(page: Page, plan: string, actual?: string) {
  const row = dinner(page)
  await expect(row).toHaveCount(1)
  await expect(row.getByRole('listitem')).toHaveText((actual ?? plan).split(' · '))
  await expect(row.getByText(actual ? 'Consommé' : 'Prévu', { exact: true })).toBeVisible()
  await expect(row.getByText(/^(Prévu|Réel) :/)).toHaveCount(0)
}

async function energy(page: Page, actual: string) {
  const row = page
    .getByTestId('daily-summary')
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: /^Énergie/ }) })
  await expect(row.getByRole('cell')).toHaveText([
    actual === '—' ? 'Énergie non renseignée' : actual,
    'Sans cible',
  ])
}

async function adjustRice(page: Page, before: string, after: string) {
  const row = dinner(page)
  await row.getByRole('button', { name: 'Modifier les quantités' }).click()
  const rice = row.getByLabel('Quantité de Riz', { exact: true })
  await expect(rice).toHaveValue(before)
  await rice.fill(after)
  await expect(row.getByRole('button', { name: 'Marquer comme consommé' })).toHaveCount(0)
  await row.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Repas mis à jour.')
}

async function shopping(page: Page, amounts: Record<string, string>, original = false) {
  // Rejouer le calcul domaine sur la DB éphémère où le scénario vient de saisir le repas.
  // Refuser une DB de développement, même locale : aucune route de test n’est publiée par l’application.
  const socket = await realpath(process.env.MEDIA_TEST_PG_SOCKET ?? '/nonexistent-cadence-test')
  const port = process.env.CADENCE_TEST_PG_PORT
  if (
    !/^\/(?:private\/)?tmp\/cadence-media\.[A-Za-z0-9]+$/.test(socket) ||
    !port ||
    !/^\d+$/.test(port) ||
    process.env.DATABASE_URL !== `postgres://127.0.0.1:${port}/cadence_media_test`
  )
    throw new Error('T03 requiert la base éphémère de pnpm test:postgres --e2e.')
  const response = await page.request.get('/api/auth/get-session')
  expect(response.status()).toBe(200)
  const { user } = (await response.json()) as { user: { id: string; email: string } }
  expect(user.email).toMatch(/^cadence-e2e-[\da-f-]+@example\.test$/)
  const { getWorkspace } = await import('../../src/server/workspace.server')
  const result = await getWorkspace(user.id, { date: isoDate, original })
  expect(result.shopping).toHaveLength(Object.keys(amounts).length)
  expect(
    Object.fromEntries(
      result.shopping.map((item) => [`${item.name} · ${item.state}`, `${item.quantity} ${item.unit}`]),
    ),
  ).toEqual(amounts)
}

async function setupDemo(page: Page) {
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await page.getByLabel('Date active').fill(date)
  await expect(page.getByLabel('Date active')).toHaveValue(date)
  await expect(page.getByTestId('daily-summary')).toBeVisible()
}

test('T03 – dîner favori partagé, réalisés et courses indépendants', async ({ page, request }, info) => {
  await signIn(page, await register(page, request, 'Recette T03'))
  await setupDemo(page)

  await test.step('Planifier une seule fois les deux portions du favori en moins de 30 s', async () => {
    const start = performance.now()
    await go(page, 'Ajouter')
    await expect(page.getByLabel('Date du repas')).toHaveValue(date)
    await chooseOption(page, combobox(page, 'Repas favori'), favorite)
    await page.getByRole('checkbox', { name: 'Camille', exact: true }).check()
    await page.getByRole('button', { name: 'Planifier le repas', exact: true }).click()
    if (process.env.CADENCE_VISUAL_EVIDENCE === 'true') {
      await expect(page.getByRole('button', { name: 'Confirmer la planification' })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()!.width,
      )
      await page.screenshot({ path: info.outputPath('partage.png'), fullPage: true })
    }
    await page.getByRole('button', { name: 'Confirmer la planification' }).click()
    await expect(profileHeading(page, 'Alex')).toBeVisible()
    await checkDinner(page, alexPlan)
    const elapsed = performance.now() - start
    info.annotations.push({
      type: 'planification',
      description: `${Math.round(elapsed)} ms, hors configuration`,
    })
    expect(elapsed, 'Temps automatisé du clic Ajouter à la portion enregistrée (ms)').toBeLessThan(30_000)
  })
  const alexUrl = page.url()
  await energy(page, '—')
  await selectProfile(page, 'Camille')
  await checkDinner(page, camillePlan)
  await energy(page, '—')

  const all = {
    'Riz · cru': '200 g',
    'Poulet · cru': '150 g',
    'Tofu · égoutté': '120 g',
    'Huile · tel que vendu': '20 g',
  }
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Courses' })).toHaveCount(0)
  for (const legacy of ['/shopping', '/courses', new URL(alexUrl).pathname.replace('/today', '/shopping')]) {
    await page.goto(`${legacy}?date=${isoDate}&original=oui`)
    await expect(page.getByTestId('daily-summary')).toBeVisible()
    await expect(page).toHaveURL(/\/today\?date=2024-06-15$/)
    await expect(page.getByRole('heading', { name: 'Courses', exact: true })).toHaveCount(0)
  }
  await shopping(page, all)

  // Aujourd’hui resets the date, so revisit the recorded profile/date URL.
  await page.goto(alexUrl)
  await checkDinner(page, alexPlan)
  await adjustRice(page, '120', '100')
  await checkDinner(page, alexPlan, 'Riz 100 g · Poulet 150 g · Huile 10 g')
  await energy(page, '620')
  await shopping(page, { 'Riz · cru': '80 g', 'Tofu · égoutté': '120 g', 'Huile · tel que vendu': '10 g' })
  await page.goto(alexUrl)
  await selectProfile(page, 'Camille')
  const camilleUrl = page.url()
  await checkDinner(page, camillePlan)
  await adjustRice(page, '80', '60')
  await checkDinner(page, camillePlan, 'Riz 60 g · Tofu 120 g · Huile 10 g')
  await energy(page, '468')

  await page.reload()
  await checkDinner(page, camillePlan, 'Riz 60 g · Tofu 120 g · Huile 10 g')
  await adjustRice(page, '60', '50')
  await checkDinner(page, camillePlan, 'Riz 50 g · Tofu 120 g · Huile 10 g')
  await energy(page, '433')
  await shopping(page, {})
  await shopping(page, all, true)

  await page.goto(camilleUrl)
  await checkDinner(page, camillePlan, 'Riz 50 g · Tofu 120 g · Huile 10 g')
  const actions = dinner(page).getByText('Copier, déplacer ou supprimer', { exact: true })
  await actions.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(dinner(page).getByRole('button', { name: 'Copier le repas' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(actions).toBeFocused()
  await expect(dinner(page).getByRole('button', { name: 'Copier le repas' })).toBeHidden()
  await actions.click()
  page.once('dialog', (dialog) => dialog.accept())
  await dinner(page).getByRole('button', { name: 'Supprimer le repas', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Portion supprimée.')
  await page.reload()
  await expect(profileHeading(page, 'Camille')).toBeVisible()
  await expect(dinner(page)).toHaveCount(0)
  await energy(page, '—')
  await selectProfile(page, 'Alex')
  await checkDinner(page, alexPlan, 'Riz 100 g · Poulet 150 g · Huile 10 g')
  await energy(page, '620')
  await shopping(page, {})
  await shopping(
    page,
    { 'Riz · cru': '120 g', 'Poulet · cru': '150 g', 'Huile · tel que vendu': '10 g' },
    true,
  )
})

test('Un repas ajouté est consommé ; Enregistrer retire un ingrédient, Annuler ne change rien', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Repas modifiable fictif'))
  await setupDemo(page)
  await go(page, 'Ajouter')
  await chooseOption(page, combobox(page, 'Repas favori'), favorite)
  await page.getByRole('checkbox', { name: 'Camille', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Alex', exact: true }).uncheck()
  await page.getByRole('button', { name: 'Planifier le repas', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmer la planification' }).click()
  await selectProfile(page, 'Camille')
  await checkDinner(page, camillePlan)
  await selectProfile(page, 'Alex')
  await expect(dinner(page)).toHaveCount(0)

  await go(page, 'Ajouter')
  await chooseOption(page, combobox(page, 'Repas favori'), favorite)
  await page.getByRole('button', { name: 'Ajouter le repas', exact: true }).click()
  const row = dinner(page)
  await checkDinner(page, alexPlan, alexPlan)
  await energy(page, '690')
  const edit = row.getByRole('button', { name: 'Modifier les quantités', exact: true })
  const save = row.getByRole('button', { name: 'Enregistrer', exact: true })
  const remove = (name: string) => row.getByRole('button', { name: `Retirer ${name}`, exact: true })
  await edit.click()
  await expect(row.getByRole('button', { name: /Ignorer|Partiellement/ })).toHaveCount(0)
  await remove('Huile').click()
  await save.click()
  const trimmed = 'Riz 120 g · Poulet 150 g'
  await checkDinner(page, alexPlan, trimmed)
  await energy(page, '600')
  await page.reload()
  await checkDinner(page, alexPlan, trimmed)
  await energy(page, '600')

  await edit.click()
  await remove('Poulet').click()
  await remove('Riz').click()
  await expect(save).toHaveCount(0)
  const deleteMeal = row.getByRole('button', { name: 'Supprimer le repas', exact: true })
  page.once('dialog', (dialog) => dialog.dismiss())
  await deleteMeal.click()
  await row.getByRole('button', { name: 'Annuler', exact: true }).click()
  await checkDinner(page, alexPlan, trimmed)
  await energy(page, '600')

  await edit.click()
  await remove('Poulet').click()
  await remove('Riz').click()
  page.once('dialog', (dialog) => dialog.accept())
  await deleteMeal.click()
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(row).toHaveCount(0)
  await energy(page, '—')
  await selectProfile(page, 'Camille')
  await checkDinner(page, camillePlan)
  await energy(page, '—')
})

const water = (page: Page) =>
  page.getByRole('heading', { name: 'Eau', exact: true }).locator('../..').locator('strong')

test('T02 – volumes d’eau isolés par profil dans deux onglets', async ({ page, request, context }) => {
  await signIn(page, await register(page, request, 'Recette T02'))
  await setupDemo(page)
  const other = await context.newPage()
  await other.goto(page.url())
  await selectProfile(other, 'Camille')
  await expect(water(page)).toHaveText('Non renseignée')
  await expect(water(other)).toHaveText('Non renseignée')

  await page.getByRole('button', { name: '+ 250 ml', exact: true }).click()
  await expect(water(page)).toHaveText('250 ml')
  await expect(page.getByText('250 ml', { exact: true })).toHaveCount(1)
  await other.getByRole('button', { name: '+ 500 ml', exact: true }).click()
  await expect(water(other)).toHaveText('500 ml')
  await Promise.all([page.reload(), other.reload()])
  await expect(profileHeading(page, 'Alex')).toBeVisible()
  await expect(profileHeading(other, 'Camille')).toBeVisible()
  await expect(water(page)).toHaveText('250 ml')
  await expect(water(other)).toHaveText('500 ml')
  await expect(activeProfile(page)).toHaveText('Alex')
  await expect(activeProfile(other)).toHaveText('Camille')
})
