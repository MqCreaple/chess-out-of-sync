# Async Chess

Real-time chess without turns. Players give orders whenever they like, orders and
reports travel at finite speed, pieces walk square by square, and you only see what
your pieces report back.

## Run (LAN)

```bash
npm install --legacy-peer-deps
npm start            # builds the client, starts the server on port 8080
```

The server prints its LAN addresses. Both players open `http://<that address>:8080`.
One chooses **Create Game** and shares the six-digit room code. The other chooses **Join Game**
and enters that code. The creator plays White. Both press **Ready** to start a three-second countdown.

Use **Game Settings** on the title screen to save defaults for rooms you create in that browser.
The in-game debug settings apply to the current room.

## Play against the computer

To play a private board game against the computer, choose Easy, Normal or Hard, click
**Play vs computer**, then click **Ready**. The computer acts on its own fogged view.

## Marshal Mode

Toggle **Marshal Mode** on the title screen before selecting **Create Game**. The left panel updates
each command’s timestamp and status as it travels, the piece moves and the piece arrives. The larger
feed beside it records when you learn that an enemy is on a square, has left a square, was captured
or captured one of yours. The small board under the room code is yours to update manually. Drag either colour
around the board or between the board and the captured tray. You can also select a piece and then
choose a square or the **Captured** button. Placing a piece on an occupied square sends the previous
occupant to the tray. The tracker starts from the standard position each round and has no effect
on the match. Send actual orders using the field below it.

- Type `Nf3` or `e4` to send an order. Notation is case-insensitive. Use `x` for pawn captures
  (`exd5`), and omit it for all other pieces.
- Disambiguate with a source file, rank or full square (`Rad1`, `R1d1`, `Ra1d1`). For a pawn
  advance with two possible sources, use a hyphen (`e2-e4`). Use `O-O` or `O-O-O` for castling
  and `e8=Q` for promotion.
- Type `cancel e4`, using the piece’s current square, to send a cancellation.
- **Marshal slowdown** in **Game Settings** defaults to `20`. That divides movement,
  observation, order delivery and signal speeds by 20.

```bash
npm test             # unit tests (Vitest, simulated clock)
npm run typecheck
```

## How to play

- Click one of your idle pieces to see where it can go, then click a square. A faded copy
  of the piece and a dashed line show its target.
- A highlighted square can be targeted even if one of your pieces occupies it. The moving
  piece waits for the square to clear. Click the selected piece again to deselect it.
- Right-click one of your pieces to cancel its order. The cancellation travels from your king
  at command speed, and the piece follows its order until the cancellation arrives.
- Green rings in the top-right of a piece's square count down to an order arriving. Blue rings
  track cancellations and red rings track movement to the next square. Each full ring represents
  2 seconds by default, grey rings show a capture cooldown, and longer countdowns use multiple
  rings that drain from left to right.
- Moving a pawn to the last rank opens a promotion picker.
- Grey fog thickens as information about a square gets older. A square that has had no
  report for `fogSeconds` is out of view and is drawn solid grey, so its pieces are hidden.
  Squares around your king and under your pieces are always clear.
- Check warnings use the pieces shown on your board. A red border marks an attack on your king,
  and a green border marks an attack on the opponent's king. You win by capturing the enemy king.
- The capture bar shows your captures on the left and your opponent's captures on the right.
  Both groups run from highest to lowest value and update as your king receives reports.

## Code map

| Path | What it does |
| --- | --- |
| `src/shared/board.ts` | Squares, colours, piece types, starting position |
| `src/shared/rules.ts` | Movement geometry (one definition, used for commands, highlights, trajectories and observation) |
| `src/shared/config.ts` | All speeds and their validation |
| `src/shared/protocol.ts` | WebSocket messages and the per-player view |
| `src/engine/game.ts` | The simulation. Each command, move, observation sweep and signal is its own `async` function that awaits game time |
| `src/engine/knowledge.ts` | A player's knowledge board |
| `src/engine/clock.ts` | `RealClock` for the server, `VirtualClock` for deterministic tests |
| `src/engine/log.ts` | Move and capture log |
| `src/shared/notation.ts` | Algebraic notation shared by the log and the Marshal console |
| `src/client/replayViewer.ts` | Game review: god-view replay of a finished game beside its log |
| `src/server/room.ts` | Room code, ready, countdown, game wiring |
| `src/server/main.ts` | HTTP and WebSocket server |
| `src/client/*` | Browser UI (plain TypeScript and DOM, built with Vite), synthesized sounds, debug panel |

