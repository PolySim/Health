import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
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
import { appOrigin } from './loopback'

test.skip(process.env.CADENCE_EXPORT_E2E !== 'true', 'Requiert le worker et le stockage S3 de recette.')

test('T16 : dossier individuel, téléchargement autorisé puis révocation', async ({
  page,
  request,
  browser,
}, info) => {
  await signIn(page, await register(page, request, 'Foyer export fictif'))
  await seedDemo(page)
  await go(page, 'Ajouter')
  await chooseOption(page, combobox(page, 'Repas favori'), 'Dîner riz')
  await page.getByRole('checkbox', { name: 'Camille', exact: true }).check()
  await page.getByRole('button', { name: 'Planifier le repas' }).click()
  await page.getByRole('button', { name: 'Confirmer la planification' }).click()
  await expect(page.getByRole('heading', { name: 'Repas de Alex' })).toBeVisible()
  await selectProfile(page, 'Camille')
  const camilleId = (await activeProfile(page).getAttribute('data-value')) ?? ''
  await selectProfile(page, 'Alex')
  const alexId = (await activeProfile(page).getAttribute('data-value')) ?? ''
  expect(camilleId).not.toBe('')
  expect(alexId).not.toBe('')
  expect(alexId).not.toBe(camilleId)
  await go(page, 'Réglages')
  await page.getByRole('button', { name: 'Demander l’export' }).click()
  const link = page.getByRole('link', { name: 'Télécharger' })
  await expect(link).toBeVisible({ timeout: 25_000 })
  const href = await link.getAttribute('href')
  expect(href).toMatch(/^\/api\/export\/[0-9a-f-]+$/)
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
  const path = await download.path()
  expect(path).toBeTruthy()
  if (process.env.CADENCE_VISUAL_EVIDENCE === 'true')
    await download.saveAs(info.outputPath('exemple-individuel.zip'))
  const files = unzipSync(await readFile(path!))
  expect(Object.keys(files)).toEqual(
    expect.arrayContaining(['manifest.json', 'daily_summary.csv', 'rapport.pdf']),
  )
  const data = JSON.parse(strFromU8(files['data.json']!))
  expect(data.meals).toHaveLength(1)
  const allText = Object.entries(files)
    .filter(([filename]) => !filename.endsWith('.pdf'))
    .map(([, value]) => strFromU8(value))
    .join('\n')
  for (const secret of ['Alex', 'Camille', alexId, camilleId, 'Dîner riz'])
    expect(allText).not.toContain(secret)
  const foreign = await browser.newContext({ baseURL: appOrigin })
  try {
    const other = await foreign.newPage()
    await signIn(other, await register(other, request, 'Foyer export étranger fictif'))
    const forbidden = await other.request.get(href!)
    expect(forbidden.status()).toBe(404)
    expect(forbidden.headers()['cache-control']).toContain('no-store')
    expect(await forbidden.text()).toBe('')
  } finally {
    await foreign.close()
  }
  await page.getByRole('button', { name: 'Retirer le fichier' }).click()
  await expect(link).toHaveCount(0)
  expect((await page.request.get(href!)).status()).toBe(404)
})
