import { describe, expect, it } from 'vitest';
import { parseSquare, PieceInfo } from '../src/shared/board';
import { isSquareAttacked } from '../src/shared/rules';
import { setup } from './helpers';

describe('king attack warning', () => {
  it.each([
    ['an open rook file', ['bRe8'], true],
    ['a friendly blocker on a rook file', ['bRe8', 'wPe3'], false],
    ['an enemy blocker on a rook file', ['bRe8', 'bPe3'], false],
    ['a bishop on an open diagonal', ['bBh4'], true],
    ['a knight behind a blocker', ['bNf3', 'wPe2'], true],
    ['a pawn on a capture diagonal', ['bPd2'], true],
    ['a pawn straight ahead', ['bPe2'], false],
    ['an adjacent enemy king', ['bKf2'], true],
  ] as const)('detects %s from the supplied position', (_name, pieces, attacked) => {
    const position = Array<PieceInfo | null>(64).fill(null);
    for (const piece of setup('wKe1', ...pieces)) position[piece.square] = piece;
    expect(isSquareAttacked(position, parseSquare('e1'), 'w')).toBe(attacked);
  });
});
