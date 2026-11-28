/**
 * Basic chess vocabulary shared by the engine, the server and the browser client.
 *
 * Squares are integers 0..63: `index = rank * 8 + file`, where file 0 is "a" and
 * rank 0 is White's back rank ("1"). So a1 = 0, h1 = 7, a8 = 56, h8 = 63.
 */

export type Color = 'w' | 'b';
export type PieceType = 'K' | 'Q' | 'R' | 'B' | 'N' | 'P';
export type Square = number;

export const PIECE_TYPES: readonly PieceType[] = ['K', 'Q', 'R', 'B', 'N', 'P'];
export const PROMOTION_TYPES: readonly PieceType[] = ['Q', 'R', 'B', 'N'];
export const PIECE_NAMES: Record<PieceType, string> = {
  K: 'King', Q: 'Queen', R: 'Rook', B: 'Bishop', N: 'Knight', P: 'Pawn',
};

/** What can be seen about a piece without knowing its internal state. */
export interface PieceInfo {
  id: string;
  color: Color;
  type: PieceType;
}

export const opponent = (c: Color): Color => (c === 'w' ? 'b' : 'w');
export const colorName = (c: Color): string => (c === 'w' ? 'White' : 'Black');

export const fileOf = (s: Square): number => s % 8;
export const rankOf = (s: Square): number => Math.floor(s / 8);
export const onBoard = (file: number, rank: number): boolean =>
  file >= 0 && file < 8 && rank >= 0 && rank < 8;
export const sq = (file: number, rank: number): Square => rank * 8 + file;

/** "e4" -> 28 */
export function parseSquare(name: string): Square {
  const file = name.charCodeAt(0) - 97;
  const rank = Number(name[1]) - 1;
  if (!onBoard(file, rank) || name.length !== 2) throw new Error(`Bad square: ${name}`);
  return sq(file, rank);
}

/** 28 -> "e4" */
export const squareName = (s: Square): string =>
  String.fromCharCode(97 + fileOf(s)) + String(rankOf(s) + 1);

/** Euclidean distance between square centres, in squares. */
export function distance(a: Square, b: Square): number {
  return Math.hypot(fileOf(a) - fileOf(b), rankOf(a) - rankOf(b));
}

/** +1 for White (moves up the board), -1 for Black. */
export const forward = (c: Color): number => (c === 'w' ? 1 : -1);
/** Rank on which a colour's pawns start. */
export const pawnStartRank = (c: Color): number => (c === 'w' ? 1 : 6);
/** The enemy bottom line, where a colour's pawns promote. */
export const promotionRank = (c: Color): number => (c === 'w' ? 7 : 0);
export const backRank = (c: Color): number => (c === 'w' ? 0 : 7);

/** A piece placed at the start of the game. Ids are stable, e.g. "wP8". */
export interface InitialPiece extends PieceInfo { square: Square }

/** Standard starting position. */
export function initialPosition(): InitialPiece[] {
  const order: PieceType[] = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
  const out: InitialPiece[] = [];
  const add = (color: Color, type: PieceType, square: Square) =>
    out.push({ id: `${color}${type}${out.length}`, color, type, square });
  for (let f = 0; f < 8; f++) {
    add('w', order[f], sq(f, 0));
    add('w', 'P', sq(f, 1));
    add('b', order[f], sq(f, 7));
    add('b', 'P', sq(f, 6));
  }
  return out;
}

/** Unicode glyphs (filled shapes; the client colours them). */
export const GLYPHS: Record<PieceType, string> = {
  K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟︎',
};

/** FEN-like letter: upper case White, lower case Black. */
export const pieceLetter = (p: { color: Color; type: PieceType }): string =>
  p.color === 'w' ? p.type : p.type.toLowerCase();
