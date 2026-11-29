/** The computer opponent: sensible choices from its own (fogged) view, and a full game flow. */
import { describe, expect, it } from 'vitest';
import { squareName } from '../src/shared/board';
import { ServerMessage } from '../src/shared/protocol';
import { VirtualClock } from '../src/engine/clock';
import { Bot, chooseMove } from '../src/server/bot';
import { Room } from '../src/server/room';
import { makeGame } from './helpers';

const noRandom = () => 0;

describe('bot move choice', () => {
  it('takes a valuable piece it knows about', () => {
    const { game } = makeGame(['wKe1', 'wQd4', 'bKe8', 'bRd8']);
    const move = chooseMove(game.viewFor('b'), 0, noRandom);
    expect(move && squareName(move.to)).toBe('d4');
  });

  it('does not walk into a square a known enemy attacks', () => {
    const { game } = makeGame(['wKe1', 'wPe4', 'bKh8', 'bNc7']);
    const move = chooseMove(game.viewFor('b'), 0, noRandom);
    expect(move).not.toBeNull();
    expect(squareName(move!.to)).not.toBe('d5'); // the pawn on e4 guards d5
  });

  it('promotes a pawn to a queen', () => {
    const { game } = makeGame(['wKe1', 'bKh8', 'bPa2']);
    const move = chooseMove(game.viewFor('b'), 0, noRandom);
    expect(move && squareName(move.to)).toBe('a1');
    expect(move?.promotion).toBe('Q');
  });

  it('only knows what its own pieces have reported', () => {
    const { game, s } = makeGame(['wKe1', 'wQd4', 'bKe8', 'bRd8']);
    game.knowledge.b.cells[s('d4')].piece = null; // Black has not seen the queen
    const move = chooseMove(game.viewFor('b'), 0, noRandom);
    expect(move?.score ?? 0).toBeLessThan(50); // no capture bonus
  });

  it('leaves pieces that are already moving alone', () => {
    const { game, s } = makeGame(['wKe1', 'wQd4', 'bKe8', 'bRd8']);
    game.issueCommand('b', 'bRd8', s('d7'));
    const move = chooseMove(game.viewFor('b'), 0, noRandom);
    expect(move?.piece.id).not.toBe('bRd8');
  });
});

describe('playing against the computer', () => {
  function human() {
    const inbox: ServerMessage[] = [];
    return { inbox, send: (m: ServerMessage) => void inbox.push(m) };
  }

  it('the bot readies up, the game starts, and the bot gives orders', async () => {
    const clock = new VirtualClock();
    const room = new Room('BOT-TEST', clock);
    const player = human();
    expect(room.join(player)).toBe('w');
    const bot = new Bot(room, clock, 'hard', () => 0.5);
    expect(bot.sit()).toBe('b');
    await clock.advance(0);
    expect(room.seats.b.ready).toBe(true);
    const lobby = player.inbox.filter((m) => m.t === 'lobby').at(-1);
    expect(lobby && lobby.t === 'lobby' && lobby.seats.b.bot).toBe(true);

    room.handle('w', { t: 'ready', ready: true });
    await clock.advanceSeconds(3);
    expect(room.phase).toBe('playing');
    for (let i = 0; i < 100; i++) {
      room.sendViews(); // the server does this every 100 ms
      await clock.advance(100);
    }
    const ordered = room.game!.log.lines.filter((l) => l.includes('Black orders'));
    expect(ordered.length).toBeGreaterThan(0);
    expect(room.game!.pieces.some((p) => p.color === 'b' && !p.unmoved)).toBe(true);
  });

  it('a room with only the bot left counts as empty and closing it stops the bot', async () => {
    const clock = new VirtualClock();
    const room = new Room('BOT-TEST', clock);
    room.join(human());
    const bot = new Bot(room, clock, 'easy');
    bot.sit();
    expect(room.isEmpty()).toBe(false);
    room.leave('w');
    expect(room.isEmpty()).toBe(true);
    room.close();
    room.handle('b', { t: 'ready', ready: false }); // the room itself still works
    await clock.advanceSeconds(10);
    expect(room.seats.b.ready).toBe(false); // a stopped bot never readies again
  });
});
