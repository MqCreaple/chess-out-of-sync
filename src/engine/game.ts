/**
 * The authoritative asynchronous chess simulation.
 *
 * There are no turns. Every activity is its own async function that awaits game time:
 *  - `deliverCommand` / `deliverCancel`: a command travelling from the king to a piece,
 *  - `executeMove`: a piece walking its trajectory one square at a time,
 *  - `observeLoop`: a piece's observation range expanding after it arrives on a square,
 *  - `sendSignal`: an observation travelling from a piece back to its king.
 * A piece reports when its range expands and when an enemy moves into or out of its range.
 *
 * Three boards are kept: the true board (`board`, `pieces`) and one `KnowledgeBoard`
 * per player holding only what that player has been told.
 */
import {
  Color, colorName, distance, fileOf, initialPosition, InitialPiece, PIECE_NAMES,
  PieceInfo, PieceType, PROMOTION_TYPES, rankOf, Square, squareName, sq, onBoard, pieceLetter,
} from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { OwnPiece, PlayerView, SoundKind, TruePiece } from '../shared/protocol';
import {
  availableCastling, CastlingMove, commandTargets, needsPromotion, observationRays,
  pawnCaptureSquares, trajectory,
} from '../shared/rules';
import { Clock } from './clock';
import { KnowledgeBoard } from './knowledge';
import { GameLog } from './log';

/** Lets async tasks wait until "something changed". */
class Notifier {
  private waiters: Array<() => void> = [];
  wait(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  notify(): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((resolve) => resolve());
  }
}

/** A piece on the true board, with its simulation state. */
export interface Piece extends PieceInfo {
  square: Square;
  alive: boolean;
  /** Has never moved (needed for castling). */
  unmoved: boolean;
  /** Game time the piece entered its current square; observation range grows from here. */
  arrivedAt: number;
  /** Incremented on every square change; tells the observation loop to restart. */
  moveCount: number;
  /** How far (in squares) the observation range has grown since arriving. */
  radius: number;
  /** Squares the piece currently watches: its observation range plus, for pawns, the capture squares. */
  watched: Set<Square>;
  /** Fires whenever this piece changes square. */
  readonly moved: Notifier;
  /** The command the piece is carrying out (or that is on its way to it). */
  command: Command | null;
  /** The owner has received the signal that this piece was captured. */
  lossReported: boolean;
}

export interface Command {
  readonly id: number;
  readonly piece: Piece;
  readonly to: Square;
  readonly promotion: PieceType | null;
  readonly castle: CastlingMove | null;
  /** The player asked to cancel; the cancel signal is travelling to the piece. */
  cancelRequested: boolean;
  /** The cancel has arrived; the piece stops where it is. */
  cancelled: boolean;
}

/** What a signal tells the king about one square. */
interface Observation { square: Square; piece: PieceInfo | null }

/** Extra news a signal can carry. */
interface SignalNews {
  capturedByMe?: PieceType;
  lost?: Piece;
  /** The sender's current watched squares, so the player knows what is in view. */
  range?: { piece: Piece; moveCount: number; squares: Square[] };
}

/** A piece changing square (`to` is null when it is captured). */
interface Movement { piece: Piece; from: Square; to: Square | null }

export interface GameOptions {
  clock: Clock;
  config?: GameConfig;
  /** Starting pieces; defaults to the standard chess position. */
  setup?: InitialPiece[];
}

export type GameEvent = (color: Color, kind: SoundKind) => void;

export class Game {
  readonly clock: Clock;
  config: GameConfig;
  readonly log: GameLog;
  readonly pieces: Piece[] = [];
  /** The true board: which piece is on each square. */
  readonly board: Array<Piece | null> = new Array(64).fill(null);
  readonly knowledge: Record<Color, KnowledgeBoard>;
  status: 'waiting' | 'playing' | 'over' = 'waiting';
  winner: Color | null = null;
  /** Called when a player should hear a sound. */
  onEvent?: GameEvent;

  /** Fires on every change of the true board (and on cancels / game over). */
  private readonly changed = new Notifier();
  private nextCommandId = 1;

