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

const date = '2026-03-29' // dernier dimanche de mars, changement d'heure en Europe/Paris
const agenda = 'Agenda du foyer'

test('Calendrier du foyer : navigation au clavier, filtres et copie par semaine, jour ou sélection', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Recette calendrier'))
  await seedDemo(page)
  await page.goto(`/calendar?date=${date}`)
  const calendar = page.getByRole('region', { name: agenda })
  await expect(
    calendar.getByRole('heading', { name: /Du lundi 23 mars 2026 au dimanche 29 mars 2026/ }),
  ).toBeVisible()
  const next = page.getByRole('button', { name: 'Semaine suivante', exact: true })
  await next.focus()
  await next.press('Enter')
  await expect(next).toBeFocused()
  await expect(calendar.getByRole('heading', { name: /Du lundi 30 mars 2026/ })).toBeVisible()
  await page.getByRole('button', { name: 'Semaine précédente', exact: true }).click()
  await expect(page.getByLabel('Date active')).toHaveValue('29/03/2026')
  const view = combobox(calendar, 'Vue du calendrier')
  await chooseOption(page, view, 'Mois')
  await expect(calendar.getByRole('heading', { name: 'mars 2026', exact: true })).toBeVisible()
  await calendar.getByRole('button', { name: 'Afficher le dimanche 29 mars 2026' }).click()
  await expect(view).toHaveAttribute('data-value', 'day')
  await expect(view).toHaveText('Jour')
  await expect(calendar.getByRole('heading', { name: 'dimanche 29 mars 2026', level: 2 })).toBeFocused()
  await expect(calendar.getByRole('region', { name: /mars 2026/ })).toHaveCount(1)

  await calendar.getByRole('button', { name: 'Ajouter un repas' }).click()
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByRole('checkbox', { name: 'Camille', exact: true }).check()
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmer la planification' }).click()
  await go(page, 'Calendrier')
  const dinner = calendar.getByRole('article').filter({ hasText: 'Dîner riz' })
  await expect(dinner).toHaveCount(2)
  await calendar.getByRole('checkbox', { name: 'Camille', exact: true }).uncheck()
  await expect(dinner).toHaveCount(1)
  const entryKind = combobox(calendar, 'Type d’entrée')
  await chooseOption(page, entryKind, 'Séances')
  await expect(dinner).toHaveCount(0)
  await page.reload()
  await expect(entryKind).toHaveAttribute('data-value', 'training')
  await expect(entryKind).toHaveText('Séances')
  await expect(calendar.getByRole('checkbox', { name: 'Camille', exact: true })).not.toBeChecked()
  await chooseOption(page, entryKind, 'Repas')
  await calendar.getByRole('checkbox', { name: 'Camille', exact: true }).check()
  await expect(dinner).toHaveCount(2)

  await calendar.getByText('Copier des entrées prévues', { exact: true }).click()
  const copy = calendar.locator('details').filter({ hasText: 'Copier des entrées prévues' })
  await copy.getByRole('checkbox', { name: /Dîner riz · Alex/ }).check()
  await copy.getByRole('checkbox', { name: /Dîner riz · Camille/ }).check()
  await copy.getByRole('button', { name: 'Prévisualiser la copie' }).click()
  const review = copy.getByRole('region', { name: 'Aperçu du calendrier' })
  await expect(review.getByRole('listitem')).toHaveCount(2)
  await expect(review.getByRole('heading')).toBeFocused()
  const copyScope = combobox(copy, 'À copier')
  await chooseOption(page, copyScope, 'Un jour affiché')
  await expect(review).toHaveCount(0)
  await copy.getByRole('button', { name: 'Prévisualiser la copie' }).click()
  await expect(review.getByRole('listitem')).toHaveCount(2)
  await chooseOption(page, copyScope, 'La semaine de la date active')
  await copy.getByRole('button', { name: 'Prévisualiser la copie' }).click()
  await expect(review.getByRole('listitem')).toHaveCount(2)
  await expect(review.getByRole('listitem').first()).toContainText('dim. 5 avr. 2026 à 19:00')
  await copy.getByRole('button', { name: 'Confirmer la copie' }).click()
  await expect(page.getByRole('status')).toContainText('Lot copié.')
  await next.click()
  await expect(dinner).toHaveCount(2)
  for (const row of await dinner.all()) await expect(row).toContainText('19:00')

  // La liste dense et les formulaires doivent rester dans la largeur de la fenêtre mobile.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
})

