# Night Gambit

A browser-based visual prototype for a chess variant with fog of war and future power-ups. Built with TypeScript and native browser APIs; Vite provides the development server and build.

## Getting started

Install Node.js 20.19+ or 22.12+, then run:

```sh
npm install
npm run dev
```

Open the local URL printed by Vite to play a local, pass-and-play skirmish. Select a piece and then a highlighted square. The fog shows squares adjacent to the active player's pieces; use the switch to see the whole board.

This is a design prototype, not a complete chess implementation: it supports basic piece movement, captures, and automatic queen promotion, but not check, checkmate, castling, or en passant. Capturing a king ends the skirmish. The power-up cards describe concepts and do not yet affect play.

Run the movement tests with `npm test`. Run `npm run build` to type-check and create a production build in `dist/`; `npm run preview` serves that build locally.