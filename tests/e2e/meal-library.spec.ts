import {
  chooseOption,
  combobox,
  expect,
  go,
  register,
  seedDemo,
  selectProfile,
  signIn,
  test,
} from './fixtures'

test('Bibliothèque filtrée et correction d’une portion avant confirmation', async ({
  page,
  request,
}, info) => {
  await signIn(page, await register(page, request, 'Repas fictif'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await go(page, 'Bibliothèque')
  const search = page.getByPlaceholder('Nom, rayon ou code-barres')
  await search.fill('riz')
  const rice = page.getByText('Riz · cru', { exact: true })
  await expect(rice).toBeVisible()
  await page.getByRole('button', { name: /^Favoris \d/ }).click()
  await expect(rice).toBeHidden()
  await search.fill('introuvable')
  await page.getByRole('button', { name: 'Effacer les filtres' }).click()
  await expect(search).toBeFocused()
  await expect(rice).toBeVisible()
  async function capture(name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    )
    if (process.env.CADENCE_VISUAL_EVIDENCE === 'true')
      await page.screenshot({ path: info.outputPath(name + '.png'), fullPage: true })
  }
  await capture('bibliotheque')
  await go(page, 'Ajouter')
  await page.getByLabel('Date du repas').fill('28/03/2026')
  await page.getByRole('checkbox', { name: 'Camille', exact: true }).check()
  const add = combobox(page, 'Ajouter un ingrédient')
  await chooseOption(page, add, 'Riz (cru)')
  const preview = page.getByRole('button', { name: 'Prévisualiser', exact: true })
  await expect(preview).toBeDisabled()
  await page.getByRole('button', { name: 'Ajouter un ingrédient', exact: true }).click()
  await expect(add).toBeFocused()
  await chooseOption(page, add, 'Riz (cru)')
  await preview.click()
  const confirm = page.getByRole('button', { name: 'Confirmer la planification' })
  await expect(confirm).toBeVisible()
  const quantity = page.getByLabel('Quantité de Riz')
  await quantity.fill('0')
  await expect(confirm).toBeHidden()
  await expect(preview).toBeDisabled()
  await quantity.fill('80')
  await preview.click()
  await expect(confirm).toBeVisible()
  await expect(page.getByText('180 g', { exact: true })).toBeVisible()
  await capture('repas')
})
