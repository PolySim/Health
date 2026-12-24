# Inscription par instance

`REGISTRATION` est lu au démarrage : `open` (défaut si absent) autorise l’inscription par courriel, `closed` la ferme, `invite` exige un code. Toute autre valeur fait échouer le démarrage. La connexion, la confirmation du courriel et la récupération restent disponibles dans les trois modes. En `invite`, exécuter d’abord `pnpm migrate` (migration 012), puis redémarrer l’instance.

## Émettre et suivre une invitation

Depuis un terminal opérateur privé, avec `INVITE_OPERATOR_DATABASE_URL` explicitement configurée pour la base de l’instance et autorisée à écrire dans `public.cadence_signup_invitations` :

```sh
pnpm signup-invite mint         # 24 heures par défaut ; durée possible : 1 à 168 h
pnpm signup-invite status <identifiant>
```

La commande `mint` demande l’adresse du destinataire en interactif et affiche le code une seule fois. La commande refuse de produire un code sur une sortie redirigée. Ne pas utiliser un terminal enregistré ou une CI, ne pas copier le code dans un ticket ou le dépôt, ni journaliser les corps des requêtes d’authentification. Transmettre le code par un canal privé ; le destinataire le saisit dans « Créer un compte » avec cette adresse et un mot de passe, puis confirme son courriel. Le code ne passe pas dans l’URL. Les identifiants PostgreSQL opérateur ne sont pas destinés aux utilisateurs, et aucune route HTTP ne permet d’émettre ni de consulter une invitation.

Conserver l’identifiant (distinct du code) pour lire l’état privé : `disponible`, `utilisée`, `expirée` ou `introuvable`. La base ne conserve ni le code brut ni l’adresse brute pour l’invitation. Une empreinte du code aléatoire et une empreinte de l’adresse liée au code sont stockées. L’adresse est normalisée en minuscules sans réécriture des alias. L’état `utilisée` correspond à la création du compte et de son identifiant Better Auth, pas à la confirmation du courriel.

Un échec de validation ou un échec SQL avant l’enregistrement du compte ne consomme pas l’invitation. Si le transport du courriel échoue **après** l’enregistrement, le compte reste non vérifié et le code reste utilisé ; une tentative de connexion avec le mot de passe choisi demande un nouveau courriel. En cas de doublon, Better Auth garde sa réponse neutre : aucun nouveau compte n’est créé et l’invitation inutilisée n’est pas brûlée. L’opérateur peut distinguer ces cas par l’état privé, pas par le message de l’écran.

En mode `invite`, le limiteur PostgreSQL Better Auth accepte au plus cinq tentatives d’inscription par fenêtre de 60 secondes ; par défaut le quota est partagé et ignore les en-têtes IP envoyés par le client. N’activer `AUTH_TRUST_PROXY_IP=true` que si l’instance n’est joignable que via un proxy de confiance qui **remplace** `X-Forwarded-For` par une unique adresse client validée. Les modes `open` et `closed` conservent leurs règles existantes.

## Vérification locale

Sur un PostgreSQL jetable, créer une base vide nommée `cadence_invite_test`, exposée sur un port explicite de `127.0.0.1`. Configurer `DATABASE_URL` et un `BETTER_AUTH_SECRET` de test, puis :

```sh
REGISTRATION=invite pnpm migrate
CADENCE_AUTH_TEST_DATABASE_URL="$DATABASE_URL" pnpm exec vitest run tests/signup-invite.test.ts
```

Les tests créent uniquement des comptes `example.test`, simulent SMTP, vident les compteurs d’essai et injectent temporairement une contrainte PostgreSQL pour vérifier l’annulation de la transaction. Ne pas les lancer sur une base partagée. Sans l’URL de test explicite, ces tests d’intégration sont ignorés.
