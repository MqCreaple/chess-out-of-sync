/**
 * Computer opponent. It plays fair: it sits in a room seat like a human, receives
 * the same PlayerView (its own pieces + the enemy pieces it has been told about),
 * and sends the same commands, which travel and take time like anyone else's.
 *
 * Each "think" it scores every move of every idle piece with simple chess sense —
 * take valuable pieces, don't hang your own, run from attacks, push pawns, centralise —
 * and orders the best one.
 */
import { Color, distance, fileOf, PieceType, promotionRank, rankOf, Square } from '../shared/board';
import { BotLevel, OwnPiece, PlayerView, ServerMessage } from '../shared/protocol';
import { commandTargets, movementRays, needsPromotion, pawnCaptureSquares, trajectory } from '../shared/rules';
import { Clock } from '../engine/clock';
import { Peer, Room } from './room';

const VALUE: Record<PieceType, number> = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 100 };

/** An order still unfinished after this long is probably stuck (held up behind a piece). */
const STUCK_MS = 20_000;

/** How each level plays: time between decisions, randomness, and pieces moving at once. */
export const BOT_LEVELS: Record<BotLevel, { thinkMs: number; noise: number; maxMoving: number }> = {
  easy: { thinkMs: 3000, noise: 6, maxMoving: 1 },
  normal: { thinkMs: 1500, noise: 2, maxMoving: 2 },
  hard: { thinkMs: 700, noise: 0.5, maxMoving: 3 },
};

export interface BotMove { piece: OwnPiece; to: Square; promotion?: PieceType; score: number }

/** Squares the known enemy pieces could capture on, given what the bot believes. */
function enemyAttacks(view: PlayerView): Set<Square> {
  const occupied = (s: Square) => !!view.cells[s].piece || view.pieces.some((p) => p.square === s);
  const attacked = new Set<Square>();
  view.cells.forEach((cell, square) => {
    const enemy = cell.piece;
    if (!enemy) return;
    if (enemy.type === 'P') {
      pawnCaptureSquares(enemy.color, square).forEach((s) => attacked.add(s));
      return;
    }
    for (const ray of movementRays(enemy.type, enemy.color, square)) {
      for (const s of ray) {
        attacked.add(s);
        if (occupied(s)) break;
      }
    }
  });
  return attacked;
}

/**
 * Pick the best move for an idle piece. Returns null when no move scores above
 * `minScore` (pass -Infinity to always get a move if one exists).
 * Uses only the player's view, so the bot never sees through the fog.
 */
export function chooseMove(
  view: PlayerView, noise: number, random: () => number = Math.random, minScore = 0,
): BotMove | null {
  const mine = new Map(view.pieces.map((p) => [p.square, p]));
  const knownEnemy = (s: Square) => !!view.cells[s].piece;
  const attacked = enemyAttacks(view);
  /** Distance from the middle of the board (between d4 and e5). */
  const centreDistance = (s: Square) => Math.hypot(fileOf(s) - 3.5, rankOf(s) - 3.5);
  /** Where the bot last heard the enemy king was: the attack heads there. */
  const enemyKing = view.cells.findIndex((c) => c.piece?.type === 'K');

  let best: BotMove | null = null;
  for (const piece of view.pieces) {
    if (piece.target !== null) continue;
    for (const to of commandTargets(piece.type, piece.color, piece.square)) {
      if (mine.has(to)) continue; // would just wait behind a friend
      const path = trajectory(piece.type, piece.square, to).slice(0, -1);
      if (path.some((s) => mine.has(s) || knownEnemy(s))) continue; // would stop early
      if (piece.type === 'P') {
        const diagonal = fileOf(to) !== fileOf(piece.square);
        if (diagonal !== knownEnemy(to)) continue;
      }

      const value = VALUE[piece.type];
      const victim = view.cells[to].piece;
      let score = victim ? 10 * VALUE[victim.type] : 0;
      if (attacked.has(to)) score -= 8 * value; // walking into a known attack
      if (attacked.has(piece.square) && !attacked.has(to)) score += 6 * value; // escaping one
      if (piece.type === 'P') {
        score += 1 + Math.abs(rankOf(to) - rankOf(piece.square)) * 0.5;
        if (needsPromotion(piece.type, piece.color, to)) score += 40;
        if (rankOf(to) === promotionRank(piece.color)) score += 5;
      } else if (piece.type === 'K') {
        score -= 4; // keep the king home unless it must run
      } else {
        score += (centreDistance(piece.square) - centreDistance(to)) * 0.8;
        if (piece.unmoved) score += 1.5; // develop pieces
        if (enemyKing >= 0) score += (distance(piece.square, enemyKing) - distance(to, enemyKing)) * 0.6;
      }
      score += random() * noise;
      if (!best || score > best.score) {
        best = { piece, to, score, promotion: needsPromotion(piece.type, piece.color, to) ? 'Q' : undefined };
      }
    }
  }
  return best && best.score > minScore ? best : null;
}

/** A computer player sitting in one seat of a room. */
export class Bot implements Peer {
  readonly isBot = true;
  color: Color | null = null;
  private view: PlayerView | null = null;
  private stopped = false;
  /** When each piece was last given an order (game time). */
  private readonly orderedAt = new Map<string, number>();

  constructor(
    private readonly room: Room,
    private readonly clock: Clock,
    readonly level: BotLevel,
    private readonly random: () => number = Math.random,
  ) {}

  /** Join the room and start thinking. */
  sit(): Color | null {
    this.color = this.room.join(this);
    if (this.color) void this.run();
    return this.color;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Messages from the room: keep the latest view, and always be ready to play. */
  send(message: ServerMessage): void {
    if (message.t === 'view') this.view = message.view;
    if (message.t === 'lobby' && (message.phase === 'waiting' || message.phase === 'over')
      && !message.seats[message.you].ready) {
      queueMicrotask(() => this.act({ t: 'ready', ready: true }));
    }
  }

  private act(msg: Parameters<Room['handle']>[1]): void {
    if (!this.stopped && this.color) this.room.handle(this.color, msg);
  }

  /** Think every few moments while the game is on. */
  private async run(): Promise<void> {
    const { thinkMs, noise, maxMoving } = BOT_LEVELS[this.level];
    while (!this.stopped) {
      await this.clock.sleep(thinkMs * (0.75 + this.random() * 0.5));
      const view = this.view;
      if (this.stopped || !view || view.status !== 'playing' || this.room.phase !== 'playing') continue;
      for (const p of view.pieces) {
        const since = this.orderedAt.get(p.id);
        if (p.target !== null && since !== undefined && this.clock.now() - since > STUCK_MS) {
          this.orderedAt.delete(p.id);
          this.act({ t: 'cancel', pieceId: p.id });
        }
      }
      const moving = view.pieces.filter((p) => p.target !== null).length;
      if (moving >= maxMoving) continue;
      // With nothing on the move, play the best available move even if it is unexciting.
      const move = chooseMove(view, noise, this.random, moving === 0 ? -Infinity : 0);
      if (move) {
        this.orderedAt.set(move.piece.id, this.clock.now());
        this.act({ t: 'command', pieceId: move.piece.id, to: move.to, promotion: move.promotion });
      }
    }
  }
}
