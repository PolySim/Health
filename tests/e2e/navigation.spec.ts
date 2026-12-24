import { expect, go, register, seedDemo, signIn, test } from './fixtures'

test('Navigation clavier et raccourcis du carnet', async ({ page, request }) => {
  await signIn(page, await register(page, request, 'Compte du carnet'))
  await seedDemo(page)
  const nav = page.getByRole('navigation', { name: 'Navigation principale' })
  const add = nav.getByRole('button', { name: 'Ajouter', exact: true })
  for (const current of [false, true]) {
    await nav.getByRole('button', { name: 'Calendrier' }).focus()
    await page.keyboard.press('Tab')
    await expect(add).toBeFocused()
    const focus = await add.evaluate((node) => {
      const style = getComputedStyle(node)
      return style.outlineStyle !== 'none' && style.outlineColor !== style.backgroundColor
    })
    expect(focus).toBe(true)
    if (!current) {
      await page.keyboard.press('Enter')
      await expect(page.getByRole('heading', { name: 'Ajouter un repas' })).toBeVisible()
    }
  }
  await go(page, 'Réglages')
  await expect(page.getByText('Compte : Compte du carnet', { exact: true })).toBeVisible()
  await go(page, 'Aujourd’hui')
  if (page.viewportSize()!.width <= 970) {
    for (const name of ['Apports du jour', 'Eau']) {
      await page.getByRole('link', { name, exact: true }).click()
      await expect(page.getByRole('heading', { name, exact: true })).toBeInViewport()
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
})
