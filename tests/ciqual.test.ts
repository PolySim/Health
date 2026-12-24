import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { importEdition, switchEdition, validateEdition } from '../scripts/ciqual'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Catalogue entièrement fictif ; aucune réponse ou ligne CIQUAL réelle embarquée.
const names = [
  'Énergie, Règlement UE N° 1169/2011 (kcal/100 g)',
  'Protéines (g/100 g)',
  'Glucides (g/100 g)',
  'Lipides (g/100 g)',
  'Fibres alimentaires (g/100 g)',
]
const compositions =
  ['114,007', '0', '-', 'traces', '&lt;0,2']
    .map((value, i) => composition('0001', String(91 + i), value))
    .join('') + composition('0002', '91', '120')

function composition(food: string, nutrient: string, value: string) {
  return (
    `<COMPO><alim_code>${food}</alim_code><const_code>${nutrient}</const_code><teneur>${value}</teneur>` +
    '<min>-</min><max>-</max><code_confiance>C</code_confiance><source_code>TEST</source_code></COMPO>'
  )
}
function table(content: string) {
  return `<?xml version="1.0" encoding="UTF-8"?><TABLE>${content}</TABLE>`
}

async function fixture(
  edition = 'synth-1',
  options: {
    data?: string
    labels?: string[]
    counts?: number
    preparedName?: string
    retrievedOn?: string
    replaceXml?: string
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'ciqual-fixture-'))
  dirs.push(dir)
  const files = {
    foods: 'alim.xml',
    groups: 'alim_grp.xml',
    constituents: 'const.xml',
    compositions: 'compo.xml',
  }
  const path = join(dir, 'manifest.json')
  await Promise.all([
    writeFile(
      path,
      JSON.stringify({
        format: 'ciqual-xml-fr-v1',
        edition,
        sourceUrl: 'https://example.invalid/synthetic',
        retrievedOn: options.retrievedOn ?? '2026-01-02',
        attribution: 'Fixtures fictives',
        license: 'CC0-1.0',
        files,
        expected: { foods: 2, groups: 1, constituents: 5, compositions: options.counts ?? 6 },
        nutrients: { kcal: '91', protein: '92', carbs: '93', fat: '94', fiber: '95' },
      }),
    ),
    writeFile(
      join(dir, files.groups),
      table(
        '<ALIM_GRP><alim_grp_code>01</alim_grp_code><alim_grp_nom_fr>Rayon fictif</alim_grp_nom_fr></ALIM_GRP>',
      ),
    ),
    writeFile(
      join(dir, files.foods),
      table(
        `<ALIM><alim_code>0001</alim_code><alim_grp_code>01</alim_grp_code><alim_nom_fr>${options.preparedName ?? 'Test &amp; graine, cuite'}</alim_nom_fr></ALIM>` +
          '<ALIM><alim_code>0002</alim_code><alim_grp_code>01</alim_grp_code><alim_nom_fr>Plat inventé</alim_nom_fr></ALIM>',
      ),
    ),
    writeFile(
      join(dir, files.constituents),
      table(
        (options.labels ?? names)
          .map(
            (name, i) =>
              `<CONST><const_code>${91 + i}</const_code><const_nom_fr>${name}</const_nom_fr></CONST>`,
          )
          .join(''),
      ),
    ),
    writeFile(join(dir, files.compositions), options.replaceXml ?? table(options.data ?? compositions)),
  ])
  return path
}

async function editionAt(path: string) {
  const result = await validateEdition(path)
  if (!result.ok) throw new Error(JSON.stringify(result.report))
  return result.edition
}

