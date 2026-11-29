/**
 * Rules 1 (async movement) and 3.1 (commands). Unless overridden, every piece moves at
 * 1 square/s and commands travel at 1 square/s (see testConfig), so expected times are
 * simply sums of distances.
 */
import { describe, expect, it } from 'vitest';
import { makeGame, testConfig } from './helpers';

describe('movement takes time', () => {
  it('a piece leaves its square only when the step time has passed', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'bKe8']);
    game.issueCommand('w', 'wKe1', s('e2')); // the king orders itself: no delay
    await until(0.999);
    expect(at('wKe1')).toBe('e1');
    await until(1.0);
    expect(at('wKe1')).toBe('e2');
  });

  it('time is proportional to the length of the move', async () => {
    const config = testConfig();
    config.moveSpeed.R = 2;
    config.observeSpeed.R = 4;
    const { game, at, s, until } = makeGame(['wKb1', 'wRa1', 'bKh8'], config);
    game.issueCommand('w', 'wRa1', s('a5')); // command needs 1s (king b1 → a1)
    const timers = () => game.viewFor('w').pieces.find((p) => p.id === 'wRa1')!.timers;
    expect(timers()).toEqual([{ kind: 'command', endsAt: 1000 }]);
    expect(game.viewFor('b').pieces.every((p) => p.timers.length === 0)).toBe(true);
    await until(1.49);
    expect(at('wRa1')).toBe('a1');
    expect(timers()).toEqual([{ kind: 'step', endsAt: 1500 }]);
    await until(1.5);
    expect(at('wRa1')).toBe('a2');
    expect(timers()).toEqual([{ kind: 'step', endsAt: 2000 }]);
    await until(2.99);
    expect(at('wRa1')).toBe('a4');
    await until(3.0);
    expect(at('wRa1')).toBe('a5');
    expect(game.pieceById('wRa1')!.command).toBeNull();
    expect(timers()).toEqual([]);
  });

  it('different piece types move at different speeds', async () => {
    const config = testConfig();
    config.moveSpeed.Q = 2;
    config.observeSpeed.Q = 4;
    const { game, at, s, until } = makeGame(['wKe1', 'wQd1', 'wRf1', 'bKh8'], config);
    game.issueCommand('w', 'wQd1', s('d3'));
    game.issueCommand('w', 'wRf1', s('f3'));
    await until(2.0); // 1s command + 2 squares at 2 sq/s
    expect(at('wQd1')).toBe('d3');
    expect(at('wRf1')).toBe('f2');
    await until(3.0); // 1s command + 2 squares at 1 sq/s
    expect(at('wRf1')).toBe('f3');
  });
});

describe('trajectories', () => {
  it('diagonal moves pass through vertex-sharing squares, each step √2 long', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wBc1', 'bKh8']);
    game.issueCommand('w', 'wBc1', s('e3')); // command: 2s
    await until(2 + Math.SQRT2 - 0.001);
    expect(at('wBc1')).toBe('c1');
    await until(2 + Math.SQRT2);
    expect(at('wBc1')).toBe('d2');
    await until(2 + 2 * Math.SQRT2);
    expect(at('wBc1')).toBe('e3');
  });

  it('straight moves pass through every edge-sharing square', async () => {
    const { game, at, s, until } = makeGame(['wKh1', 'wRa1', 'bKh8']);
    const visited: string[] = [];
    game.issueCommand('w', 'wRa1', s('d1'));
    for (let t = 7; t <= 11; t += 0.25) {
      await until(t);
      if (visited.at(-1) !== at('wRa1')) visited.push(at('wRa1'));
    }
    expect(visited).toEqual(['a1', 'b1', 'c1', 'd1']);
  });

  it('knights have no trajectory: they wait, then land, jumping over anything', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wNg1', 'wPf2', 'wPg2', 'wPh2', 'bKh8']);
    game.issueCommand('w', 'wNg1', s('f3')); // command 2s, jump √5 s
    await until(2 + Math.sqrt(5) - 0.001);
    expect(at('wNg1')).toBe('g1');
    await until(2 + Math.sqrt(5));
    expect(at('wNg1')).toBe('f3');
  });
});

