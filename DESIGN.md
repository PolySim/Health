---
name: Cadence
description: Carnet de bord sportif du foyer
colors:
  primary: '#193fbe'
  ink: '#14213e'
  paper: '#faf9f4'
  tint: '#e5edff'
  field: '#788399'
  projection: '#c6ef73'
typography:
  display:
    fontFamily: Space Grotesk
    fontWeight: 680
  body:
    fontFamily: DM Sans
    fontSize: 1rem
    fontWeight: 400
rounded:
  control: 8px
  panel: 14px
spacing:
  stack: 18px
  panel: 26px
---

# Design System: Cadence

## Overview

**Creative North Star: "Le carnet de piste"**

Une couverture illustrée à l’entrée, des pages de travail sobres à l’intérieur. Le mouvement des pistes et les trois obliques du logotype donnent le rythme. Les données restent alignées, même quand les chiffres changent.

- Encre marine sur papier ivoire
- Commandes cobalt, projections citron vert
- Titres compacts et chiffres tabulaires

## Colors

Le cobalt indique les actions ou la sélection sur fond pâle. Les projections en vert citron restent sur fond marine. Le rouge signale les erreurs et actions destructives.

## Typography

Space Grotesk compose les titres sur des lignes courtes. DM Sans porte les formulaires et tableaux. Les paragraphes restent sous 70 caractères par ligne environ.

## Layout

La page principale juxtapose la tâche et son récapitulatif. À 970 px et moins, ils se suivent, avec des raccourcis vers les sections éloignées. Les apports se lisent par nutriment dans les conteneurs étroits.

## Elevation & Depth

Des aplats et filets séparent les sections. Les ombres sont réservées aux notifications et aux menus ou calendriers superposés.

## Shapes

Les trois obliques de la marque répondent aux courbes de la piste. Les champs ont des angles plus serrés que les panneaux.

## Components

- Navigation : libellés visibles, action d’ajout pleine, sélection sur fond clair. Les cinq destinations principales passent en bas sur mobile.
- Boutons et champs : hauteur de 44 px pour les commandes principales, focus contrasté, fond blanc pour la saisie.
- Listes : le chevron ouvre un menu avec une coche sur la sélection. Au-delà de dix options, un filtre permet de chercher sans accents.
- Dates : saisie JJ/MM/AAAA ou calendrier à sept colonnes commençant le lundi. Le jour sélectionné est cobalt ; un point distingue aujourd’hui. Dans l’agenda, les jours renseignés affichent un compte ou un point selon la largeur.
- Récapitulatif : les données consommées, prévues et projetées restent côte à côte.

## Do's and Don'ts

### Do

- Conserver le texte des états et les unités.
- Distinguer le focus clavier de la page active.

### Don't

- Ne pas assimiler une absence de donnée à zéro.
- Ne pas masquer le profil actif derrière une icône.
