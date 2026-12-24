import { expect, go, register, signIn, test, withAuthCooldown } from './fixtures'
import { appOrigin } from './loopback'

test('la suppression exige le mot de passe et SUPPRIMER, puis ferme les deux sessions', async ({
  browser,
  page,
  request,
}) => {
  const account = await register(page, request, 'Compte à effacer')
  await signIn(page, account)
  const other = await browser.newContext({ baseURL: appOrigin })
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

    await go(page, 'Réglages')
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
    expect((await page.context().cookies()).some((cookie) => cookie.name.endsWith('session_token'))).toBe(
      false,
    )
  } finally {
    await other.close()
  }
})
