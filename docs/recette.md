# Rapport de recette

**Campagne locale (migration 017) :** 100 tests Vitest réussis (calculs et intégration PostgreSQL 17) et 38 tests Playwright réussis (19 scénarios sur chacun des deux formats Chromium). Les migrations ont été appliquées sur des bases jetables ; un jeu historique a également été relu après application de 017. Lint, types et build réussis. CI distante non exécutée.

Les contrôles utilisent uniquement des comptes et des données fictives. Reproduction : `pnpm test:postgres --e2e` ; cas mobile **360 px** et desktop. Pour capturer le dîner et le dossier : `CADENCE_VISUAL_EVIDENCE=true pnpm test:postgres --e2e --grep 'T03|T16'`.

| ID  | Preuve et portée                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T01 | Isolation RLS et serveur dans `workspace.test.ts`; refus HTTP média et export intercomptes dans `media.spec.ts`, `export.spec.ts`. Un seul rôle propriétaire par foyer.                                                                                |
| T02 | Deux onglets, 250 ml et 500 ml après rechargement, `household.spec.ts`.                                                                                                                                                                                |
| T03 | Dîner du favori sans double saisie, réel indépendant et suppression d’une portion. Anciens liens Courses redirigés ; regroupement et plan original vérifiés côté serveur, `household.spec.ts`. Seuil automatisé : <30 s, pas un chronométrage humain.  |
| T04 | Profil interdit/archivé : aucune écriture partielle, `workspace.test.ts`.                                                                                                                                                                              |
| T05 | Deux connexions concurrentes, même clé, un seul lot, `workspace.test.ts`.                                                                                                                                                                              |
| T06 | Modification après aperçu et refus à la confirmation, `workspace.test.ts`.                                                                                                                                                                             |
| T07 | Révision d’un aliment et poids du journal ; anciens prévus, réels et bilan clôturé intacts, `workspace.test.ts`, `food-revisions.spec.ts`.                                                                                                             |
| T08 | 150 g à 20 g/100 g → 30 g, ml injustifiés refusés, `nutrition.test.ts`.                                                                                                                                                                                |
| T09 | Rendement 900 g → un tiers pour 300 g sans recompte, `nutrition.test.ts`.                                                                                                                                                                              |
| T10 | Ajout consommé, retrait d’un aliment, suppression, maintien des statuts historiques, `workspace.test.ts`.                                                                                                                                              |
| T11 | 2 499,6 kcal ; note indépendante à 91/100 et 90 % de couverture, `nutrition.test.ts`, `targets.spec.ts`.                                                                                                                                               |
| T12 | 70 % et aucune note, `nutrition.test.ts`.                                                                                                                                                                                                              |
| T13 | Trois jours éligibles : pas de tendance automatique, `workspace.test.ts`.                                                                                                                                                                              |
| T14 | 19 h Europe/Paris conservé, déplacement ciblé sans duplication, `workspace.test.ts`, `calendar.spec.ts`.                                                                                                                                               |
| T16 | Dîner partagé dans un dossier individuel : téléchargé dans Chromium, seul le profil demandé apparaît, références étrangères exclues, `export.spec.ts`, `export.test.ts`.                                                                               |
| T17 | **Partiel.** Expiration, révocation, attribution, décimaux et plusieurs historiques vérifiés, `export.test.ts`. Le manifeste marque la sauvegarde compte partielle ; pas de preuve de fidélité exhaustive de toutes les tables ni de reprise hors ZIP. |
| T18 | Suppression de profil et révocation de ses exports, profil frère préservé, `workspace.test.ts`, `profile-deletion.spec.ts`. Tests de purge média et effacement de compte distincts. Pas d’exercice de restauration après purge sur un R2 réel.         |
| T19 | Suggestion incompatible ou invérifiable exclue ; réévaluation à la confirmation, `workspace.test.ts`, `insights.spec.ts`.                                                                                                                              |
| T20 | Deux calculs identiques, réservation atomique et stock jamais négatif, `workspace.test.ts`.                                                                                                                                                            |
| T21 | 4/5 déclenche une tendance, correction à 2/5 la retire, `workspace.test.ts`.                                                                                                                                                                           |
| T22 | Retour sur l’ancienne route sous une autre session ne rend pas les données de A, `account-history.spec.ts`. Pas de preuve pour tous les comportements BFCache de Safari et Firefox.                                                                    |

## Nutrition seule

- `household.spec.ts` : ajout direct, modification, suppression du dernier ingrédient, annulation et isolation des profils.
- `workspace.test.ts` : refus des anciennes commandes, invitations et reçus versionnés, apports historiques conservés.
- `export.test.ts` : anciennes archives inaccessibles, nouvelles archives limitées aux données actuelles et effacement du compte vérifié.

## Limites de livraison

- **Lots 0–4 partiels.** Le parcours pivot et ses cas de concurrence fonctionnent. Ne pas confondre cela avec la validation de chaque exigence. Restent notamment : portion anonyme avant accord et consentement santé direct du tiers, révisions de recettes et fusion, catalogue nutritionnel étendu (micronutriments, densités et unités individuelles), scan caméra, modèles de semaine et arbitrage avancé des cibles, graphiques et filtres d’analyse longue, et sauvegarde sans perte de tous les éléments.
- **CIQUAL 2025** : importateur validé uniquement sur fixtures. Le XML officiel, sa licence et son contrôle de qualité restent à vérifier avant toute publication.
- **Production** : tests R2 exécutés avec stockage S3 local, pas avec un bucket R2 réel. Audit juridique et WCAG 2.2 AA, tests Safari/Firefox, exercice de restauration et mesures de charge non réalisés. La CI est définie dans le dépôt, pas une preuve de passage sur un serveur distant.
- **Lot 5 différé** : génération autonome de menus, accès membre intercomptes, imports connectés, rappels et hors ligne.
