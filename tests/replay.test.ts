/** The game log in algebraic notation, and the god-view replay of a finished game. */
import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../src/engine/clock';
import { issueMarshalOrder } from '../src/server/marshalOrder';
import { Room } from '../src/server/room';
import { ServerMessage } from '../src/shared/protocol';
import { orderNotation, stepNotation } from '../src/shared/notation';
import { parseSquare as p } from '../src/shared/board';
import { makeGame, testConfig } from './helpers';

const messages = (lines: string[]) => lines.map((l) => l.replace(/^\[\s*[\d.]+s\] /, ''));

describe('notation', () => {
  it('writes orders the way the Marshal console reads them', () => {
    expect(orderNotation('N', p('g1'), p('f3'))).toBe('Nf3');
    expect(orderNotation('R', p('a1'), p('d1'), { others: [p('h1')] })).toBe('Rad1');
    expect(orderNotation('R', p('a1'), p('a4'), { others: [p('a8')] })).toBe('R1a4');
    expect(orderNotation('Q', p('d1'), p('e2'), { others: [p('d3'), p('f1')] })).toBe('Qd1e2');
    expect(orderNotation('P', p('e2'), p('e4'))).toBe('e4');
    expect(orderNotation('P', p('b2'), p('b4'), { others: [p('b3')] })).toBe('b2-b4');
    expect(orderNotation('P', p('e4'), p('d5'))).toBe('exd5');
    expect(orderNotation('P', p('b7'), p('a8'), { promotion: 'Q' })).toBe('bxa8=Q');
    expect(orderNotation('K', p('e1'), p('g1'), { castle: true })).toBe('O-O');
    expect(orderNotation('K', p('e8'), p('c8'), { castle: true })).toBe('O-O-O');
  });

  it('writes steps on the board in long form', () => {
    expect(stepNotation('N', p('g1'), p('f3'))).toBe('Ng1-f3');
    expect(stepNotation('P', p('e4'), p('d5'), { capture: true })).toBe('e4xd5');
    expect(stepNotation('P', p('e7'), p('e8'), { promotion: 'Q' })).toBe('e7-e8=Q');
  });
});

describe('game log', () => {
  it('logs orders, steps and captures in algebraic notation', async () => {
    const { game, s, until } = makeGame(['wKe1', 'wNg1', 'wPe4', 'bKe8', 'bPd5']);
    game.issueCommand('w', 'wNg1', s('f3'));
    game.issueCommand('w', 'wPe4', s('d5'));
    await until(10);
    const log = messages(game.log.lines);
    expect(log).toContain('White orders Nf3 [#1]');
    expect(log).toContain('White orders exd5 [#2]');
    expect(log).toContain('Order #1 Nf3 reaches White Ng1');
    expect(log).toContain('White Ng1-f3');
    expect(log).toContain('White e4xd5, capturing Black pawn');
  });

  it('logs castling and cancels as orders', async () => {
    const { game, s, until } = makeGame(['wKe1', 'wRh1', 'wRa1', 'bKe8']);
    game.issueCommand('w', 'wKe1', s('g1'));
    game.issueCommand('w', 'wRa1', s('a4'));
    game.cancelCommand('w', 'wRa1');
    await until(10);
    const log = messages(game.log.lines);
    expect(log).toContain('White orders O-O [#1]');
    expect(log).toContain('White orders Ra4 [#2]');
    expect(log).toContain('White orders cancel a1 [#2 Ra4]');
    expect(log).toContain('White Rh1-f1 (castling)');
  });

  it('every logged order is accepted by the Marshal console and means the same move', () => {
    const tokens = ['wKe1', 'wRa1', 'wRh1', 'wRa8', 'wPb2', 'wPb3', 'wPc4', 'bKh8', 'bPd5'];
    const orders: Array<[string, string]> = [['wRa1', 'd1'], ['wRa8', 'a4'], ['wPb2', 'b4'], ['wPc4', 'd5']];
    for (const [id, to] of orders) {
      const { game, s } = makeGame(tokens);
      const notation = game.issueCommand('w', id, s(to)).notation;
      const fresh = makeGame(tokens).game;
      issueMarshalOrder(fresh, 'w', notation);
      expect(fresh.pieceById(id)?.command?.to, notation).toBe(s(to));
    }
  });
});

