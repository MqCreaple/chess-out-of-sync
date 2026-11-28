# Async Chess

Real-time chess without turns. Players give orders whenever they like, orders and
reports travel at finite speed, pieces walk square by square, and you only see what
your pieces report back.

## Run (LAN)

```bash
npm install --legacy-peer-deps
npm start            # builds the client, starts the server on port 8080
```

The server prints its LAN addresses. Both players open `http://<that address>:8080`,
type the **same room code**, and press **Ready**. The game starts after a 3‑second countdown.
The first player to join plays White.

```bash
npm test             # unit tests (Vitest, simulated clock)
npm run typecheck
```

### Play against the computer

Pick a difficulty and click **Play vs computer**, then **Ready**. You play White. The computer
follows the same rules you do: it only knows what its own pieces report, and its orders take
time to travel.

| Level | Thinks every | Pieces it moves at once |
| --- | --- | --- |
| Easy | ~3 s, with lots of randomness | 1 |
| Normal | ~1.5 s | 2 |
| Hard | ~0.7 s, almost no randomness | 3 |

It captures valuable pieces it knows about, avoids squares it knows are attacked, escapes
threats, develops and centralises, pushes and promotes pawns, and closes in on the enemy
king's last known square. It cancels any order that has been stuck for 20 seconds.

## How to play

- Click one of your idle pieces to see where it can go, then click a square. A faded copy
  of the piece and a dashed line show its target.
- Click a piece that already has a target to get a **Cancel move** button.
- Moving a pawn to the last rank opens a promotion picker.
- Squares inside your pieces' observation range are in view. Their grey mask thickens as the
  last report on them gets older, and clears again with each new report. Squares outside
  every range are solid grey and their pieces are hidden. Squares around your king and under
  your pieces are always clear.
- You win by capturing the enemy king. There is no check or checkmate.
- The right-hand panel lists the pieces you captured and the pieces you lost, as your
  king learns about them.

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
| `src/server/room.ts` | Room code, ready, countdown, game wiring |
| `src/server/main.ts` | HTTP and WebSocket server |
| `src/server/bot.ts` | Computer opponent: sits in a seat like a player and decides from its own view |
| `src/client/*` | Browser UI (plain TypeScript and DOM, built with Vite), synthesized sounds, debug panel |

The game keeps **three boards**: the real one (`Game.board`) and one `KnowledgeBoard` per player.

## Debug panel

**Debug settings** appear only in a browser on the computer running the server (connections
from `localhost` or from that computer's own LAN address). The server also refuses debug
requests from any other computer, so the other player can't use them.

- **God view** shows every piece where it really is, including both sides' targets, with no fog.
- **Show out-of-view squares semi-grey** keeps hidden squares visible under a grey mask with
  the last known pieces. This only changes your own screen.
- Change the move speed and the observation expansion speed of each piece type, plus the
  command speed, the signal speed and the fog duration. Changes apply to the running game
  for both players, and observation must stay faster than movement.
- **Move & capture log** shows and downloads every command, step, capture and promotion.
  The server also writes it live to `logs/game-<room>-<time>.log`.
- **Dump board** shows and downloads the real board, every piece's state, and both players'
  knowledge boards. It is also saved to `logs/board-<room>.txt`.

## Rule decisions

The spec left these points open. Each choice is easy to change.

- **Time model.** All speeds are in squares per second, so every duration is `distance / speed`.
  A piece stays in its square for a step's whole duration, then enters the next square.
  A knight waits `√5 / speed` and then lands.
- **A capture ends the move,** as in normal chess.
- **Pawns** follow normal chess rules. They move straight ahead, two squares from their
  starting rank, and can only be sent diagonally to capture. That means onto a square where
  your knowledge board shows an enemy piece. If that enemy has left by the time the pawn gets
  there, the pawn stays where it is. Pawns cannot capture straight ahead: an enemy piece in
  front holds a pawn up the same way a friendly piece does.
- **One order per piece.** A piece with a target must be cancelled before it can get a new
  order. A cancel also travels from the king, and the piece keeps moving until it arrives.
- **When a piece reports.** After a piece arrives on a square, its range grows from 0. It
  sends a signal each time the range reaches new squares, and whenever an enemy piece moves
  into or out of its range. A piece that has stopped and sees nothing move stays silent.
  A ray stops at the first piece on it, and that piece is included. When a piece moves into
  a ray, the squares behind it leave the range, and the watcher sends a signal saying so,
  so your view of what is in range stays correct.
- **Pawns** watch the squares ahead of them with an expanding range. They also watch their
  two diagonal capture squares, which report only when an enemy enters or leaves them.
- **In view** means inside a range your king has been told about. When one of your pieces
  moves, its old range is dropped at once, because you always know where your own pieces are.
- **Friendly pieces** are always known in real time. A captured friendly piece stays on your
  board until the report of its capture reaches your king.
- **At the start** both players know the standard setup, which then fades into fog.
- **Castling** follows the standard rules: the king and that rook have never moved, and every
  square between them is empty (f1 and g1, or b1, c1 and d1). The check uses your own pieces
  plus the enemy pieces you know about. If an enemy piece you haven't seen is in the way when
  the order is carried out, the castling fails and the king stays put. The king walks two
  squares, then the rook jumps beside it. Rules about check don't apply, because this game has
  no check. En passant is not included because it needs turns.
- **Sounds** are synthesized with Web Audio: a wooden tick for moves and a heavier double
  knock for captures. No audio files are used.
