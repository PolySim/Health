# Cahier des charges · Planification nutritionnelle et sportive

**Version 1.0 · 22 décembre 2026 · Application web responsive en français · Destinataire : agent de développement**

## 1. Mission et périmètre

Construire une application permettant à un foyer de préparer ses menus et ses séances, d’adapter les portions de chaque personne, de consigner le réalisé et de comprendre les écarts dans le temps. Un autre utilisateur peut ouvrir son propre compte sur la même installation. Le scénario déterminant est de saisir une seule fois un dîner pour deux, le modifier individuellement puis obtenir deux bilans distincts et une seule liste de courses.

Le présent document sert de contrat de réalisation. Les choix ajoutés pour lever les ambiguïtés sont des valeurs par défaut configurables. Livrer les lots 0 à 4 pour la V1. Le lot 5 regroupe les extensions indépendantes. Aucun service d’IA, objet connecté ou abonnement externe ne doit être nécessaire aux calculs ou à la planification manuelle.

**Résultat attendu.** Après connexion sur mobile, pouvoir ajouter un repas favori pour deux personnes avec leurs portions habituelles en moins de 30 secondes hors première configuration. Le tester avec des données de démonstration. Ne jamais saisir deux fois la même recette pour ce cas.

**Frontière produit.** Accompagnement alimentaire et sportif grand public pour adultes. Pas de diagnostic de carence, prescription, régime thérapeutique, évaluation du risque de blessure ou autorisation de reprise sportive. Les suggestions alimentaires restent modifiables. Les exemples chiffrés du document servent aux tests et ne deviennent jamais les valeurs de tous les utilisateurs.

## 2. Comptes, foyers et profils

| Objet | Propriété et visibilité |
|---|---|
| Compte | Identité Better Auth, adresse vérifiée, sessions, paramètres d’accès et de suppression |
| Foyer | Espace privé créé avec le compte. Un propriétaire par foyer en V1. La structure permet de futurs membres invités |
| Profil | Personne suivie, sans identifiant de connexion obligatoire. Possède calendrier, mesures, objectifs, restrictions, journaux et statistiques |
| Ressources du foyer | Aliments privés, recettes, modèles, préférences de partage et listes de courses |
| Catalogue public | Références génériques communes en lecture seule. Aucune contribution privée publiée automatiquement |

- Permettre l’inscription par courriel et mot de passe, vérification, connexion, récupération, déconnexion et révocation des autres sessions. Prévoir un mode inscription sur invitation configurable par instance. Le collègue crée un compte distinct et obtient un foyer vide.
- Créer autant de profils que nécessaire. Sélecteur persistant avec prénom, couleur et avatar facultatif. Afficher le destinataire de toute écriture, notamment en vue groupée. Conserver le profil actif dans la route pour éviter les erreurs entre onglets.
- Un profil est un espace de suivi. Toute personne connectée au même compte peut voir et modifier tous ses profils. L’expliquer avant création. Ne jamais demander de partager le mot de passe. Pour un adulte tiers, présenter la notice et recueillir son accord directement via un lien individuel, révocable, sans compte obligatoire avant d’activer ses données personnelles. Avant accord, proposer une seconde portion anonyme sans journal personnel. Rendre les modules digestifs et de santé facultatifs, désactivés par défaut et soumis à accord séparé.
- Enregistrer finalité, version de notice, horodatage et retrait. Après retrait, suspendre les traitements concernés et proposer export et effacement. Prévoir un accès de la personne concernée à ses droits sans exposition des autres profils. Faire valider le dispositif juridique avant ouverture publique.
- Archivage réversible d’un profil, exclusion des suggestions et des totaux futurs. Suppression définitive après réauthentification et confirmation nominative. Les repas déjà copiés restent indépendants et perdent toute référence personnelle au profil supprimé. Ne jamais supprimer les autres portions.

## 3. Parcours et écrans

Navigation mobile par Aujourd’hui, Calendrier, Ajouter, Bibliothèque et Bilan. Accès direct aux courses, profils et réglages depuis l’en-tête. Sur ordinateur, barre latérale, calendrier central et panneau d’édition adjacent. Priorité à la saisie rapide.

| Route indicative | Contenu et actions indispensables |
|---|---|
| /onboarding | Compte, premier profil, objectifs, choix des modules, aperçu d’une journée, ajout d’un autre profil |
| /p/$profileId/today | Séance suivante, prochain repas, consommé, prévu restant, projection du soir, eau, saisie rapide, clôture |
| /calendar | Jour, semaine et mois, filtres par profil et type, vue foyer côte à côte, déplacement, copie et répétition |
| /library | Recherche, filtres, favoris, récents, code-barres, aliments, recettes, repas types et semaines modèles |
| /meals/$id | Détail prévu et consommé, portions par personne, variantes, allergènes, nutrition et historique des modifications |
| /training | Agenda, séances types, planification, exécution et ressenti |
| /shopping | Période, profils, quantités, regroupement par rayon, déjà disponible, cases à cocher, impression |
| /p/$profileId/insights | Note expliquée, graphiques, tendances, couverture, écarts et suggestions |
| /p/$profileId/journal | Poids, sommeil, fatigue, stress, digestion, douleur et notes au choix |
| /settings | Profils, cibles, confidentialité, sessions, consentements, export et suppression |

Pour chaque écran fournir un état vide avec action, chargement, erreur récupérable et confirmation de sauvegarde. Toute action par glisser-déposer possède une alternative clavier et tactile. La couleur est doublée d’un texte ou symbole. Interface utilisable dès 360 px, cibles tactiles de 44 px, navigation clavier, focus visible, graphiques avec tableau accessible. Viser WCAG 2.2 AA. Dates locales, semaine commençant le lundi, virgule décimale acceptée.