describe('CIQUAL · validation hors ligne', () => {
  it('conserve les codes texte, les décimales exactes et distingue les teneurs non exploitables', async () => {
    const result = await editionAt(await fixture())
    expect(result.report.quality).toEqual({ published: 3, trace: 1, bound: 1, unknown: 1, absent: 4 })
    expect(result.foods[0]).toMatchObject({
      source_code: '0001',
      name: 'Test & graine, cuite',
      aisle: 'Rayon fictif',
      state: 'cuit',
      kcal: '114.007',
      protein: '0',
      nutrient_quality: {
        carbs: { kind: 'unknown' },
        fat: { kind: 'trace' },
        fiber: { kind: 'bound', raw: '<0,2', operator: '<', limit: '0.2', confidence: 'C' },
      },
    })
    for (const key of ['carbs', 'fat', 'fiber']) expect(result.foods[0]).not.toHaveProperty(key)
    expect(result.foods[1]).toMatchObject({
      state: 'non précisé',
      nutrient_quality: { protein: { kind: 'absent' } },
    })
    const ingredient = await editionAt(await fixture('synth-1', { preparedName: 'Plat fictif, au lait cru' }))
    expect(ingredient.foods[0]?.state).toBe('non précisé')
  })

  it('décode un export UTF-16LE avec BOM sans modifier les chiffres ni le libellé', async () => {
    const path = await fixture()
    const file = join(dirname(path), 'alim.xml')
    const xml = (await readFile(file, 'utf8')).replace('UTF-8', 'UTF-16')
    await writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]))
    expect((await editionAt(path)).foods[1]).toMatchObject({ source_code: '0002', name: 'Plat inventé' })
  })

  it('rend le réimport indépendant du chemin et de la seconde date de récupération, pas du contenu', async () => {
    const baseline = await editionAt(await fixture())
    const same = await editionAt(await fixture('synth-1', { retrievedOn: '2026-02-02' }))
    const changed = await editionAt(await fixture('synth-1', { preparedName: 'Nouveau libellé' }))
    expect(same.fingerprint).toBe(baseline.fingerprint)
    expect(changed.fingerprint).not.toBe(baseline.fingerprint)
  })

  it('bloque erreurs de cardinalité, unité, références, doublons et concentrations invalides', async () => {
    const path = await fixture('synth-1', {
      labels: names.map((value, i) => (i === 1 ? 'Protéines (mg/100 g)' : value)),
      data:
        compositions +
        composition('0001', '91', '199') +
        composition('9999', '91', '9') +
        composition('0002', '95', '-2'),
    })
    const result = await validateEdition(path)
    expect(result.ok).toBe(false)
    expect(result.report.byCode).toEqual({
      ROW_COUNT: 1,
      CONSTITUENT_LABEL_OR_UNIT: 1,
      COMPOSITION_DUPLICATE: 1,
      FOOD_REFERENCE: 1,
      CONCENTRATION_VALUE: 1,
    })
    expect(result.report.samples).toContainEqual({
      code: 'COMPOSITION_DUPLICATE',
      input: 'compositions',
      row: 7,
      field: 'const_code',
    })
  })

  it('refuse les DTD et un format plat non reconnu', async () => {
    const external = await validateEdition(
      await fixture('synth-1', {
        replaceXml: '<!DOCTYPE TABLE [<!ENTITY test "synthetic">]><TABLE><COMPO>&test;</COMPO></TABLE>',
      }),
    )
    expect(external.report.byCode.XML_DTD_FORBIDDEN).toBe(1)
    const flattened = await validateEdition(
      await fixture('synth-1', { replaceXml: '<foods><COMPO/></foods>' }),
    )
    expect(flattened.report.byCode.XML_SHAPE).toBe(1)
  })

  it('exécute le CLI autonome et renvoie un rapport sans connexion PostgreSQL', async () => {
    const path = await fixture()
    const script = fileURLToPath(new URL('../scripts/ciqual.ts', import.meta.url))
    const env = { ...process.env, CIQUAL_DATABASE_URL: '', PGHOST: '', PGDATABASE: '' }
    const valid = spawnSync(process.execPath, [script, 'validate', path], { env, encoding: 'utf8' })
    expect(valid.status).toBe(0)
    expect(JSON.parse(valid.stdout)).toMatchObject({ status: 'valid', normalizedFoods: 2, errors: 0 })
    const invalidPath = await fixture('synth-1', {
      data: compositions.replace('<teneur>0</teneur>', '<autre>0</autre>'),
    })
    const invalid = spawnSync(process.execPath, [script, 'import', invalidPath], { env, encoding: 'utf8' })
    expect(invalid.status).toBe(2)
    expect(JSON.parse(invalid.stdout)).toMatchObject({ status: 'invalid', byCode: { XML_FIELD: 1 } })
  })
})