describe('occupied squares', () => {
  it('a piece can be ordered to a friendly-occupied square and waits for it to clear', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRa1', 'wNa3', 'bKh8']);
    game.issueCommand('w', 'wRa1', s('a3')); // arrives at 4s, enters a2 at 5s
    await until(6);
    game.issueCommand('w', 'wNa3', s('b5')); // arrives at 6 + √20, lands √5 later
    const knightGone = 6 + Math.sqrt(20) + Math.sqrt(5);
    await until(knightGone - 0.01);
    expect(at('wRa1')).toBe('a2'); // held up in its original square
    expect(game.viewFor('w').pieces.find((p) => p.id === 'wRa1')!.timers).toEqual([]);
    expect(at('wNa3')).toBe('a3');
    await until(knightGone);
    expect(at('wNa3')).toBe('b5');
    expect(at('wRa1')).toBe('a3'); // enters as soon as the square is free
    expect(game.pieceById('wRa1')!.command).toBeNull();
  });

  it('a piece may be commanded past an obstruction and walks up to it', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRa1', 'wPa4', 'bKh8']);
    expect(() => game.issueCommand('w', 'wRa1', s('a8'))).not.toThrow();
    await until(30);
    expect(at('wRa1')).toBe('a3');
    expect(game.pieceById('wRa1')!.command).not.toBeNull(); // still waiting
  });

  it('continues the same order after capturing enemies on intermediate squares', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRa1', 'bPa5', 'bNa7', 'bKh8']);
    game.issueCommand('w', 'wRa1', s('a8'));
    await until(8); // 4s command + 4 steps
    expect(at('wRa1')).toBe('a5');
    expect(game.pieceById('bPa5')!.alive).toBe(false);
    expect(game.pieceById('wRa1')!.command?.to).toBe(s('a8'));
    await until(10);
    expect(at('wRa1')).toBe('a7');
    expect(game.pieceById('bNa7')!.alive).toBe(false);
    await until(11);
    expect(at('wRa1')).toBe('a8');
    expect(game.pieceById('wRa1')!.command).toBeNull();
  });
});

