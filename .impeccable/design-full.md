---
name: Perks & Pawns
description: Warm, dark interface for a retro pixel-art chess variant.
colors:
  canvas: "#211d25"
  surface: "#302830"
  surface-raised: "#493640"
  ink: "#f5eadc"
  muted: "#d3c0b9"
  accent: "#eab48e"
  focus-ring: "#f1bd8f"
typography:
  interface:
    fontFamily: '"Oxanium Variable", sans-serif'
  notation:
    fontFamily: '"DM Mono", monospace'
spacing:
  hit-size: "44px"
  action-gap: "8px"
components:
  power-confirm:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
    height: "{spacing.hit-size}"
    padding: "0 18px"
  power-card:
    backgroundColor: "{colors.surface-raised}"
    padding: "12px"
---

# Perks & Pawns interface

## Overview

The dark, warm palette and pixel-art pieces belong to the same game world. Keep the board, turn, fog, and perk states visually distinct without changing the palette from screen to screen. Oxanium is the interface face; DM Mono is used for coordinates, notation, and ratings.

## Colors

| Role | Tokens in `styles.css` |
| --- | --- |
| Surfaces | `--canvas` for the page and recessed fields; `--surface` for panels; `--surface-raised` for dialogs and perk controls. Use `--surface-hover` and `--surface-selected` for their respective states. |
| Text and actions | `--ink` and `--muted` for primary and secondary text; `--accent` for primary actions and `--accent-bright` for warm emphasis and hover. |
| Borders | `--line-subtle` for separators, `--line` for structure, and `--line-control` or `--line-bright` for control boundaries. Use board-specific tokens for the frame and game markers. |

## Typography

Use variable Oxanium for the game interface. Reserve DM Mono for coordinates, move notation, and rating values. The lobby heading scales from 36px to 64px, the profile title is 32px, and perk card titles and descriptions are 17px and 14px. The standalone feedback and statistics routes use system sans and tabular numerals for dates or counts.

## Layout

| Role | Tokens in `styles.css` |
| --- | --- |
| Spacing and focus | `--action-gap` separates adjacent controls. Use `--hit-size` for standalone control height. `--focus-ring`, `--focus-width`, and `--focus-gap` define the default keyboard ring; board squares use a two-tone inset ring against alternating squares. |

## Components

- Use `.text-button` for secondary actions and `.power-confirm` for primary actions. Close buttons in native dialogs use labeled, decorative SVGs and the standalone hit size.
- Perk cards share the 5:7 portrait shape of the card backs: a raised surface, a thin control border, and square 32×32 pixel art across the card's width above the title and description (text can make a card taller than 5:7, never narrower). Hover cards and the play confirmation lay the same face sideways, with the art on the left at a whole-number scale (96px or 128px) beside the text. Selected cards use a warmer border, a selected surface, and a visible state label in the ban draft; unavailable cards dim their art.
- Your hand sits under the player cards as compact chips (square art at 1×, name, state) that open the full card on hover or focus. Playable chips use the accent border; the card being played uses the selected treatment. The opponent's hand appears only as a short fan of face-down card backs (`cardBack()` in `src/power-card.ts`) and a count in their player card, and the same back marks picks in the game log. A newly picked card deals in with a short stepped motion, skipped for reduced motion. Cards without a target confirm in a modal dialog that shows the card face without its frame, so the board never shifts; targeted cards keep an in-page prompt because the board must stay usable.
- The lobby shows a static board (`src/showcase.ts`) built from the real sprites, fog, and threat helpers so it matches live play, followed by a scroll-snap carousel of the power-up cards. Piece art lives in `src/piece-art.ts` and card markup in `src/power-card.ts`.
- The first keyboard stop is a skip link to the main landmark. Keep focus visible when navigating with the keyboard.
- Profile tables retain row and column headers at every width. At 520px and below, the columns share the available space and cell content wraps rather than requiring horizontal page scrolling.
- The statistics tables in `server/statistics-page.ts` use a labeled scroll region on small screens. The per-card table keeps the power-up column visible while scrolling.
