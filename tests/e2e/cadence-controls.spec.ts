import { combobox, expect, register, seedDemo, signIn, test } from './fixtures'

test('Contrôles Cadence : sélection et annulation au clavier, date civile bissextile', async ({
  page,
  request,
}) => {
  await signIn(page, await register(page, request, 'Recette contrôles Cadence'))
  await seedDemo(page)
  await page.goto('/calendar?date=2028-02-27&vue=day')

  const calendar = page.getByRole('region', { name: 'Agenda du foyer' })
  const view = combobox(calendar, 'Vue du calendrier')
  const options = page.getByRole('listbox')
  await expect(view).toHaveJSProperty('tagName', 'BUTTON')
  await expect(view).toHaveText('Jour')
  await expect(view).toHaveAttribute('data-value', 'day')
  await expect(page.locator('select, input[type="date"]')).toHaveCount(0)

  await view.focus()
  await page.keyboard.press('Enter')
  await expect(options.getByRole('option', { name: 'Semaine', exact: true })).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(options).toBeHidden()
  await expect(view).toBeFocused()
  await expect(view).toHaveAttribute('data-value', 'day')

  await page.keyboard.press('Enter')
  await expect(options).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(options).toBeHidden()
  await expect(view).toHaveAttribute('data-value', 'week')
  await expect(view).toHaveText('Semaine')
  await expect(page).toHaveURL(/[?&]vue=week(?:&|$)/)

  const date = page.getByRole('textbox', { name: 'Date active', exact: true })
  await expect(date).toHaveValue('27/02/2028')
  await date.fill('28/02/2028')
  await expect(page).toHaveURL(/[?&]date=2028-02-28(?:&|$)/)
  await expect(date).toHaveValue('28/02/2028')

  const dateHeader = page.locator('header').filter({ has: date })
  const open = dateHeader.getByRole('button', { name: 'Ouvrir le calendrier', exact: true })
  await open.focus()
  await page.keyboard.press('Enter')
  const picker = page.getByRole('dialog')
  const leapDay = picker.getByRole('button', { name: 'mardi 29 février 2028', exact: true })
  await expect(leapDay).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(picker).toBeHidden()
  await expect(date).toHaveValue('29/02/2028')
  await expect(page).toHaveURL(/[?&]date=2028-02-29(?:&|$)/)
})
