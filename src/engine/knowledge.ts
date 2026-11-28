/**
 * What one player believes about the board. It only changes when an observation
 * reaches that player's king (or through direct sight), so it can be stale.
 */
import { Color, InitialPiece, PieceInfo, PieceType, Square } from '../shared/board';
import { KnownCell } from '../shared/protocol';

interface Cell extends KnownCell {
  /** Game time the information was gathered (older news never overwrites newer news). */
  observedAt: number;
}

export class KnowledgeBoard {
  readonly cells: Cell[] = Array.from({ length: 64 }, () => ({ piece: null, refreshedAt: -1, observedAt: -1 }));
  readonly capturedByMe: PieceType[] = [];
  readonly capturedOfMine: PieceType[] = [];
  /** What each friendly piece watches, as last reported (newer reports win). */
  private readonly ranges = new Map<string, { moveCount: number; at: number; squares: Square[] }>();

  /** Both players know the starting position when the game begins. */
  constructor(readonly owner: Color, setup: InitialPiece[], startTime = 0) {
    for (const { id, color, type, square } of setup) {
      if (color !== owner) this.cells[square].piece = { id, color, type };
    }
    for (const cell of this.cells) cell.refreshedAt = cell.observedAt = startTime;
  }

  /**
   * Record what was on `square` at `observedAt`, learned at `receivedAt`.
   * Friendly pieces are stored as empty: their owner tracks them in real time.
   */
  observe(square: Square, piece: PieceInfo | null, observedAt: number, receivedAt: number): void {
    const cell = this.cells[square];
    if (observedAt < cell.observedAt) return;
    cell.piece = piece && piece.color !== this.owner ? { id: piece.id, color: piece.color, type: piece.type } : null;
    cell.observedAt = observedAt;
    cell.refreshedAt = receivedAt;
  }

  /** Record the squares a friendly piece watches; ignores reports older than the stored one. */
  setRange(pieceId: string, moveCount: number, squares: Square[], at: number): void {
    const current = this.ranges.get(pieceId);
    if (current && (current.moveCount > moveCount || (current.moveCount === moveCount && current.at > at))) return;
    this.ranges.set(pieceId, { moveCount, at, squares });
  }

  /** Every square some friendly piece is known to be watching. */
  inRange(): Square[] {
    const all = new Set<Square>();
    for (const r of this.ranges.values()) r.squares.forEach((s) => all.add(s));
    return [...all];
  }

  /** Square-by-square copy for sending to the client. */
  snapshot(): KnownCell[] {
    return this.cells.map(({ piece, refreshedAt }) => ({ piece, refreshedAt }));
  }
}
