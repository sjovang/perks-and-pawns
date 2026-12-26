# Night Gambit

A browser-based chess variant with fog of war and power-ups. Built with TypeScript and native browser APIs; Vite provides the development server and build.

## Getting started

Install Node.js 20.19+ or 22.12+, then run:

```sh
npm install
npm run dev
```

Open the printed URL, create a game, and send the invite link to a friend. The creator plays white and the invited player plays black. Both players need access to the same running server: `localhost` links work only on the host computer, so remote play requires deploying the server at a publicly reachable HTTPS address (or using a suitable secure tunnel). Anyone with the invite link can claim the second seat, so share it privately.

Each seat is remembered in that browser's local storage; reopening the game link in the same browser reconnects to that seat. Clearing browser data loses access to that seat. Games are held in server memory, expire after 24 hours of inactivity, and are lost on server restart. This is a single-server setup, not a persistent or horizontally scaled service. For a production build, run `npm run build` followed by `npm start`; set `PORT` to choose the listening port. Terminate TLS at a reverse proxy when hosting publicly.

Click a movable piece and then a highlighted destination, or drag the piece there using a mouse or touch. You can select a different piece before making a move; invalid attempts or cancelled drops do not end your turn. Both input methods use the same move and fog rules. A piece with no legal moves cannot be selected, including a king with no safe destinations or a piece that cannot resolve check.

With a keyboard, focus a piece and press Space or Enter to select it, use arrow keys to choose a destination or another piece, and press Space or Enter to move or select it. The same fog rules apply. Fog of war is always on and shows each player only squares adjacent to their own pieces, unless a power reveals more.

A piece threatened by an opponent hidden in the fog is marked with a red dashed border and an `!` badge. Warnings update for each player, respect intervening pieces, and do not reveal the attacker's position or type.

A gold `+` badge marks your piece attacking an unseen opponent, and a dashed gold marker identifies the threatened square without revealing the opponent's type. A king in check has a red highlight and a `CHECK` label; the player indicator and game status also announce check. All moves must leave your king safe, including against hidden attackers. Unsafe moves are excluded from the preview and rejected on execution.

Move dots show possible attempts based only on visible information; hidden pieces do not shorten the preview or get a capture ring. A rook, bishop, or queen attempting to move beyond an unseen opponent stops on that opponent's square and captures it. For example, a queen attempting to reach h4 through an unseen queen on g5 instead captures on g5. Pawns cannot capture forward: a blocked double advance stops after the first clear step. A player must actually move a piece to finish their turn. A blocked attempt with no progress does not count as a move or permit passing: the same player must make a legal move before the opponent can act.

## Power-ups

Before play, white chooses a frequency of 6, 8, or 10 completed moves **per player**. Each player bans one different card from five randomly drawn cards. On that player's next turn after each interval, they must choose one of two eligible, non-banned cards before making their regular move. Start a new game to begin a new setup and draft.

For powers that need a target, choose a highlighted piece or a square on the board. Radar scans the quadrant containing the square you choose. Use the arrow keys and Space or Enter to choose with a keyboard; **Back to cards** lets you change your power before activating it.

The pool includes full-board reconnaissance, 10×10 expansion, upgraded pawns, Super Sub, Scout, Sentry, Radar, Night Watch, Smoke Screen, Decoy, Fortify, Knight's Leap, Long March, Diagonal Shift, and Royal Recon. Reveal effects last for the activating move and can reveal pieces under smoke; smoke otherwise hides a piece for two opposing moves or until it moves. Decoys last two opposing moves and cannot move. Fortify prevents capture until the owner's next turn. Movement abilities last until the affected piece moves. An upgraded pawn may move two squares forward from any rank and capture two diagonally if the intervening diagonal square is empty.

Expansion adds a square on each side and moves existing pieces and captured-pawn locations with the original board. Super Sub restores a captured pawn at its capture square, replacing any non-king occupant; it does not skip the player's regular move or permit exposing their king.

This is a variant rather than a complete tournament chess implementation. It enforces check and adjudicates checkmate and stalemate, with automatic queen promotion. En passant is available immediately after an opposing pawn advances two squares. Castling requires an unmoved original king and rook, an empty path, and a king that is not in check or moving through or into check; these rights survive board expansion.

Run the tests with `npm test`. Run `npm run build` to type-check and create a production build in `dist/`; `npm run preview` serves that build locally.