# Perks & Pawns

A browser-based chess variant with fog of war and power-ups. Built with TypeScript and native browser APIs; Vite provides the development server and build.

Typography uses Oxanium for the angular, retro-game interface and DM Mono for board coordinates and data. Both are bundled locally through Fontsource with Latin subsets and swap loading; the app makes no requests to Google Fonts.

## Getting started

Install Node.js 22.12+. On macOS, install Apple's [`container`](https://github.com/apple/container) CLI and start it with `container system start`. Then run:

```sh
npm install
npm run dev
```

The dev server uses port 3000 if available, otherwise it picks a free port. Open the URL printed at startup. To require a specific port, use `PORT=3001 npm run dev`; the server will report an error if that port is taken. Vite hot reload uses the same port.

With no database configured, `npm run dev` starts or reuses a PostgreSQL 16 container named `pawns-and-perks-dev-pg` on `127.0.0.1:55432`. The container stays running when the app stops, so games survive restarts. Stop it when you're done with `container stop pawns-and-perks-dev-pg`.

To use your own PostgreSQL 16+ server instead (including on platforms without Apple's CLI), set `DATABASE_URL` or the standard `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` variables before running `npm run dev`. For a local server without TLS, also set `DATABASE_SSL=disable`. Use a development database: `npm run dev` applies migrations at startup.

Open the printed URL, create a game, and copy the private invite link from the setup screen. The host is randomly assigned White or Black; the invited player gets the other color. The host can save settings before the guest joins. The board opens for both players after the guest joins and both bans are confirmed. Both players need access to the same running server: `localhost` links work only on the host computer. See [docs/deployment.md](docs/deployment.md) for Azure deployment.

### Games, links and retention

You don't need an account to play. Anyone with an invite link can claim the empty second seat, so share it privately. Returning to the lobby keeps your seat: reopen the game link in the same browser to reconnect. Clearing browser data loses access to that seat. The server stores only a SHA-256 digest of each seat token.

Games survive server restarts and redeployments. An unfinished game is deleted after 24 hours without activity. Finished games and their move history are kept on the server indefinitely; a player's access to a finished game ends after 24 hours without opening it.

### Sign-in and profiles

Signing in is optional and uses OpenID Connect; Discord is the only provider so far. Choose **Sign in with Discord** in the top bar. The first time you sign in, a dialog asks you to choose a username: 6–32 letters, numbers, underscores or hyphens, unique regardless of letter case, and permanent. Offensive names are refused by a server-side check (an English word list plus a few hate terms; see `server/username-policy.ts`).

Once you have a username, select it in the top bar to open your profile page at `/profile`. It lists the games whose seat belongs to your account: as for [ratings](#ratings), a seat is yours when you create or join the game signed in, and follows sign-in and sign-out until the board opens. Games played signed out are not added. **Active games** shows unfinished games, most recently played first, as waiting or in progress, with **Continue** when this browser holds your seat. **Game history** lists finished games newest first, 25 at a time. Each shows your opponent's username ("Anonymous player" if they weren't signed in), the colour you played, the score from your side (1–0, ½–½ or 0–1) and how the game ended. A running count of wins, draws and losses heads the page. Opponents see your username in their own history. **Sign out** and **Delete account** are on the profile page; deleting your account removes your links to games, and your opponents keep those games without your name.

The server asks Discord only for the `openid` scope and keeps Discord's opaque user ID, which recognizes you when you return, your username, your rating and links to the games you play signed in. It never requests or stores your name, email, avatar or Discord handle, and it discards Discord's access token. Sessions use a random token in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` over HTTPS); only its SHA-256 digest is stored, and it expires after 30 days. Accounts that never choose a username are removed after 24 hours by `npm run cleanup`. Deleting your account removes your username, Discord ID link, sessions, rating and rating history.

To try sign-in locally, create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and start the server with `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` set. Use a fixed `PORT` so the redirect URI stays stable, and add the printed URI under **OAuth2 > Redirects**. Without both variables the sign-in controls are hidden. Open the app at the address in `PUBLIC_URL` (defaults to the actual localhost listening port in development), because the session cookie and the redirect are tied to it.

### Ratings

Games between two signed-in players are rated with the Elo formula from the [FIDE Rating Regulations](https://handbook.fide.com/chapter/B022024) (effective 1 March 2024, amended 1 October 2025). Each player's username and rating appear in the player area of the game view; there are no leaderboards.

- **Rated games.** A seat belongs to the account signed in when the player creates or joins the game, and follows sign-in and sign-out until the board opens. The game is rated if both seats then belong to different signed-in players. As in FIDE regulation 5.1, it counts only if both players made at least one move. The setup screen says whether the game will be rated. Games that expire unfinished aren't rated.
- **Calculation.** Each finished game is its own rating period. The expected score comes from FIDE's table 8.1.2, counting a difference over 400 points as 400 for players rated below 2650. The change is K × (score − expected score), rounded to the nearest whole number with 0.5 rounded away from zero. K is 40 for a player's first 30 rated games, then 20, and 10 once their rating has reached 2400. Both changes use the ratings from before the game (`server/rating.ts`).
- **Departures from FIDE.** New players start at 1500, as on lichess.org, instead of FIDE's initial-rating procedure (8.2), which needs an established rated pool. FIDE's 1400 list threshold therefore doesn't apply. Ratings never drop below 100, chess.com's floor. The under-18 K-factor isn't applied because no birth date is stored.
- **History.** Every rated game adds one row per player to `rating_history`: time, side, score, opponent's rating, expected score, K, and the rating before and after. Together these chart a player's rating over time.

### Running a production build

`npm run build` type-checks and builds the client into `dist/` and the server into `dist-server/`. `npm run migrate` applies migrations (and, when `APP_DB_USER` and `APP_DB_PASSWORD` are set, creates or updates a least-privilege runtime role), then `npm start` serves the game. Configure the database with `DATABASE_URL` or the standard `PGHOST`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` variables; TLS with certificate verification is required unless `DATABASE_SSL=disable`. Set `PORT` to choose the listening port and `TRUST_PROXY=true` behind a trusted reverse proxy. To enable Discord sign-in set `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `PUBLIC_URL` (the HTTPS address players use, for example `https://example.com`; plain HTTP is accepted only for localhost). `/healthz` reports liveness and `/readyz` reports whether the database is reachable and migrated. `npm run cleanup` removes expired games, expired sign-in sessions and unclaimed accounts, and is scheduled hourly in Azure. The `Dockerfile` builds the same server as a non-root container image.

Set `FEEDBACK_ADMIN_PASSWORD` to a strong, unique password to enable `/feedback`. Sign in with username `feedback` and that password to review messages oldest first and permanently discard unwanted submissions. The page is disabled when the variable is unset. Use HTTPS outside local development; HTTP Basic authentication sends credentials with each request.

Click a movable piece and then a highlighted destination, or drag the piece there using a mouse or touch. You can select a different piece before making a move; invalid attempts or cancelled drops do not end your turn. Both input methods use the same move and fog rules. A piece with no legal moves cannot be selected, including a king with no safe destinations or a piece that cannot resolve check.

With a keyboard, press Tab to enter the board, use the arrow keys to navigate in your view's orientation, and press Space or Enter to select a piece or move it to a highlighted square. Press Tab again to leave the board. File and rank labels appear on all four sides and follow the board's orientation. On a narrow screen, the expanded board has an optional precision view with larger squares.

Fog of war is on by default and shows each player only squares near their own pieces, unless a power reveals more. If a capture leaves the attacker on a fogged square, the player who lost the piece sees the attacker as translucent until they complete their next move. Hover, focus, or tap the square to see why the piece is visible. The square stays fogged and nearby squares are not revealed. The host can turn fog off in **Game setup** to give both players full board visibility and remove the fog threat markers. Check warnings still appear.

The **Game log** below the board shows one numbered row per move, newest first, with White and Black side by side. Power-ups appear in the activating player's column before their move. Hover, focus, or tap a power-up entry to see its card; its target and any private results aren't shown. Moves show the piece type when at least one square is visible to you and the piece was recorded or can be verified by replaying the saved game. For an opponent's move, a square is shown only if you could see the piece on it when it left or arrived, except that captures always show the destination and name the piece taken. This doesn't reveal a hidden origin or add the hidden attacker's type to the log. The log identifies promotions when the destination was visible and castling when both endpoints were visible. Opponent moves recorded before the log was added stay hidden.

A piece threatened by an opponent hidden in the fog is marked with a red dashed border and an `!` badge. Warnings update for each player, respect intervening pieces, and do not reveal the attacker's position or type.

A gold `+` badge marks your piece attacking an unseen opponent, and a dashed gold marker identifies the threatened square without revealing the opponent's type. A king in check has a red highlight and a `CHECK` label; the player indicator and game status also announce check. All moves must leave your king safe, including against hidden attackers. Unsafe moves are excluded from the preview and rejected on execution.

Move dots show possible attempts based only on visible information; hidden pieces do not shorten the preview or get a capture ring. A rook, bishop, or queen attempting to move beyond an unseen opponent stops on that opponent's square and captures it. For example, a queen attempting to reach h4 through an unseen queen on g5 instead captures on g5. Pawns cannot capture forward: a blocked double advance stops after the first clear step. A player must actually move a piece to finish their turn. A blocked attempt with no progress does not count as a move or permit passing: the same player must make a legal move before the opponent can act.

## Match controls

Capture shockwaves and sparks scale with the piece taken: pawn (1), knight or bishop (3), rook (5), and queen (9). Reduced-motion settings replace the burst with a brief square highlight.

The game plays short cues for moves, captures, and match results. Sound starts only after interacting with the page.

**Offer draw** unlocks on your turn after choosing your third power-up: your move 19, 25 or 31 for intervals of 6, 8 or 10. Offer before moving. Your opponent must accept or decline before playing. Declining clears the offer and play continues. **Concede** ends the game in your opponent's favor unless they cannot possibly checkmate, in which case it is a draw. If an opponent disconnects, copy the game link from the player area and ask them to reopen it in the browser they joined from.

The game automatically draws on the third occurrence of the same position, or after 50 moves each without a pawn move or capture. Neither requires an offer or a minimum number of power-ups. Checkmate on the final move takes precedence.

Repetition counts the starting position and one position after each completed move. It compares the board, side to move, castling rights, legal en passant, movement and protection effects, Decoys and relevant captured-pawn reserves. It ignores private visibility and future card draws. Super Sub, Field Promotion and deliberate Decoy captures also reset the quiet-move count; passive expiry and expansion do not. Older games use verified move and power history when available. If it cannot be reconstructed, both players see where tracking starts.

## Power-ups

Before play, the host chooses a frequency of 6, 8, or 10 completed moves **per player**, whether fog of war is on, and a starting position: **Standard** or **Fischer Random** (Chess960). White and then Black each select and confirm a different ban from a row of five randomly drawn cards. Fog-only cards are left out of the draft and offers if fog is off. On narrow screens, scroll the row sideways to see all five. The status above the board shows when your next power is due. When it's due, choose from two playable cards before making your regular move. You can dismiss an in-game power offer to review the board or help, then resume it from the game view. Return to the lobby to create a game with a new setup and draft.

Both players share one pool. Activating a card removes it; unchosen cards stay. If fewer than two unused cards are playable, the pool resets, retaining any last playable choice and both permanent bans. Both players see the reset: in the chooser for the active player, and in the waiting status and next chooser for their opponent.

If the full pool still falls short with fog off, the missing slots are filled with tactical variants for a movable piece you have, even a lone king. **Sentry** lists visible attackers of its candidate squares. **Radar** projects the number of opposing replies to its moves. These private previews use visible information only, so hidden effects can change the outcome. They do not change the moves themselves or enter the normal catalog or ban draft.

For powers that need a target, choose a highlighted piece or square. Scout and Night Watch preview the area before activation. For Radar, choose one of four labeled quadrants and confirm the preview. Use the arrow keys and Space or Enter to choose a board square with a keyboard; **Back to cards** lets you change your power before activating it. Persistent piece effects are labeled for the player who owns the affected piece.

Keep the catalog size even so two bans leave an even pool, before filtering out cards that aren't usable on the current board. The 18-card catalog includes full-board reconnaissance, repeatable board expansion, upgraded pawns, Super Sub, Scout, Sentry, Radar, Night Watch, Smoke Screen, Decoy, Fortify, Knight's Leap, Long March, Diagonal Shift, and Royal Recon. **Crossroads** reveals a whole rank and file, **Field Promotion** turns a pawn on the opponent's half into a knight, and **Bishop's Detour** lets a bishop move or capture one square straight once.

Reveal effects last for the activating move and can reveal pieces under smoke; smoke otherwise hides a piece for two opposing moves or until it moves. A concealed piece can still be captured, including by a pawn. Decoys block for two opposing moves and cannot move or attack. Fortify prevents capture until the owner's next turn, but not replacement by Super Sub. Movement abilities last until the affected piece moves. An upgraded pawn may move two squares forward from any rank and capture two diagonally if the intervening diagonal square is empty.

Each expansion adds one row and one column on each side of the current board. Ranks skip zero: the first expansion adds ranks `-1` and `9` and files `-a` and `i`; the next adds ranks `-2` and `10` and files `-b` and `j`. Existing squares keep their names on further expansions, and pieces and captured-pawn locations stay on those squares. Super Sub restores a captured pawn at its capture square, replacing any non-king occupant; it does not skip the player's regular move or permit exposing their king.

When your pawn reaches the far edge of the current board, choose a queen, rook, bishop or knight before the move completes. En passant is available immediately after an opposing pawn advances two squares and remains a pawn. Castling requires an unmoved original king and rook, an empty path, and a king that is not in check or moving through or into check; these rights survive board expansion. Move the king onto its rook to castle, including when one participant stays put in Chess960.

A perk must leave a legal regular move. Your king must be safe both on landing and after effects expire. The game checks for checkmate or stalemate before offering the next perk. It also draws proven dead positions, taking account of active effects, reserves and reachable powers. A future Decoy could block an escape, for example. Uncertain cases remain playable; this variant does not claim exhaustive dead-position detection or full tournament rules.

Fischer Random games draw one of the 960 Chess960 back ranks with equal probability: the bishops stand on opposite-coloured squares and the king stands between the rooks. Black mirrors White's arrangement, and pawns start as usual. Castling follows Chess960 rules in both variants: the king ends on the original c- or g-file and the rook beside it on the d- or f-file. Every square between the king, the rook, and their destinations must be empty apart from those two pieces. Castle by moving the king onto its own rook; in a standard game you can also move the king two squares.

Run the tests with `npm test`. The PostgreSQL integration tests run only when `TEST_DATABASE_URL` points at a role that can create databases, for example `TEST_DATABASE_URL=postgres://postgres:devpass@127.0.0.1:5432/postgres npm test`; each run creates and drops its own database.