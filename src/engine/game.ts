/**
 * The authoritative asynchronous chess simulation.
 *
 * There are no turns. Every activity is its own async function that awaits game time:
 *  - `deliverCommand` / `deliverCancel`: a command travelling from the king to a piece,
 *  - `executeMove`: a piece walking its trajectory one square at a time,
 *  - `observeLoop`: a piece's observation range expanding (and restarting when it moves),
 *  - `sendSignal`: an observation travelling from a piece back to its king.
 *
 * Three boards are kept: the true board (`board`, `pieces`) and one `KnowledgeBoard`
 * per player holding only what that player has been told.
 */
import {
  Color, colorName, distance, fileOf, initialPosition, InitialPiece, opponent, PIECE_NAMES,
  PieceInfo, PieceType, PROMOTION_TYPES, rankOf, Square, squareName, sq, onBoard, pieceLetter,
} from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { cancelNotation, orderNotation, stepNotation } from '../shared/notation';
import { GameReplay, OwnPiece, PieceTimer, PlayerView, ReplayFrame, SoundKind } from '../shared/protocol';
import {
  availableCastling, CastlingMove, commandTargets, movementRays, needsPromotion, trajectory,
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
  /** Game time when the post-capture cooldown ends. */
  cooldownUntil: number;
  /** Incremented on every square change; tells the observation loop to restart. */
  moveCount: number;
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
  /** The order as the player would type it, e.g. "Nf3". */
  readonly notation: string;
  /** The current countdown for command delivery or the next step. */
  timer: PieceTimer | null;
  /** Scheduled arrival of a cancellation, if one is in flight. */
  cancelArrivesAt: number | null;
  /** The cancel has arrived; the piece stops where it is. */
  cancelled: boolean;
}

/** What a signal tells the king about one square. */
interface Observation { square: Square; piece: PieceInfo | null }

/** Extra news carried by capture signals. */
interface CaptureNews { capturedByMe?: PieceType; lost?: Piece; lostCommand?: Command | null; captor?: PieceType }

export interface GameOptions {
  clock: Clock;
  config?: GameConfig;
  /** Starting pieces; defaults to the standard chess position. */
  setup?: InitialPiece[];
  marshal?: boolean;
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
  onReport?: (color: Color, at: number, message: string) => void;
  onCommandStatus?: (color: Color, id: number, at: number, message: string) => void;
  private startedAt = 0;
  private endedAt: number | null = null;
  /** The true board after every change, for reviewing the game afterwards. */
  private readonly frames: ReplayFrame[] = [];
  private readonly marshal: boolean;

  /** Fires on every change of the true board (and on cancels / game over). */
  private readonly changed = new Notifier();
  private nextCommandId = 1;

