import type { PoolClient } from 'pg'
import type { CiqualHit, CiqualPage, CiqualSearch, Food } from '../contracts'
import { WorkspaceError } from './workspace-nutrition'
import { ciqualPageLimit, ciqualPageSize } from './workspace-schema'

async function catalogRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof Error && 'code' in error && ['42P01', '42501'].includes(String(error.code))) {
      throw new WorkspaceError(
        'Catalogue CIQUAL indisponible. Vérifiez son installation et ses droits de lecture.',
      )
    }
    throw error
  }
}

export function searchCiqualPage(
  db: PoolClient,
  { query, page, edition }: CiqualSearch,
): Promise<CiqualPage> {
  return catalogRead(async () => {
    // Aucun terme ne quitte le serveur tant que les journaux PostgreSQL peuvent inclure les paramètres.
    const {
      rows: [settings],
    } = await db.query<{ private: boolean; trigrams: boolean }>(`SELECT
      current_setting('log_parameter_max_length') = '0' AS private,
      to_regoperator('public.%>(text,text)') IS NOT NULL AND
        to_regprocedure('public.word_similarity(text,text)') IS NOT NULL AS trigrams`)
    if (!settings?.private) {
      throw new WorkspaceError(
        'Recherche CIQUAL désactivée : vérifiez la confidentialité des journaux PostgreSQL.',
      )
    }
    await db.query("SET LOCAL statement_timeout = '2s'; SET LOCAL log_parameter_max_length_on_error = 0")
    const {
      rows: [active],
    } = await db.query<{ edition: string }>(
      "SELECT split_part(id, ':', 2) AS edition FROM public.ciqual_current LIMIT 1",
    )
    if (edition && edition !== active?.edition) {
      throw new WorkspaceError('L’édition CIQUAL a changé. Relancez la recherche.')
    }
    if (!active) return { edition: null, items: [], hasNext: false, capped: false }

    const nameKey = 'public.cadence_food_search_key(name)'
    const aisleKey = 'public.cadence_food_search_key(aisle)'
    const fuzzy = settings.trigrams && query.length >= 5
    if (fuzzy) await db.query("SET LOCAL pg_trgm.word_similarity_threshold = '0.55'")
    // Les seuls fragments interpolés ici sont des constantes ; le terme normalisé reste un paramètre.
    const { rows } = await db.query<CiqualHit>(
      `SELECT id, name, aisle, state, unit, values, NULL AS allergens
      FROM public.ciqual_current
      WHERE ${nameKey} LIKE $2 OR ${aisleKey} LIKE $2
        ${fuzzy ? `OR ${nameKey} OPERATOR(public.%>) $1` : ''}
      ORDER BY CASE WHEN ${nameKey} = $1 THEN 0 WHEN ${nameKey} LIKE $3 THEN 1
        WHEN ${nameKey} LIKE $2 THEN 2 WHEN ${aisleKey} LIKE $2 THEN 3 ELSE 4 END,
        ${fuzzy ? `public.word_similarity($1, ${nameKey}) DESC,` : ''}
        ${nameKey} COLLATE "C", id COLLATE "C"
      LIMIT $4 OFFSET $5`,
      [query, `%${query}%`, `${query}%`, ciqualPageSize + 1, (page - 1) * ciqualPageSize],
    )
    const more = rows.length > ciqualPageSize
    return {
      edition: active.edition,
      items: rows.slice(0, ciqualPageSize),
      hasNext: more && page < ciqualPageLimit,
      capped: more && page === ciqualPageLimit,
    }
  })
}

export function ciqualSnapshot(db: PoolClient, catalogId: string): Promise<Omit<Food, 'id'> | undefined> {
  return catalogRead(async () => {
    // Une seule instruction voit un seul état de publication. Les valeurs sont copiées,
    // pas référencées par une FK vers le catalogue externe au domaine privé.
    const {
      rows: [food],
    } = await db.query<Omit<Food, 'id'>>(
      `
      SELECT c.name, c.aisle, c.state, c.unit, c.values, NULL AS allergens,
        jsonb_build_object('source', 'ciqual', 'catalogId', c.id, 'edition', f.edition, 'sourceCode', f.source_code,
          'groupCode', f.group_code, 'basisQuantity', f.basis_quantity, 'nutrientQuality', f.nutrient_quality,
          'sourceUrl', e.source_url, 'retrievedOn', e.retrieved_on::text, 'attribution', e.attribution,
          'license', e.license, 'fingerprint', e.fingerprint) AS provenance
      FROM public.ciqual_current c
      JOIN public.ciqual_food f ON f.id = c.id
      JOIN public.ciqual_edition e ON e.edition = f.edition
      WHERE c.id = $1`,
      [catalogId],
    )
    return food
  })
}