test('Aujourd’hui, Bilan et Calendrier comparent les apports consommés à la cible datée', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Cible calendrier fictive'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await page.getByLabel('Date active').fill('28/03/2024')
  await go(page, 'Réglages')
  await expect(page.getByLabel('Date active')).toHaveValue('28/03/2024')
  await page.getByLabel('Énergie minimum', { exact: true }).fill('2700')
  await page.getByLabel('Énergie maximum', { exact: true }).fill('3300')
  await page.getByRole('button', { name: 'Enregistrer les objectifs' }).click()
  await expect(page.getByRole('status')).toContainText('Objectifs et restrictions enregistrés.')

  await go(page, 'Ajouter')
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByLabel('Quantité de Riz', { exact: true }).fill('114')
  await page.getByRole('button', { name: 'Enregistrer comme consommé' }).click()
  const dinner = page.getByRole('article').filter({ hasText: 'Dîner riz' })
  await expect(dinner.getByText('Consommé', { exact: true })).toBeVisible()
  await go(page, 'Ajouter')
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByLabel('Heure', { exact: true }).fill('12:00')
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmer la planification', exact: true }).click()
  await expect(dinner.getByText('Prévu', { exact: true })).toBeVisible()

  // 114 g de riz + 150 g de poulet + 10 g d’huile = 669 kcal ; les 690 kcal prévues ne comptent pas.
  const gap = /Encore 2\s031 kcal/
  const energy = page
    .getByTestId('daily-summary')
    .getByRole('row')
    .filter({
      has: page.getByRole('rowheader', { name: /^Énergie/ }),
    })
  await expect(energy.getByRole('cell')).toHaveText(['669', gap])
  await go(page, 'Bilan')
  await expect(energy.getByRole('cell')).toHaveText(['669', gap])
  await expect(
    page
      .getByRole('table', { name: 'Notes par journée' })
      .getByRole('cell', { name: /Énergie : Encore 2\s031 kcal/ }),
  ).toBeVisible()

  await go(page, 'Calendrier')
  const calendar = page.getByRole('region', { name: agenda })
  await expect(combobox(calendar, 'Vue du calendrier')).toHaveText('Semaine')
  const dateButton = calendar.getByRole('button', { name: 'Afficher le jeudi 28 mars 2024', exact: true })
  await expect(dateButton).toHaveAccessibleDescription(/Énergie : Encore 2\s031 kcal/)
  await chooseOption(page, combobox(calendar, 'Vue du calendrier'), 'Mois')
  await expect(dateButton).toHaveAccessibleDescription(/Énergie : Encore 2\s031 kcal/)
  await dateButton.click()
  await expect(calendar.getByRole('heading', { name: 'Apports du jour · Alex', exact: true })).toBeVisible()
  await expect(energy.getByRole('cell')).toHaveText(['669', gap])
  await chooseOption(page, combobox(calendar, 'Type d’entrée'), 'Séances')
  await expect(calendar.getByTestId('daily-summary')).toHaveCount(0)
})