## 4. Profil et moteur d’objectifs

### 4.1 Informations

- Prénom ou pseudonyme, année de naissance ou âge daté, taille en cm, poids en kg avec historique, fuseau IANA, unités, activité hors sport, discipline, fréquence et durée habituelles. Sexe utilisé pour l’équation uniquement si renseigné. Accepter le mode manuel sans cette information.
- Objectif libre et catégorie parmi équilibre, maintien, performance, récupération, prise ou perte de poids. Aucun surplus ou déficit automatique. Permettre de masquer le poids, les calories et la note. Pas de notifications culpabilisantes.
- Nombre, noms et horaires des repas, aliments appréciés ou exclus, régime, allergies, intolérances, budget et temps de préparation facultatifs. Distinguer exclusions strictes, préférences et seuils de tolérance individuels. Ne déduire aucune exclusion du seul fait de déclarer un SII.
- Valeurs par défaut du profil, modèles de journées et dérogations datées. Chaque cible peut être désactivée, exprimée en valeur ou en intervalle, avec unité, provenance, justification, date d’effet et verrou manuel.

### 4.2 Calcul et arbitrage

Deux modes. Le mode manuel fonctionne dès la première version sans donnée physiologique. Le mode assisté demande une validation de la proposition avant activation. Exposer toutes les hypothèses dans « Pourquoi cet objectif ? ».

1. Pour un adulte éligible, proposer la dépense de repos de Mifflin–St Jeor en kcal/j, soit 10 × poids en kg + 6,25 × taille en cm − 5 × âge en années + coefficient (+5 homme, −161 femme). Si informations manquantes, hors population applicable ou situation particulière telle qu’une grossesse, proposer une saisie manuelle. L’équation estime le repos uniquement.
2. En mode assisté, multiplier par un coefficient global d’activité saisi et confirmé qui inclut le sport habituel. Permettre une cible énergétique directement saisie. Ne jamais additionner automatiquement les calories d’une montre, d’une séance ou de deux imports. Si le coefficient manque, laisser l’énergie à définir.
3. Proposer des modèles modifiables pour repos, rééducation, footing, musculation, vitesse, VMA, sortie longue et compétition. Chaque modèle peut fixer les glucides en g/kg, les protéines en g/kg, les lipides en g ou en pourcentage énergétique et l’eau en ml. Convertir avec le dernier poids connu à la date. Les modèles fournis à titre d’exemple sont inactifs jusqu’à validation. Adapter surtout les glucides à la charge prévue. Afficher les séances de la veille et du lendemain pour faciliter l’ajustement.
4. Priorité par indicateur, du plus fort au plus faible : exception du jour, verrou du profil, modèle de séance choisi, cible générale, estimation validée. En présence de plusieurs séances, utiliser un modèle combiné choisi ou conserver la cible générale en demandant confirmation. Aucune addition de journées complètes.
5. Avec trois macros en grammes, estimer l’énergie par 4P + 4G + 9L. Si l’énergie est verrouillée et qu’une seule macro est libre, proposer le reste divisé par son facteur. Refuser un reste négatif, présenter les contraintes en conflit. Si toutes sont verrouillées et l’écart dépasse 5 %, prévenir sans modifier les choix. Pour les plages, comparer les intervalles possibles. Les énergies déclarées sur les aliments restent prioritaires.
6. Versionner le résultat par date et profil. Lors d’une modification proposer « ce jour », « à partir de cette date » ou une période. Pour les lipides en pourcentage, diviser les kcal attribuées par 9. Une séance annulée peut déclencher une nouvelle proposition. Aucun changement rétroactif silencieux. Conserver le détail du calcul, le poids utilisé et les dérogations.

**Test de référence.** Profil fictif de 64 kg, protéines 1,6 g/kg, glucides 5 g/kg et lipides 90 g. Résultat 102,4 g, 320 g et 90 g, soit 2 499,6 kcal. Un changement de poids à 65 kg demain ne modifie pas cette journée.

## 5. Base alimentaire et recettes

### 5.1 Catalogue local PostgreSQL

Importer la table CIQUAL avec un outil reproductible. Conserver édition, identifiant source, libellé, groupe, état, unité de base, date de récupération, attribution et licence. Import en préproduction des données, contrôle des unités et du nombre de lignes, rapport d’anomalies, publication transactionnelle et retour à l’édition précédente. Réimport identique sans doublon. Une nouvelle édition crée de nouvelles versions. Livrer un petit catalogue fictif pour les tests sans réseau.

Recherche par nom, synonymes, marque, catégorie, EAN/GTIN conservé comme texte, accents ignorés, correspondances approchées et priorité aux favoris et récents. Scanner par caméra avec autorisation et alternative clavier. Si code inconnu, ouvrir la création privée avec code prérempli. Un connecteur Open Food Facts facultatif utilise son propre stockage, son attribution et ses règles de réutilisation. Vérifier les obligations ODbL avant toute combinaison ou redistribution. Ne transmettre au fournisseur que le code demandé. Une panne ne bloque jamais la saisie.

Créer, corriger par copie privée, photographier, archiver et fusionner les doublons privés après aperçu. Une modification de référence ne réécrit jamais les repas historiques. Conserver les versions déjà référencées. Les images externes nécessitent un droit de réutilisation.

### 5.2 Quantités, composition et qualité