  constructor({ clock, config = DEFAULT_CONFIG, setup = initialPosition(), marshal = false }: GameOptions) {
    this.clock = clock;
    this.marshal = marshal;
    this.config = cloneConfig(config);
    this.log = new GameLog(() => clock.now());
    for (const p of setup) {
      const piece: Piece = {
        ...p, alive: true, unmoved: true, arrivedAt: clock.now(), cooldownUntil: 0, moveCount: 0,
        moved: new Notifier(), command: null, lossReported: false,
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
    this.startedAt = this.clock.now();
    this.recordFrame(this.log.write('Game started'));
    for (const piece of this.pieces) void this.observeLoop(piece);
  }

  /** Stop all activity (e.g. a player left). */
  stop(): void {
    if (this.status === 'over') return;
    this.status = 'over';
    this.endedAt = this.clock.now();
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

  /** Squares a piece may be commanded to. */
  legalTargets(piece: Piece): Square[] {
    return commandTargets(piece.type, piece.color, piece.square, {
      castling: this.availableCastling(piece),
    });
  }

  /** Squares this piece currently observes: along its rays, up to and including the first piece. */
  visibleSquares(piece: Piece): Square[] {
    const out: Square[] = [];
    for (const ray of movementRays(piece.type, piece.color, piece.square)) {
      for (const s of ray) {
        out.push(s);
        if (this.board[s]) break;
      }
    }
    return out;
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
    const castle = this.availableCastling(piece).find((c) => c.kingTo === to) ?? null;
    const cmd: Command = {
      id: this.nextCommandId++, piece, to,
      promotion: promotes ? promotion! : null,
      castle,
      notation: orderNotation(piece.type, piece.square, to, {
        promotion: promotes ? promotion : null, castle: !!castle, others: this.rivalsFor(piece, to),
      }),
      timer: null, cancelArrivesAt: null, cancelled: false,
    };
    piece.command = cmd;
    this.recordFrame(this.log.write(`${colorName(color)} orders ${cmd.notation} [#${cmd.id}]`));
    void this.deliverCommand(cmd);
    return cmd;
  }

  /** A player cancels a piece's current command; the cancel also travels to the piece. */
  cancelCommand(color: Color, pieceId: string): void {
    const piece = this.pieceById(pieceId);
    const cmd = piece?.command;
    if (!piece || piece.color !== color || !cmd) throw new Error('That piece has no command to cancel');
    if (cmd.cancelArrivesAt !== null) return;
    this.log.write(`${colorName(color)} orders ${cancelNotation(piece.square)} [#${cmd.id} ${cmd.notation}]`);
    void this.deliverCancel(cmd);
  }

  /**
   * Squares of the player's other pieces that the same order could also mean, so
   * the notation names the source square only when it has to (as the Marshal console requires).
   */
  private rivalsFor(piece: Piece, to: Square): Square[] {
    const capture = fileOf(piece.square) !== fileOf(to);
    return this.pieces
      .filter((p) => p !== piece && p.alive && !p.lossReported && p.color === piece.color && p.type === piece.type
        && (p.type !== 'P' || (fileOf(p.square) !== fileOf(to)) === capture)
        && this.legalTargets(p).includes(to))
      .map((p) => p.square);
  }

  /** Time (ms) for an order to travel from the king to a piece. The king orders itself instantly. */
  private commandDelay(piece: Piece): number {
    if (piece.type === 'K') return 0;
    const king = this.king(piece.color);
    return this.travelTime(distance(king.square, piece.square), this.config.commandSpeed);
  }

  private travelTime(squares: number, speed: number): number {
    const slowdown = this.marshal ? this.config.marshalSlowdown : 1;
    return (squares / speed) * 1000 * slowdown / this.config.speedMultiplier;
  }

  private isActive(cmd: Command): boolean {
    return !cmd.cancelled && cmd.piece.alive && this.status === 'playing';
  }

  private async deliverCommand(cmd: Command): Promise<void> {
    const { piece } = cmd;
    const delay = this.commandDelay(piece);
    cmd.timer = { kind: 'command', endsAt: this.clock.now() + delay };
    this.reportCommand(cmd, `Commanding ${PIECE_NAMES[piece.type]} to ${squareName(cmd.to)}`);
    await this.clock.sleep(delay);
    if (!this.isActive(cmd)) return;
    cmd.timer = null;
    this.log.write(`Order #${cmd.id} ${cmd.notation} reaches ${GameLog.describe(cmd.piece)}`);
    await this.executeMove(cmd);
    if (piece.command === cmd) {
      piece.command = null;
      this.recordFrame();
      if (piece.alive) {
        const outcome = piece.square === cmd.to ? 'arrived' : 'stopped';
        this.reportCommand(cmd, `${PIECE_NAMES[piece.type]} ${outcome} at ${squareName(piece.square)}`);
      }
    }
  }

  private async deliverCancel(cmd: Command): Promise<void> {
    const delay = this.commandDelay(cmd.piece);
    cmd.cancelArrivesAt = this.clock.now() + delay;
    await this.clock.sleep(delay);
    if (cmd.piece.command !== cmd || !this.isActive(cmd)) return;
    cmd.cancelled = true;
    cmd.piece.command = null;
    this.recordFrame(this.log.write(`Cancel of #${cmd.id} ${cmd.notation} reaches ${GameLog.describe(cmd.piece)}; it stops`));
    this.reportCommand(cmd, `${PIECE_NAMES[cmd.piece.type]} stopped at ${squareName(cmd.piece.square)}`);
    this.changed.notify();
  }

  // ---------------------------------------------------------------- movement

  /**
   * Walk the trajectory square by square. A piece stays in its current square
   * until the step time has passed, then enters the next square:
   *  - a friendly piece there holds it up until that square is vacated,
   *  - an enemy piece there is captured and the piece continues toward its target,
   *  - pawns cannot capture straight ahead and only move diagonally to capture.
   */
  private async executeMove(cmd: Command): Promise<void> {
    const { piece } = cmd;
    if (cmd.castle && !this.castlingStillPossible(piece, cmd.castle)) {
      this.log.write(`${colorName(piece.color)} ${cmd.notation} fails: a piece stands between king and rook`);
      return;
    }
    const pawnCapture = piece.type === 'P' && fileOf(piece.square) !== fileOf(cmd.to);
    const hasCapture = () => this.board[cmd.to]?.color === opponent(piece.color);
    if (pawnCapture && !hasCapture()) {
      this.log.write(`${colorName(piece.color)} ${cmd.notation} fails on delivery: nothing to capture`);
      return;
    }
    this.reportCommand(cmd, `${PIECE_NAMES[piece.type]} moving to ${squareName(cmd.to)}`);
    for (const next of trajectory(piece.type, piece.square, cmd.to)) {
      const cooldown = piece.cooldownUntil - this.clock.now();
      if (cooldown > 0) {
        await this.clock.sleep(cooldown);
        if (!this.isActive(cmd)) return;
      }
      piece.cooldownUntil = 0;
      const delay = this.travelTime(distance(piece.square, next), this.config.moveSpeed[piece.type]);
      cmd.timer = { kind: 'step', endsAt: this.clock.now() + delay };
      await this.clock.sleep(delay);
      if (!this.isActive(cmd)) return;
      cmd.timer = null;

      if (pawnCapture && !hasCapture()) {
        this.log.write(`${colorName(piece.color)} ${stepNotation(piece.type, piece.square, next, { capture: true })} fails: nothing to capture`);
        return;
      }
      const pawnPush = piece.type === 'P' && !pawnCapture;
      const isBlocked = () => {
        const occupant = this.board[next];
        return !!occupant && (occupant.color === piece.color || pawnPush);
      };
      if (isBlocked()) {
        this.log.write(`${colorName(piece.color)} ${stepNotation(piece.type, piece.square, next)} held up: ${squareName(next)} is occupied`);
      }
      while (isBlocked()) {
        await this.changed.wait();
        if (!this.isActive(cmd)) return;
      }

      const victim = this.board[next];
      if (victim) this.capture(piece, victim);
      this.enter(piece, next, cmd.promotion, victim);
      if (victim?.type === 'K') this.endGame(piece.color);
      if (this.status !== 'playing') return;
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
      this.enter(rook, c.rookTo, null, null, ' (castling)');
    }
  }

  /** Move a piece onto an (empty) square and update everything that depends on it. */
  private enter(piece: Piece, square: Square, promotion: PieceType | null, victim: Piece | null = null, note = ''): void {
    const from = piece.square;
    const movingType = piece.type;
    const promotes = !!promotion && needsPromotion(piece.type, piece.color, square);
    const loggedAt = this.log.write(`${colorName(piece.color)} ${stepNotation(piece.type, from, square, {
      capture: !!victim, promotion: promotes ? promotion : null,
    })}${victim ? `, capturing ${colorName(victim.color)} ${PIECE_NAMES[victim.type].toLowerCase()}` : ''}${note}`);
    this.board[from] = null;
    this.board[square] = piece;
    piece.square = square;
    piece.unmoved = false;
    piece.arrivedAt = this.clock.now();
    if (victim && this.config.captureCooldownMultiplier > 0) {
      piece.cooldownUntil = this.clock.now()
        + this.travelTime(this.config.captureCooldownMultiplier, this.config.moveSpeed[movingType]);
    }
    piece.moveCount++;
    if (promotes) piece.type = promotion!;
    this.recordFrame(loggedAt);
    this.onEvent?.(piece.color, 'move');
    this.refreshDirectSight();
    piece.moved.notify();
    this.changed.notify();
  }

  private capture(attacker: Piece, victim: Piece): void {
    victim.alive = false;
    this.board[victim.square] = null;
    if (victim.command) victim.command.cancelled = true;
    const now = this.clock.now();
    // The capturer reports what it took; the victim reports who took it.
    void this.sendSignal(attacker.color, victim.square, [{ square: victim.square, piece: null }], now,
      { capturedByMe: victim.type });
    const captor: PieceInfo = { id: attacker.id, color: attacker.color, type: attacker.type };
    void this.sendSignal(victim.color, victim.square, [{ square: victim.square, piece: captor }], now,
      { lost: victim, lostCommand: victim.command, captor: captor.type });
    victim.moved.notify();
  }

  private endGame(winner: Color): void {
    this.winner = winner;
    this.log.write(`${colorName(winner)} captures the king and wins`);
    this.stop();
  }

  // ---------------------------------------------------------------- observation

  /**
   * A piece's observation range grows from 0 at `observeSpeed`; each time it reaches
   * a new distance, the squares at that distance are reported to the king. When the
   * whole range has been covered the sweep starts again. Moving resets the range.
   */
  private async observeLoop(piece: Piece): Promise<void> {
    let seenMoveCount = -1;
    let sweepStart = 0;
    while (piece.alive && this.status === 'playing') {
      if (piece.moveCount !== seenMoveCount) {
        seenMoveCount = piece.moveCount;
        sweepStart = piece.arrivedAt;
      } else {
        sweepStart = this.clock.now();
      }
      const origin = piece.square;
      // Schedule every possible ray and check occupancy when its ring is reached.
      const rings = distinctDistances(origin, movementRays(piece.type, piece.color, origin).flat());
      if (rings.length === 0) await piece.moved.wait();

      for (const ring of rings) {
        const wakeAt = sweepStart + this.travelTime(ring, this.config.observeSpeed[piece.type]);
        await Promise.race([this.clock.sleep(wakeAt - this.clock.now()), piece.moved.wait()]);
        if (!piece.alive || this.status !== 'playing' || piece.moveCount !== seenMoveCount) break;
        if (this.clock.now() < wakeAt) continue; // spurious wake-up: should not happen
        const seen = this.visibleSquares(piece).filter((s) => sameDistance(distance(origin, s), ring));
        if (seen.length > 0) void this.sendSignal(piece.color, origin, seen.map((s) => this.snapshot(s)), this.clock.now());
      }
    }
  }

  private snapshot(square: Square): Observation {
    const p = this.board[square];
    return { square, piece: p ? { id: p.id, color: p.color, type: p.type } : null };
  }

  /** An observation travels from `from` to the king, then updates the player's knowledge. */
  private async sendSignal(
    color: Color, from: Square, observations: Observation[], observedAt: number, news: CaptureNews = {},
  ): Promise<void> {
    const king = this.king(color);
    if (!king.alive && (!this.marshal || news.lost !== king)) return;
    await this.clock.sleep(this.travelTime(distance(from, king.square), this.config.signalSpeed));
    if (this.status === 'waiting') return;
    const board = this.knowledge[color];
    const now = this.clock.now();
    for (const o of observations) this.recordObservation(color, o, observedAt, now);
    if (news.capturedByMe) {
      board.capturedByMe.push(news.capturedByMe);
      this.report(color, `Captured enemy ${PIECE_NAMES[news.capturedByMe].toLowerCase()} on ${squareName(from)}.`);
      this.onEvent?.(color, 'capture');
    }
    if (news.lost) {
      news.lost.lossReported = true;
      board.capturedOfMine.push(news.lost.type);
      if (news.captor) {
        this.report(color, `Enemy ${PIECE_NAMES[news.captor].toLowerCase()} captured your ${PIECE_NAMES[news.lost.type].toLowerCase()} on ${squareName(from)}.`);
      }
      if (news.lostCommand) {
        this.reportCommand(news.lostCommand, `${PIECE_NAMES[news.lost.type]} captured at ${squareName(from)}`);
      }
      this.onEvent?.(color, 'capture');
    }
  }

  private report(color: Color, message: string): void {
    this.onReport?.(color, this.clock.now() - this.startedAt, message);
  }

  private reportCommand(cmd: Command, message: string): void {
    this.onCommandStatus?.(cmd.piece.color, cmd.id, this.clock.now() - this.startedAt, message);
  }

  private enemyAt(piece: PieceInfo, square: Square): string {
    return `Enemy ${PIECE_NAMES[piece.type].toLowerCase()} sighted on ${squareName(square)}.`;
  }

  private recordObservation(color: Color, observation: Observation, observedAt: number, receivedAt: number): void {
    const { square, piece } = observation;
    const knowledge = this.knowledge[color];
    const previous = knowledge.cells[square].piece;
    knowledge.observe(square, piece, observedAt, receivedAt);
    if (!this.onReport) return;
    const current = knowledge.cells[square].piece;
    if (previous && previous.id !== current?.id) {
      this.report(color, `Enemy ${PIECE_NAMES[previous.type].toLowerCase()} no longer on ${squareName(square)}.`);
    }
    if (current && (current.id !== previous?.id || current.type !== previous.type)) {
      this.report(color, this.enemyAt(current, square));
    }
  }

  /** Squares around the king and under friendly pieces are always up to date. */
  refreshDirectSight(): void {
    const now = this.clock.now();
    for (const color of ['w', 'b'] as const) {
      for (const s of this.directSquares(color)) {
        this.recordObservation(color, this.snapshot(s), now, now);
      }
    }
  }

  // ---------------------------------------------------------------- views & debug

  /** Everything `color` is allowed to know right now. */
  viewFor(color: Color): PlayerView {
    this.refreshDirectSight();
    const k = this.knowledge[color];
    const now = this.clock.now();
    const pieces: OwnPiece[] = this.pieces
      .filter((p) => p.color === color && (p.alive || !p.lossReported))
      .map((p) => {
        const timers: PieceTimer[] = [];
        const cmd = p.command;
        if (this.status === 'playing' && cmd) {
          if (cmd.timer && cmd.timer.endsAt > now) timers.push(cmd.timer);
          if (cmd.cancelArrivesAt !== null && cmd.cancelArrivesAt > now) {
            timers.push({ kind: 'cancel', endsAt: cmd.cancelArrivesAt });
          }
        }
        if (this.status === 'playing' && p.cooldownUntil > now) {
          timers.push({ kind: 'cooldown', endsAt: p.cooldownUntil });
        }
        return {
          id: p.id, color: p.color, type: p.type, square: p.square, unmoved: p.unmoved,
          target: cmd?.to ?? null,
          promotion: cmd?.promotion ?? null,
          timers,
        };
      });
    return {
      now,
      color,
      status: this.status === 'over' ? 'over' : 'playing',
      winner: this.winner,
      cells: k.snapshot(),
      direct: this.directSquares(color),
      pieces,
      captured: { byMe: [...k.capturedByMe], ofMine: [...k.capturedOfMine] },
      config: cloneConfig(this.config),
    };
  }

  /**
   * Store the true board (with every piece's current target) as it is now. A change
   * that wrote a log line passes that line's time, so jumping to the line shows the change.
   */
  private recordFrame(time = this.clock.now()): void {
    const at = time - this.startedAt;
    const pieces = this.pieces.filter((p) => p.alive)
      .map((p): ReplayFrame['pieces'][number] => [p.id, p.color, p.type, p.square, p.command?.to ?? -1]);
    if (this.frames.at(-1)?.at === at) this.frames.pop();
    this.frames.push({ at, pieces });
  }

  /** The whole game from the god view: the true board after every change, and the log. */
  replay(): GameReplay {
    const end = this.endedAt ?? this.clock.now();
    return {
      duration: Math.max(0, end - this.startedAt),
      winner: this.winner,
      frames: this.frames.map((f) => ({ at: f.at, pieces: f.pieces.map((p) => [...p] as typeof p) })),
      log: this.log.entries.map((e) => ({ at: Math.max(0, e.at - this.startedAt), text: e.message })),
    };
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
        + (cmd ? ` → ${squareName(cmd.to)} #${cmd.id}${cmd.cancelArrivesAt !== null ? ' (cancelling)' : ''}` : '')
        + ` observing for ${((now - p.arrivedAt) / 1000).toFixed(2)}s`);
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
