# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two players share a browser and pass-and-play locally. The primary situation is a casual or enthusiast chess match disrupted by roguelike mechanics.

## Product Purpose

Night Gambit is a browser-based chess variant that adds fog of war and roguelike disruptions to familiar chess play. It gives players a local two-player skirmish with uncertainty and changing conditions.

## Positioning

Roguelike elements disrupt the chess game every N moves, combining familiar piece movement with changing, match-level uncertainty rather than presenting standard chess alone.

## Operating Context

Players use a single shared device in pass-and-play turns. The interface presents an 8 x 8 board that may expand to 10 x 10, player turns, fog visibility, reset controls, and power-play choices.

## Capabilities and Constraints

- Local two-player pass-and-play with chess movement, captures, automatic queen promotion, checkmate, and stalemate.
- Fog of war limits visibility around the active player's pieces.
- Players ban power-ups before a game and choose an eligible power at a configurable move interval.
- The first visual direction is retro pixel art, but the project is early and the interface is open to substantial redesign.
- No fabricated roadmap, pricing, benchmarks, or production claims.

## Brand Commitments

- Name: Night Gambit.
- Confirmed visual direction: retro pixel art.
- Existing prototype copy describes a "beautiful unknown" and a field-notes-inspired presentation.

## Evidence on Hand

- Product overview and setup: `README.md`
- Browser shell and copy: `index.html`
- Visual implementation: `styles.css`
- Game interactions: `src/main.ts`
- Movement and fog logic: `src/game.ts`
- Vite and test configuration: `package.json`

## Product Principles

- Preserve the tension created by limited information.
- Make roguelike disruption legible and consequential rather than arbitrary.
- Keep local two-player play immediate and easy to scan.
- Favor a compact, distinctive visual identity over generic app conventions.
- Treat unfinished chess rules and power-up concepts as explicit prototype boundaries.