- Base 100 g ou 100 ml, masse comestible. Conserver saisie d’origine, unité, quantité normalisée, facteur de portion et état cru, cuit, égoutté ou tel que vendu. Une pièce, un verre ou une cuillère nécessite une équivalence propre à l’aliment. Aucune conversion g/ml sans densité connue. Aucun ratio cru/cuit universel.
- Énergie kcal, protéines, glucides, lipides, fibres, sucres, saturés et sel en g. Fer, magnésium, calcium, potassium, sodium, zinc, vitamine C en mg, vitamines D et B12 en µg, oméga-3 avec détail disponible. Conserver unités d’origine et unité canonique par nutriment. Si seul le sel en g est connu, sodium estimé en mg = sel × 400. Ne pas additionner sel et sodium, glucides et sucres, lipides et saturés.
- Pour chaque valeur distinguer mesure déclarée, calcul, estimation, trace, borne et inconnue. Zéro explicite différent de NULL. Ne pas inventer une valeur pour une trace. Si l’énergie manque et les trois macros sont connues, estimer via 4/4/9 et signaler l’approximation. Afficher les sommes partielles avec les lignes manquantes.
- Calcul par ligne = quantité normalisée × valeur de référence / quantité de référence. Calcul décimal côté serveur, sans arrondi intermédiaire. Afficher kcal à l’unité, macros au dixième, micronutriments selon leur précision. Rejeter quantités négatives, infinies ou unités incompatibles. Zéro consommé passe par « ignoré ».
- Les restrictions ne peuvent être vérifiées sur une fiche incomplète. Afficher « composition à vérifier ». Toute suggestion automatique exclut une incompatibilité stricte ou une information allergène indispensable inconnue. Ne jamais afficher une garantie d’absence de traces.

### 5.3 Recette, repas type, portion

Une recette versionnée contient ingrédients et quantités, instructions, temps, tags, photo, nombre de parts et poids final facultatif. Calculer le total, par part et par 100 g si le rendement est connu. Une recette préparée avec 300 g de riz cru et pesant 900 g cuits attribue un tiers des nutriments à 300 g servis. Ne jamais compter à nouveau le riz cuit. Signaler que les pertes de nutriments à la cuisson ne sont pas modélisées. Distinguer une recette homogène des composants d’une assiette modifiables séparément.

Un repas type assemble aliments et recettes avec quantités par défaut. Autoriser des variantes nommées par profil et des ensembles de repas favoris pour une journée ou semaine. Enregistrer en base les totaux calculés et la version de leurs ingrédients. Les totaux restent recalculables. En V1, recettes composées d’aliments et repas composés d’aliments ou recettes, sans récursion.

## 6. Calendrier, duplication et repas partagés

### 6.1 Vie d’une entrée

- Ajouter à une date et un créneau, depuis une recherche, un favori ou un jour passé. Copier plusieurs entrées, une journée ou une semaine, décaler les dates, changer de profil et prévisualiser les conflits.
- Conserver deux compositions distinctes, prévue et réelle. États prévu, consommé, partiellement consommé, ignoré. « Consommé tel quel » copie le prévu en réel en un geste. « Ajuster » modifie les quantités réelles ou remplace des lignes. Un repas spontané peut avoir uniquement un réel. Une entrée partielle est terminée sauf si le reste est explicitement reprogrammé.
- Total consommé = réels uniquement. Projection = consommé + prévus encore ouverts. Un repas ignoré contribue zéro à la projection. Le plan initial reste disponible pour la comparaison. L’absence de saisie est inconnue, jamais assimilée à un jeûne.
- Récurrence par jours de semaine, intervalle, date de fin ou nombre d’occurrences. Pouvoir modifier une occurrence, la suite ou toute la série ouverte, en conservant les exceptions et le réalisé. Déplacement par date locale, sans décalage d’heure saisonnier. Une copie est prévue par défaut, même depuis un repas consommé.

### 6.2 Parcours prioritaire « Préparer pour plusieurs »

1. Créer le dîner d’un profil ou ouvrir une entrée et choisir « Ajouter une personne ». Sélectionner un ou plusieurs profils du foyer et la date. Si deux versions existent, demander quelle composition copier.
2. Présenter un tableau, ingrédients en lignes et personnes en colonnes. Sur mobile, onglets par personne et résumé du total à cuisiner. Initialiser avec la variante enregistrée pour ce repas ou une copie à 100 %. Proposer coefficient global, parts, grammes, ligne verrouillée, ajout, retrait et substitution. Un multiplicateur repart de la base initiale, sans cumul de clics.
3. Vérifier les restrictions de chaque destinataire. Mettre en évidence les différences et afficher les totaux individuels, le reste de la journée et le total à préparer. Option « retenir ces portions pour ce modèle ». Si le plat est déjà mélangé, seule la portion varie. Pour changer sa composition, créer une variante à préparer séparément.
4. Si le créneau contient déjà un repas, offrir ajouter, fusionner après aperçu, ignorer ou remplacer un prévu après confirmation. Préserver toute entrée réalisée. Aucun remplacement par défaut. Valider toutes les écritures dans une transaction idempotente.
5. Chaque portion possède ses propres lignes et sa propre validation. L’identifiant de groupe sert au regroupement et aux courses. Modifier ou supprimer une portion laisse intactes les autres. Une action collective ultérieure exige un aperçu des différences et une sélection explicite. Exclure les portions réalisées de cette opération.
6. Copier uniquement les aliments, recettes, quantités et horaires choisis. Exclure symptômes, poids, commentaires privés, photos personnelles, note et statut réel. Permettre d’annuler le dernier lot si aucune ligne concernée n’a changé depuis, sinon proposer une résolution manuelle.

