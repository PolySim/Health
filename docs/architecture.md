# Architecture, contrats et unités

Le cahier des charges reste le contrat. Cette fiche décrit le code livré, pas les fonctionnalités envisagées.

## Flux et stockage

- **Présentation** : React / TanStack Start et Router. Les profils actifs des vues Aujourd’hui, Bilan et Journal SII sont identifiés dans l’URL. Les paramètres de date et de filtres sont validés ; TanStack Query n’indexe jamais seulement par date. Le SSR produit le document et l’état initial sans sérialiser le dossier de l’utilisateur. Le cycle session/données commence après hydratation.
- **Serveur** : les fonctions de `src/functions.ts` dérivent l’identité d’une session Better Auth vérifiée. Elles exigent une origine identique pour les mutations. Les entrées utilisent Zod. Les routes de médias et d’exports ne livrent jamais de clé S3 au navigateur.
- **Base** : Better Auth utilise son adaptateur PostgreSQL. Le domaine utilise des transactions `pg` pour maîtriser le rôle RLS, les verrouillages et les projections versionnées ; Drizzle sert à la sonde de disponibilité. Les migrations SQL, ordonnées dans `migrations/`, font foi. Le rôle RLS des requêtes métier est `cadence_scope`. Le worker et la purge de compte ont des rôles dédiés.
- **TanStack** : Start, Router et Query sont actifs. Les formulaires React et les tableaux HTML restent directs à ce stade ; Form, Table, Virtual et Pacer ne sont pas intégrés. DB, Store et Devtools ne sont pas nécessaires au parcours livré. Pas de cache métier Zustand concurrent de Query.
- **Traitement différé** : le worker PostgreSQL traite les exports (baux, tentatives bornées, révocation, expiration), puis les purges d’objets. Les suggestions et bilans quotidiens sont calculés à la lecture. Il n’existe pas de file générique pour recalculer tous les agrégats.

| Domaine      | Tables et invariants                                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identité     | Tables Better Auth ; `cadence_households` est indexé par l’identité du propriétaire. `cadence_profiles` et consentements séparent les personnes, sans compte par profil.                           |
| Catalogue    | Tables d’import CIQUAL séparées. Aliment privé = version immuable ; les copies portent leur provenance. Recettes et favoris ne sont pas récursifs.                                                 |
| Repas        | Groupes, lignes prévues/réelles, historique et clés d’idempotence. Une portion référence son profil et son groupe dans le même foyer. Les répétitions existent comme occurrences datées.           |
| Suivi        | Cibles versionnées, séances et historiques, journal SII à consentement séparé, historique de santé préservé, eau et clôtures individuelles. Une clôture fige les valeurs retenues.                 |
| Courses      | Le calcul et les stocks/coches sont préservés côté serveur. Les anciens liens reviennent à Aujourd’hui sans rendre l’écran Courses. Les réservations de restes ne redemandent pas les ingrédients. |
| Exploitation | Jobs et objets d’export, médias privés normalisés, tickets de purge. Les empreintes de liens et les secrets sont exclus des exports.                                                               |

## Règles et unités

| Donnée      | Représentation                                                                                                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dates       | Dates civiles ISO `AAAA-MM-JJ` ; créneaux `HH:mm` locaux ; fuseau IANA par profil, instants techniques UTC.                                                                                                    |
| Quantités   | Décimaux non négatifs, virgule française acceptée à la saisie ; g ou ml d’un aliment selon sa base, part ou g de recette si rendement connu. Pas de conversion implicite masse/volume.                         |
| Composition | Pour 100 g/ml, kcal, protéines/glucides/lipides/fibres en g ; ml pour l’eau. Les valeurs inconnues sont omises et distinctes du zéro. Les sommes partielles restent visibles.                                  |
| Énergie     | Déclarée d’abord ; à défaut 4/4/9 uniquement si les trois macros sont connues. Calcul dans `src/nutrition.ts` avec Decimal, avant arrondi de présentation.                                                     |
| Bilans      | Réel validé seul ; projection = réel + prévu encore ouvert. Le plan d’origine ne disparaît pas à la validation. Score v1, couverture et composantes sans portée clinique.                                      |
| Cibles      | Plages par indicateur, datées. Assistance avec consentement explicite et confirmation ; aucune dépense de séance, marge calorique, recommandation thérapeutique ou objectif de poids appliqué automatiquement. |

## Journal SII

La migration `017_sii_journal.sql` ajoute deux tables à RLS forcée : `cadence_sii_consents` et `cadence_sii_observations`. L’activation exige la version courante de la notice et un accord explicite du profil propre. Une observation référence un consentement actif du même profil et contient au moins une valeur renseignée. Les champs non renseignés restent distincts de `0` et `false`.

La date civile et le fuseau du profil sont conservés avec l’instant observé en UTC. Une heure locale inexistante ou répétée lors d’un changement d’heure est refusée : il faut choisir une autre heure. Le journal reste descriptif : aucun calcul diagnostique, lien de causalité ou conseil de traitement.

Une saisie ou un retrait désigne l’accord affiché. Sous le verrou du foyer, le serveur refuse une commande si cet accord n’est plus actif, même après réactivation. Le retrait efface les observations SII et révoque les sauvegardes du compte déjà demandées dans la même transaction. Le worker purge ensuite les objets ; les copies déjà téléchargées ne sont pas affectées. Le journal historique, son consentement, le poids et les notes de séance sont indépendants. Les vues ordinaires ne chargent pas les observations de l’ancien journal ; la lecture du poids pour les objectifs et la sauvegarde restent disponibles. La sauvegarde du compte (JSON v3 et CSV) inclut les observations et accords SII ; aucun dossier pour un tiers ne les inclut.

## Contrats consommés

`readWorkspace` charge un foyer, une vue et les totaux autorisés. `writeWorkspace` traite les commandes typées : aperçu/validation de lot, écriture du réel optimiste, clôture, cible manuelle ou assistée, séance, stocks et droits. Les clés d’idempotence et versions empêchent une seconde écriture ou un écrasement en cas de rejeu. Les recettes restent des références d’aliments, non des recettes imbriquées.

L’export compte contient JSON, CSV et manifeste des entités exportables. Le dossier individuel renumérote le profil et les entités pour chaque archive, remplace les repas par leurs totaux et peut inclure une synthèse PDF. Aucun export tiers n’inclut identité, ingrédients, médias, notes, journal personnel ni portions des autres profils. Le manifeste spécifie les champs et unités ; CSV UTF-8, séparateur virgule ou point-virgule et neutralisation des formules dans le texte. Les manques du dossier compte sont explicités, notamment les originaux et certaines données d’identité/administration.