describe('pawns', () => {
  it('advance two squares from the start rank but cannot capture straight ahead', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wPd2', 'bPd4', 'bKh8']);
    game.issueCommand('w', 'wPd2', s('d4'));
    await until(10);
    expect(at('wPd2')).toBe('d3');
    expect(game.pieceById('bPd4')!.alive).toBe(true);
  });

  it.each([
    ['empty', []],
    ['occupied by a friendly piece', ['wBc3']],
  ] as const)('accepts a visible diagonal order when the square is %s', async (_label, extraPieces) => {
    const { game, at, s, until } = makeGame(['wKb2', 'wPd2', 'bNe3', 'bKh8', ...extraPieces]);
    expect(game.viewFor('w').direct).toContain(s('c3'));
    const targets = game.legalTargets(game.pieceById('wPd2')!);
    expect(targets).toEqual(expect.arrayContaining([s('c3'), s('d3'), s('d4'), s('e3')]));
    const cmd = game.issueCommand('w', 'wPd2', s('c3'));
    expect(cmd.timer?.kind).toBe('command');
    await until(2.001);
    expect(at('wPd2')).toBe('d2');
    expect(game.pieceById('wPd2')?.command).toBeNull();
  });

  it('offers only the on-board forward diagonal for a pawn at the edge', () => {
    const { game, s } = makeGame(['wKe1', 'bKe8', 'bPa7']);
    expect(game.legalTargets(game.pieceById('bPa7')!)).toEqual([s('a6'), s('a5'), s('b6')]);
    expect(() => game.issueCommand('b', 'bPa7', s('b8'))).toThrow();
  });

  it('captures diagonally', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wPd2', 'bNe3', 'bKh8']);
    game.issueCommand('w', 'wPd2', s('e3'));
    await until(10);
    expect(at('wPd2')).toBe('e3');
    expect(game.pieceById('bNe3')!.alive).toBe(false);
  });

  it('stop if the enemy has left the diagonal square by the time they get there', async () => {
    const config = testConfig();
    config.moveSpeed.P = 0.25; // one step takes 4s
    const { game, at, s, until } = makeGame(['wKe1', 'wPd2', 'bNe3', 'bKf4'], config);
    game.issueCommand('w', 'wPd2', s('e3')); // reaches e3 at √2 + √2·4 ≈ 7.1s
    game.issueCommand('b', 'bNe3', s('g2')); // knight leaves at √2 + √5 ≈ 3.65s
    await until(10);
    expect(at('bNe3')).toBe('g2');
    expect(at('wPd2')).toBe('d2'); // nothing to capture: the pawn stays
    expect(game.pieceById('wPd2')!.command).toBeNull();
  });

  it('allows a diagonal order into fog and stops before moving if the square is empty', async () => {
    const { game, at, s, until } = makeGame(['wKa1', 'wPd4', 'bKh8'], testConfig({ fogSeconds: 0.5 }));
    await until(0.5);
    const cmd = game.issueCommand('w', 'wPd4', s('c5'));
    expect(cmd.timer?.kind).toBe('command');
    await until(0.5 + Math.hypot(3, 3) + 0.001);
    expect(at('wPd4')).toBe('d4');
    expect(cmd.timer).toBeNull();
    expect(game.pieceById('wPd4')?.command).toBeNull();
  });

  it('captures into fog if an enemy is there when the order reaches the pawn', async () => {
    const { game, at, known, s, until } = makeGame(['wKa1', 'wPd4', 'bNg6', 'bKh8'], testConfig({ fogSeconds: 0.5 }));
    game.issueCommand('b', 'bNg6', s('e5'));
    await until(0.5);
    expect(known('w', 'e5').piece).toBeNull();
    const cmd = game.issueCommand('w', 'wPd4', s('e5'));
    const deliveredAt = 0.5 + Math.hypot(3, 3);
    await until(deliveredAt + 0.001);
    expect(cmd.timer?.kind).toBe('step');
    await until(deliveredAt + Math.SQRT2 + 0.001);
    expect(at('wPd4')).toBe('e5');
    expect(game.pieceById('bNg6')?.alive).toBe(false);
  });

  it('reject moves that break normal pawn rules', () => {
    const { game, s } = makeGame(['wKe1', 'wPd3', 'bKh8']);
    expect(() => game.issueCommand('w', 'wPd3', s('d5'))).toThrow(); // double step off start rank
    expect(() => game.issueCommand('w', 'wPd3', s('d2'))).toThrow(); // backwards
  });

  it('promotion needs a piece type and happens on arrival', async () => {
    const { game, s, until } = makeGame(['wKe1', 'wPa7', 'bKh8']);
    expect(() => game.issueCommand('w', 'wPa7', s('a8'))).toThrow(/promote/);
    expect(() => game.issueCommand('w', 'wPa7', s('a8'), 'K')).toThrow(/promote/);
    game.issueCommand('w', 'wPa7', s('a8'), 'N');
    await until(Math.hypot(4, 6) + 1);
    const piece = game.pieceById('wPa7')!;
    expect(piece.type).toBe('N');
    expect(game.legalTargets(piece).length).toBeGreaterThan(0);
  });
});