**Cas de recette fonctionnelle A.** A prévoit 120 g de riz cru, 150 g de poulet et 10 g d’huile. B reprend 80 g de riz cru, remplace le poulet par 120 g de tofu et garde 10 g d’huile. Les courses affichent 200 g de riz, 150 g de poulet, 120 g de tofu et 20 g d’huile. A valide son repas. B passe à 60 g de riz réellement consommés. Le plan de B reste à 80 g, le bilan de A reste identique et aucune ligne n’est comptée deux fois.

### 6.3 Courses et préparation en avance

Générer sur une plage et une sélection de profils. Par défaut inclure seulement le prévu ouvert. Option « plan original » pour retrouver toutes les quantités planifiées. Décomposer les recettes au prorata, agréger par aliment, état et unité compatibles, distinguer marques imposées. Afficher les contributions par repas. Ne pas additionner poids cru et cuit. Déduire stocks déclarés, arrondir uniquement les conditionnements à acheter. Préserver lignes manuelles et cases cochées lors du recalcul, signaler un besoin supplémentaire. Prévoir des restes via un lot cuisiné avec portions disponibles. Les réutilisations consomment ce stock et ne génèrent pas de nouvel achat. Interdire une allocation supérieure au stock sans création d’un lot complémentaire.

## 7. Séances et journal

- Séance prévue et réalisée séparées. Sport, type, heure locale, durée, distance, dénivelé, intensité, séries, répétitions, récupération et commentaire. Après séance, durée réelle, distance, chrono, effort perçu de 1 à 10, éventuelle fréquence cardiaque et ressenti. États prévue, réalisée, adaptée ou annulée.
- Modèles réutilisables, récurrences, copie et déplacement. Gérer deux séances le même jour. Afficher les repas autour de la séance et proposer une collation issue des favoris si un long intervalle est détecté selon le réglage personnel. Ne jamais l’inscrire sans validation.
- Eau par ajouts rapides configurables en ml et correction. Si une boisson est déjà comptée comme hydratation via un repas, relier la saisie par identifiant unique. Poids daté, sommeil en minutes, qualité, fatigue, stress, douleur, ballonnements sur 0–10, transit Bristol 1–7, inconfort pendant l’effort, tags et notes libres. Champs facultatifs et horodatés. Autoriser plusieurs événements digestifs par jour.
- Clôture quotidienne individuelle avec résumé des entrées ouvertes. Choisir compléter, ignorer explicitement ou laisser la journée incomplète. Réouverture et correction possibles, avec recalcul des agrégats concernés.

## 8. Analyse, note et évolutions

### 8.1 Note d’adéquation aux objectifs sur 100

Indicateur produit explicable, facultatif et versionné, sans valeur clinique. Afficher la note avec ses composantes, la couverture et le nombre de jours retenus. Ne jamais noter une personne, comparer les profils ou récompenser une consommation inférieure aux besoins.

- Composantes par défaut : énergie 25, protéines 20, glucides 20, lipides 15, fibres 10, hydratation 10. Pondérations éditables. Si la cible énergétique dérive des macros, indiquer le recouvrement et proposer de désactiver son poids. Ne pas inclure les symptômes ou le poids corporel dans la note.
- Chaque objectif actif a une plage positive [L,H]. Pour une valeur ponctuelle T, prendre une plage de 90 % à 110 % de T, sauf tolérance personnalisée. Pour un minimum seul, ignorer le dépassement. Pour un maximum seul, ignorer la borne basse.
- Si x est dans la plage, score = 100. Sous L, score = 100 × x/L. Au-dessus de H, score = max(0, 100 × (2 − x/H)). Borner entre 0 et 100. Valeurs manquantes exclues, zéros explicitement saisis conservés.
- Couverture = somme des poids calculables divisée par somme des poids actifs. Une composante nutritionnelle est calculable si toutes les lignes réelles ont une valeur exploitable. Pour l’eau exiger une saisie ou confirmation explicite. Afficher la somme partielle même lorsque la composante est exclue.
- Note = somme des scores pondérés divisée par somme des poids calculables, arrondie à l’entier à la fin. Exiger une journée clôturée, au moins trois composantes calculables, un poids total positif et une couverture ≥ 80 %. Sinon afficher « données insuffisantes » et les éléments manquants. En cours de journée proposer une simulation du plan clairement distincte, jamais intégrée à l’historique.
- Exemple reproductible : scores énergie 100, protéines 80 (80 g pour un minimum de 100), glucides 100, lipides 100, fibres 60, eau inconnue. Somme pondérée 8 200, poids retenu 90, couverture 90 %, note 91/100. Si les glucides sont aussi inconnus, couverture 70 %, aucune note.
- La note de période est la moyenne des notes journalières admissibles, chaque jour à poids égal. Indiquer « 5 jours renseignés sur 7 » le cas échéant. Présenter les ruptures de méthode et les changements de cibles. Ne pas recalculer le passé avec une nouvelle formule sans action explicite.

### 8.2 Écarts et recommandations

Distinguer « reste à planifier » pour le futur, « écart observé » pour une journée clôturée et « tendance » pour une répétition. Une valeur incomplète déclenche une demande de précision. Ne jamais transformer des apports déclarés en diagnostic biologique.