const socket = process.env.CIQUAL_TEST_SOCKET
it.skipIf(!socket)(
  'publie et annule sur un PostgreSQL jetable, y compris import concurrent et échec tardif',
  async () => {
    // Schéma volontairement neuf ; aucun nettoyage destructif ni utilisation de DATABASE_URL.
    if (!socket || !isAbsolute(socket))
      throw new Error('CIQUAL_TEST_SOCKET doit être un socket local jetable')
    const config = {
      host: socket,
      port: Number(process.env.CADENCE_TEST_PG_PORT ?? 5432),
      database: 'ciqual_test',
      connectionTimeoutMillis: 5000,
    }
    const client = new Client(config)
    const peer = new Client(config)
    try {
      await Promise.all([client.connect(), peer.connect()])
      await client.query(await readFile(new URL('../scripts/ciqual.sql', import.meta.url), 'utf8'))
      const current = async () => (await client.query('SELECT * FROM public.ciqual_current ORDER BY id')).rows
      expect(await current()).toEqual([])
      const first = await editionAt(await fixture())
      const outcomes = await Promise.all([importEdition(client, first), importEdition(peer, first)])
      expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['imported', 'unchanged'])
      expect(await current()).toEqual([
        {
          id: 'ciqual:synth-1:0001',
          name: 'Test & graine, cuite',
          aisle: 'Rayon fictif',
          state: 'cuit',
          unit: 'g',
          values: { kcal: '114.007', protein: '0' },
        },
        {
          id: 'ciqual:synth-1:0002',
          name: 'Plat inventé',
          aisle: 'Rayon fictif',
          state: 'non précisé',
          unit: 'g',
          values: { kcal: '120' },
        },
      ])
      const conflict = await editionAt(await fixture('synth-1', { preparedName: 'Conflit fictif' }))
      await expect(importEdition(client, conflict)).rejects.toThrow('CIQUAL_EDITION_CONFLICT')
      expect((await current())[0]?.name).toBe('Test & graine, cuite')

      const second = await editionAt(await fixture('synth-2', { preparedName: 'Test, cru' }))
      // Provoquer un échec APRÈS les inserts d'édition et d'aliments, avant la bascule active.
      await client.query(`ALTER TABLE public.ciqual_publication ADD CHECK (edition <> 'synth-2')`)
      await expect(importEdition(client, second)).rejects.toMatchObject({ code: '23514' })
      expect(
        await client.query('SELECT 1 FROM public.ciqual_edition WHERE edition = $1', ['synth-2']),
      ).toMatchObject({ rowCount: 0 })
      expect((await current())[0]?.id).toBe('ciqual:synth-1:0001')
      await client.query(
        'ALTER TABLE public.ciqual_publication DROP CONSTRAINT ciqual_publication_edition_check',
      )

      expect(await importEdition(client, second)).toEqual({ status: 'imported', edition: 'synth-2' })
      expect((await current())[0]).toMatchObject({ id: 'ciqual:synth-2:0001', state: 'cru' })
      expect(await switchEdition(client, { rollback: true })).toEqual({
        status: 'rolled_back',
        edition: 'synth-1',
      })
      expect((await current())[0]?.id).toBe('ciqual:synth-1:0001')
      await expect(switchEdition(client, { rollback: true })).rejects.toThrow('CIQUAL_NO_PREVIOUS_EDITION')
      expect(await importEdition(client, second)).toEqual({ status: 'unchanged', edition: 'synth-2' })
      expect((await current())[0]?.id).toBe('ciqual:synth-1:0001')
      expect(await switchEdition(client, { publish: 'synth-2' })).toEqual({
        status: 'published',
        edition: 'synth-2',
      })
      expect(await switchEdition(client, { publish: 'synth-2' })).toEqual({
        status: 'unchanged',
        edition: 'synth-2',
      })
      const retained = await client.query('SELECT id FROM public.ciqual_food ORDER BY id')
      expect(retained.rows.map((row) => row.id)).toEqual([
        'ciqual:synth-1:0001',
        'ciqual:synth-1:0002',
        'ciqual:synth-2:0001',
        'ciqual:synth-2:0002',
      ])
    } finally {
      await Promise.all([client.end(), peer.end()])
    }
  },
  15_000,
)
