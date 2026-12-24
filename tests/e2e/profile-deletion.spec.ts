import { activeProfile, expect, go, register, seedDemo, selectProfile, signIn, test } from './fixtures'

for (const lost of [false, true])
  test(`T18 : suppression sur deux onglets et ancienne route, réponse ${lost ? 'perdue' : 'reçue'}`, async ({
    page,
    context,
    request,
  }) => {
    const account = await register(page, request, 'Foyer purge fictif')
    await signIn(page, account)
    await seedDemo(page)
    await selectProfile(page, 'Alex')
    const stale = page.url()
    const second = await context.newPage()
    await second.goto(stale)
    await expect(second.getByRole('heading', { name: 'Repas de Alex' })).toBeVisible()
    await go(page, 'Réglages')
    const danger = page
      .locator('details')
      .filter({ has: page.getByText('Supprimer le profil Alex', { exact: true }) })
    await danger.locator('summary').click()
    await danger.getByLabel('Nom du profil à supprimer').fill('Alex')
    await danger.getByLabel('Mot de passe', { exact: true }).fill(account.password)
    let committed = false
    if (lost)
      await page.route('**/*', async (route) => {
        if (route.request().method() !== 'POST') return route.fallback()
        const response = await route.fetch({ maxRedirects: 0 })
        committed = response.ok() && (await response.text()).includes('Profil supprimé.')
        await route.abort()
      })
    await Promise.all([
      page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() }),
      danger.getByRole('button', { name: 'Supprimer définitivement', exact: true }).click(),
    ])
    if (lost) {
      expect(committed, 'Réponse de succès émise par le serveur avant coupure').toBe(true)
      await expect(page.getByRole('alert')).toContainText('La réponse à votre demande n’est pas arrivée')
    }
    await activeProfile(page).click()
    const profiles = page.getByRole('listbox')
    await expect(profiles.getByRole('option', { name: 'Camille', exact: true })).toBeVisible()
    await expect(profiles.getByRole('option', { name: 'Alex', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(profiles).toBeHidden()
    await expect(second.getByRole('heading', { name: 'Repas de Alex' })).toHaveCount(0)
    await second.goto(stale)
    await expect(
      second
        .getByRole('alert')
        .or(second.getByRole('heading', { name: 'Repas de Camille' }))
        .first(),
    ).toBeVisible()
    await expect(second.getByRole('heading', { name: 'Repas de Alex' })).toHaveCount(0)
    await second.close()
  })
