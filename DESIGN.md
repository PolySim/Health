---
name: Cadence
description: Agenda des repas et séances du foyer
colors:
  primary: '#126049'
  deep: '#093d30'
  ink: '#192e28'
  muted: '#50635c'
  paper: '#ffffff'
  rail: '#f3f6f1'
  tint: '#e2efe7'
  line: '#d7e0da'
  field: '#859990'
typography:
  display:
    fontFamily: Georgia, Times New Roman, serif
    fontWeight: 400
    fontSize: clamp(2rem, 3.25vw, 2.85rem)
    lineHeight: 1.12
    letterSpacing: -0.032em
  body:
    fontFamily: DM Sans Variable, sans-serif
    fontSize: 1rem
    lineHeight: 1.5
    fontWeight: 400
rounded:
  control: 6px
spacing:
  stack: 18px
  fields: 12px
---

# Design System: Cadence

## Overview

Un agenda de foyer. Sur ordinateur, les rubriques et le profil actif restent à gauche. La page s’ouvre sur son titre et, lorsque le travail dépend du jour choisi, la date et les flèches de période. La couverture reprend les arcs du C de Cadence.

## Colors

Encre sombre sur papier blanc, vert pin pour les actions, sauge pour le jour sélectionné et les projections. Réserver la terre cuite à la marque et les tons rouille aux erreurs. Les profils gardent leur propre couleur et leur nom.

## Typography

Georgia pour les titres de page et les dates du semainier. DM Sans pour les commandes, les intertitres et les chiffres tabulaires. Garder les unités près des mesures et les libellés au-dessus des champs.

## Layout

À partir de 971 px, le contenu se partage entre le travail en cours et les apports, l’aperçu ou l’éditeur. Sans séances, le formulaire dispose de toute la largeur utile, sans colonne vide. Jusqu’à 970 px, empiler les sections, proposer des raccourcis et ancrer les cinq actions principales en bas de l’écran.

## Elevation & Depth

Séparer les rubriques par l’espace et des filets fins. Réserver les ombres aux menus flottants et aux messages temporaires.

## Shapes

Commandes légèrement arrondies, tableaux et pages à angles droits. Les arcs de la couverture ne se répètent pas sur les écrans de travail.

## Components

Le semainier présente un jour par ligne et trois moments de la journée. Sous 46 rem de largeur disponible, regrouper les événements par ordre chronologique et conserver l’ajout daté. Pour déplacer un repas prévu, choisir le jour, vérifier l’aperçu puis confirmer. Échap annule. Les vues mois et semaine donnent accès au jour.

Réutiliser Select et DateField. Prévoir des cibles de 44 px, un focus contrasté et un retour au déclencheur après annulation.

## Do's and Don'ts

### Do

- Afficher le profil, la date et les conséquences d’une action sur une série.
- Distinguer une valeur nulle, inconnue ou partielle et le prévu du réalisé.

### Don't

- Ne pas dupliquer une grille de dates par une liste des mêmes journées.
- Ne pas empiler des cartes pour matérialiser chaque section.
