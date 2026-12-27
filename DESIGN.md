# Perks & Pawns interface

The dark, warm palette and pixel-art pieces belong to the same game world. Keep the board, turn, fog, and perk states visually distinct without changing the palette from screen to screen. Oxanium is the interface face; DM Mono is used for coordinates, notation, and ratings.

## Shared CSS tokens

| Role | Tokens in `styles.css` |
| --- | --- |
| Surfaces | `--canvas` for the page and recessed fields; `--surface` for panels; `--surface-raised` for dialogs and perk controls. Use `--surface-hover` and `--surface-selected` for their respective states. |
| Text and actions | `--ink` and `--muted` for primary and secondary text; `--accent` for primary actions and `--accent-bright` for warm emphasis and hover. |
| Borders | `--line-subtle` for separators, `--line` for structure, and `--line-control` or `--line-bright` for control boundaries. Use board-specific tokens for the frame and game markers. |
| Spacing and focus | `--action-gap` separates adjacent controls. Use `--hit-size` for standalone control height. `--focus-ring`, `--focus-width`, and `--focus-gap` define the default keyboard ring; board squares use a two-tone inset ring against alternating squares. |

## Reusable patterns

- Use `.text-button` for secondary actions and `.power-confirm` for primary actions. Close buttons in native dialogs use labeled, decorative SVGs and the standalone hit size.
- The lobby shows a static board (`src/showcase.ts`) built from the real sprites, fog, and threat helpers so it matches live play, followed by a scroll-snap carousel of the power-up cards. Piece art lives in `src/piece-art.ts` and card markup in `src/power-card.ts`.
- The first keyboard stop is a skip link to the main landmark. Keep focus visible when navigating with the keyboard.
- Profile tables retain row and column headers at every width. At 520px and below, the columns share the available space and cell content wraps rather than requiring horizontal page scrolling.
