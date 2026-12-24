import { expect, go, profileHeading, register, signIn, test } from './fixtures'

test('remet les mêmes droits après perte de la réponse, puis rechargement de l’onglet', async ({
  page,
  context,
  request,
}) => {
  await signIn(page, await register(page, request, 'Compte invitation fictif'))
  await page.getByLabel('Mon prénom ou pseudonyme').fill('Titulaire fictif')
  await page.getByRole('button', { name: 'Créer mon profil', exact: true }).click()
  await expect(profileHeading(page, 'Titulaire fictif')).toBeVisible()
  await go(page, 'Réglages')
  await page.getByRole('button', { name: 'Créer un lien d’invitation' }).click()
  const linkField = page.getByLabel('Lien individuel à transmettre en privé')
  await expect(linkField).toBeVisible()
  const invitation = await linkField.inputValue()
  await context.clearCookies()
  await page.goto(invitation)

  const accept = async () => {
    await page.getByLabel('Prénom ou pseudonyme').fill('Invité fictif')
    await page.getByRole('checkbox', { name: 'Je donne mon accord pour ce suivi.' }).check()
    await page.getByRole('button', { name: 'Autoriser le suivi' }).click()
  }
  const issued: (string | undefined)[] = []
  await page.route('**/*', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    // Le serveur a répondu après COMMIT ; seul le navigateur ne reçoit rien.
    const response = await route.fetch({ maxRedirects: 0 })
    issued.push(
      response.ok()
        ? (await response.text()).match(/\/consent#droits=(r_[A-Za-z0-9_-]{43})/)?.[1]
        : undefined,
    )
    await route.abort()
  })
  await accept()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(Boolean(issued[0]), 'Le profil a été accepté avant la coupure').toBe(true)
  const pendingStorage = await page.evaluate(
    (secret) => ({
      local: Object.values(localStorage).some((value) => value === secret),
      session: Object.values(sessionStorage).some((value) => value === secret),
      query: location.search.includes(secret!),
    }),
    issued[0],
  )
  expect(pendingStorage).toEqual({ local: false, session: true, query: false })
  await accept()
  await expect.poll(() => issued.length).toBe(2)
  await expect(page.getByRole('alert')).toBeVisible()
  expect(issued[1] === issued[0], 'La nouvelle tentative rejoue le même reçu').toBe(true)
  await page.unroute('**/*')
  await page.reload()
  await accept()
  const receipt = page.getByRole('link', { name: 'Ouvrir mon lien de droits' })
  await expect(receipt).toBeVisible()
  const href = await receipt.getAttribute('href')
  expect(href?.startsWith('/consent#droits=')).toBe(true)
  const proof = href!.slice('/consent#droits='.length)
  expect(proof === issued[0], 'Le rechargement du même onglet conserve le reçu en attente').toBe(true)
  expect(
    await page.evaluate(
      (secret) =>
        [localStorage, sessionStorage].some((storage) =>
          Object.values(storage).some((v) => v.includes(secret)),
        ),
      proof,
    ),
    'Aucun secret brut dans les stockages après remise',
  ).toBe(false)
  await page.goto(href!)
  await page.getByRole('button', { name: 'Retirer mon accord' }).click()
  await expect(page.getByText('Votre accord est retiré.', { exact: false })).toBeVisible()
  await page.getByLabel('Tapez EFFACER pour confirmer').fill('EFFACER')
  await page.getByRole('button', { name: 'Effacer mon profil' }).click()
  await expect(page.getByText('Votre profil a été effacé.', { exact: false })).toBeVisible()
})