  constructor({ clock, config = DEFAULT_CONFIG, setup = initialPosition() }: GameOptions) {
    this.clock = clock;
    this.config = cloneConfig(config);
    this.log = new GameLog(() => clock.now());
    for (const p of setup) {
      const piece: Piece = {
        ...p, alive: true, unmoved: true, arrivedAt: clock.now(), moveCount: 0, radius: 0,
        watched: new Set(), moved: new Notifier(), command: null, lossReported: false,
      };
      this.pieces.push(piece);
      this.board[p.square] = piece;
    }
    this.knowledge = { w: new KnowledgeBoard('w', setup, clock.now()), b: new KnowledgeBoard('b', setup, clock.now()) };
  }

  // ---------------------------------------------------------------- lifecycle

  /** Start every piece's observation loop. */
  start(): void {
    if (this.status !== 'waiting') return;
    this.status = 'playing';
    this.log.write('Game started');
    for (const piece of this.pieces) {
      piece.watched = this.watchedSquares(piece);
      this.knowledge[piece.color].setRange(piece.id, piece.moveCount, [...piece.watched], this.clock.now());
      void this.observeLoop(piece);
    }
  }

  /** Stop all activity (e.g. a player left). */
  stop(): void {
    if (this.status === 'over') return;
    this.status = 'over';
    this.changed.notify();
    this.pieces.forEach((p) => p.moved.notify());
  }

  setConfig(config: GameConfig): string[] {
    const errors = validateConfig(config);
    if (errors.length === 0) {
      this.config = cloneConfig(config);
      this.log.write(`Config changed: ${JSON.stringify(config)}`);
    }
    return errors;
  }

  // ---------------------------------------------------------------- queries

  pieceAt(square: Square): Piece | null {
    return this.board[square];
  }

  pieceById(id: string): Piece | undefined {
    return this.pieces.find((p) => p.id === id);
  }

  king(color: Color): Piece {
    const king = this.pieces.find((p) => p.color === color && p.type === 'K');
    if (!king) throw new Error(`${colorName(color)} has no king`);
    return king;
  }

  /** A rook of `color` that can still castle stands on `square`. */
  private rookReady(color: Color, square: Square): boolean {
    const rook = this.board[square];
    return rook?.color === color && rook.type === 'R' && rook.unmoved && rook.command === null;
  }

  /**
   * Castling moves this king may be commanded to make. Squares between king and
   * rook must hold no friendly piece and no enemy piece the player knows about.
   */
  availableCastling(king: Piece): CastlingMove[] {
    const known = this.knowledge[king.color].cells;
    return availableCastling(king, (s) => this.rookReady(king.color, s),
      (s) => this.board[s]?.color === king.color || !!known[s].piece);
  }

  /**
   * Squares a piece may be commanded to. Pawns may only be sent diagonally onto a
   * square where their owner's knowledge board shows an enemy piece.
   */
  legalTargets(piece: Piece): Square[] {
    const known = this.knowledge[piece.color].cells;
    return commandTargets(piece.type, piece.color, piece.square, {
      castling: this.availableCastling(piece),
      knownEnemy: (s) => !!known[s].piece,
    });
  }

  /** Squares this piece currently observes: along its rays, up to and including the first piece. */
  visibleSquares(piece: Piece): Square[] {
    const out: Square[] = [];
    for (const ray of observationRays(piece.type, piece.color, piece.square)) {
      for (const s of ray) {
        out.push(s);
        if (this.board[s]) break;
      }
    }
    return out;
  }

  /**
   * Squares a piece watches right now: the visible squares its range has reached,
   * plus a pawn's two capture squares (watched only for enemies arriving or leaving).
   */
  watchedSquares(piece: Piece): Set<Square> {
    const out = new Set(this.rangeSquares(piece));
    if (piece.type === 'P') pawnCaptureSquares(piece.color, piece.square).forEach((s) => out.add(s));
    return out;
  }

  /** Visible squares within the piece's current observation radius. */
  private rangeSquares(piece: Piece): Square[] {
    return this.visibleSquares(piece).filter((s) => distance(piece.square, s) <= piece.radius + 1e-9);
  }