The game keeps **three boards**: the real one (`Game.board`) and one `KnowledgeBoard` per player.

## Debug panel

Open **Debug settings** in the side panel:

- **Show out-of-view squares semi-grey** keeps hidden squares visible under a grey mask with
  the last known pieces. This only changes your own screen.
- Change the move speed and the observation expansion speed of each piece type, plus the
  command speed, the signal speed and the fog duration. Changes apply to the running game
  for both players, and observation must stay faster than movement. The capture cooldown
  multiplier defaults to `1.0`; after a capture, a piece waits `multiplier / moveSpeed` seconds
  before continuing its order or carrying out a later order. Set it to `0` to disable cooldowns.
- **Seconds per timer circle** sets how much time each full ring represents for both players.
- **Review game (god view)**: once a game is over (king captured, or the opponent left),
  each player gets a *Review game* button. It replays the true board with both sides'
  pieces and targets: play / pause, 1×–16× speed, a time slider, ◀ / ▶ (or the arrow
  keys) to jump between events, and the full log beside it. Click a log line to jump there.
- **Move & capture log** shows and downloads every command, step, capture and promotion.
  The server also writes it live to `logs/game-<room>-<time>.log`. Orders are written
  exactly as the Marshal console accepts them (`White orders Nf3`, `exd5`, `O-O`,
  `cancel e4`); steps on the board use long form (`White Ng1-f3`, `White e4xd5, capturing Black pawn`).
- **Dump board** shows and downloads the real board, every piece's state, and both players'
  knowledge boards. It is also saved to `logs/board-<room>.txt`.

## Rule decisions

The spec left these points open. Each choice is easy to change.

- **Time model.** All speeds are in squares per second, so every duration is `distance / speed`.
  A piece stays in its square for a step's whole duration, then enters the next square.
  A knight waits `√5 / speed` and then lands.
- A piece that captures along its route continues toward its target. Capturing the king ends the game.
- **Pawns** follow normal chess rules. They move straight ahead, two squares from their
  starting rank, and can always be ordered to attempt a capture on either forward diagonal.
  An enemy must be on the target when the order reaches the pawn and when the pawn would land.
  Pawns cannot capture straight ahead. Any piece in front blocks them.
- **One order per piece.** A piece with a target must be cancelled before it can get a new
  order. A cancel also travels from the king, and the piece keeps moving until it arrives.
- **Observation repeats.** A piece's range grows from 0 until it covers everything it can
  reach, then the sweep starts again, so a piece that stands still keeps reporting.
  A ray stops at the first piece on it, and that piece is included.
  Pawn sweeps include both adjacent forward diagonals on the board, regardless of occupancy.
- **Friendly pieces** are always known in real time. A captured friendly piece stays on your
  board until the report of its capture reaches your king.
- **At the start** both players know the standard setup, which then fades into fog.
- **Castling** follows the standard rules: the king and that rook have never moved, and every
  square between them is empty (f1 and g1, or b1, c1 and d1). The check uses your own pieces
  plus the enemy pieces you know about. If an enemy piece you haven't seen is in the way when
  the order is carried out, the castling fails and the king stays put. The king walks two
  squares, then the rook jumps beside it. Check is a visual warning. En passant is not included
  because it needs turns.
- **Sounds** are synthesized with Web Audio. Board play uses wooden knocks for moves and captures.
  Marshal Mode uses distinct telegraph tones for sending orders and receiving reports.
