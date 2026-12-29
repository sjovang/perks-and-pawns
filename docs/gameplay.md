# Gameplay

[Project overview](../README.md) · [Contributing](../CONTRIBUTING.md) · [Azure deployment](deployment.md)

[Setup](#match-setup) · [Discord challenges](#discord-challenges) · [Controls](#board-controls) · [Fog](#fog-of-war) · [Power-ups](#power-ups) · [End of game](#end-of-game) · [Profiles and ratings](#profiles-and-ratings)

## Match setup

```mermaid
flowchart TD
    A[Host creates game] --> B[Host saves settings]
    A --> C[Guest joins by private invite]
    B --> D[Once both are done: White confirms a ban]
    C --> D
    D --> E[Black confirms a different ban]
    E --> F[Board opens for both players]
```

| Setting | Options |
| --- | --- |
| Sides | The host is randomly assigned White or Black; the guest gets the other side. |
| Starting position | **Standard** or **Fischer Random**. All 960 back ranks are equally likely: bishops start on opposite colors, the king starts between the rooks, Black mirrors White, and pawns start as usual. |
| Fog of war | On by default. Off shows the whole board and removes fog threat markers, but keeps check warnings. |
| Initiative meter | On by default for both players; the host can turn it off. With fog on, the estimate includes hidden pieces. |
| Power-up interval | Every 4, 6, or 8 completed moves **per player**; defaults to 6. |
| Bans | Each player confirms one different ban from five randomly drawn cards. Fog-only cards are excluded when fog is off. Swipe or scroll the row on narrow screens. |

Anyone with the invite can claim the empty second seat. Share it privately.
Return to the lobby to start a game with a new setup and draft.

## Discord challenges

When the server has Discord sign-in and the `/challenge` command enabled, you can challenge someone without copying a link. Add the Perks & Pawns app to your Discord account (**Add to my apps**). Then, in a DM or group DM, run `/challenge` and pick your opponent with Discord's user picker. Only you need the app installed. The app never reads your friend list.

| Step | What happens |
| --- | --- |
| Send | The app posts a message that mentions your opponent and has an **Open challenge** button. |
| Open | Each of you opens the challenge and signs in with Discord. A new player chooses a username first. Opening the link doesn't take a seat. |
| Accept | Only the two Discord accounts in the challenge can take a seat. The first to accept creates the game and does the setup; the other joins when they accept. Anyone else who opens the link is asked to sign in with the challenged account, and the game's own link refuses them. |
| Play | The game then works like any other. It's rated when both seats belong to different signed-in accounts. Opening the challenge again from another browser moves your seat there, and the previous browser loses access. |
| Cancel or expire | The sender can cancel until the opponent accepts. A challenge expires 24 hours after it's sent unless both players have accepted. |

## Board controls

When enabled, the initiative meter above the players estimates who is ahead from material and how close pawns, knights, and bishops are to the center. The marker moves left when White is ahead, right when Black is ahead, and sits in the middle when even. Both players see the same server-calculated estimate, including hidden pieces when fog is on; changes can therefore hint at unseen activity. A Decoy counts as a pawn. The estimate doesn't look ahead at moves and stays hidden after the game ends.

| Input | Action |
| --- | --- |
| Mouse or touch | Select a movable piece and a highlighted destination, or drag and drop. Change selection before committing; invalid or canceled attempts don't end the turn. |
| Keyboard | Tab into the board, use arrows in the displayed orientation, and press Space or Enter to select or move. Tab leaves the board. Use the same controls to target powers. |
| Narrow screens | Use the expanded board's precision view for larger squares. File and rank labels follow the board orientation on all four sides. |
| Audio and motion | Audio starts after the first interaction. Capture effects scale with piece value (1/3/3/5/9); reduced motion uses a brief highlight instead. |
| Reactions | Select a pixel-art reaction below the board to splash it briefly over both players’ boards. Either player can react on any turn, once every three seconds. |
| Reconnect | Copy the game link from the reconnect panel above the player cards and reopen it in the original browser. Returning to the lobby preserves your seat; clearing browser data loses access to it. |

| Special move | Rule |
| --- | --- |
| Castling | Move the king onto its original rook, even if one piece stays put. Standard games also accept a two-square king move. The unmoved king and rook finish on the original c/d or g/f files. The paths, including both destinations, must be empty except for those two pieces; the king cannot start in, pass through, or end in check. Expansion preserves castling rights. |
| Promotion | At the far edge of the current board, choose a queen, rook, bishop, or knight before the move completes. |
| En passant | Available immediately after an opposing pawn moves two squares and remains a pawn. |

## Fog of war

| What you see | What it means |
| --- | --- |
| Visible squares | Your pieces reveal nearby squares. Powers can reveal more. |
| Translucent attacker | If a capture ends on a fogged square, only the player who lost the piece sees the attacker until they complete their next move. Hover, focus, or tap the square for an explanation. The square stays fogged and nearby squares stay hidden. |
| Red dashed `!` | Your piece is threatened by a hidden opponent. Intervening pieces still block attacks; the marker doesn't identify the attacker or its location. |
| Gold `+` and dashed square | Your piece threatens an unseen opponent on the marked square. Its type stays hidden. |
| Red `CHECK` | Your king is in check, also announced in the player indicator and status. Unsafe moves are not offered and cannot execute, including against hidden attackers. Pieces without legal moves cannot be selected. |
| Move dots | Attempts are based on visible information; hidden pieces don't shorten the preview or show a capture ring. A rook, bishop, or queen stops on and captures the first unseen opponent in its path, or stops before a fortified one. Pawns can't capture forward; a blocked double advance stops after the first clear step. When a hidden piece blocks your path, the status says only to you where you aimed, where the piece stopped, and what it captured there. No progress means no completed move: try again. |

### Game log

The log shows numbered moves newest first, with White and Black side by side. Perks appear before that player's move. A pick shows only a face-down card; a played card shows only its name. Hover, focus, or tap a played card to see the full card with its effect, but not its target or private result. When a hidden piece blocked one of your moves, your log entry shows the square you aimed for and where it was blocked, for example `Bishop · a6 → d-1 · Blocked at a4 · Captured pawn`. Your opponent sees only what the table below allows, never the square you aimed for.

| Opponent action | What the log reveals |
| --- | --- |
| Move | Only endpoints where you saw the piece leave or arrive, except for capture destinations. The type is shown if at least one endpoint was visible and the type was recorded or verified by replay. |
| Capture | The destination and the piece taken, even if the destination was fogged. This does not reveal a hidden origin or add the hidden attacker's type to the log. |
| Promotion or castling | Promotion when the destination was visible; castling when both endpoints were visible. |
| Perk pick | Only that a perk was picked, never which card or the pair it came from. Your own picks are logged the same way; your hand shows what you hold. |
| Perk play | The card's name, with its effect on the hover card, not its target or private result. |
| Move recorded before the log existed | Stays hidden. |

## Power-ups

1. The clock in your player card counts down your moves until the next perk. Hover, focus, or tap the clock for details. When due, pick one of two playable cards before your regular move. It goes to your hand under the player cards. Your opponent sees only a face-down card and a count in your player card. Dismiss the chooser to inspect the board or help, then resume from the game view.
2. On your turn, before moving, play any number of cards from your hand, one at a time. Select a card, then a highlighted target if required. Scout and Night Watch preview their area; Radar previews one of four labeled quadrants for confirmation; cards without a target open a dialog to activate them, without moving the board. Use **Back to hand** to choose another card. Cards you don't play stay in your hand for later turns.
3. Make your regular move. A perk must leave a legal move; your king must be safe on landing and after effects expire. Persistent effects are labeled for the affected piece's owner. A held card with no valid target right now is marked **No target now** until it has one.

| Pool event | Rule |
| --- | --- |
| Pick | Removes the picked card from the shared pool. The other card stays available. Playing a card from your hand doesn't change the pool. |
| Fewer than two playable unused cards | Refill the pool, keeping both bans and any last playable choice. Held cards don't count as unused, so after a refill a card someone holds can be offered again. The active player sees the reset in the chooser; the opponent sees it in the waiting status and the next chooser. |
| Too few playable cards after refill (fog off) | Fill gaps with piece-specific **Sentry** (visible attackers of candidate squares) or **Radar** (projected opposing replies). Even a lone movable king qualifies. These private estimates use visible information only, do not change moves, and are outside the catalog and ban draft. |

### Card reference

The [catalog](../src/powerups.ts) has 20 cards. Keep its size even so two bans leave an even pool before playability filtering.

| Card | Effect |
| --- | --- |
| Reconnaissance | Reveal the full board. |
| Scout | Reveal a chosen 3×3 area. |
| Sentry | Reveal squares attacked by a chosen piece. |
| Radar | Count opponents in a quadrant without revealing locations. |
| Night Watch | Reveal a 5×5 area around one of your pieces. |
| Royal Recon | Reveal squares around the enemy king. |
| Crossroads | Reveal a rank and file through a chosen square. |
| Smoke Screen | Hide a non-king piece for two opposing moves or until it moves. It can still be captured, including by a pawn. |
| Decoy | Place a fake pawn on a visible empty square. It blocks for two opposing moves and cannot move or attack. |
| Fortify | Protect a non-king piece from capture until your next turn. Super Sub can still replace it. |
| Expanded battlefield | Add one row and column on each side. Existing squares, pieces, and captured-pawn locations keep their coordinates. The first border adds files `-a`/`i` and ranks `-1`/`9`; the second adds `-b`/`j` and `-2`/`10`. Ranks skip zero. |
| Super Sub | Return a captured pawn to its capture square, replacing any non-king occupant. Still make a legal regular move without exposing your king. |
| Über-pawn | Advance two squares from any rank, or capture two diagonally if the intervening diagonal square is empty. |
| Knight's Leap | Give a knight an optional one-square orthogonal move until it moves. |
| Long March | Let a rook jump over one friendly piece until it moves. |
| Diagonal Shift | Give a rook an optional one-square diagonal move until it moves. |
| Field Promotion | Turn a pawn on the opponent's half into a knight. |
| Bishop's Detour | Let a bishop move or capture one square straight until it moves. |
| Bank Shot | Let a bishop bounce a diagonal move off one edge of the current board until it moves. Its path stops at the first occupied square as usual, and it cannot bounce at a corner. |
| Backstrike | Let a pawn capture one square diagonally backward until it moves. It cannot move backward into an empty square or capture en passant backward. |

Reveal effects last through your move that turn and can see through smoke.

## End of game

| Outcome | Rule |
| --- | --- |
| Checkmate or stalemate | Evaluated before offering the next perk. Checkmate takes precedence over automatic draws on the final move. |
| Threefold repetition | Automatic on the third occurrence. Counts the starting position and each completed move. Compares the board, side to move, castling rights, legal en passant, movement and protection effects, Decoys, relevant captured-pawn reserves, and the cards each player holds. Ignores private visibility and future draws from the card pool. |
| 50-move draw | Automatic after 50 moves each without a pawn move or capture. Super Sub, Field Promotion, and deliberate Decoy captures also reset the count; passive expiry and expansion do not. |
| Dead position | Draws when checkmate is provably impossible given effects, reserves, and reachable powers. Uncertain positions remain playable. |
| Offer draw | After picking your third perk (your move 19, 25, or 31), offer on your turn before moving. Your opponent must accept or decline before playing. Declining clears the offer. |
| Concede | Opponent wins unless they cannot possibly checkmate, in which case the result is a draw. |

Select **Rematch** above the finished board to invite the same opponent to play again. They can accept or decline. Accepting opens a new game for both players with the same settings, swapped colors, and new perk bans. The original result stays in your history if you were signed in.

Older games use verified move and power history for draw tracking where available. If it cannot be reconstructed, both players see where tracking starts. The variant does not claim exhaustive dead-position detection or full tournament rules.

## Profiles and ratings

| Feature | Behavior |
| --- | --- |
| Sign-in | Optional; Discord is the only OpenID Connect provider. Choose **Sign in with Discord**, then a permanent username: 6–32 letters, digits, underscores, or hyphens. Names are case-insensitively unique and [screened](../server/username-policy.ts). |
| Seat ownership | Creating or joining while signed in links that seat to your account. It follows sign-in and sign-out until the board opens. Games played signed out are not added to your profile. |
| Profile | Select your username to open `/profile`. See win/draw/loss totals, active games most recently played first, and finished games newest first (25 per page). **Continue** requires this browser to hold the seat. **Discard** removes a private game you created and disables its invite link, as long as no opponent has joined. |
| Avatar | Select **Change avatar**, choose one of the six chess pieces, then **Save avatar**. The default is a pawn. In games your avatar matches your side, White or Black. |
| Game history | Shows opponent username (or **Anonymous player**), your side, your score, and how the game ended. Opponents see your username in their own history. |
| Account controls | **Sign out** and **Delete account** are on the profile. Deletion removes your account, sessions, rating/history, and game links; opponents keep their games without your name. |

### Elo

| Rule | Details |
| --- | --- |
| Eligibility | Two different accounts must own the seats when the board opens. Both must make at least one move and the game must finish; expired unfinished games don't count. Setup shows whether the match will be rated. |
| Calculation | One rating period per game. `K × (score − expected score)` using pre-game ratings, rounded to the nearest integer (halves away from zero). Expected scores use [FIDE table 8.1.2](https://handbook.fide.com/chapter/B022024); differences are capped at 400 for a player rated below 2650. |
| K-factor | 40 for the first 30 rated games. After that: 10 if the player has ever reached 2400; otherwise 20. See [the rating code](../server/rating.ts). |
| Differences from FIDE | Start at 1500, no 1400 list threshold, floor of 100, and no under-18 K-factor (birth dates aren't collected). |
| Display and history | Your current rating appears under your username on your profile. Ratings also appear beside usernames in the game view. No leaderboards. Each rated game stores a history row per player with time, side, score, opponent rating, expected score, K, and before/after ratings. |

### Retention

| Data | Retention |
| --- | --- |
| Private games waiting for an opponent | Expire 72 hours after creation, even if the host opens the game. |
| Unfinished games with two players | Expire after 24 hours without activity. |
| Finished games | Games and moves are kept indefinitely by the app and survive restarts and redeployments. Seat access expires after 24 hours without opening the game. |
| Sign-in sessions | Expire after 30 days. Only token digests are stored for sessions and game seats. Accounts that never choose a username are removed after 24 hours. |
| Discord data | Only the `openid` scope is requested. The app keeps the opaque user ID, not your name, email, avatar, or Discord handle. The access token is discarded. |
| Discord challenges | A challenge stores the two Discord user IDs, the game it created, and its status. It doesn't store names or message text. It's deleted 24 hours after it was sent; if one player never accepted, the waiting game is deleted too. |
