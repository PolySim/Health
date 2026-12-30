# Cadence · Nutrition

Carnet nutritionnel du foyer : repas, portions individuelles, recettes, hydratation et bilans. Application en français, sans service d’IA ni appareil connecté.

## Démarrer en local

Prérequis : **Node.js 24 LTS**, pnpm 10, Docker avec Compose. Utiliser uniquement des données fictives avec les services de développement.

```sh
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm local:setup
pnpm migrate
pnpm dev
```

Ouvrir [Cadence](http://127.0.0.1:3121/), créer un compte avec une adresse fictive, puis confirmer l’adresse depuis [Mailpit](http://127.0.0.1:5825/). Dans un second terminal, lancer `pnpm worker --watch` pour activer les téléchargements et les purges asynchrones. Le stockage local ne contient pas de véritables clés R2 : les identifiants de fixture ne doivent pas être réutilisés ailleurs.

### Essayer le dîner pour deux

1. Dans le foyer vide, choisir **Charger les données de démonstration**, puis **Ajouter**.
2. Choisir **Dîner riz**, cocher **Camille**, choisir **Planifier le repas** et confirmer. Les deux portions utilisent des compositions distinctes.
3. Valider Alex puis ajuster le riz réel de Camille à 60 g : son prévu reste à 80 g. L’écran Courses a été retiré ; le calcul des courses reste testé côté serveur et les stocks et coches restent dans la sauvegarde du compte.
4. Dans **Réglages** → **Dossier pour un tiers**, demander l’archive du profil actif. [Exemple ZIP synthétique](docs/exemples/dossier-individuel-synthetique.zip).

### Corriger un repas

**Ajouter le repas** enregistre directement la portion consommée. Dans **Aujourd’hui**, ouvrir **Modifier les quantités**, corriger ou retirer un ingrédient puis **Enregistrer**. Pour retirer le repas entier, utiliser **Supprimer le repas**. Seule la planification explicite réserve un repas à venir.

## Vérifier

```sh
pnpm format:check && pnpm lint
pnpm build && pnpm check
pnpm test
pnpm test:postgres
pnpm exec playwright install chromium
pnpm test:postgres --e2e
```

`test:postgres` nécessite les exécutables PostgreSQL 17 (repérés par `pg_config` ou `PG_BIN`) et crée puis détruit un cluster de test dédié. Pour `--e2e`, démarrer Mailpit et le S3 local comme ci-dessus. La recette démarre sa propre instance sur le port 3129 ; elle ne lit pas la base locale de démonstration. La CI suit [le même protocole](.github/workflows/ci.yml).

- [Avancement et preuves T01–T22](docs/recette.md)
- [Contrats, données et unités](docs/architecture.md)
- [Exploitation et garde-fous avant ouverture](docs/exploitation.md)
- [Importer CIQUAL](docs/ciqual.md) · [Inscription sur invitation](docs/signup-invite.md)

**Statut :** application utilisable sur données fictives, pas une V1 déclarée conforme au cahier. Aucun déploiement public n’a été effectué.
