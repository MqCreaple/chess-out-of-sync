import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../src/engine/clock';
import { Game } from '../src/engine/game';
import { issueMarshalOrder } from '../src/server/marshalOrder';
import { Room } from '../src/server/room';
import { Color, parseSquare } from '../src/shared/board';
import { ServerMessage } from '../src/shared/protocol';
import { makeGame, setup, testConfig } from './helpers';

describe('Marshal orders', () => {
  it('accepts case-insensitive notation and requires disambiguation where needed', () => {
    const { game, s } = makeGame(['wKe1', 'wRa1', 'wRa8', 'wNb1', 'wPb2', 'bKh8', 'bPc3']);
    expect(() => issueMarshalOrder(game, 'w', 'Ra4')).toThrow(/Ambiguous/);
    expect(() => issueMarshalOrder(game, 'w', 'Nxc3')).toThrow(/Use x only/);
    issueMarshalOrder(game, 'w', 'r1A4');
    issueMarshalOrder(game, 'w', 'nC3');
    issueMarshalOrder(game, 'w', 'BXC3');
    issueMarshalOrder(game, 'w', 'CANCEL A1');
    expect(game.pieceById('wRa1')?.command?.cancelArrivesAt).toBe(4000);
    expect(game.pieceById('wNb1')?.command?.to).toBe(s('c3'));
    expect(game.pieceById('wPb2')?.command?.to).toBe(s('c3'));
  });

  it('supports castling, pawn advances with a source and promotion', () => {
    const { game, s } = makeGame(['wKe1', 'wRh1', 'wPb2', 'wPb3', 'wPa7', 'bKh8']);
    expect(() => issueMarshalOrder(game, 'w', 'b4')).toThrow(/Ambiguous/);
    issueMarshalOrder(game, 'w', 'B2-b4');
    issueMarshalOrder(game, 'w', 'A8=q');
    issueMarshalOrder(game, 'w', 'O-O');
    expect(game.pieceById('wPb2')?.command?.to).toBe(s('b4'));
    expect(game.pieceById('wPa7')?.command?.promotion).toBe('Q');
    expect(game.pieceById('wKe1')?.command?.castle?.rookTo).toBe(s('f1'));
  });

  it('uses the room mode for both seats and slows order delivery and movement', async () => {
    const clock = new VirtualClock();
    const config = testConfig({ marshalSlowdown: 5 });
    const room = new Room('123456', clock, config, 'marshal');
    const white: ServerMessage[] = [];
    const black: ServerMessage[] = [];
    room.join({ send: (message) => white.push(message) });
    room.join({ send: (message) => black.push(message) });
    for (const messages of [white, black]) {
      expect(messages.at(-1)).toMatchObject({ t: 'lobby', mode: 'marshal' });
    }

    room.handle('w', { t: 'ready', ready: true });
    room.handle('b', { t: 'ready', ready: true });
    await clock.advanceSeconds(3);
    room.handle('w', { t: 'marshal:order', notation: 'e4' });
    expect(white.at(-1)).toEqual({ t: 'marshal:command', id: 1, at: 0, message: 'Commanding Pawn to e4' });
    expect(room.game!.pieceAt(parseSquare('e2'))?.command?.timer).toEqual({ kind: 'command', endsAt: 8000 });
    await clock.advanceSeconds(9.9);
    expect(room.game!.pieceAt(parseSquare('e2'))?.type).toBe('P');
    await clock.advanceSeconds(0.1);
    expect(room.game!.pieceAt(parseSquare('e3'))?.type).toBe('P');
    await clock.advanceSeconds(5);
    expect(room.game!.pieceAt(parseSquare('e4'))?.type).toBe('P');
    expect(white.filter((message) => message.t === 'marshal:command')).toEqual([
      { t: 'marshal:command', id: 1, at: 0, message: 'Commanding Pawn to e4' },
      { t: 'marshal:command', id: 1, at: 5000, message: 'Pawn moving to e4' },
      { t: 'marshal:command', id: 1, at: 15000, message: 'Pawn arrived at e4' },
    ]);
    expect(black.some((message) => message.t === 'marshal:command')).toBe(false);
    expect(white.some((message) => message.t === 'marshal:report')).toBe(false);
    expect(white.some((message) => message.t === 'sound')).toBe(false);
  });

  it('updates a cancelled command only once the cancellation arrives', async () => {
    const { game, until } = makeGame(['wKe1', 'wRa1', 'bKh8']);
    const updates: string[] = [];
    game.onCommandStatus = (_color, _id, _at, message) => updates.push(message);
    issueMarshalOrder(game, 'w', 'ra8');
    await until(5);
    issueMarshalOrder(game, 'w', 'cancel a2');
    await until(9);
    expect(updates.at(-1)).toBe('Rook moving to a8');
    await until(20);
    expect(updates).toEqual(['Commanding Rook to a8', 'Rook moving to a8', 'Rook stopped at a6']);
  });
});

describe('Marshal reports', () => {
  function start(...position: string[]) {
    const clock = new VirtualClock();
    const game = new Game({ clock, marshal: true, config: testConfig(), setup: setup(...position) });
    const reports: { color: Color; at: number; message: string }[] = [];
    game.onReport = (color, at, message) => reports.push({ color, at, message });
    game.start();
    return { game, clock, reports };
  }

  it('does not report unchanged starting positions', async () => {
    const { game, clock, reports } = start('wKa1', 'wRc4', 'bPh4', 'bRb2', 'bKh8');
    expect(reports).toEqual([]);
    await clock.advanceSeconds(125);
    game.viewFor('w');
    expect(reports).toEqual([]);
  });

  it('reports a sighting after the slowed observation and signal and reports confirmed departures', async () => {
    const { game, clock, reports } = start('wKa1', 'wRc4', 'bPh5', 'bKh8');
    game.issueCommand('b', 'bPh5', parseSquare('h4')); // reaches h4 at 80s
    const sighted = 'Enemy pawn sighted on h4.';
    await clock.advanceSeconds(172); // second sweep sees h4 at 100s, signal takes √13 × 20s
    expect(reports.some((report) => report.color === 'w' && report.message === sighted)).toBe(false);
    await clock.advanceSeconds(0.2);
    expect(reports).toContainEqual({ color: 'w', at: 100_000 + Math.sqrt(13) * 20_000, message: sighted });
    game.issueCommand('b', 'bPh5', parseSquare('h3'));
    await clock.advanceSeconds(200);
    expect(reports).toContainEqual(expect.objectContaining({ color: 'w', message: 'Enemy pawn no longer on h4.' }));
  });

  it('delivers capture reports to each player after their own signal delay', async () => {
    const { game, clock, reports } = start('wKe1', 'wRa1', 'bPa3', 'bKh8');
    game.issueCommand('w', 'wRa1', parseSquare('a4')); // capture at 120s
    const taken = 'Captured enemy pawn on a3.';
    const lost = 'Enemy rook captured your pawn on a3.';
    await clock.advanceSeconds(209);
    expect(reports.some((report) => report.message === taken || report.message === lost)).toBe(false);
    await clock.advanceSeconds(1);
    expect(reports).toContainEqual(expect.objectContaining({ color: 'w', message: taken }));
    expect(reports.some((report) => report.message === lost)).toBe(false);
    await clock.advanceSeconds(83);
    expect(reports).toContainEqual(expect.objectContaining({ color: 'b', message: lost }));
  });
});