describe('god-view replay', () => {
  it('records the true board after every change, with targets', async () => {
    const { game, s, until } = makeGame(['wKe1', 'wRa1', 'bKe8', 'bPa3']);
    game.issueCommand('w', 'wRa1', s('a3')); // command √(16) = 4s, then two steps: a2 at 5, a3 at 6
    await until(10);
    game.stop();
    const replay = game.replay();
    const rookAt = (at: number) => {
      const frame = [...replay.frames].reverse().find((f) => f.at <= at)!;
      return frame.pieces.find((piece) => piece[0] === 'wRa1');
    };
    expect(rookAt(0)).toEqual(['wRa1', 'w', 'R', s('a1'), s('a3')]);
    expect(rookAt(5500)?.[3]).toBe(s('a2'));
    expect(rookAt(6500)).toEqual(['wRa1', 'w', 'R', s('a3'), -1]);
    const pawnAt = (at: number) => [...replay.frames].reverse().find((f) => f.at <= at)!.pieces.some((x) => x[0] === 'bPa3');
    expect(pawnAt(5500)).toBe(true);
    expect(pawnAt(6500)).toBe(false);
    expect(replay.duration).toBeCloseTo(10_000, 1);
    expect(replay.log.find((l) => l.text === 'White Ra2xa3, capturing Black pawn')?.at).toBeCloseTo(6000);
  });

  it('is sent only once the game is over, and the lobby says when it is available', async () => {
    const clock = new VirtualClock();
    const room = new Room('123456', clock, testConfig());
    const white: ServerMessage[] = [];
    room.join({ send: (m) => white.push(m) });
    room.join({ send: () => {} });
    room.handle('w', { t: 'ready', ready: true });
    room.handle('b', { t: 'ready', ready: true });
    await clock.advanceSeconds(3);
    room.handle('w', { t: 'replay' });
    expect(white.at(-1)).toEqual({ t: 'error', message: 'The game can be reviewed once it is over.' });
    room.leave('b'); // the game stops
    const lobby = white.filter((m) => m.t === 'lobby').at(-1);
    expect(lobby && lobby.t === 'lobby' && lobby.review).toBe(true);
    room.handle('w', { t: 'replay' });
    const reply = white.at(-1);
    expect(reply?.t).toBe('replay');
    if (reply?.t === 'replay') {
      expect(reply.replay.frames[0].pieces).toHaveLength(32);
      expect(reply.replay.log[0]).toEqual({ at: 0, text: 'Game started' });
    }
  });
});

describe('review window helpers', () => {
  it('finds the frame or log line in effect at a moment, and formats times', async () => {
    const { formatTime, lastAtOrBefore, godView } = await import('../src/client/replayViewer');
    const items = [{ at: 0 }, { at: 1000 }, { at: 1000 }, { at: 2500 }];
    expect(lastAtOrBefore(items, -1)).toBe(-1);
    expect(lastAtOrBefore(items, 999)).toBe(0);
    expect(lastAtOrBefore(items, 1000)).toBe(2);
    expect(lastAtOrBefore(items, 9999)).toBe(3);
    expect(formatTime(65_349)).toBe('1:05.3');
    const view = godView({ at: 0, pieces: [['wKe1', 'w', 'K', 4, -1], ['bQd8', 'b', 'Q', 59, 3]] }, 'b', 500);
    expect(view.pieces.map((x) => [x.color, x.target])).toEqual([['w', null], ['b', 3]]);
    expect(view.direct).toHaveLength(64);
  });
});