- Sur 7 jours calendaires, exiger au moins 5 jours clôturés et complets pour le nutriment. Si au moins 70 % des jours éligibles se situent sous la borne basse ou au-dessus de la borne haute, afficher une tendance. Montrer moyenne, cible moyenne, nombre de jours et aliments contributeurs. Seuils produit paramétrables, sans portée médicale.
- Suivre aussi la variété des repas, les portions de fruits et légumes, fruits à coque, poissons gras et légumineuses. Ne compter une portion que si une catégorie et un poids de référence sont renseignés. Décomposer les recettes sans recompter leur total. Prévoir des repères hebdomadaires désactivables selon les préférences et la tolérance.
- Pour chaque écart exploitable, proposer jusqu’à trois corrections concrètes parmi les aliments et repas compatibles, classées par réduction de l’écart pondéré, puis disponibilité et préférences. Tester les portions usuelles configurées, éviter les nouveaux dépassements et montrer l’effet sur toutes les cibles avant validation. Exemple « Ajouter une portion de riz au dîner » avec quantité, état, variation des macros et bouton d’application. Ne pas conseiller de supplément, de supprimer un repas ou de compenser le lendemain.
- En l’absence de cible ou de candidat compatible, l’expliquer et ouvrir le réglage ou la recherche. Les changements de portions ne modifient jamais automatiquement le repas d’un autre profil.

### 8.3 Tableaux de bord

Filtres 7, 30, 90 jours, année et période libre, comparaison à la période précédente de même durée, par sport ou type de journée. Courbes de note et couverture, barres prévu/réalisé, zones de cibles historiques, moyennes mobiles, évolution des mesures et du volume d’entraînement. Montrer les valeurs manquantes comme des trous. Les moyennes excluent les jours inconnus. Afficher dénominateurs et unités. Clic sur une date vers les repas et séances sources.

Vue exploratoire facultative entre sommeil, digestion, composition des repas et séances comparables. Croiser par profil, date et délai avant effort. Afficher effectifs, données manquantes et médianes de groupes. Masquer les conclusions automatiques avec moins de dix observations par groupe. Aucune causalité déduite, exclusion alimentaire automatique ou prédiction médicale.

## 9. Exports et portabilité

Deux parcours dès la V1.

1. **Sauvegarde complète** de toutes les données utilisateur du compte et de ses profils en ZIP. JSON versionné sans perte, CSV par entité, dictionnaire des champs, médias d’origine facultatifs, manifeste des fichiers, unités, fuseaux, période, provenance et versions de calcul. Inclure paramètres, historiques, consentements, modèles, aliments privés, références publiques utilisées selon licence, recettes, portions, prévisions, réalisations, séances, journaux, courses et statistiques. Exclure secrets, mots de passe, jetons, liens signés et données d’autres comptes.
2. **Dossier pour un tiers** limité par défaut au seul profil actif. Sélection explicite de la période et des rubriques. Proposer CSV, JSON et rapport PDF de synthèse avec tendances, journées types, objectifs, méthodologie et couverture. Exclure par défaut identité, médias, notes libres, symptômes, traces de localisation et autres profils. Remplacer les identifiants par des pseudonymes propres à l’export, supprimer les liens transversaux et proposer de renommer les recettes personnelles. Prévisualiser les champs et avertir du risque résiduel de réidentification. Téléchargement local, aucun envoi automatique.

CSV UTF-8, en-têtes stables, séparateur documenté et option point-virgule pour tableurs français. Neutraliser les formules dans les champs texte. JSON conserve les valeurs brutes. Dates ISO 8601, date locale et zone explicites, unités dans le dictionnaire, valeurs absentes distinctes de zéro. Inclure des identifiants de jointure cohérents, y compris entre ingrédients et repas.

Exemple de colonnes pour daily_summary.csv :

```csv
profile_ref,date_local,timezone,closed,kcal_actual,protein_g,carb_g,fat_g,fiber_g,water_ml,score,coverage_pct,score_version
P1,2026-12-22,Europe/Paris,true,2390,100,295,90,24,2100,100,100,v1
```

Le score d’exemple suppose des plages qui contiennent toutes les valeurs. Export asynchrone sur une vue cohérente des données avec progression, reprise, annulation et erreur explicite. Fichiers dans R2 privé, expiration à 24 h, contrôle de propriété avant chaque téléchargement et lien de très courte durée. Permettre l’effacement immédiat du fichier. Inclure les éléments manquants ou non exportables dans le manifeste. Une sauvegarde partielle doit être signalée.

## 10. Architecture technique imposée et choix d’implémentation

| Composant | Usage attendu |
|---|---|
| TypeScript strict, React, TanStack Start | Application full-stack, SSR, fonctions serveur validées et routes HTTP pour auth, téléchargements et webhooks |
| TanStack Router, Query, Form | Routes typées, filtres URL, cache des données serveur, mutations, formulaires dynamiques et validation |
| TanStack Table, Virtual, Pacer | Tables de composition et d’analyse, grands catalogues et limitation des recherches |
| TanStack DB, Store, Devtools | Collections réactives si utiles au calendrier, primitives internes des outils et inspection locale. Ne pas dupliquer une donnée déjà gérée par Query |
| Autres modules TanStack | Examiner la suite et documenter les modules retenus, différés ou sans cas d’usage. Ne pas ajouter de dépendances inactives ni de second moteur de routage |
| Zustand | État éphémère des panneaux, sélection multiple et brouillons locaux en mémoire. Aucun cache concurrent de la session ou des calculs |
| Tailwind CSS | Jetons visuels, composants réutilisables, mode clair/sombre et responsive |
| PostgreSQL et Drizzle ORM | Base relationnelle, migrations SQL révisées, transactions, index et décimaux exacts |
| Better Auth | Authentification, gestion des sessions et opérations sensibles |
| Cloudflare R2 | Objets privés pour médias et exports temporaires. Base PostgreSQL pour les métadonnées |
| Zod, bibliothèque décimale, bibliothèque de graphiques accessible | Contrats partagés, calculs reproductibles et visualisation |

