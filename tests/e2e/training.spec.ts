import { chooseOption, combobox, expect, go, profileHeading, register, signIn, test } from './fixtures'

const date = '28/03/2026'

test('Séances manuelles : modèle privé, prévu/réalisé, consentement et annulation', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Compte sport fictif'))
  await page.getByLabel('Mon prénom ou pseudonyme').fill('Profil sport fictif')
  await page.getByRole('button', { name: 'Créer mon profil', exact: true }).click()
  await expect(profileHeading(page, 'Profil sport fictif')).toBeVisible()
  await go(page, 'Réglages')
  await page.getByRole('checkbox', { name: /J’accepte le suivi de santé distinct/ }).check()
  await page.getByRole('button', { name: 'Autoriser le suivi de santé' }).click()
  await expect(page.getByText('Journal de santé activé.', { exact: true })).toBeVisible()

  await go(page, 'Séances')
  await page.getByLabel('Date active').fill(date)
  await expect(page.getByLabel('Date locale')).toHaveValue(date)
  await page.getByLabel('Intitulé').fill('Sortie fictive')
  await page.getByLabel('Sport', { exact: true }).fill('Course')
  await page.getByLabel('Heure locale').fill('10:00')
  await page.getByLabel('Durée prévue (min)').fill('40')
  await page.getByLabel('Distance prévue (km)').fill('5,6')
  await page.getByLabel('Séries', { exact: true }).fill('3')
  await page.getByLabel('Répétitions par série').fill('6')
  await page.getByRole('button', { name: 'Enregistrer la séance' }).click()
  const session = page.getByRole('article').filter({ hasText: '10:00 · Sortie fictive' })
  await expect(session).toContainText('Prévu : Course · 40 min · 5,6 km')
  await session.getByRole('button', { name: 'Enregistrer comme modèle' }).click()
  await page.getByText('Modèles de séances', { exact: true }).click()
  await page.getByRole('button', { name: 'Utiliser le modèle' }).click()
  await expect(page.getByLabel('Séries', { exact: true })).toHaveValue('3')
  await expect(page.getByLabel('Durée prévue (min)')).toHaveValue('40')
  await page.getByRole('button', { name: 'Abandonner la saisie' }).click()

  await session.getByRole('button', { name: 'Modifier la séance' }).click()
  await expect(page.getByRole('heading', { name: 'Modifier la séance' })).toBeFocused()
  const state = combobox(page, 'État')
  await chooseOption(page, state, 'Adaptée')
  await page.getByLabel('Durée réelle (min)').fill('46')
  await page.getByLabel('Distance réelle (km)').fill('6,3')
  await page.getByLabel('Chrono (h:mm:ss)').fill('0:45:21')
  await page.getByLabel('Effort perçu (1–10)').fill('7')
  await page.getByLabel('Ressenti (facultatif)').fill('Note fictive')
  await page.getByRole('button', { name: 'Enregistrer la séance' }).click()
  await expect(page.getByRole('checkbox', { name: /J’accepte de conserver cette note/ })).toBeFocused()
  await page.getByRole('checkbox', { name: /J’accepte de conserver cette note/ }).check()
  await page.getByRole('button', { name: 'Enregistrer la séance' }).click()
  await expect(session).toContainText('Réalisé : 46 min · 6,3 km · chrono 00:45:21 · effort 7/10')
  await expect(session.getByText('Ressenti : Note fictive').first()).toBeVisible()

  await session.getByRole('button', { name: 'Modifier la séance' }).click()
  await chooseOption(page, state, 'Annulée')
  await page.getByRole('button', { name: 'Confirmer l’annulation de la séance' }).click()
  await expect(session.getByRole('heading', { name: /Annulée/ })).toBeVisible()
  await session.getByText('Historique des modifications', { exact: true }).click()
  const history = session.getByRole('listitem')
  await expect(history).toHaveCount(3)
  await expect(history.nth(1)).toContainText('Réalisé : 46 min')
  await expect(history.nth(2)).toContainText('Prévu : Course · 40 min · 5,6 km')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
})
