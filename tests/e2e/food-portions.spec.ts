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

const egg = 'Œuf entier sans coquille'
const rice = 'Riz blanc'

test('Portions pratiques : de la bibliothèque aux grammes à préparer et à l’aperçu', async ({
  page,
  request,
}, info) => {
  await signIn(page, await register(page, request, 'Portions fictives'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')

  await test.step('Créer les fiches crues et vérifier la portion et les valeurs d’origine', async () => {
    await go(page, 'Bibliothèque')
    const newFood = page.getByText('Nouvel aliment', { exact: true })
    await newFood.click()
    const form = newFood.locator('..').locator('form')
    for (const [name, aisle, kcal, state = 'Cru'] of [
      [egg, 'Œufs', '140'],
      [rice, 'Épicerie', '350'],
      ['Huile d’olive vierge extra', 'Épicerie', '899', 'Tel que vendu'],
      ['Huile de tournesol', 'Épicerie', '900', 'Tel que vendu'],
      ['Prince goût chocolat – LU', 'Biscuits', '465', 'Tel que vendu'],
      ['Carotte', 'Légumes', '30.2'],
      ['Psyllium blond téguments – Priméal', 'Épicerie', '189', 'Tel que vendu'],
      ...Array.from({ length: 4 }, (_, index) => [`Aliment fictif ${index}`, 'Épicerie', '100'] as const),
    ] as const) {
      await form.getByLabel('Nom', { exact: true }).fill(name)
      await form.getByLabel('Rayon', { exact: true }).fill(aisle)
      await form.getByLabel('État', { exact: true }).fill(state)
      await expect(combobox(form, 'Composition pour')).toHaveText('100 g')
      await form.getByLabel('Énergie (kcal)', { exact: true }).fill(kcal)
      await form.getByRole('button', { name: 'Créer l’aliment', exact: true }).click()
      await expect(page.getByText(`${name} · ${state}`, { exact: true })).toBeVisible()
      await expect(form.getByLabel('Nom', { exact: true })).toHaveValue('')
    }

    const eggCard = page.getByText(`${egg} · Cru`, { exact: true })
    await eggCard.click()
    await expect(eggCard.locator('..')).toContainText(/Pour 1 œuf \(≈ 50 g\) :\s*Énergie\s*70 kcal/)

    await page.getByRole('button', { name: 'Comparer les aliments', exact: true }).click()
    const per100g = page.getByRole('region', { name: 'Valeurs pour 100 g', exact: true })
    for (const [name, kcal] of [
      [egg, '140 kcal'],
      [rice, '350 kcal'],
    ] as const) {
      const card = per100g
        .getByRole('article')
        .filter({ has: page.getByRole('heading', { name, exact: true }) })
      await expect(card.getByText(kcal, { exact: true })).toBeVisible()
    }
    await page.getByRole('button', { name: 'Retour à la bibliothèque', exact: true }).click()
  })

  await test.step('Vérifier les masses avant et après le retour clavier aux grammes', async () => {
    await go(page, 'Ajouter')
    await page.getByLabel('Date du repas', { exact: true }).fill('28/03/2026')
    const add = combobox(page, 'Ajouter un ingrédient')
    const preparation = page.locator('section').filter({
      has: page.getByRole('heading', { name: 'À préparer', exact: true }),
    })
    const prepared = (name: string, grams: string) =>
      preparation
        .getByRole('listitem')
        .filter({ has: page.getByText(name, { exact: true }) })
        .getByText(`${grams} g`, { exact: true })

    for (const [name, label, quantity, summary] of [
      ['Huile d’olive vierge extra', 'c. à soupe', '1', '1 c. à soupe (13,7 g)'],
      ['Huile de tournesol', 'c. à soupe', '0,5', '0,5 c. à soupe (6,9 g)'],
      ['Prince goût chocolat – LU', 'biscuit', '2', '2 biscuits (40 g)'],
    ] as const) {
      await chooseOption(page, add, `${name} (Tel que vendu)`)
      await expect(combobox(page, `Unité de ${name}`)).toHaveText(label)
      await page.getByLabel(`Quantité de ${name}`, { exact: true }).fill(quantity)
      await expect(preparation.getByRole('listitem').filter({ hasText: name })).toContainText(summary)
      await page.getByRole('button', { name: `Retirer ${name}`, exact: true }).click()
    }

    await chooseOption(page, add, 'Carotte (Cru)')
    await expect(combobox(page, 'Unité de Carotte')).toHaveText('carotte')
    await page.getByLabel('Quantité de Carotte', { exact: true }).fill('3')
    await expect(prepared('Carotte', '183')).toBeVisible()
    const psyllium = 'Psyllium blond téguments – Priméal'
    await chooseOption(page, add, `${psyllium} (Tel que vendu)`)
    await expect(combobox(page, `Unité de ${psyllium}`)).toHaveText('c. à soupe')
    await page.getByLabel(`Quantité de ${psyllium}`, { exact: true }).fill('0,5')
    await expect(prepared(psyllium, '2,5')).toBeVisible()
    await page.getByRole('button', { name: `Retirer ${psyllium}`, exact: true }).click()
    await page.getByRole('button', { name: 'Retirer Carotte', exact: true }).click()

    await add.click()
    const search = page.getByRole('searchbox', { name: 'Filtrer les options' })
    await search.fill('oeu')
    await expect(page.getByRole('option', { name: `${egg} (Cru)`, exact: true })).toBeVisible()
    await search.fill('ŒU')
    await expect(page.getByRole('option', { name: `${egg} (Cru)`, exact: true })).toBeVisible()
    await search.fill('introuvable')
    await expect(page.getByText('Aucun résultat', { exact: true })).toBeVisible()
    await search.fill('oeu')
    await search.press('Enter')
    await expect(combobox(page, `Unité de ${egg}`)).toHaveText('œuf')
    await page.getByLabel(`Quantité de ${egg}`, { exact: true }).fill('2')
    await expect(prepared(egg, '100')).toBeVisible()

    await chooseOption(page, add, `${rice} (Cru)`)
    const riceQuantity = page.getByLabel(`Quantité de ${rice}`, { exact: true })
    const riceUnit = combobox(page, `Unité de ${rice}`)
    await expect(riceUnit).toHaveText('portion crue')
    await expect(riceQuantity).toHaveValue('1')
    await expect(page.getByText(/1 portion crue ≈ 60 g$/)).toBeVisible()
    await expect(prepared(rice, '60')).toBeVisible()
    await riceQuantity.fill('0,5')
    await expect(prepared(rice, '30')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    )
    if (process.env.CADENCE_VISUAL_EVIDENCE === 'true')
      await page.screenshot({ path: info.outputPath('saisie-par-portion.png'), fullPage: true })

    await riceUnit.click()
    const units = page.getByRole('listbox', { name: `Unité de ${rice}`, exact: true })
    await expect(units.getByRole('option', { name: 'g', exact: true })).toBeVisible()
    await riceUnit.press('ArrowDown')
    await riceUnit.press('Enter')
    await expect(units).toBeHidden()
    await expect(riceUnit).toBeFocused()
    await expect(riceUnit).toHaveText('g')
    await expect(riceQuantity).toHaveValue('30')
    await expect(prepared(rice, '30')).toBeVisible()

    // Une quantité qui ne se convertit pas en décimal fini garde sa masse exacte.
    await riceQuantity.fill('31')
    await chooseOption(page, riceUnit, 'portion crue')
    await expect(prepared(rice, '31')).toBeVisible()
    await chooseOption(page, riceUnit, 'g')
    await expect(riceQuantity).toHaveValue('31')
    await riceQuantity.fill('30')

    await chooseOption(page, add, 'Riz (cru)')
    await expect(combobox(page, 'Unité de Riz')).toHaveCount(0)
    const legacyQuantity = page.getByLabel('Quantité de Riz', { exact: true })
    await expect(legacyQuantity).toHaveValue('100')
    await legacyQuantity.fill('40')
    await expect(prepared('Riz', '40')).toBeVisible()
    await expect(prepared(egg, '100')).toBeVisible()
    await expect(prepared(rice, '30')).toBeVisible()

    await page.getByRole('button', { name: 'Planifier le repas', exact: true }).click()
    await expect(preparation.getByRole('status')).toHaveText('Aperçu prêt à confirmer.')
    // 100 g d’œuf + 30 g de riz blanc + 40 g de riz de démonstration.
    await expect(preparation.getByText('385 kcal', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirmer la planification', exact: true })).toBeEnabled()
  })
})
