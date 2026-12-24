import { expect, go, profileHeading, register, signIn, test } from './fixtures'

test('T22 – Retour après déconnexion de A et connexion de B', async ({ page, request }, info) => {
  const privateProfile = 'Profil synthétique privé A'
  const accountA = await register(page, request, 'Recette T22 A')
  const accountB = await register(page, request, 'Recette T22 B')
  await page.addInitScript((marker) => {
    // This tab-local probe stores only booleans, even across a document restoration.
    const inspect = () => {
      if (sessionStorage.getItem('e2e-t22-armed')) {
        const heading = Array.from(document.querySelectorAll('h2')).find((h) => h.textContent === marker)
        if (heading?.getClientRects().length && getComputedStyle(heading).visibility === 'visible') {
          sessionStorage.setItem('e2e-t22-private-frame', 'yes')
        }
      }
      requestAnimationFrame(inspect)
    }
    addEventListener('pageshow', (event) => {
      if (event.persisted && sessionStorage.getItem('e2e-t22-armed')) {
        sessionStorage.setItem('e2e-t22-bfcache', 'yes')
      }
    })
    requestAnimationFrame(inspect)
  }, `Repas de ${privateProfile}`)
  await signIn(page, accountA)
  await page.getByLabel('Mon prénom ou pseudonyme').fill(privateProfile)
  await page.getByRole('button', { name: 'Créer mon profil', exact: true }).click()
  await go(page, 'Aujourd’hui')
  await expect(profileHeading(page, privateProfile)).toBeVisible()
  await expect(page).toHaveURL(/\/p\/[^/]+\/today\?/)
  const privateUrl = page.url()

  // Keep the private day immediately below the entry replaced by sign-out and sign-in.
  await go(page, 'Bibliothèque')
  await expect(page.getByRole('heading', { name: 'Bibliothèque', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await signIn(page, accountB)
  await expect(page).toHaveURL('/')
  await page.evaluate(() => sessionStorage.setItem('e2e-t22-armed', 'yes'))
  await page.goBack()
  await expect(page).toHaveURL(privateUrl)
  await expect(page.getByRole('heading', { name: 'Bienvenue dans votre foyer' })).toBeVisible()
  await expect(page.getByText(accountB.name, { exact: true })).toBeAttached()
  await expect(page.getByText(accountA.name, { exact: true })).toHaveCount(0)
  await expect(page.getByText(privateProfile, { exact: false })).toHaveCount(0)
  const observed = await page.evaluate(() => ({
    privateFrame: sessionStorage.getItem('e2e-t22-private-frame'),
    restored: sessionStorage.getItem('e2e-t22-bfcache'),
  }))
  info.annotations.push({
    type: 'bfcache',
    description: observed.restored ? 'restauration observée' : 'aucune restauration observée',
  })
  expect(
    observed.privateFrame,
    'Le profil privé de A ne doit apparaître dans aucune frame après Retour',
  ).toBeNull()
})
