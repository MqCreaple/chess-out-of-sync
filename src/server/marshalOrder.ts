import { backRank, Color, fileOf, parseSquare, PieceType, Square, squareName, sq } from '../shared/board';
import { Game } from '../engine/game';
import { needsPromotion } from '../shared/rules';

interface Move {
  type: PieceType;
  from: string;
  to: Square;
  promotion?: PieceType;
  pawnCapture?: boolean;
}

function parseMove(notation: string, color: Color): Move {
  if (/^[o0]-[o0](?:-[o0])?$/.test(notation)) {
    const rank = backRank(color);
    return { type: 'K', from: squareName(sq(4, rank)), to: sq(notation.length === 3 ? 6 : 2, rank) };
  }
  const piece = /^([kqrbn])([a-h]?[1-8]?)([a-h][1-8])$/.exec(notation);
  if (piece) {
    return { type: piece[1].toUpperCase() as PieceType, from: piece[2], to: parseSquare(piece[3]) };
  }
  const capture = /^([a-h][1-8]?)x([a-h][1-8])(?:=?([qrbn]))?$/.exec(notation);
  const pawn = capture ?? /^(?:([a-h][1-8])-)?([a-h][1-8])(?:=?([qrbn]))?$/.exec(notation);
  if (!pawn) throw new Error('Use algebraic notation such as Nf3, R1d1, e4 or exd5. Use x only for pawn captures.');
  return {
    type: 'P', from: pawn[1] ?? '', to: parseSquare(pawn[2]), pawnCapture: !!capture,
    promotion: pawn[3]?.toUpperCase() as PieceType | undefined,
  };
}

export function issueMarshalOrder(game: Game, color: Color, input: string): void {
  if (game.status !== 'playing') throw new Error('The game is not running');
  if (typeof input !== 'string' || input.length > 40) throw new Error('Enter a valid chess order.');
  const notation = input.trim().toLowerCase();
  const pieces = game.pieces.filter((piece) => piece.color === color && !piece.lossReported);
  const cancel = /^cancel\s+([a-h][1-8])$/.exec(notation);
  if (cancel) {
    const square = parseSquare(cancel[1]);
    const piece = pieces.find((candidate) => candidate.square === square && candidate.command);
    if (!piece) throw new Error(`No order to cancel on ${cancel[1]}.`);
    game.cancelCommand(color, piece.id);
    return;
  }

  const move = parseMove(notation, color);
  const candidates = pieces.filter((piece) => {
    if (piece.type !== move.type || !game.legalTargets(piece).includes(move.to)) return false;
    const square = squareName(piece.square);
    if (move.from.length === 2 && square !== move.from) return false;
    if (move.from.length === 1 && !square.includes(move.from)) return false;
    return move.type !== 'P' || move.pawnCapture === (fileOf(piece.square) !== fileOf(move.to));
  });
  if (candidates.length === 0) throw new Error(`No matching piece can be ordered to ${squareName(move.to)}.`);
  if (candidates.length > 1) throw new Error('Ambiguous order. Include the source file, rank or full square.');
  const [piece] = candidates;
  if (move.promotion && !needsPromotion(piece.type, color, move.to)) throw new Error('Promotion requires a pawn on the last rank.');
  game.issueCommand(color, piece.id, move.to, move.promotion);
}
