import { strFromU8, unzipSync } from 'fflate'
import {
  chooseOption,
  combobox,
  expect,
  go,
  profileHeading,
  register,
  signIn,
  test,
  withAuthCooldown,
} from './fixtures'
import { appOrigin } from './loopback'

test('la suppression exige le mot de passe et SUPPRIMER, puis ferme les deux sessions avec SII actif', async ({
  browser,
  page,
  request,
}, info) => {
  // Deux appareils dans le même quota fictif, isolé des autres scénarios et formats.
  const extraHTTPHeaders = {
    'x-forwarded-for': info.project.name === 'chromium-mobile-360' ? '192.0.2.52' : '192.0.2.51',
  }
  await page.context().setExtraHTTPHeaders(extraHTTPHeaders)
  const account = await register(page, request, 'Compte à effacer')
  await signIn(page, account)
  const other = await browser.newContext({ baseURL: appOrigin, extraHTTPHeaders })
  try {
    const second = await withAuthCooldown(() =>
      other.request.post('/api/auth/sign-in/email', {
        headers: { origin: appOrigin },
        data: { email: account.email, password: account.password },
      }),
    )
    expect(second.status()).toBe(200)
    expect(await (await other.request.get('/api/auth/get-session')).json()).toMatchObject({
      user: { name: account.name },
    })

    await page.getByLabel('Mon prénom ou pseudonyme').fill('Profil SII à effacer')
    await page.getByRole('button', { name: 'Créer mon profil', exact: true }).click()
    await expect(profileHeading(page, 'Profil SII à effacer')).toBeVisible()
    await go(page, 'Réglages')
    await page.getByRole('checkbox', { name: /J’accepte d’activer le journal SII/ }).check()
    await page.getByRole('button', { name: 'Activer mon journal SII' }).click()
    await expect(page.getByRole('status')).toContainText('Journal SII activé.')
    await go(page, 'Journal SII')
    await page.getByLabel('Date active').fill('28/03/2026')
    await page.getByLabel(/Heure de l’observation/).fill('08:00')
    await page.getByLabel('Douleur abdominale (0–10)').fill('0')
    await page.getByRole('button', { name: 'Enregistrer l’observation SII' }).click()
    await expect(page.getByRole('region', { name: 'Observations du jour' })).toContainText('0 / 10')
    await go(page, 'Réglages')

    let oldZip: string | null = null
    if (process.env.CADENCE_EXPORT_E2E === 'true') {
      const exportForm = page
        .locator('form')
        .filter({ has: page.getByRole('heading', { name: 'Préparer un fichier ZIP' }) })
      await chooseOption(page, combobox(exportForm, 'Périmètre'), 'Sauvegarde du compte')
      await exportForm.getByLabel('Mot de passe du compte').fill(account.password)
      await exportForm.getByRole('button', { name: 'Demander l’export' }).click()
      const link = page.getByRole('link', { name: 'Télécharger' })
      await expect(link).toBeVisible({ timeout: 20_000 })
      oldZip = await link.getAttribute('href')
      expect(oldZip).toMatch(/^\/api\/export\/[0-9a-f-]+$/)
      const response = await other.request.get(oldZip!)
      expect(response.status()).toBe(200)
      const files = unzipSync(await response.body())
      expect(JSON.parse(strFromU8(files['data.json']!)).siiObservations).toEqual([
        expect.objectContaining({ pain: 0 }),
      ])
    }

    await page.getByText('Supprimer le compte', { exact: true }).click()
    const form = page
      .locator('details[open]')
      .filter({ has: page.getByText('Supprimer le compte', { exact: true }) })
    const confirmation = form.getByLabel('Écrivez SUPPRIMER pour confirmer')
    const password = form.getByLabel('Mot de passe du compte')
    const submit = form.getByRole('button', { name: 'Supprimer définitivement le compte' })
    await confirmation.fill('EFFACER')
    await password.fill(account.password)
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('Saisissez exactement SUPPRIMER.')
    await confirmation.fill('SUPPRIMER')
    await password.fill('Mot-de-passe-incorrect')
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('Mot de passe non confirmé.')
    await confirmation.fill('SUPPRIMER')
    await password.fill(account.password)
    await submit.click()
    await expect(page.getByRole('heading', { name: 'Votre carnet de bord' })).toBeVisible()
    await expect(page).toHaveURL(`${appOrigin}/`)
    expect(await (await other.request.get('/api/auth/get-session')).json()).toBeNull()
    if (oldZip) expect((await other.request.get(oldZip)).status()).toBe(404)
    expect((await page.context().cookies()).some((cookie) => cookie.name.endsWith('session_token'))).toBe(
      false,
    )
  } finally {
    await other.close()
  }
})
