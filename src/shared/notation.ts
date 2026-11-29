/**
 * Algebraic notation, written the same way the Marshal console reads it:
 * orders like `Nf3`, `R1d1`, `e4`, `b2-b4`, `exd5`, `a8=Q`, `O-O`, `cancel e4`
 * (x only for pawn captures), and moves on the board in long form: `Ng1-f3`, `e4xd5`.
 */
import { fileOf, PieceType, rankOf, Square, squareName } from './board';

const letter = (type: PieceType) => (type === 'P' ? '' : type);

/**
 * The order a player would type to send a piece from `from` to `to`.
 * `others` are the squares of other pieces of the same type that could also be
 * sent to `to`; the order names just enough of the source square to tell them apart.
 */
export function orderNotation(
  type: PieceType, from: Square, to: Square,
  { promotion = null, castle = false, others = [] }: { promotion?: PieceType | null; castle?: boolean; others?: Square[] } = {},
): string {
  if (castle) return fileOf(to) === 6 ? 'O-O' : 'O-O-O';
  const target = squareName(to);
  const promote = promotion ? `=${promotion}` : '';
  if (type === 'P') {
    if (fileOf(from) !== fileOf(to)) return `${squareName(from)[0]}x${target}${promote}`;
    return `${others.length ? `${squareName(from)}-` : ''}${target}${promote}`;
  }
  return `${type}${disambiguation(from, others)}${target}`;
}

/** Standard rule: the file if that is enough, else the rank, else the whole square. */
function disambiguation(from: Square, others: Square[]): string {
  if (others.length === 0) return '';
  if (others.every((s) => fileOf(s) !== fileOf(from))) return squareName(from)[0];
  if (others.every((s) => rankOf(s) !== rankOf(from))) return squareName(from)[1];
  return squareName(from);
}

/** The cancel order for the piece standing on `square`. */
export const cancelNotation = (square: Square) => `cancel ${squareName(square)}`;

/** One step on the board in long algebraic form: `Ng1-f3`, `Nf3xe5`, `e7-e8=Q`. */
export function stepNotation(
  type: PieceType, from: Square, to: Square, { capture = false, promotion = null }: { capture?: boolean; promotion?: PieceType | null } = {},
): string {
  return `${letter(type)}${squareName(from)}${capture ? 'x' : '-'}${squareName(to)}${promotion ? `=${promotion}` : ''}`;
}

/** A piece by its letter and square: `Ng1`, `e2` (pawns have no letter). */
export const pieceNotation = (type: PieceType, square: Square) => `${letter(type)}${squareName(square)}`;