  /** The king's square and its neighbours. */
  kingZone(color: Color): Square[] {
    const king = this.king(color);
    if (!king.alive) return [];
    const out: Square[] = [];
    for (let df = -1; df <= 1; df++) {
      for (let dr = -1; dr <= 1; dr++) {
        const f = fileOf(king.square) + df;
        const r = rankOf(king.square) + dr;
        if (onBoard(f, r)) out.push(sq(f, r));
      }
    }
    return out;
  }

  /** Squares the player sees without delay: around the king and under each friendly piece. */
  directSquares(color: Color): Square[] {
    const set = new Set(this.kingZone(color));
    for (const p of this.pieces) if (p.alive && p.color === color) set.add(p.square);
    return [...set];
  }

  // ---------------------------------------------------------------- commands

  /**
   * A player orders a piece to a square. Throws if the order breaks the rules.
   * The piece shows the target immediately; the order itself travels to the piece.
   */
  issueCommand(color: Color, pieceId: string, to: Square, promotion?: PieceType): Command {
    const piece = this.pieceById(pieceId);
    if (this.status !== 'playing') throw new Error('The game is not running');
    if (!piece || piece.color !== color || piece.lossReported) throw new Error('Not your piece');
    if (piece.command) throw new Error('This piece already has a target; cancel it first');
    if (!this.legalTargets(piece).includes(to)) {
      throw new Error(`${PIECE_NAMES[piece.type]} cannot move ${squareName(piece.square)}→${squareName(to)}`);
    }
    const promotes = needsPromotion(piece.type, piece.color, to);
    if (promotes && !(promotion && PROMOTION_TYPES.includes(promotion))) {
      throw new Error('Choose a piece to promote into');
    }
    const cmd: Command = {
      id: this.nextCommandId++, piece, to,
      promotion: promotes ? promotion! : null,
      castle: this.availableCastling(piece).find((c) => c.kingTo === to) ?? null,
      cancelRequested: false, cancelled: false,
    };
    piece.command = cmd;
    this.log.write(`${colorName(color)} commands ${GameLog.describe(piece)} → ${squareName(to)}`
      + (cmd.promotion ? ` (promote to ${PIECE_NAMES[cmd.promotion]})` : '') + ` [#${cmd.id}]`);
    void this.deliverCommand(cmd);
    return cmd;
  }

  /** A player cancels a piece's current command; the cancel also travels to the piece. */
  cancelCommand(color: Color, pieceId: string): void {
    const piece = this.pieceById(pieceId);
    const cmd = piece?.command;
    if (!piece || piece.color !== color || !cmd) throw new Error('That piece has no command to cancel');
    if (cmd.cancelRequested) return;
    cmd.cancelRequested = true;
    this.log.write(`${colorName(color)} cancels command #${cmd.id} of ${GameLog.describe(piece)}`);
    void this.deliverCancel(cmd);
  }

  /** Time (ms) for an order to travel from the king to a piece. The king orders itself instantly. */
  private commandDelay(piece: Piece): number {
    if (piece.type === 'K') return 0;
    const king = this.king(piece.color);
    return (distance(king.square, piece.square) / this.config.commandSpeed) * 1000;
  }

  private isActive(cmd: Command): boolean {
    return !cmd.cancelled && cmd.piece.alive && this.status === 'playing';
  }

  private async deliverCommand(cmd: Command): Promise<void> {
    await this.clock.sleep(this.commandDelay(cmd.piece));
    if (!this.isActive(cmd)) return;
    this.log.write(`Command #${cmd.id} reached ${GameLog.describe(cmd.piece)}`);
    await this.executeMove(cmd);
    if (cmd.piece.command === cmd) cmd.piece.command = null;
  }

  private async deliverCancel(cmd: Command): Promise<void> {
    await this.clock.sleep(this.commandDelay(cmd.piece));
    cmd.cancelled = true;
    if (cmd.piece.command === cmd) cmd.piece.command = null;
    if (cmd.piece.alive) this.log.write(`Cancel of #${cmd.id} reached ${GameLog.describe(cmd.piece)}; it stops`);
    this.changed.notify();
  }

  // ---------------------------------------------------------------- movement