Socle proposé : pnpm, version LTS de Node compatible avec les dépendances, Docker, worker séparé et file persistante PostgreSQL. Vérifier les versions compatibles au démarrage, fixer le lockfile, documenter les décisions. Une seule application déployable et un worker issu du même dépôt suffisent.

Séparer modules auth, households, profiles, catalog, recipes, planner, training, nutrition, insights, shopping, export et media. Isoler les règles de portions, cibles, scores et conversions dans des fonctions pures testables, partagées entre aperçu et serveur. Le serveur recalcule et valide les écritures. Aucun accès PostgreSQL ou secret R2 depuis le navigateur.

## 11. Modèle relationnel minimal

Noms indicatifs. Toutes les entités privées portent un périmètre de foyer vérifiable, des dates de création et modification et une version de concurrence. Utiliser UUID, numeric pour les quantités, date pour le jour civil, timestamptz pour les événements et un fuseau IANA. Conserver les heures locales des récurrences.

| Domaine | Tables et relations principales |
|---|---|
| Identité | Tables gérées par Better Auth, households, household_members avec rôle et unicité foyer/utilisateur, profiles, profile_consents |
| Historique | body_measurements, profile_preferences, restrictions, target_rules, day_templates, daily_targets avec profil, date, révision, provenance et valeurs résolues |
| Référentiel | food_sources, import_runs, foods, food_versions, nutrients, food_nutrients, serving_units, allergens, food_allergens, favorites |
| Modèles | recipes, recipe_versions, recipe_ingredients, meal_templates, template_items, profile_portion_presets, week_templates |
| Planning | meal_groups, meal_entries par profil, meal_revisions de type plan ou actual, meal_lines, recurrence_rules, recurrence_exceptions, copy_batches |
| Sport et suivi | training_templates, sessions_sport, session_intervals, daily_logs, hydration_events, symptom_events |
| Courses | shopping_lists, shopping_items, shopping_contributions, cooking_batches, batch_allocations |
| Analyse | daily_totals, nutrient_totals, score_breakdowns, insights, calculation_versions |
| Exploitation | media_assets, export_jobs, job_outbox, idempotency_keys, audit_events et integration_links si connecteurs activés |

- Relations composites incluant household_id pour empêcher les références privées entre foyers. Une ligne de repas vise exactement une version d’aliment ou de recette. Une révision active par type et par entrée. Un seul bilan courant par profil et date. Clé unique source/code/version, occurrence série/date et opération/clé d’idempotence.
- Index foyer/profil/date, séances par début, lignes par parent, codes-barres, recherche trigramme normalisée, files par état et date de relance. Unicité des ressources publiques traitée séparément des ressources privées.
- Enregistrer la référence versionnée et le détail nutritionnel utilisé. Les agrégats sont dérivés et reconstruisibles. À chaque mutation invalider le jour, les périodes glissantes et les courses touchées, y compris les deux dates d’un déplacement. Réponses immédiates pour le total journalier, tâches différées pour les tendances et exports.

## 12. Contrats serveur et concurrence

| Opération | Entrée essentielle | Résultat et invariant |
|---|---|---|
| resolveTargets | profil, date, modèle facultatif | Cibles par indicateur, origine, avertissements et version |
| searchFoods | texte ou GTIN, filtres, curseur | Catalogue autorisé paginé, version et couverture |
| previewMealBatch | source, révision, destinations, quantités, substitutions | Différences, conflits, exclusions, bilan et courses sans écriture |
| commitMealBatch | demande complète, versions attendues, clé d’idempotence | Réévaluation serveur et création atomique du groupe et de toutes les portions |
| recordActual | entrée, version, statut, lignes réelles | Révision réelle et bilan actualisé du profil concerné |
| upsertTraining | profil, séance, état, version | Planning et proposition de nouvelles cibles |
| closeDay / reopenDay | profil, date, version | État, couverture, note éventuelle et explications |
| getInsights | profil, plage, filtres | Séries datées, comparatifs, effectifs et alertes |
| buildShoppingList | profils, dates, mode, stocks | Lignes consolidées avec contributions |
| createExport / downloadExport | périmètre, formats, options ou identifiant | Tâche puis téléchargement après nouvelle autorisation |

Exemple de commande de copie, avec identifiants symboliques pour la lecture :

```json
{
  "sourceEntryId": "meal-A",
  "sourceRevision": 3,
  "composition": "plan",
  "destinations": [{
    "profileId": "profile-B",
    "localDate": "2026-12-22",
    "slot": "dinner",
    "factor": "1.00",
    "changes": [
      {"lineId": "rice", "quantity": "80", "unit": "g"},
      {"lineId": "chicken", "replaceWithFoodVersionId": "tofu-v1", "quantity": "120", "unit": "g"}
    ],
    "onConflict": "reject"
  }],
  "idempotencyKey": "example-copy-001"
}
```

Appliquer le coefficient avant les remplacements explicites. Dériver le foyer de la session côté serveur. Une nouvelle tentative avec la même clé et le même contenu retourne le succès initial sans duplication. Même clé avec contenu différent ou édition concurrente renvoie un conflit avec invitation à recharger l’aperçu. Toute destination invalide annule l’ensemble du lot. Erreurs structurées avec code, champ, message français et identifiant de requête. Pas de détails sur les objets non autorisés.

