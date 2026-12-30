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

test('Saisir un repas consommé sans aperçu ni deuxième validation', async ({ page, request }) => {
  await signIn(page, await register(page, request, 'Saisie directe'))
  await seedDemo(page)
  await go(page, 'Ajouter')
  await page.getByLabel('Date du repas').fill('28/03/2024')
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByRole('button', { name: 'Enregistrer comme consommé' }).click()
  await expect(page.getByRole('heading', { name: 'Repas de Alex' })).toBeVisible()
  await page.reload()
  const meal = page.getByRole('article').filter({ hasText: 'Dîner riz' })
  await expect(meal).toHaveCount(1)
  await expect(meal.getByText('Consommé', { exact: true })).toBeVisible()
  await expect(meal.getByText(/Riz 120 g/)).toHaveCount(1)
  await expect(
    page.getByTestId('daily-summary').getByRole('row').filter({ hasText: 'Énergie' }).getByRole('cell'),
  ).toHaveText(['690', '690', '—', '690'])
})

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
  const compare = page.getByRole('button', { name: 'Comparer les aliments' })
  await compare.press('Enter')
  const filter = page.getByLabel('Filtrer les aliments')
  await expect(filter).toBeFocused()
  await expect(filter).toHaveValue('riz')
  const comparison = page.getByRole('region', { name: 'Comparer les aliments' })
  await expect(comparison.getByRole('article')).toHaveCount(1)
  await expect(comparison.getByRole('article')).toContainText('kcal')
  await filter.fill('')
  await expect(comparison.getByRole('article')).toHaveCount(4)
  await comparison.getByRole('button', { name: 'Retour à la bibliothèque' }).click()
  await expect(compare).toBeFocused()
  await expect(search).toHaveValue('riz')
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
  for (const name of ['Repas favori', 'Ingrédient 1']) {
    const field = combobox(page, name)
    await field.press('Enter')
    await page.keyboard.press('Enter')
    await expect(quantity).toHaveValue('80')
  }
  await preview.click()
  await expect(confirm).toBeVisible()
  await expect(page.getByText('180 g', { exact: true })).toBeVisible()
  await capture('repas')
  const date = page.getByLabel('Date du repas')
  await date.fill('31/02/2026')
  await expect(confirm).toBeHidden()
  await preview.click()
  await expect(date).toBeFocused()
  await expect(confirm).toBeHidden()
  await date.fill('28/03/2026')
  await preview.click()
  await expect(confirm).toBeVisible()
})