  /**
   * Walk the trajectory square by square. A piece stays in its current square
   * until the step time has passed, then enters the next square:
   *  - a friendly piece there holds it up until that square is vacated,
   *  - an enemy piece there is captured, and the move ends,
   *  - pawns cannot capture straight ahead and only move diagonally to capture.
   */
  private async executeMove(cmd: Command): Promise<void> {
    const { piece } = cmd;
    if (cmd.castle && !this.castlingStillPossible(piece, cmd.castle)) {
      this.log.write(`${GameLog.describe(piece)} cannot castle: a piece stands between king and rook`);
      return;
    }
    for (const next of trajectory(piece.type, piece.square, cmd.to)) {
      const stepSeconds = distance(piece.square, next) / this.config.moveSpeed[piece.type];
      await this.clock.sleep(stepSeconds * 1000);
      if (!this.isActive(cmd)) return;

      const pawnPush = piece.type === 'P' && fileOf(next) === fileOf(piece.square);
      const isBlocked = () => {
        const occupant = this.board[next];
        return !!occupant && (occupant.color === piece.color || pawnPush);
      };
      if (isBlocked()) this.log.write(`${GameLog.describe(piece)} is held up before ${squareName(next)}`);
      while (isBlocked()) {
        await this.changed.wait();
        if (!this.isActive(cmd)) return;
      }

      const victim = this.board[next];
      if (piece.type === 'P' && !pawnPush && !victim) {
        this.log.write(`${GameLog.describe(piece)} stops: nothing to capture on ${squareName(next)}`);
        return;
      }
      if (victim) this.capture(piece, victim);
      this.enter(piece, next, cmd.promotion, victim);
      if (victim) return;
    }
    if (cmd.castle) this.completeCastling(cmd.castle);
  }

  /** Checked on the true board when the castling order is carried out. */
  private castlingStillPossible(king: Piece, c: CastlingMove): boolean {
    return availableCastling(king, (s) => this.rookReady(king.color, s), (s) => !!this.board[s])
      .some((m) => m.kingTo === c.kingTo);
  }

  /** The rook jumps beside the king once the king has arrived. */
  private completeCastling(c: CastlingMove): void {
    const rook = this.board[c.rookFrom];
    if (rook?.type === 'R' && rook.unmoved && !rook.command && !this.board[c.rookTo]) {
      this.enter(rook, c.rookTo, null);
    }
  }

  /** Move a piece onto an (empty) square and update everything that depends on it. */
  private enter(piece: Piece, square: Square, promotion: PieceType | null, victim: Piece | null = null): void {
    const from = piece.square;
    this.board[from] = null;
    this.board[square] = piece;
    piece.square = square;
    piece.unmoved = false;
    piece.arrivedAt = this.clock.now();
    piece.moveCount++;
    piece.radius = 0;
    // The owner knows in real time that this piece's range has been reset.
    this.knowledge[piece.color].setRange(piece.id, piece.moveCount, [], this.clock.now());
    this.log.write(`${colorName(piece.color)} ${PIECE_NAMES[piece.type]} ${squareName(from)}→${squareName(square)}`);
    if (promotion && needsPromotion(piece.type, piece.color, square)) {
      piece.type = promotion;
      this.log.write(`${colorName(piece.color)} pawn promotes to ${PIECE_NAMES[promotion]} on ${squareName(square)}`);
    }
    this.onEvent?.(piece.color, 'move');
    const movements: Movement[] = [{ piece, from, to: square }];
    if (victim) movements.push({ piece: victim, from: square, to: null });
    for (const watcher of this.pieces) if (watcher.alive) this.rescan(watcher, movements);
    this.refreshDirectSight();
    piece.moved.notify();
    this.changed.notify();
  }

  private capture(attacker: Piece, victim: Piece): void {
    victim.alive = false;
    this.board[victim.square] = null;
    if (victim.command) victim.command.cancelled = true;
    this.log.write(`${GameLog.describe(attacker)} captures ${GameLog.describe(victim)}`);
    const now = this.clock.now();
    // The capturer reports what it took; the victim reports who took it.
    void this.sendSignal(attacker.color, victim.square, [{ square: victim.square, piece: null }], now,
      { capturedByMe: victim.type });
    void this.sendSignal(victim.color, victim.square, [{ square: victim.square, piece: attacker }], now,
      { lost: victim });
    victim.moved.notify();
    if (victim.type === 'K') this.endGame(attacker.color);
  }

