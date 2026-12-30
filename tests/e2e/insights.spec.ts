import {
  activeProfile,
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

const date = '15/06/2030'

test('Bilan : revue accessible et confirmation de la portion pour le seul profil actif', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Bilan fictif'))
  await seedDemo(page)
  await selectProfile(page, 'Alex')
  await page.getByLabel('Date active').fill(date)
  await go(page, 'Réglages')
  await expect(page.getByLabel('Date active')).toHaveValue(date)
  await page.getByLabel('Protéines minimum').fill('90')
  await page.getByLabel('Énergie maximum').fill('850')
  await page.getByLabel('Restrictions strictes, séparées par une virgule').fill('soja')
  await page.getByRole('button', { name: 'Enregistrer les objectifs' }).click()
  await expect(page.getByRole('status')).toContainText('Objectifs et restrictions enregistrés.')

  await go(page, 'Ajouter')
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByRole('checkbox', { name: 'Camille', exact: true }).check()
  await page.getByRole('button', { name: 'Planifier le repas', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmer la planification' }).click()
  await expect(page.getByRole('heading', { name: 'Repas de Alex' })).toBeVisible()
  await go(page, 'Bilan')
  const days = page.getByRole('table', { name: 'Notes par journée' })
  await expect(days.getByRole('row')).toHaveCount(8)
  await expect(days.getByRole('columnheader', { name: 'Écarts à la cible' })).toBeVisible()
  await expect(days.getByRole('cell', { name: 'Apports inconnus' })).toHaveCount(1)
  await expect(days.getByText('Non renseignée')).toHaveCount(6)
  await expect(
    page.getByRole('table', { name: 'Tendances sur 7 jours' }).getByText('Données insuffisantes'),
  ).toHaveCount(6)

  const review = page.getByText('Vérifier : Poulet', { exact: true })
  await expect(page.getByText(/^Vérifier :/)).toHaveCount(1)
  await review.press('Enter')
  const effect = page.getByRole('table', { name: 'Projection avec cette portion' })
  await expect(effect.getByText('810 kcal', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Confirmer pour Alex' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Prévisualiser la planification' }).click()
  await expect(page.getByRole('alert')).toContainText('Un repas existe déjà')
  await page.getByLabel('Heure', { exact: true }).fill('16:00')
  await page.getByLabel('Poulet · cru (g)', { exact: true }).fill('75')
  await page.getByRole('button', { name: 'Prévisualiser la planification' }).click()
  await expect(effect.getByText('780 kcal', { exact: true })).toBeVisible()
  await expect(
    page.getByTestId('daily-summary').getByRole('row').filter({ hasText: 'Énergie' }).getByRole('cell'),
  ).toHaveText(['—', 'Apport inconnu'])
  expect(
    await page.locator('.workspace').evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1)
  await page.getByRole('button', { name: 'Confirmer pour Alex' }).click()
  await expect(
    page.getByTestId('daily-summary').getByRole('row').filter({ hasText: 'Énergie' }).getByRole('cell'),
  ).toHaveText(['—', 'Apport inconnu'])
  await chooseOption(page, activeProfile(page), 'Camille')
  await expect(page.getByRole('heading', { name: 'Adéquation aux objectifs de Camille' })).toBeVisible()
  await expect(
    page.getByTestId('daily-summary').getByRole('row').filter({ hasText: 'Énergie' }).getByRole('cell'),
  ).toHaveText(['—', 'Sans cible'])
  await expect(page.getByText(/^Vérifier :/)).toHaveCount(0)
})