## 13. Confidentialité, fiabilité et exploitation

- Authentifier et autoriser chaque fonction serveur, route, chargement SSR, tâche, export et objet. Restreindre les requêtes au foyer courant, compléter par politiques PostgreSQL RLS sur les tables privées avec rôle applicatif non propriétaire et contexte limité à la transaction. Tester avec le pool de connexions. Les contrôles d’interface seuls sont insuffisants.
- Cache SSR par requête, clés Query contenant compte, foyer, profil, période et filtres. Réinitialiser Query, collections et Zustand à la déconnexion. Réponses privées non mises en cache par CDN. Aucune donnée sensible persistée dans localStorage, journaux applicatifs, télémétrie ou URL de recherche publique.
- Sessions Better Auth, cookies sécurisés en production, HTTPS, origines autorisées, protection CSRF adaptée, limitation des tentatives, réponses de récupération neutres. Réauthentification pour export complet et suppression. Journaliser les actions sensibles sans contenu nutritionnel.
- R2 privé. Demander une autorisation d’envoi côté serveur, clé aléatoire sous le foyer, limite proposée 10 Mo par image, JPEG/PNG/WebP. Vérifier le fichier réel après dépôt en quarantaine, dimensions et type, retirer les métadonnées EXIF, générer miniature et supprimer les orphelins. URL de lecture signée 5 minutes maximum. Pour une révocation immédiate, servir les exports via une route authentifiée sans URL persistante. Expiration automatique et nettoyage des objets.
- Minimiser les données personnelles. Notice en français, finalités, droits, durée, contact, prestataires et transferts. Documenter base légale et conditions relatives aux données sensibles avec une personne compétente avant exploitation réelle. Évaluer les obligations liées au contexte de déploiement, aux sous-traitants et à l’analyse d’impact. Ne pas annoncer de conformité ou certification non vérifiée.
- Politique proposée à valider avant production : export 24 h, journaux techniques 30 jours, sauvegardes chiffrées 30 jours. Suppression logique immédiatement inaccessible, purge active sous 7 jours avec suivi SQL et R2, puis expiration des sauvegardes. Réappliquer les suppressions après restauration. Sauvegarde quotidienne, test de restauration trimestriel, cibles initiales de perte maximale 24 h et rétablissement 8 h.
- Prévoir environnements local, test et production séparés, migrations et procédure de retour arrière, configuration par variables documentées, stockage S3 compatible local et boîte de test pour courriels. Fournir contrôles de disponibilité, alertes sur erreurs et files bloquées, relances limitées et file d’échec inspectable.
- Objectifs de performance à mesurer en préproduction sur 100 000 aliments, deux années de suivi et 20 utilisateurs simultanés. Au 95e percentile, recherche locale sous 300 ms, lecture semaine sous 500 ms et copie de 7 jours pour deux profils sous 2 s côté serveur. Éviter les requêtes par ligne. Pagination et traitement par flux des exports. Documenter les résultats et le matériel.

## 14. Plan de livraison

| Lot | Contenu et preuve de sortie |
|---|---|
| 0 · Socle | Démarrage local documenté, CI, PostgreSQL, Better Auth, R2 de test, deux comptes isolés, profils et consentements |
| 1 · Calculs | Catalogue importable, aliments privés, portions, recettes, objectifs manuels et assistés, tests numériques |
| 2 · Usage quotidien | Agenda, repas pour plusieurs, variantes, séances, récurrences, courses et restes. Démontrer le cas A de bout en bout sur mobile |
| 3 · Analyse | Réalisé, clôture, eau, journal, note, graphiques, suggestions et comparaisons |
| 4 · Livraison V1 | Exports, droits, suppression, sauvegardes, sécurité, accessibilité, performances et documentation de production |
| 5 · Extensions | Génération de menus hebdomadaires, invitations de membres avec permissions par profil, intégrations sportives, notifications facultatives et saisie hors connexion |

Le scénario partagé manuel et toutes les fonctions des lots 0 à 4 doivent fonctionner indépendamment du lot 5. Conserver un backlog explicite pour les éléments différés.

**Spécifications des extensions.** Générer les menus à partir des recettes disponibles, en respectant les exclusions, les portions, le budget si renseigné et le temps de préparation. Favoriser un plat commun et des variantes simples, incorporer les restes, verrouiller des repas et régénérer uniquement les autres. Si aucune solution ne convient, expliquer les contraintes sans relâcher une exclusion. Proposer d’abord un import de séances par fichier avec aperçu, source et dédoublonnage. Pour COROS et Apple Santé, étudier les autorisations, les moyens d’accès réellement disponibles et l’éventuel besoin d’un compagnon natif avant engagement. Aucun calcul en double des séances importées. Pour le partage entre comptes, droits distincts sur planning, repas, journal et export, révocables par profil. Les rappels sont opt-in avec heures silencieuses et messages discrets.

## 15. Recette obligatoire

Automatiser les règles métier avec Vitest, les intégrations avec PostgreSQL réel isolé, les parcours utilisateur avec Playwright sur mobile et ordinateur. Utiliser uniquement des fixtures synthétiques. Les scénarios suivants doivent être reproductibles par une personne chargée de la recette.

