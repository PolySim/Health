import { randomUUID } from 'node:crypto'
import { userInfo } from 'node:os'
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import type { Page } from '@playwright/test'
import pg from 'pg'
import sharp from 'sharp'
import { chooseOption, combobox, expect, go, register, seedDemo, signIn, test } from './fixtures'
import { appOrigin } from './loopback'

const socket = process.env.MEDIA_TEST_PG_SOCKET
const endpoint = process.env.MEDIA_TEST_S3_ORIGIN
const key = process.env.MEDIA_TEST_S3_KEY
const secret = process.env.MEDIA_TEST_S3_SECRET
const bucket = process.env.MEDIA_TEST_S3_BUCKET ?? 'synthetic-media'

test.skip(
  !(socket && endpoint && key && secret),
  'Requiert PostgreSQL et un bucket S3 synthétiques en local.',
)

async function sessionOwner(page: Page) {
  const response = await page.request.get('/api/auth/get-session')
  expect(response.status()).toBe(200)
  const session: { user: { id: string } } = await response.json()
  return session.user.id
}

test('la Bibliothèque cloisonne et normalise les photos, puis révoque et efface l’objet privé', async ({
  page,
  request,
  browser,
}) => {
  if (
    !socket?.match(/^\/(?:private\/)?tmp\/cadence-media\.[A-Za-z0-9]+$/) ||
    !endpoint?.match(/^http:\/\/127\.0\.0\.1:\d+$/) ||
    !key ||
    !secret
  )
    throw new Error('Fixtures locales requises')
  const database = new pg.Pool({
    host: socket,
    database: 'cadence_media_test',
    port: Number(process.env.CADENCE_TEST_PG_PORT ?? 5432),
    user: userInfo().username,
    connectionTimeoutMillis: 2000,
  })
  const s3 = new S3Client({
    endpoint,
    region: 'us-east-1',
    credentials: { accessKeyId: key, secretAccessKey: secret },
    forcePathStyle: true,
    maxAttempts: 1,
  })
  const other = await browser.newContext({ baseURL: appOrigin })
  try {
    await signIn(page, await register(page, request, 'Compte photo A'))
    await seedDemo(page)
    const owner = await sessionOwner(page)
    await go(page, 'Bibliothèque')
    const photo = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#53a78d' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()

    const addPhoto = async (label: RegExp, kind: 'food' | 'recipe', name: string) => {
      const card = page
        .locator('details')
        .filter({ has: page.locator(':scope > summary').filter({ hasText: label }) })
        .last()
      await card.locator(':scope > summary').click()
      await card.getByText('Photo', { exact: true }).click()
      await card
        .getByLabel(/^Photo \(/)
        .setInputFiles({ name: 'synthetic.jpg', mimeType: 'image/jpeg', buffer: photo })
      const [created] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'PUT' &&
            new URL(response.url()).pathname.startsWith(`/api/media/${kind}/`),
        ),
        card.getByRole('button', { name: 'Ajouter la photo' }).click(),
      ])
      expect(created.status()).toBe(201)
      await expect(card.getByRole('img', { name: `Photo : ${name}` })).toBeVisible()
      return { card, url: new URL(created.url()).pathname }
    }

    const food = await addPhoto(/^Riz · cru$/, 'food', 'Riz')
    const recipeForm = page
      .locator('details')
      .filter({ has: page.getByText('Nouvelle recette', { exact: true }) })
      .last()
    await recipeForm.getByText('Nouvelle recette', { exact: true }).click()
    await recipeForm.getByLabel('Nom', { exact: true }).fill('Recette photo fictive')
    await recipeForm.getByLabel('Parts', { exact: true }).fill('2')
    await chooseOption(page, combobox(recipeForm, 'Ajouter un ingrédient'), 'Riz (cru)')
    await recipeForm.getByRole('button', { name: 'Créer la recette' }).click()
    const rootRecipe = await addPhoto(/^Recette photo fictive · 2 part/, 'recipe', 'Recette photo fictive')
    await rootRecipe.card.getByRole('button', { name: 'Modifier la recette', exact: true }).click()
    const revision = rootRecipe.card.getByRole('form', { name: 'Modifier la recette' })
    await revision.getByLabel('Nom', { exact: true }).fill('Recette photo révisée')
    await revision.getByRole('button', { name: 'Enregistrer les modifications', exact: true }).click()
    const recipe = {
      card: page.getByText('Recette photo révisée · 2 parts', { exact: true }).locator('..'),
      url: rootRecipe.url,
    }
    const [reopened] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' && new URL(response.url()).pathname === recipe.url,
      ),
      recipe.card.getByText('Photo', { exact: true }).click(),
    ])
    expect(reopened.status()).toBe(200)
    await expect(recipe.card.getByRole('img', { name: 'Photo : Recette photo révisée' })).toBeVisible()

    const downloaded = await page.request.get(food.url)
    expect(downloaded.status()).toBe(200)
    expect(downloaded.headers()).toMatchObject({
      'cache-control': expect.stringContaining('no-store'),
      'content-type': 'image/webp',
      'cross-origin-resource-policy': 'same-origin',
    })
    const sanitized = await sharp(await downloaded.body()).metadata()
    expect(sanitized).toMatchObject({ format: 'webp', width: 40, height: 60 })
    expect(sanitized.exif).toBeUndefined()
    expect((await request.get(food.url)).status()).toBe(404)

    const outsider = await other.newPage()
    await signIn(outsider, await register(outsider, request, 'Compte photo B'))
    const otherOwner = await sessionOwner(outsider)
    const unknown = `/api/media/food/${randomUUID()}`
    const foreign = await outsider.request.get(food.url)
    const missing = await outsider.request.get(unknown)
    expect(foreign.status()).toBe(404)
    expect(await foreign.body()).toEqual(await missing.body())
    for (const header of ['content-type', 'content-length', 'cache-control', 'etag'])
      expect(foreign.headers()[header]).toBe(missing.headers()[header])
    const uploadHeaders = { origin: appOrigin, 'content-type': 'image/jpeg' }
    expect((await outsider.request.put(food.url, { headers: uploadHeaders, data: photo })).status()).toBe(404)
    const deleteHeaders = { origin: appOrigin }
    const foreignDelete = await outsider.request.delete(recipe.url, { headers: deleteHeaders })
    const missingDelete = await outsider.request.delete(unknown, { headers: deleteHeaders })
    expect(foreignDelete.status()).toBe(404)
    expect(missingDelete.status()).toBe(404)
    expect(await foreignDelete.body()).toEqual(await missingDelete.body())
    expect(foreignDelete.headers()['cache-control']).toBe(missingDelete.headers()['cache-control'])
    expect(
      (await page.request.delete(food.url, { headers: { origin: 'https://other.example.test' } })).status(),
    ).toBe(403)
    expect(
      (await page.request.put(food.url, { headers: { 'content-type': 'image/jpeg' }, data: photo })).status(),
    ).toBe(403)
    expect((await page.request.put(food.url, { headers: uploadHeaders, data: photo })).status()).toBe(409)
    expect(
      (
        await page.request.put(food.url, { headers: uploadHeaders, data: Buffer.from('pas une photo') })
      ).status(),
    ).toBe(415)

    const db = await database.connect()
    let objectKey: string
    try {
      await db.query('BEGIN')
      await db.query('SET LOCAL ROLE cadence_scope')
      await db.query("SELECT set_config('cadence.owner_id',$1,true)", [owner])
      const { rows } = await db.query<{ id: string }>('SELECT id FROM public.media_assets WHERE food_id=$1', [
        food.url.split('/').at(-1),
      ])
      expect(rows).toHaveLength(1)
      objectKey = `cadence/media/v1/${rows[0]!.id}.webp`
      await db.query("SELECT set_config('cadence.owner_id',$1,true)", [otherOwner])
      expect((await db.query('SELECT id FROM public.media_assets')).rows).toEqual([])
      expect((await db.query('DELETE FROM public.media_assets WHERE owner_id=$1', [owner])).rowCount).toBe(0)
      await expect(
        db.query(`INSERT INTO public.media_assets(owner_id,id,food_id,bytes) VALUES($1,$2,$3,1)`, [
          owner,
          randomUUID(),
          food.url.split('/').at(-1),
        ]),
      ).rejects.toMatchObject({ code: '42501' })
    } finally {
      await db.query('ROLLBACK')
      db.release()
    }
    expect((await fetch(`${endpoint}/${bucket}/${objectKey}`)).status).toBe(403)
    const head = new HeadObjectCommand({ Bucket: bucket, Key: objectKey })
    await expect(s3.send(head)).resolves.toMatchObject({
      ContentType: 'image/webp',
      CacheControl: expect.stringContaining('no-store'),
    })
    const deleteFrom = async (target: typeof food) => {
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'DELETE' && new URL(response.url()).pathname === target.url,
        ),
        target.card.getByRole('button', { name: 'Supprimer la photo' }).click(),
      ])
      return response.status()
    }
    expect(await deleteFrom(food)).toBe(202)
    await expect(food.card.getByText('Photo retirée. L’effacement du fichier a été programmé.')).toBeVisible()
    await expect(food.card.getByRole('img')).toHaveCount(0)
    expect((await page.request.get(food.url)).status()).toBe(404)
    await expect
      .poll(async () =>
        s3.send(head).then(
          () => 200,
          (error: unknown) =>
            (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode,
        ),
      )
      .toBe(404)
    expect((await page.request.get(recipe.url)).status()).toBe(200)
    const retained = await database.query<{ id: string }>(
      'SELECT id FROM public.media_assets WHERE owner_id=$1 AND recipe_id=$2',
      [owner, recipe.url.split('/').at(-1)],
    )
    expect(retained.rowCount).toBe(1)
    const remaining = new HeadObjectCommand({
      Bucket: bucket,
      Key: `cadence/media/v1/${retained.rows[0]!.id}.webp`,
    })

    // La page affiche encore une photo alors que la session a expiré côté serveur.
    expect(
      (
        await database.query(
          `UPDATE public.session SET "expiresAt"=now()-interval '1 minute' WHERE "userId"=$1`,
          [owner],
        )
      ).rowCount,
    ).toBe(1)
    expect(await deleteFrom(recipe)).toBe(404)
    await expect(recipe.card.getByRole('alert')).toHaveText(
      'Photo ou fiche introuvable. Vérifiez votre connexion.',
    )
    await expect(recipe.card.getByText('Photo retirée.', { exact: false })).toHaveCount(0)
    await expect(s3.send(remaining)).resolves.toMatchObject({ ContentType: 'image/webp' })
    expect(
      (await database.query('SELECT 1 FROM public.cadence_media_purge WHERE id=$1', [retained.rows[0]!.id]))
        .rowCount,
    ).toBe(0)
  } finally {
    await other.close()
    await database.end()
    s3.destroy()
  }
})