  private endGame(winner: Color): void {
    this.winner = winner;
    this.log.write(`${colorName(winner)} captured the king and wins`);
    this.stop();
  }

  // ---------------------------------------------------------------- observation

  /**
   * After a piece arrives on a square its observation range grows from 0 at
   * `observeSpeed`. Each time the range reaches a new distance, the newly covered
   * squares are reported. Once the whole range is covered the piece waits until it
   * moves; from then on it only reports enemies entering or leaving its range.
   */
  private async observeLoop(piece: Piece): Promise<void> {
    while (piece.alive && this.status === 'playing') {
      const moveCount = piece.moveCount;
      const rings = distinctDistances(piece.square, observationRays(piece.type, piece.color, piece.square).flat());
      for (const ring of rings) {
        const wakeAt = piece.arrivedAt + (ring / this.config.observeSpeed[piece.type]) * 1000;
        await Promise.race([this.clock.sleep(wakeAt - this.clock.now()), piece.moved.wait()]);
        if (!piece.alive || this.status !== 'playing' || piece.moveCount !== moveCount) break;
        piece.radius = ring;
        this.rescan(piece, []);
      }
      if (piece.alive && this.status === 'playing' && piece.moveCount === moveCount) await piece.moved.wait();
    }
  }

  /**
   * Recompute what a piece watches and send a signal if
   *  - its range expanded (newly covered squares are reported),
   *  - an enemy moved into or out of the squares it watches, or
   *  - its range shrank (e.g. a piece now blocks a ray), so the king knows what is in view.
   */
  private rescan(piece: Piece, movements: Movement[]): void {
    const before = piece.watched;
    const watched = this.watchedSquares(piece);
    const report = new Set(this.rangeSquares(piece).filter((s) => !before.has(s)));
    for (const m of movements) {
      if (m.piece.color === piece.color) continue;
      if (m.to !== null && watched.has(m.to)) report.add(m.to); // enemy moved in
      if (before.has(m.from)) report.add(m.from); // enemy moved out
    }
    const shrank = [...before].some((s) => !watched.has(s));
    piece.watched = watched;
    if (report.size === 0 && !shrank) return;
    const now = this.clock.now();
    void this.sendSignal(piece.color, piece.square, [...report].map((s) => this.snapshot(s)), now, {
      range: { piece, moveCount: piece.moveCount, squares: [...watched] },
    });
  }

  private snapshot(square: Square): Observation {
    const p = this.board[square];
    return { square, piece: p ? { id: p.id, color: p.color, type: p.type } : null };
  }

  /** An observation travels from `from` to the king, then updates the player's knowledge. */
  private async sendSignal(
    color: Color, from: Square, observations: Observation[], observedAt: number, news: SignalNews = {},
  ): Promise<void> {
    const king = this.king(color);
    if (!king.alive) return;
    await this.clock.sleep((distance(from, king.square) / this.config.signalSpeed) * 1000);
    if (this.status === 'waiting') return;
    const board = this.knowledge[color];
    const now = this.clock.now();
    for (const o of observations) board.observe(o.square, o.piece, observedAt, now);
    if (news.range) board.setRange(news.range.piece.id, news.range.moveCount, news.range.squares, observedAt);
    if (news.capturedByMe) {
      board.capturedByMe.push(news.capturedByMe);
      this.onEvent?.(color, 'capture');
    }
    if (news.lost) {
      news.lost.lossReported = true;
      board.setRange(news.lost.id, Infinity, [], now);
      board.capturedOfMine.push(news.lost.type);
      this.onEvent?.(color, 'capture');
    }
  }

  /** Squares around the king and under friendly pieces are always up to date. */
  refreshDirectSight(): void {
    const now = this.clock.now();
    for (const color of ['w', 'b'] as const) {
      for (const s of this.directSquares(color)) {
        this.knowledge[color].observe(s, this.snapshot(s).piece, now, now);
      }
    }
  }

  // ---------------------------------------------------------------- views & debug

