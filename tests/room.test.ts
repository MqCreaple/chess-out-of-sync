/** Rule 4.5: two players with the same code, both ready → 3-second countdown → game. */
import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../src/engine/clock';
import { ServerMessage } from '../src/shared/protocol';
import { parseSquare } from '../src/shared/board';
import { Room } from '../src/server/room';
import { testConfig } from './helpers';

function peer() {
  const inbox: ServerMessage[] = [];
  return { inbox, send: (m: ServerMessage) => inbox.push(m) };
}

describe('room lobby', () => {
  it('seats two players and refuses a third', () => {
    const room = new Room('ABC', new VirtualClock());
    expect(room.join(peer())).toBe('w');
    expect(room.join(peer())).toBe('b');
    expect(room.join(peer())).toBeNull();
  });

  it('starts the game 3 seconds after both players are ready', async () => {
    const clock = new VirtualClock();
    const config = testConfig({ timerCircleSeconds: 3 });
    const room = new Room('123456', clock, config);
    const white = peer();
    const black = peer();
    room.join(white);
    room.join(black);
    room.handle('w', { t: 'ready', ready: true });
    await clock.advanceSeconds(5);
    expect(room.phase).toBe('waiting'); // only one player ready

    room.handle('b', { t: 'ready', ready: true });
    expect(room.phase).toBe('countdown');
    await clock.advanceSeconds(2.9);
    expect(room.game).toBeNull();
    await clock.advanceSeconds(0.1);
    expect(room.phase).toBe('playing');
    expect(room.game?.status).toBe('playing');
    for (const player of [white, black]) {
      expect(player.inbox.at(-1)).toMatchObject({ t: 'view', view: { config } });
    }
    const counts = white.inbox.filter((m) => m.t === 'countdown').map((m) => (m as { seconds: number }).seconds);
    expect(counts).toEqual([3, 2, 1]);
  });

  it('aborts the countdown when a player leaves', async () => {
    const clock = new VirtualClock();
    const room = new Room('ABC', clock);
    room.join(peer());
    room.join(peer());
    room.handle('w', { t: 'ready', ready: true });
    room.handle('b', { t: 'ready', ready: true });
    room.leave('b');
    await clock.advanceSeconds(5);
    expect(room.game).toBeNull();
    expect(room.phase).toBe('waiting');
  });

  it('keeps the rematch available while one player is ready', async () => {
    const clock = new VirtualClock();
    const room = new Room('123456', clock);
    room.join(peer());
    const black = peer();
    room.join(black);
    room.handle('w', { t: 'ready', ready: true });
    room.handle('b', { t: 'ready', ready: true });
    await clock.advanceSeconds(3);
    room.game!.stop();
    room.sendViews();

    room.handle('w', { t: 'ready', ready: true });
    expect(black.inbox.at(-1)).toMatchObject({
      t: 'lobby', phase: 'over', seats: { w: { ready: true }, b: { ready: false } },
    });

    room.handle('b', { t: 'ready', ready: true });
    expect(room.phase).toBe('countdown');
    await clock.advanceSeconds(3);
    expect(room.game?.status).toBe('playing');
  });

  it('forwards commands and reports errors only to the sender', async () => {
    const clock = new VirtualClock();
    const room = new Room('ABC', clock);
    const white = peer();
    const black = peer();
    room.join(white);
    room.join(black);
    room.handle('w', { t: 'ready', ready: true });
    room.handle('b', { t: 'ready', ready: true });
    await clock.advanceSeconds(3);
    room.handle('w', { t: 'command', pieceId: 'wP1', to: parseSquare('a4') });
    room.handle('w', { t: 'command', pieceId: 'wP1', to: parseSquare('a3') });
    expect(white.inbox.some((m) => m.t === 'error')).toBe(true);
    expect(black.inbox.some((m) => m.t === 'error')).toBe(false);
    room.sendViews();
    const view = white.inbox.filter((m) => m.t === 'view').at(-1);
    expect(view && view.t === 'view' && view.view.pieces.find((p) => p.id === 'wP1')?.target).toBe(parseSquare('a4'));
    expect(black.inbox.filter((m) => m.t === 'view').every((m) => m.t === 'view' && m.view.color === 'b')).toBe(true);
  });

  it('debug commands return the board dump and the move log', async () => {
    const clock = new VirtualClock();
    const room = new Room('ABC', clock);
    const white = peer();
    room.join(white);
    room.join(peer());
    room.handle('w', { t: 'ready', ready: true });
    room.handle('b', { t: 'ready', ready: true });
    await clock.advanceSeconds(3);
    room.handle('w', { t: 'command', pieceId: 'wK16', to: parseSquare('e2') });
    room.handle('w', { t: 'debug:dump' });
    room.handle('w', { t: 'debug:log' });
    const texts = white.inbox.filter((m) => m.t === 'debug:text').map((m) => (m.t === 'debug:text' ? m.text : ''));
    expect(texts[0]).toContain('TRUE BOARD');
    expect(texts[0]).toContain('WHITE KNOWLEDGE');
    expect(texts[1]).toContain('White orders Ke2 [#1]');
  });
});
