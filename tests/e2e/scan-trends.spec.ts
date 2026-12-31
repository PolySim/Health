import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'
import { knownEan, unknownEan } from '../fixtures/ean'

let script: string
let styles: string[]

test.beforeAll(async () => {
  // Bundle en mémoire : vrais composants, sans serveur Vite, RPC, session ni base.
  const result = await build({
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'reject-rpc',
        enforce: 'pre',
        resolveId(source) {
          if (source === '../functions') return '\0reject-rpc'
        },
        load(id) {
          if (id === '\0reject-rpc') {
            return `const reject = () => { throw new Error('RPC inattendu') }
                    export { reject as findCiqual, reject as writeWorkspace }`
          }
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: fileURLToPath(new URL('../fixtures/scan-trends-page.tsx', import.meta.url)),
        output: { format: 'iife' },
      },
    },
  })
  if (Array.isArray(result) || !('output' in result)) throw new Error('Bundle local attendu')
  const entry = result.output.find((output) => output.type === 'chunk' && output.isEntry)
  if (!entry || entry.type !== 'chunk') throw new Error('Entrée de test absente')
  script = entry.code
  styles = result.output.flatMap((output) =>
    output.type === 'asset' && output.fileName.endsWith('.css') ? [String(output.source)] : [],
  )
})

async function mount(page: Page) {
  await page.route('**/*', (route) => route.abort())
  await page.setContent('<!doctype html><html lang="fr"><body></body></html>')
  for (const content of styles) await page.addStyleTag({ content })
  await page.addScriptTag({ content: script })
}

async function camera(page: Page, modules: string | null) {
  await page.evaluate((bits) => {
    const tracks: MediaStreamTrack[] = []
    Object.assign(window, { fixtureCameraTracks: tracks })
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        async getUserMedia() {
          if (!bits) throw new DOMException('Refus fictif', 'NotAllowedError')
          const bars = [...bits]
          const canvas = document.createElement('canvas')
          const width = 4
          canvas.width = bits.length * width
          canvas.height = 120
          const ctx = canvas.getContext('2d')!
          const stream = canvas.captureStream(30)
          const track = stream.getVideoTracks()[0]!
          tracks.push(track)
          // Une vraie piste vidéo issue du dessin des barres, pas de bouchon de décodage.
          function frame() {
            if (track.readyState !== 'live') return
            ctx.fillStyle = '#fff'
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            ctx.fillStyle = '#000'
            for (const [i, bit] of bars.entries()) {
              if (bit === '1') ctx.fillRect(i * width, 0, width, canvas.height)
            }
            requestAnimationFrame(frame)
          }
          frame()
          return stream
        },
      },
    })
  }, modules)
}

const openScanner = (page: Page) => page.getByRole('button', { name: 'Scanner un code-barres' }).click()
const searchBox = (page: Page) => page.getByRole('searchbox', { name: /Rechercher dans vos aliments/ })
const createLabel = 'Créer un aliment avec ce code-barres'

for (const [label, { code, modules }] of [
  ['connu', knownEan],
  ['inconnu', unknownEan],
] as const) {
  test(`le scan local d’un EAN ${label} recherche le code et libère la caméra`, async ({ page }) => {
    await mount(page)
    await camera(page, modules)
    await openScanner(page)
    await expect(searchBox(page)).toHaveValue(code)
    await expect(page.getByRole('dialog')).toBeHidden()
    const trackStates = await page.evaluate(() =>
      (window as Window & { fixtureCameraTracks?: MediaStreamTrack[] }).fixtureCameraTracks?.map(
        (track) => track.readyState,
      ),
    )
    expect(trackStates).toEqual(['ended'])
    const status = page.locator('.lib-status').getByRole('status')
    const create = page.getByRole('button', { name: createLabel })
    const records = page.locator('.lib-record')
    if (label === 'connu') {
      await expect(status).toHaveText('1 aliment avec ce code-barres.')
      await expect(records).toHaveCount(1)
      await expect(records.filter({ hasText: 'Riz fictif' })).toBeVisible()
      await expect(create).toHaveCount(0)
    } else {
      await expect(status).toHaveText('Aucun aliment avec ce code-barres.')
      // Le code présent dans le nom d’une fiche sans code-barres ne compte pas.
      await expect(records).toHaveCount(0)
      await create.click()
      const barcode = page.locator('input[name="barcode"]')
      await expect(barcode).toBeVisible()
      await expect(barcode).toHaveValue(code)
    }
  })
}

test('un EAN-8 ne retrouve pas la fiche du même numéro en UPC-E', async ({ page }) => {
  await mount(page)
  await searchBox(page).fill('12345670')
  await expect(page.locator('.lib-record')).toHaveCount(0)
  await expect(page.getByRole('button', { name: createLabel })).toBeVisible()
  await searchBox(page).fill('123456000070')
  await expect(page.locator('.lib-record')).toContainText('Produit UPC fictif')
})

test('un refus caméra laisse la saisie manuelle utilisable', async ({ page }) => {
  await mount(page)
  await camera(page, null)
  await openScanner(page)
  const dialog = page.getByRole('dialog', { name: 'Scanner un code-barres' })
  await expect(dialog.getByRole('alert')).toContainText('Accès refusé')
  await expect(dialog.getByRole('button', { name: 'Réessayer' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Saisir le code' }).click()
  await expect(dialog).toBeHidden()
  await expect(searchBox(page)).toBeFocused()
  await searchBox(page).fill(knownEan.code)
  await expect(page.locator('.lib-status').getByRole('status')).toHaveText('1 aliment avec ce code-barres.')
})

test('le graphique borne les périodes à 30/90 jours civils inclusifs et conserve les états', async ({
  page,
}) => {
  await mount(page)
  const chart = page.getByTestId('consumption-chart')
  const points = chart.locator('[data-date]')
  const day = (date: string) => points.and(chart.locator(`[data-date="${date}"]`))
  const period = (length: number) => chart.getByRole('button', { name: `${length} jours` })
  await expect(period(30)).toHaveAttribute('aria-pressed', 'true')
  await expect(points).toHaveCount(30)
  await expect(points.first()).toHaveAttribute('data-date', '2028-03-02')
  await expect(points.last()).toHaveAttribute('data-date', '2028-03-31')
  await expect(day('2028-02-29')).toHaveCount(0)
  for (const [date, state] of [
    ['2028-03-02', 'unknown'],
    ['2028-03-03', 'empty'],
    ['2028-03-30', 'partial'],
    ['2028-03-31', 'zero'],
  ] as const) {
    await expect(day(date)).toHaveAttribute('data-state', state)
  }
  await expect(chart.locator('output')).toContainText('0 kcal')

  await period(90).click()
  await expect(period(90)).toHaveAttribute('aria-pressed', 'true')
  await expect(points).toHaveCount(90)
  await expect(points.first()).toHaveAttribute('data-date', '2028-01-02')
  await expect(points.last()).toHaveAttribute('data-date', '2028-03-31')
  await expect(day('2028-01-02')).toHaveAttribute('data-state', 'known')
  await expect(day('2028-02-29')).toHaveAttribute('data-state', 'known')
  await expect(day('2028-01-01')).toHaveCount(0)
  await expect(day('2028-04-01')).toHaveCount(0)
  await expect(chart.getByText('Maximum observé : 80 kcal')).toBeVisible()
  await chart.getByRole('slider').press('Home')
  await expect(day('2028-01-02')).toHaveAttribute('data-selected', 'true')
  await period(30).click()
  await expect(day('2028-03-31')).toHaveAttribute('data-selected', 'true')
})