  /** Everything `color` is allowed to know right now. */
  viewFor(color: Color): PlayerView {
    this.refreshDirectSight();
    const k = this.knowledge[color];
    const pieces: OwnPiece[] = this.pieces
      .filter((p) => p.color === color && (p.alive || !p.lossReported))
      .map((p) => ({
        id: p.id, color: p.color, type: p.type, square: p.square, unmoved: p.unmoved,
        target: p.command && !p.command.cancelRequested ? p.command.to : null,
        promotion: p.command?.promotion ?? null,
      }));
    return {
      now: this.clock.now(),
      color,
      status: this.status === 'over' ? 'over' : 'playing',
      winner: this.winner,
      cells: k.snapshot(),
      direct: this.directSquares(color),
      inView: [...new Set([...k.inRange(), ...this.directSquares(color)])],
      pieces,
      captured: { byMe: [...k.capturedByMe], ofMine: [...k.capturedOfMine] },
      config: cloneConfig(this.config),
    };
  }

  /** Debug god view: every piece on the real board, with its target. */
  godView(): TruePiece[] {
    return this.pieces.filter((p) => p.alive).map((p) => ({
      id: p.id, color: p.color, type: p.type, square: p.square,
      target: p.command && !p.command.cancelled ? p.command.to : null,
      promotion: p.command?.promotion ?? null,
    }));
  }

  /** Human-readable dump of the true board, all pieces, and both knowledge boards. */
  dumpState(): string {
    const now = this.clock.now();
    const grid = (cell: (s: Square) => string) => {
      const rows: string[] = [];
      for (let r = 7; r >= 0; r--) {
        let row = `${r + 1} `;
        for (let f = 0; f < 8; f++) row += ` ${cell(sq(f, r))}`;
        rows.push(row);
      }
      rows.push('   a b c d e f g h');
      return rows.join('\n');
    };
    const out: string[] = [];
    out.push(`=== Async chess state at ${(now / 1000).toFixed(3)}s — status: ${this.status}`
      + (this.winner ? `, winner: ${colorName(this.winner)}` : ''));
    out.push(`Config: ${JSON.stringify(this.config)}`);
    out.push('', 'TRUE BOARD (upper case = White)', grid((s) => (this.board[s] ? pieceLetter(this.board[s]!) : '.')));
    out.push('', 'PIECES');
    for (const p of this.pieces) {
      const cmd = p.command;
      out.push(`  ${p.id.padEnd(5)} ${colorName(p.color)} ${PIECE_NAMES[p.type].padEnd(6)} ${squareName(p.square)} `
        + `${p.alive ? 'alive' : 'captured'}${p.alive ? '' : p.lossReported ? ' (owner informed)' : ' (owner not yet informed)'}`
        + (cmd ? ` → ${squareName(cmd.to)} #${cmd.id}${cmd.cancelRequested ? ' (cancelling)' : ''}` : '')
        + ` range ${p.radius.toFixed(2)} watching [${[...p.watched].map(squareName).join(' ')}]`);
    }
    for (const color of ['w', 'b'] as const) {
      const k = this.knowledge[color];
      const mine = new Map(this.viewFor(color).pieces.map((p) => [p.square, p]));
      out.push('', `${colorName(color).toUpperCase()} KNOWLEDGE (own pieces + last known enemies; ? = older than fog time)`);
      out.push(grid((s) => {
        const own = mine.get(s);
        if (own) return pieceLetter(own);
        const cell = k.cells[s];
        const stale = now - cell.refreshedAt > this.config.fogSeconds * 1000;
        return cell.piece ? pieceLetter(cell.piece) : stale ? '?' : '.';
      }));
      out.push(`  captured by ${colorName(color)}: ${k.capturedByMe.join(' ') || '-'}; lost: ${k.capturedOfMine.join(' ') || '-'}`);
    }
    return out.join('\n');
  }
}

/** Sorted distinct distances from `origin` to the given squares. */
function distinctDistances(origin: Square, squares: Square[]): number[] {
  const out: number[] = [];
  for (const d of squares.map((s) => distance(origin, s)).sort((a, b) => a - b)) {
    if (!out.some((x) => sameDistance(x, d))) out.push(d);
  }
  return out;
}

const sameDistance = (a: number, b: number) => Math.abs(a - b) < 1e-9;
