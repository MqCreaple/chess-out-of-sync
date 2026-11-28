/**
 * Geometry of chess movement, defined once and reused for:
 *  - validating commands (moves are checked "as if no other pieces are on the board"),
 *  - highlighting targets in the UI,
 *  - building movement trajectories,
 *  - deciding which squares a piece observes.
 */
import {
  backRank, Color, fileOf, forward, onBoard, pawnStartRank, PieceType, promotionRank,
  rankOf, sq, Square,
} from './board';

type Dir = readonly [number, number];

const ORTHOGONAL: Dir[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGONAL: Dir[] = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const KNIGHT: Dir[] = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];

/** Directions and maximum number of steps along each direction. Pawns are special-cased. */
const PATTERNS: Record<Exclude<PieceType, 'P'>, { dirs: Dir[]; maxSteps: number }> = {
  K: { dirs: [...ORTHOGONAL, ...DIAGONAL], maxSteps: 1 },
  Q: { dirs: [...ORTHOGONAL, ...DIAGONAL], maxSteps: 7 },
  R: { dirs: ORTHOGONAL, maxSteps: 7 },
  B: { dirs: DIAGONAL, maxSteps: 7 },
  N: { dirs: KNIGHT, maxSteps: 1 },
};

function ray(from: Square, [df, dr]: Dir, maxSteps: number): Square[] {
  const out: Square[] = [];
  for (let i = 1; i <= maxSteps; i++) {
    const f = fileOf(from) + df * i;
    const r = rankOf(from) + dr * i;
    if (!onBoard(f, r)) break;
    out.push(sq(f, r));
  }
  return out;
}

/** The two squares diagonally in front of a pawn (where it captures). */
export function pawnCaptureSquares(color: Color, from: Square): Square[] {
  return ([-1, 1] as const).flatMap((df) => ray(from, [df, forward(color)], 1));
}

/** Squares straight in front of a pawn: one, or two from its starting rank. */
function pawnPushRay(color: Color, from: Square): Square[] {
  return ray(from, [0, forward(color)], rankOf(from) === pawnStartRank(color) ? 2 : 1);
}

/**
 * Rays a piece can move along, ignoring all other pieces. Each ray is ordered
 * outward from `from`, so the first occupied square on a ray blocks the rest.
 */
export function movementRays(type: PieceType, color: Color, from: Square): Square[][] {
  if (type === 'P') {
    return [pawnPushRay(color, from), ...pawnCaptureSquares(color, from).map((s) => [s])];
  }
  const { dirs, maxSteps } = PATTERNS[type];
  return dirs.map((d) => ray(from, d, maxSteps)).filter((r) => r.length > 0);
}

/**
 * Rays a piece keeps watching with its expanding observation.
 * A piece observes the squares it can move to, except that the diagonals in front
 * of a pawn only report when an enemy arrives there (handled by the engine).
 */
export function observationRays(type: PieceType, color: Color, from: Square): Square[][] {
  return type === 'P' ? [pawnPushRay(color, from)] : movementRays(type, color, from);
}

/**
 * Castling: which rook moves where when the king goes to `kingTo`, and the
 * squares between king and rook that must be empty.
 */
export interface CastlingMove {
  kingFrom: Square; kingTo: Square; rookFrom: Square; rookTo: Square; between: Square[];
}

export function castlingMoves(color: Color): CastlingMove[] {
  const r = backRank(color);
  return [
    { kingFrom: sq(4, r), kingTo: sq(6, r), rookFrom: sq(7, r), rookTo: sq(5, r), between: [sq(5, r), sq(6, r)] },
    { kingFrom: sq(4, r), kingTo: sq(2, r), rookFrom: sq(0, r), rookTo: sq(3, r), between: [sq(1, r), sq(2, r), sq(3, r)] },
  ];
}

/**
 * Standard castling conditions: the king has never moved, the rook is on its
 * original square, has never moved and has no order, and every square between
 * them is empty. `looksOccupied` decides emptiness from what the player knows.
 */
export function availableCastling(
  king: { type: PieceType; color: Color; square: Square; unmoved: boolean },
  rookReady: (s: Square) => boolean,
  looksOccupied: (s: Square) => boolean,
): CastlingMove[] {
  if (king.type !== 'K' || !king.unmoved) return [];
  return castlingMoves(king.color).filter((c) =>
    king.square === c.kingFrom && rookReady(c.rookFrom) && !c.between.some(looksOccupied));
}

/**
 * All squares a piece may be commanded to. Paths are not checked for blockers
 * (a rook may be sent past a piece and is held up on the way), but normal chess
 * rules still apply:
 *  - `castling` lists the castling moves still available to this king,
 *  - a pawn may only be sent diagonally to capture, i.e. where `knownEnemy`
 *    says the player believes an enemy piece stands.
 */
export function commandTargets(
  type: PieceType, color: Color, from: Square,
  { castling = [], knownEnemy = () => false }: { castling?: CastlingMove[]; knownEnemy?: (s: Square) => boolean } = {},
): Square[] {
  if (type === 'P') {
    return [...pawnPushRay(color, from), ...pawnCaptureSquares(color, from).filter(knownEnemy)];
  }
  const targets = movementRays(type, color, from).flat();
  if (type === 'K') targets.push(...castling.filter((c) => c.kingFrom === from).map((c) => c.kingTo));
  return targets;
}

/** True when a pawn moving to `to` must name the piece it promotes into. */
export const needsPromotion = (type: PieceType, color: Color, to: Square): boolean =>
  type === 'P' && rankOf(to) === promotionRank(color);

/**
 * Squares a piece passes through, excluding the start and including the end.
 * Straight paths step through edge-sharing squares, diagonal paths through
 * vertex-sharing squares. Knights have no trajectory: they land directly.
 */
export function trajectory(type: PieceType, from: Square, to: Square): Square[] {
  if (type === 'N') return [to];
  const df = Math.sign(fileOf(to) - fileOf(from));
  const dr = Math.sign(rankOf(to) - rankOf(from));
  const steps = Math.max(Math.abs(fileOf(to) - fileOf(from)), Math.abs(rankOf(to) - rankOf(from)));
  return ray(from, [df, dr], steps);
}