| ID | Action | Résultat attendu |
|---|---|---|
| T01 | Créer comptes A et B puis demander depuis B un profil, repas, média ou export de A | Aucune lecture ni écriture, aucune fuite de métadonnée |
| T02 | Ouvrir deux profils du même compte dans deux onglets puis ajouter de l’eau | Chaque onglet cible exclusivement son profil |
| T03 | Exécuter le cas A puis modifier et supprimer la portion B | A inchangé, courses conformes, historique cohérent |
| T04 | Copier vers deux profils dont un interdit ou archivé | Aucun enregistrement partiel |
| T05 | Confirmer deux fois la même copie après coupure réseau | Un seul lot créé |
| T06 | Modifier la source entre aperçu et validation | Conflit et nouvel aperçu, aucun écrasement |
| T07 | Réviser un aliment et le poids du profil après clôture | Ancien repas, cibles et note inchangés |
| T08 | Saisir 150 g à 20 g de protéines pour 100 g, puis tester une conversion ml inconnue | 30 g de protéines, conversion non justifiée bloquée |
| T09 | Déclarer 900 g cuits issus de 300 g crus et servir 300 g | Un tiers du total, sans double comptage |
| T10 | Prévoir 100 g, consommer 70 g, ignorer une autre entrée | Plan initial conservé, 70 g seuls dans le réel et la projection |
| T11 | Rejouer les exemples des sections 4 et 8 | 2 499,6 kcal puis, pour le cas indépendant de notation, 91/100 à 90 % de couverture |
| T12 | Laisser eau et glucides inconnus | 70 % de couverture avec pondération par défaut, aucune note |
| T13 | Consigner seulement trois jours sur sept, tous sous la cible | Pas d’alerte hebdomadaire, données insuffisantes |
| T14 | Programmer une série à 19 h Europe/Paris sur un changement d’heure et déplacer une occurrence | 19 h locales conservées ailleurs, aucune duplication |
| T15 | Annuler une séance ou en importer une déjà saisie | Aucune augmentation automatique des calories, aucune modification du passé |
| T16 | Exporter un profil avec un repas partagé et rechercher les données du second | Aucun identifiant, nom, journal ou média du second. Jointures valides |
| T17 | Exporter tout le compte, comparer les enregistrements à la base de test et laisser expirer | Données utilisateur complètes, aucun secret, téléchargement ensuite refusé |
| T18 | Supprimer un profil, réessayer les anciennes routes et contrôler la purge | Accès refusé, fichiers privés purgés selon politique, autre profil conservé |
| T19 | Proposer un repas incompatible ou de composition inconnue sous restriction stricte | Aucune suggestion automatique de ce repas |
| T20 | Générer les courses deux fois avec restes réservés | Quantités stables et stock jamais négatif |
| T21 | Produire cinq jours complets dont quatre sous la cible, puis corriger deux jours | Tendance visible puis retirée après recalcul |
| T22 | Déconnecter A puis connecter B sur le même navigateur et utiliser Retour | Aucun contenu privé de A réaffiché |

## 16. Consignes finales à l’agent de développement

Commencer par les contrats de données et un premier parcours vertical incluant deux profils, un repas commun, deux quantités et deux bilans. Conserver ce parcours dans les tests dès le premier lot fonctionnel. Pour chaque lot, livrer code, migrations, tests, données de démonstration, documentation et liste des limites. En cas d’ambiguïté, privilégier la protection des données, l’indépendance des profils et la conservation de l’historique. Documenter les arbitrages dans le dépôt.

**Livrables de fin de V1**

- Dépôt exécutable avec README, fichier d’environnement exemple sans secrets, scripts de démarrage, migrations, import CIQUAL, données fictives et Docker Compose local.
- Schéma relationnel, dictionnaire des unités, règles versionnées, documentation des fonctions serveur et des formats exportés, exemple de ZIP synthétique.
- Procédures de déploiement, sauvegarde, restauration, purge, traitement des échecs et rotation des secrets.
- Vérification automatisée en CI du format, lint, types, tests, migrations depuis une base vide et build de production. Rapport de recette T01 à T22 avec preuves et limitations connues. Aucune donnée simulée présentée comme réelle.
- Démonstration mobile complète du scénario à deux et de l’export limité à une personne. La V1 est acceptée si tous les tests obligatoires passent et qu’aucun défaut bloquant de confidentialité, de calcul ou de perte de données ne subsiste.

## 17. Références de conception

Les formules de notation, seuils d’alerte, durées opérationnelles et cibles de performance sont des décisions produit proposées. Vérifier les versions des bibliothèques et les conditions des sources de données au moment de l’intégration.

- [ANSES · Documentation de la table CIQUAL 2025](https://ciqual.anses.fr/cms/sites/default/files/inline-files/Table%20Ciqual%202025%20doc%20FR_2025_11_19.pdf)
- [Open Food Facts · Conditions d’utilisation de l’API](https://support.openfoodfacts.org/help/fr-fr/12-donnees-api/94-y-a-t-il-des-conditions-pour-utiliser-l-api)
- [Mifflin et al. · Estimation de la dépense énergétique au repos](https://pubmed.ncbi.nlm.nih.gov/2305711/)
- [Santé publique France · Repères alimentaires adultes](https://www.mangerbouger.fr/manger-mieux/a-tout-age-et-a-chaque-etape-de-la-vie/les-recommandations-alimentaires-pour-les-adultes)
- [CNIL · Applications mobiles en santé et données personnelles](https://www.cnil.fr/fr/applications-mobiles-en-sante-et-protection-des-donnees-personnelles-les-questions-se-poser)
- [TanStack Start · Fonctions serveur](https://tanstack.com/start/latest/docs/framework/react/guide/server-functions)
- [Better Auth · Intégration TanStack](https://better-auth.com/docs/1.6/integrations/tanstack)
- [Cloudflare R2 · URL présignées](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

