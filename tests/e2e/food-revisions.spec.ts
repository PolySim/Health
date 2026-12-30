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

test('T07 aliment – réviser puis archiver sans réécrire un dîner clôturé', async ({ page, request }) => {
  await signIn(page, await register(page, request, 'Recette fictive aliments'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await page.getByLabel('Date active').fill('28/03/2026')
  await go(page, 'Ajouter')
  const favorite = combobox(page, 'Repas favori')
  await chooseOption(page, favorite, 'Dîner riz')
  await page.getByRole('button', { name: 'Planifier le repas', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmer la planification' }).click()
  await page.getByRole('button', { name: 'Marquer comme consommé' }).click()
  await page.getByRole('button', { name: 'Clôturer la journée' }).click()
  await expect(page.getByRole('button', { name: 'Rouvrir la journée' })).toBeVisible()
  const closedDay = page.url()
  const energy = page
    .getByTestId('daily-summary')
    .getByRole('row')
    .filter({
      has: page.getByRole('rowheader', { name: /^Énergie/ }),
    })
    .getByRole('cell', { name: /kcal consommées/ })
  await expect(energy).toHaveText('690')

  await go(page, 'Bibliothèque')
  const original = page.getByText('Riz · cru', { exact: true })
  await original.click()
  const originalCard = original.locator('..')
  await originalCard.getByText('Réviser cet aliment', { exact: true }).click()
  const form = originalCard.locator('form').filter({
    has: page.getByRole('button', { name: 'Enregistrer la nouvelle version' }),
  })
  await expect(form.getByLabel('Nom', { exact: true })).toHaveValue('Riz')
  await form.getByLabel('Nom', { exact: true }).fill('Riz fictif corrigé')
  await form.getByLabel('Énergie (kcal)', { exact: true }).fill('999')
  await form.getByRole('button', { name: 'Enregistrer la nouvelle version' }).click()
  await expect(page.getByText('Riz · cru', { exact: true })).toHaveCount(0)
  await page.getByText('Riz fictif corrigé · cru', { exact: true }).click()
  await expect(page.getByText('Version 2', { exact: true })).toBeVisible()
  await expect(page.getByText(/^Pour 100 g : Énergie 999 kcal/)).toBeVisible()
  await go(page, 'Ajouter')
  const ingredient = combobox(page, 'Ajouter un ingrédient')
  const ingredients = page.getByRole('listbox')
  await ingredient.click()
  await expect(
    ingredients.getByRole('option', { name: 'Riz fictif corrigé (cru)', exact: true }),
  ).toBeVisible()
  await expect(ingredients.getByRole('option', { name: 'Riz (cru)', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(ingredients).toBeHidden()

  await go(page, 'Bibliothèque')
  const revised = page.getByText('Riz fictif corrigé · cru', { exact: true })
  await revised.click()
  page.once('dialog', (dialog) => dialog.accept())
  await revised.locator('..').getByRole('button', { name: 'Archiver cet aliment' }).click()
  await page.getByText('Aliments archivés', { exact: true }).click()
  await expect(page.getByText('Riz fictif corrigé · cru', { exact: true })).toBeVisible()
  await go(page, 'Ajouter')
  await ingredient.click()
  await expect(ingredients).toBeVisible()
  await expect(ingredients.getByRole('option', { name: /^Riz/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(ingredients).toBeHidden()
  await chooseOption(page, favorite, 'Dîner riz')
  await expect(combobox(page, 'Ingrédient 1')).toHaveText('Riz · fiche conservée')
  await page.getByLabel('Date du repas').fill('29/03/2026')
  await page.getByRole('button', { name: 'Planifier le repas', exact: true }).click()
  await expect(page.getByText('Aperçu prêt à confirmer.', { exact: true })).toBeVisible()

  await page.goto(closedDay)
  await expect(page.getByRole('button', { name: 'Rouvrir la journée' })).toBeVisible()
  await expect(energy).toHaveText('690')
  await expect(page.getByRole('article').getByRole('listitem')).toHaveText([
    'Riz 120 g',
    'Poulet 150 g',
    'Huile 10 g',
  ])
})
