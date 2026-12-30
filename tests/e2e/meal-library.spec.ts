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
  ).toHaveText(['690', 'Sans cible'])
})

test('Fiche recette : création, édition et noms libres de recette et de repas au clavier', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Fiche recette fictive'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await go(page, 'Bibliothèque')
  await page.getByText('Nouvelle recette', { exact: true }).click()
  const create = page.getByRole('form', { name: 'Nouvelle recette' })
  const recipeName = create.getByRole('textbox', { name: 'Nom', exact: true })
  await create.getByLabel('Parts', { exact: true }).fill('2')
  await create.getByLabel('Poids final (g)', { exact: true }).fill('300')
  await chooseOption(page, combobox(create, 'Ajouter un ingrédient'), 'Riz (cru)')
  await create.getByLabel('Préparation', { exact: true }).fill('Préparation fictive initiale')
  const recipeSuggestion = create
    .getByRole('group', { name: 'Suggestions de noms' })
    .getByRole('button', { name: 'Petit déjeuner', exact: true })
  await recipeName.focus()
  await page.keyboard.press('Tab')
  await expect(recipeSuggestion).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(recipeName).toBeFocused()
  await expect(recipeName).toHaveValue('Petit déjeuner')
  await expect(page.getByText('Petit déjeuner · 2 parts', { exact: true })).toHaveCount(0)
  await recipeName.fill('Bol fictif')
  await create.getByRole('button', { name: 'Créer la recette', exact: true }).click()
  const original = page.getByText('Bol fictif · 2 parts', { exact: true })
  await original.click()
  const card = original.locator('..')
  await expect(card.getByRole('heading', { name: 'Apports par part · 150 g', exact: true })).toBeVisible()
  await expect(card.getByText('175 kcal', { exact: true })).toBeVisible()
  await expect(card.getByText('Préparation fictive initiale', { exact: true })).toBeVisible()

  await go(page, 'Ajouter')
  await page.getByLabel('Date du repas').fill('28/03/2024')
  await chooseOption(page, combobox(page, 'Ajouter un ingrédient'), 'Bol fictif')
  const mealName = page.getByRole('textbox', { name: 'Nom du repas', exact: true })
  const mealSuggestion = page
    .getByRole('group', { name: 'Suggestions de noms' })
    .getByRole('button', { name: 'Petit déjeuner', exact: true })
  await mealName.focus()
  await page.keyboard.press('Tab')
  await expect(mealSuggestion).toBeFocused()
  await page.keyboard.press('Space')
  await expect(mealName).toBeFocused()
  await expect(mealName).toHaveValue('Petit déjeuner')
  await expect(page.getByRole('button', { name: 'Confirmer la planification' })).toHaveCount(0)
  await mealName.fill('Repas du jardin fictif')
  await page.getByRole('button', { name: 'Enregistrer comme consommé' }).click()
  const eaten = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: 'Repas du jardin fictif', exact: true }) })
  await expect(eaten.getByText('Bol fictif 1 part', { exact: true })).toBeVisible()
  const historicalDay = page.url()

  await go(page, 'Bibliothèque')
  await original.click()
  const edit = card.getByRole('button', { name: 'Modifier la recette', exact: true })
  await edit.click()
  const revision = card.getByRole('form', { name: 'Modifier la recette' })
  const editedName = revision.getByRole('textbox', { name: 'Nom', exact: true })
  await expect(editedName).toBeFocused()
  await expect(editedName).toHaveValue('Bol fictif')
  await expect(revision.getByLabel('Quantité de Riz', { exact: true })).toHaveValue('100')
  await editedName.fill('Bol fictif révisé')
  await revision.getByLabel('Parts', { exact: true }).fill('3')
  await revision.getByLabel('Quantité de Riz', { exact: true }).fill('300')
  await revision
    .getByRole('textbox', { name: 'Préparation', exact: true })
    .fill('Préparation fictive révisée')
  await revision.getByRole('button', { name: 'Enregistrer les modifications', exact: true }).click()
  const updated = page.getByText('Bol fictif révisé · 3 parts', { exact: true })
  await expect(updated).toBeVisible()
  await expect(original).toHaveCount(0)
  await expect(updated.locator('..').getByText('350 kcal', { exact: true })).toBeVisible()
  await expect(updated.locator('..').getByText('Préparation fictive révisée', { exact: true })).toBeVisible()

  await go(page, 'Ajouter')
  await combobox(page, 'Ajouter un ingrédient').click()
  const ingredients = page.getByRole('listbox')
  await expect(ingredients.getByRole('option', { name: 'Bol fictif révisé', exact: true })).toBeVisible()
  await expect(ingredients.getByRole('option', { name: 'Bol fictif', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.goto(historicalDay)
  await expect(eaten.getByText('Bol fictif 1 part', { exact: true })).toBeVisible()
  await expect(
    page
      .getByTestId('daily-summary')
      .getByRole('row', { name: /^Énergie/ })
      .getByRole('cell'),
  ).toHaveText(['175', 'Sans cible'])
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
