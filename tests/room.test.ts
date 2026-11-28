/** Rule 4.5: two players with the same code, both ready → 3-second countdown → game. */
import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../src/engine/clock';
import { ServerMessage } from '../src/shared/protocol';
import { parseSquare } from '../src/shared/board';
import { Room } from '../src/server/room';

/** A fake connection; `isHost` means it comes from the server computer. */
function peer(isHost = false) {
  const inbox: ServerMessage[] = [];
  return { inbox, isHost, send: (m: ServerMessage) => void inbox.push(m) };
}

/** A room where both players are seated and the game has started. */
async function startedRoom(white = peer(true), black = peer()) {
  const clock = new VirtualClock();
  const room = new Room('ABC', clock);
  room.join(white);
  room.join(black);
  room.handle('w', { t: 'ready', ready: true });
  room.handle('b', { t: 'ready', ready: true });
  await clock.advanceSeconds(3);
  return { room, clock, white, black };
}

const lastView = (p: ReturnType<typeof peer>) => {
  const m = p.inbox.filter((x) => x.t === 'view').at(-1);
  return m && m.t === 'view' ? m.view : undefined;
};

describe('room lobby', () => {
  it('seats two players and refuses a third', () => {
    const room = new Room('ABC', new VirtualClock());
    expect(room.join(peer())).toBe('w');
    expect(room.join(peer())).toBe('b');
    expect(room.join(peer())).toBeNull();
  });

  it('starts the game 3 seconds after both players are ready', async () => {
    const clock = new VirtualClock();
    const room = new Room('ABC', clock);
    const white = peer();
    room.join(white);
    room.join(peer());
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

  it('debug commands return the board dump and the move log to the server computer', async () => {
    const { room, white } = await startedRoom();
    room.handle('w', { t: 'command', pieceId: 'wK16', to: parseSquare('e2') });
    room.handle('w', { t: 'debug:dump' });
    room.handle('w', { t: 'debug:log' });
    const texts = white.inbox.filter((m) => m.t === 'debug:text').map((m) => (m.t === 'debug:text' ? m.text : ''));
    expect(texts[0]).toContain('TRUE BOARD');
    expect(texts[0]).toContain('WHITE KNOWLEDGE');
    expect(texts[1]).toContain('White commands White King@e1 → e2');
  });

  it('only the server computer may use debug tools', async () => {
    const { room, white, black } = await startedRoom();
    expect(white.inbox.find((m) => m.t === 'lobby' && m.host)).toBeTruthy();
    expect(black.inbox.some((m) => m.t === 'lobby' && m.host)).toBe(false);
    for (const msg of [{ t: 'debug:dump' }, { t: 'debug:log' }, { t: 'debug:god', on: true }] as const) {
      room.handle('b', msg);
    }
    room.handle('b', { t: 'debug:config', config: room.config });
    expect(black.inbox.filter((m) => m.t === 'error')).toHaveLength(4);
    expect(black.inbox.some((m) => m.t === 'debug:text')).toBe(false);
    room.sendViews();
    expect(lastView(black)?.god).toBeUndefined();
  });

  it('god view shows the server computer every piece where it really is', async () => {
    const { room, white } = await startedRoom();
    room.sendViews();
    expect(lastView(white)?.god).toBeUndefined();
    room.handle('w', { t: 'debug:god', on: true });
    const god = lastView(white)?.god ?? [];
    expect(god).toHaveLength(32);
    expect(god.find((p) => p.id === 'bK18')?.square).toBe(parseSquare('e8'));
    room.handle('w', { t: 'debug:god', on: false });
    expect(lastView(white)?.god).toBeUndefined();
  });
});
