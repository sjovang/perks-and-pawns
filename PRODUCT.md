# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Players invite a friend in a separate browser or practice against the computer. The primary situation is a casual or enthusiast chess match disrupted by roguelike mechanics.

## Product Purpose

Perks & Pawns is a browser-based chess variant that adds fog of war and roguelike disruptions to familiar chess play against a friend or the computer.

## Positioning

Roguelike elements disrupt the chess game every N moves, combining familiar piece movement with changing, match-level uncertainty rather than presenting standard chess alone.

## Operating Context

Invite games connect two browsers to the same server. Practice runs in one browser. The interface presents a board that starts at 8 x 8 and can grow by a one-square border each time the expansion power is used, player turns, fog visibility, new-game controls, and power-play choices.

## Capabilities and Constraints

- Private invite games and computer practice with Standard or Chess960 starts, promotion choices, checkmate, stalemate, draw agreements and automatic draws.
- Practice offers Easy, Medium or Hard at setup, saves one unfinished match in the browser and never affects profiles or ratings.
- Fog of war limits each player's visibility around their own pieces.
- Players ban two power-ups before a game and choose between two playable powers at a configurable move interval. Both players are notified when the shared pool resets.
- The first visual direction is retro pixel art, but the project is early and the interface is open to substantial redesign.
- No fabricated roadmap, pricing, benchmarks, or production claims.

## Brand Commitments

- Name: Perks & Pawns.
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
- Keep two-player play immediate and easy to scan.
- Favor a compact, distinctive visual identity over generic app conventions.
- Treat unfinished chess rules and power-up concepts as explicit prototype boundaries.