test('Calendrier : favori récurrent par jours explicites, déplacement avec aperçu', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Recette série'))
  await seedDemo(page)
  await page.goto('/calendar?date=2026-03-27&vue=week')
  const calendar = page.getByRole('region', { name: agenda })
  const series = calendar.locator('details').filter({ hasText: 'Planifier un favori récurrent pour Alex' })
  await series.getByText('Planifier un favori récurrent pour Alex', { exact: true }).click()
  await series.getByRole('checkbox', { name: 'Dimanche', exact: true }).check()
  await series.getByRole('spinbutton', { name: 'Nombre de repas', exact: true }).fill('3')
  await series.getByRole('button', { name: 'Prévisualiser la série' }).click()
  await expect(series.getByRole('listitem')).toHaveText([
    'vendredi 27 mars 2026 · 19:00',
    'dimanche 29 mars 2026 · 19:00',
    'vendredi 3 avril 2026 · 19:00',
  ])
  await series.getByRole('button', { name: 'Confirmer la série' }).click()
  const sunday = calendar.getByRole('region', { name: 'dimanche 29 mars 2026', exact: true })
  await sunday.getByText('Déplacer Dîner riz', { exact: true }).click()
  await chooseOption(
    page,
    combobox(sunday, 'Occurrences à déplacer'),
    'Ce repas et les suivants encore prévus',
  )
  await sunday.getByLabel('Nouvelle date').fill('30/03/2026')
  await sunday.getByRole('button', { name: 'Prévisualiser le déplacement' }).click()
  const review = sunday.getByRole('region', { name: 'Aperçu du calendrier' })
  await expect(review.getByRole('listitem')).toHaveCount(2)
  await sunday.getByRole('button', { name: 'Confirmer le déplacement' }).click()
  await expect(sunday.getByRole('article')).toHaveCount(0)
  await page.getByRole('button', { name: 'Semaine suivante', exact: true }).click()
  for (const day of ['lundi 30 mars 2026', 'samedi 4 avril 2026']) {
    await expect(calendar.getByRole('region', { name: day, exact: true }).getByRole('article')).toContainText(
      '19:00',
    )
  }
})

test('Semainier : choisir une destination au clavier, annuler puis confirmer le déplacement', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Recette déplacement clavier'))
  await seedDemo(page)
  const week = '/calendar?date=2026-03-28&vue=week'
  await page.goto(week)
  const calendar = page.getByRole('region', { name: agenda })
  await calendar.getByRole('button', { name: 'Ajouter un repas', exact: true }).click()
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmer la planification', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Repas de Alex', exact: true })).toBeVisible()
  await page.goto(week)

  const saturday = 'samedi 28 mars 2026'
  const sunday = 'dimanche 29 mars 2026'
  const from = calendar.getByRole('region', { name: saturday, exact: true })
  const to = calendar.getByRole('region', { name: sunday, exact: true })
  const source = from.getByRole('article').filter({ hasText: 'Dîner riz' })
  const destination = to.getByRole('article').filter({ hasText: 'Dîner riz' })
  const move = source.getByRole('button', { name: 'Déplacer Dîner riz', exact: true })
  const review = from.getByRole('region', { name: 'Aperçu du calendrier', exact: true })

  async function previewByKeyboard() {
    await expect(move).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(from.getByRole('button', { name: `Déplacer au ${saturday}`, exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(to.getByRole('button', { name: `Déplacer au ${sunday}`, exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(review.getByRole('heading')).toBeFocused()
    const entry = review.getByRole('listitem')
    await expect(entry).toHaveCount(1)
    await expect(entry).toContainText('Repas · Dîner riz · Alex')
    await expect(entry).toContainText('sam. 28 mars 2026 à 19:00 → dim. 29 mars 2026 à 19:00')
  }

  await expect(source).toHaveCount(1)
  await expect(destination).toHaveCount(0)
  await move.focus()
  await previewByKeyboard()
  await page.keyboard.press('Escape')
  await expect(move).toBeFocused()
  await expect(move).toHaveAttribute('aria-expanded', 'false')
  await expect(review).toHaveCount(0)
  await expect(source).toHaveCount(1)
  await expect(destination).toHaveCount(0)

  await previewByKeyboard()
  await page.keyboard.press('Tab')
  await expect(from.getByRole('button', { name: 'Confirmer le déplacement', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(destination).toHaveCount(1)
  await page.reload()
  await expect(destination).toHaveCount(1)
  await expect(destination).toContainText('19:00')
  await expect(destination).toContainText('Alex · Prévu')
  await expect(source).toHaveCount(0)
})
