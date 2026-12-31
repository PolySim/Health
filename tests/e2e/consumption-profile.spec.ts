import { expect, test } from '@playwright/test'
import { activeProfile, chooseOption, go, register, seedDemo, selectProfile, signIn } from './fixtures'

test('Bilan : les volumes consommés suivent le profil et la période', async ({ page, request }) => {
  await signIn(page, await register(page, request, 'Historique fictif'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await page.getByRole('button', { name: '+ 250 ml', exact: true }).click()
  await expect(page.getByText('250 ml', { exact: true })).toBeVisible()
  await go(page, 'Bilan')
  const chart = page.getByTestId('consumption-chart')
  const metric = chart.getByRole('combobox', { name: 'Apport affiché' })
  await chooseOption(page, metric, 'Eau (ml)')
  await expect(chart.locator('[data-date]')).toHaveCount(30)
  await chart.getByRole('button', { name: '90 jours' }).click()
  await expect(chart.locator('[data-date]')).toHaveCount(90)
  await expect(chart.locator('output')).toContainText('250 ml')
  await expect(chart.getByRole('slider')).toHaveValue('89')
  await chart.getByRole('slider').press('ArrowLeft')
  await expect(chart.locator('output')).toContainText('Non renseigné')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
  await chooseOption(page, activeProfile(page), 'Camille')
  await expect(page.getByRole('heading', { name: 'Adéquation aux objectifs de Camille' })).toBeVisible()
  await chooseOption(page, metric, 'Eau (ml)')
  await chart.getByRole('button', { name: '90 jours' }).click()
  await expect(chart).toContainText('aucune saisie')
  await expect(chart.locator('[data-date]')).toHaveCount(0)
})