describe('commands', () => {
  it('travel from the king at a speed proportional to Euclidean distance', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wNa3', 'bKh8']);
    game.issueCommand('w', 'wNa3', s('b5'));
    const arrival = Math.hypot(4, 2) + Math.sqrt(5); // √20 to reach, √5 to jump
    await until(arrival - 0.001);
    expect(at('wNa3')).toBe('a3');
    await until(arrival);
    expect(at('wNa3')).toBe('b5');
  });

  it('must follow chess movement rules', () => {
    const { game, s } = makeGame(['wKe1', 'wRa1', 'bKh8']);
    expect(() => game.issueCommand('w', 'wRa1', s('b2'))).toThrow();
    expect(() => game.issueCommand('b', 'wRa1', s('a2'))).toThrow(/Not your piece/);
    game.issueCommand('w', 'wRa1', s('a2'));
    expect(() => game.issueCommand('w', 'wRa1', s('a3'))).toThrow(/already has a target/);
  });

  it('cancelling stops the piece where it is once the cancel arrives', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRa1', 'bKh8']);
    game.issueCommand('w', 'wRa1', s('a8')); // a2@5s a3@6s ... a6@9s a7@10s
    await until(5.5);
    game.cancelCommand('w', 'wRa1'); // sent from a2: arrives after √17 ≈ 4.12s → 9.62s
    const rook = () => game.viewFor('w').pieces.find((p) => p.id === 'wRa1')!;
    expect(rook().target).toBe(s('a8'));
    expect(rook().timers).toEqual([
      { kind: 'step', endsAt: 6000 },
      { kind: 'cancel', endsAt: 5500 + Math.sqrt(17) * 1000 },
    ]);
    expect(() => game.issueCommand('w', 'wRa1', s('a7'))).toThrow(/already has a target/);
    await until(9.6);
    expect(at('wRa1')).toBe('a6');
    expect(rook().target).toBe(s('a8'));
    await until(9.7);
    expect(rook().target).toBeNull();
    expect(rook().timers).toEqual([]);
    await until(30);
    expect(at('wRa1')).toBe('a6');
    expect(game.pieceById('wRa1')!.command).toBeNull();
  });

  it('can cancel a travelling command before the piece takes its first step', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRa1', 'bKh8']);
    game.issueCommand('w', 'wRa1', s('a8'));
    await until(1);
    game.cancelCommand('w', 'wRa1');
    await until(30);
    expect(at('wRa1')).toBe('a1');
  });

  it('castling moves the king two squares and then the rook beside it', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRh1', 'wRa1', 'bKe8']);
    game.issueCommand('w', 'wKe1', s('g1'));
    await until(2);
    expect(at('wKe1')).toBe('g1');
    expect(at('wRh1')).toBe('f1');
    expect(game.availableCastling(game.king('w'))).toEqual([]);
  });

  it('castling needs every square between king and rook to be empty', () => {
    const { game, s } = makeGame(['wKe1', 'wRa1', 'wNb1', 'wRh1', 'wBf1', 'bKe8']);
    const king = game.king('w');
    expect(game.legalTargets(king)).not.toContain(s('c1')); // knight on b1
    expect(game.legalTargets(king)).not.toContain(s('g1')); // bishop on f1
    expect(() => game.issueCommand('w', 'wKe1', s('g1'))).toThrow();
    expect(() => game.issueCommand('w', 'wKe1', s('c1'))).toThrow();
  });

  it('castling is refused when a known enemy piece stands between', () => {
    const { game, s } = makeGame(['wKe1', 'wRh1', 'bNg1', 'bKe8']);
    expect(() => game.issueCommand('w', 'wKe1', s('g1'))).toThrow();
  });

  it('castling is refused when the rook has moved', async () => {
    const { game, s, until } = makeGame(['wKe1', 'wRh1', 'bKe8']);
    game.issueCommand('w', 'wRh1', s('h2'));
    await until(5);
    game.issueCommand('w', 'wRh1', s('h1')); // back home, but it has moved
    await until(10);
    expect(game.legalTargets(game.king('w'))).not.toContain(s('g1'));
  });

  it('castling fails on arrival if an unseen piece is actually in the way', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRh1', 'bKe8', 'bNa8']);
    // A black knight really stands on g1, but White has not seen it.
    const knight = game.pieceById('bNa8')!;
    game.board[knight.square] = null;
    knight.square = s('g1');
    game.board[s('g1')] = knight;
    game.issueCommand('w', 'wKe1', s('g1'));
    await until(5);
    expect(at('wKe1')).toBe('e1');
    expect(at('wRh1')).toBe('h1');
    expect(game.pieceById('wKe1')!.command).toBeNull();
  });

  it('capturing the king ends the game', async () => {
    const { game, at, s, until } = makeGame(['wKe1', 'wRe2', 'bKe6']);
    game.issueCommand('w', 'wRe2', s('e8'));
    await until(5);
    expect(game.status).toBe('over');
    expect(game.winner).toBe('w');
    expect(at('wRe2')).toBe('e6');
    expect(game.pieceById('wRe2')!.command).toBeNull();
    await until(7);
    expect(at('wRe2')).toBe('e6');
    expect(() => game.issueCommand('b', 'bKe6', s('d6'))).toThrow();
  });
});
