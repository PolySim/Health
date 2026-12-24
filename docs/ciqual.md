# Import local de la table Ciqual

## Source et niveau de preuve

Le [DOI officiel 10.57745/RDMHWY](https://doi.org/10.57745/RDMHWY), dont la [notice DataCite](https://api.datacite.org/dois/10.57745/RDMHWY) est accessible, identifie la **Table de composition nutritionnelle des aliments Ciqual 2025**, publiée par l’Observatoire des Aliments de l’Anses via Recherche Data Gouv. Son résumé annonce **3 484 aliments et 74 constituants**, en XML et Excel. Les DOI enfants enregistrent les fichiers suivants :

| Fichier déclaré                                  | DOI suffixe `10.57745/…` | Usage                                  |
| ------------------------------------------------ | ------------------------ | -------------------------------------- |
| `alim_2025_11_03.xml`                            | `OH8KXC`                 | Aliments                               |
| `alim_grp_2025_11_03.xml`                        | `FMNIUZ`                 | Groupes                                |
| `const_2025_11_03.xml`                           | `FWSPCX`                 | Constituants                           |
| `compo_2025_11_03.xml`                           | `O73GDX`                 | Compositions                           |
| `sources_2025_11_03.xml`                         | `3MVEOJ`                 | Citations sources, non importées en V1 |
| `Table Ciqual 2025_FR_2025_11_03.xls` et `.xlsx` | `ZAN7XJ`, `RPWYZD`       | Excel, non pris en charge              |
| `Table Ciqual 2025 doc FR_2025_11_19.pdf`        | `PPVQO4`                 | Documentation de la livraison          |

Le [catalogue ANSES de l’édition 2020](https://www.data.gouv.fr/datasets/table-de-composition-nutritionnelle-des-aliments-ciqual-2020) référence l’archive française `XML_2020_07_07.zip`, un PDF XML et un export Excel ; il indique que le DOI 2025 remplace cette édition. La licence listée pour **2020** est la Licence Ouverte ; elle ne vaut pas preuve pour 2025. Les métadonnées DataCite consultées ne précisent ni la licence 2025, ni une révision du dépôt de fichiers au-delà des noms et dates ci-dessus.

**Limite de vérification :** le lien PDF du cahier des charges répondait HTTP 404 et l’entrepôt Recherche Data Gouv HTTP 503. Aucun fichier de données réel n’a été utilisé. Les noms et formats ci-dessus sont vérifiés dans les notices, pas la structure interne de 2025. L’adaptateur vérifie le profil XML relationnel français attesté pour l’export 2017 par [cet exemple d’import tiers, révision figée](https://github.com/Slashflex/Ciqual/blob/a4d1daeaa9f329838e65ad4a615d918210f0d288/README.md#L131-L168). La compatibilité 2025 reste à établir sur les octets officiels : encodage, balises et valeurs spéciales, couples codes/libellés/unités, cardinalités exactes par fichier, licence, attribution et révision. **Ne pas publier une édition réelle sur la seule foi de la notice ou des tests fictifs.** `3484 × 74` n’est pas une preuve du nombre de lignes `COMPO`.

## Profil d’entrée `ciqual-xml-fr-v1`

Préparer les quatre XML **décompressés** à côté d’un manifeste JSON UTF-8. Les noms ne sont pas déduits de la date. La table est en français ; pas de prise en charge des classeurs, XML anglais, ZIP ou CSV dans ce CLI. Dans le profil implémenté, chaque fichier a une racine `TABLE` et les éléments ci-dessous (casse significative) :

| Clé du manifeste | Élément    | Champs consommés                                                                                                                                          |
| ---------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `foods`          | `ALIM`     | `alim_code`, `alim_nom_fr`, `alim_grp_code`                                                                                                               |
| `groups`         | `ALIM_GRP` | `alim_grp_code`, `alim_grp_nom_fr` ; un groupe peut figurer sur plusieurs lignes avec le même libellé                                                     |
| `constituents`   | `CONST`    | `const_code`, `const_nom_fr`                                                                                                                              |
| `compositions`   | `COMPO`    | `alim_code`, `const_code`, `teneur` pour les nutriments sélectionnés ; `min`, `max`, `code_confiance`, `source_code` facultatifs et conservés comme texte |

UTF-8, UTF-16 LE/BE, ISO-8859-1 et Windows-1252 sont pris en charge, avec déclaration cohérente ou BOM le cas échéant. Les DTD/entités déclarées, fichiers vides, fichiers de plus de 128 Mio par XML et formes non reconnues sont refusés. Codes et identifiants sont lus comme du texte, y compris les zéros initiaux. Les cardinalités attendues doivent venir d’un décompte indépendant du lot retenu ; changer le manifeste pour faire taire un écart ne valide pas le lot.

Exemple **synthétique**, associé au générateur de fixtures de `tests/ciqual.test.ts` (codes et cardinalités à ne pas employer pour 2025) :

```json
{
  "format": "ciqual-xml-fr-v1",
  "edition": "synth-1",
  "sourceUrl": "https://example.invalid/synthetic",
  "retrievedOn": "2026-01-02",
  "attribution": "Fixtures fictives",
  "license": "CC0-1.0",
  "files": {
    "foods": "alim.xml",
    "groups": "alim_grp.xml",
    "constituents": "const.xml",
    "compositions": "compo.xml"
  },
  "expected": { "foods": 2, "groups": 1, "constituents": 5, "compositions": 6 },
  "nutrients": { "kcal": "91", "protein": "92", "carbs": "93", "fat": "94", "fiber": "95" }
}
```

Pour chaque édition, documenter la date de récupération, le titre et l’attribution imposés par la source, la licence vérifiée et l’URL pérenne HTTPS sans identifiants ni paramètres. Choisir explicitement pour `protein` la variante souhaitée si l’édition en propose plusieurs ; le CLI ne les fusionne pas. L’énergie sélectionnée doit être celle du règlement UE 1169/2011 en `kcal/100 g`, les quatre autres en `g/100 g`. Un libellé ou une unité incompatible est une erreur et n’est pas converti. La `teneur` peut être une décimale à point ou virgule, vide, inconnue (`-`, `ND`…), une trace ou une borne (p. ex. `<0,2`). La valeur décimale publiée est conservée exactement, sans flottant ni estimation ; limites de cohérence : 0–1000 kcal et 0–100 g par 100 g. Trace, borne, inconnue et couple absent sont distingués dans `nutrient_quality`, mais exclus de `values`. Une valeur publiée n’est pas présentée comme une mesure vérifiée. Le CLI ne calcule pas d’énergie de substitution, ne convertit pas g/ml et ne renseigne ni micronutriments ni allergènes.

## Exécution locale et publication

Prérequis : Node.js 24 LTS (exécution TypeScript native), PostgreSQL et dépendances `pg`, `fast-xml-parser` (et `@types/pg` en développement). Exécuter uniquement sur un PostgreSQL local dédié aux essais. Préparer le schéma séparément, une fois, avec le rôle propriétaire :

```sh
export PGHOST=/chemin/vers/le/socket-local PGDATABASE=ciqual_dev
psql -X -v ON_ERROR_STOP=1 -f scripts/ciqual.sql
node scripts/ciqual.ts validate /chemin/vers/manifest.json
node scripts/ciqual.ts import /chemin/vers/manifest.json
# Après publication d'une deuxième édition : node scripts/ciqual.ts rollback
# Pour réactiver une édition déjà importée : node scripts/ciqual.ts publish synth-1
```

- `validate` ne se connecte jamais à PostgreSQL. Il affiche les comptes attendus/observés, le nombre d’aliments normalisés, les états nutritionnels et les anomalies par code. Le rapport retient les 50 premières localisations (fichier logique, ordinal **1-indexé** de l’élément, champ si disponible) sans recopier de contenu source. Toute erreur bloque `import` avant connexion ; les inconnues attendues ne sont pas des erreurs. Codes de sortie : `0` succès, y compris sans changement ; `2` arguments ou données invalides ; `1` erreur d’exploitation. Les erreurs PostgreSQL exposent au plus leur SQLSTATE, jamais l’URL de connexion ni le message brut.
- `import` utilise un seul client et une seule transaction. Il verrouille le pointeur, remplit et contrôle une table temporaire à contraintes identiques, puis insère l’édition, les aliments et le nouveau pointeur. Une erreur annule tout. Il exige `CIQUAL_DATABASE_URL` **ou** `PGHOST` et `PGDATABASE` explicites. Le propriétaire du catalogue ou un rôle dédié disposant des droits d’écriture et de création de tables temporaires exécute l’import ; ne pas donner ces droits au rôle de lecture de l’application.
- Une édition est immuable via le CLI. Une empreinte SHA-256 couvre le manifeste validé hors `retrievedOn` et les octets des quatre fichiers ; les empreintes des fichiers, le manifeste et le rapport sont conservés avec la date de la première récupération. Le même identifiant et la même empreinte ne créent rien et ne changent pas le pointeur, même après un retour arrière. Un même identifiant avec une autre empreinte renvoie `CIQUAL_EDITION_CONFLICT` ; employer un nouvel identifiant explicite pour une autre livraison.
- `rollback` remonte à la publication précédente de la pile active sans supprimer les éditions ni les aliments ; il échoue s’il n’y a pas de précédent. `publish <édition>` réactive explicitement une édition déjà importée, sans dupliquer ses aliments. Une réactivation déjà courante ne crée pas de publication. Les écritures concurrentes passent par le même verrou.

## Interface de consommation

`public.ciqual_current` présente uniquement l’édition active avec `id`, `name`, `aisle`, `state`, `unit` et `values`. L’identifiant texte `ciqual:<édition>:<code-source>` est **versionné** ; les références historiques ne doivent pas résoudre via cette seule vue. Les lignes restent dans `public.ciqual_food` (`id` unique). `aisle` est le libellé du groupe Ciqual, pas un rayon commercial déduit. `state` n’est déterminé que par un qualificatif isolé du libellé (`cru`, `cuit` ou `égoutté`), sinon `non précisé`. `unit` vaut `g` et `values` est un objet JSONB de valeurs **par 100 g**. Les clés inconnues sont omises ; `{"kcal":"114.007","protein":"0"}` illustre le format. La vue ne confère aucun privilège automatiquement ; prévoir un accès `SELECT` à la vue pour le rôle d’application selon les conventions du projet.

## Tests synthétiques

`pnpm exec vitest run tests/ciqual.test.ts` couvre la normalisation, les anomalies et les codes de sortie du CLI. Le scénario PostgreSQL est ignoré sans `CIQUAL_TEST_SOCKET`. Pour l’activer, créer un **nouveau** cluster local isolé (TCP désactivé), créer une base vide `ciqual_test`, puis lancer :

```sh
CIQUAL_TEST_SOCKET=/chemin/vers/le/socket-jetable pnpm exec vitest run tests/ciqual.test.ts
```

Ce test applique lui-même `scripts/ciqual.sql` ; il vérifie notamment un réimport concurrent, le refus d’un conflit, l’annulation après un échec SQL tardif et le retour à l’édition précédente. Arrêter et supprimer ensuite uniquement le cluster de test. Ces vérifications ne valident ni la source 2025 ni les parcours de l’application.
