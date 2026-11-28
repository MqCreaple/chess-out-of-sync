/**
 * A room pairs two players who typed the same code. When both are ready the game
 * starts after a 3-second countdown. The room owns the Game and forwards each
 * player only their own view.
 */
import { Color, opponent } from '../shared/board';
import { DEFAULT_CONFIG, GameConfig } from '../shared/config';
import { ClientMessage, SeatInfo, ServerMessage } from '../shared/protocol';
import { Clock } from '../engine/clock';
import { Game } from '../engine/game';

/** Anything that can receive server messages (a WebSocket in production, a stub in tests). */
export interface Peer {
  send(message: ServerMessage): void;
  /** Connected from the server computer itself (allowed to use the debug tools). */
  readonly isHost: boolean;
  /** A computer player (see bot.ts). */
  readonly isBot?: boolean;
  /** Called when the room closes, so a bot can stop thinking. */
  stop?(): void;
}

interface Seat { peer: Peer | null; ready: boolean; god: boolean }
const emptySeat = (peer: Peer | null = null): Seat => ({ peer, ready: false, god: false });

export type Phase = 'waiting' | 'countdown' | 'playing' | 'over';

export const COUNTDOWN_SECONDS = 3;

export class Room {
  readonly seats: Record<Color, Seat> = {
    w: emptySeat(),
    b: emptySeat(),
  };
  phase: Phase = 'waiting';
  game: Game | null = null;
  config: GameConfig = DEFAULT_CONFIG;
  /** Lets the server append game log lines to a file. */
  onGameCreated?: (game: Game) => void;

  constructor(readonly code: string, private readonly clock: Clock) {}

  /** Seat a new player; returns their colour, or null if the room is full. */
  join(peer: Peer): Color | null {
    const color = (['w', 'b'] as const).find((c) => !this.seats[c].peer);
    if (!color) return null;
    this.seats[color] = emptySeat(peer);
    if (this.phase === 'over') this.phase = 'waiting';
    this.broadcastLobby();
    return color;
  }

  leave(color: Color): void {
    this.seats[color] = emptySeat();
    if (this.phase === 'playing' || this.phase === 'countdown') {
      this.game?.stop();
      this.phase = 'waiting';
      this.seats[opponent(color)].peer?.send({ t: 'error', message: 'Your opponent left the game.' });
    }
    this.broadcastLobby();
  }

  /** No human is left (a bot alone does not keep the room open). */
  isEmpty(): boolean {
    return !(['w', 'b'] as const).some((c) => this.seats[c].peer && !this.seats[c].peer!.isBot);
  }

  /** Shut the room down: stop the game and any bot. */
  close(): void {
    this.game?.stop();
    for (const c of ['w', 'b'] as const) this.seats[c].peer?.stop?.();
  }

  /** Handle one message from the player sitting at `color`. */
  handle(color: Color, msg: ClientMessage): void {
    const peer = this.seats[color].peer!;
    try {
      if (msg.t.startsWith('debug:') && !peer.isHost) {
        throw new Error('Debug tools are only available on the server computer.');
      }
      switch (msg.t) {
        case 'ready':
          this.setReady(color, msg.ready);
          break;
        case 'command':
          this.requireGame().issueCommand(color, msg.pieceId, msg.to, msg.promotion);
          break;
        case 'cancel':
          this.requireGame().cancelCommand(color, msg.pieceId);
          break;
        case 'debug:config': {
          const errors = this.game ? this.game.setConfig(msg.config) : [];
          if (errors.length) throw new Error(errors.join('; '));
          this.config = msg.config;
          break;
        }
        case 'debug:dump': {
          const text = this.requireGame().dumpState();
          peer.send({ t: 'debug:text', title: 'Current board', filename: `board-${this.code}.txt`, text });
          break;
        }
        case 'debug:log': {
          const text = this.requireGame().log.text();
          peer.send({ t: 'debug:text', title: 'Move & capture log', filename: `moves-${this.code}.log`, text });
          break;
        }
        case 'debug:god':
          this.seats[color].god = msg.on;
          this.sendViews();
          break;
        case 'join':
        case 'play-bot':
          break; // already seated
      }
    } catch (e) {
      peer.send({ t: 'error', message: (e as Error).message });
    }
  }

  private requireGame(): Game {
    if (!this.game) throw new Error('No game is running');
    return this.game;
  }

  private setReady(color: Color, ready: boolean): void {
    if (this.phase === 'over') this.phase = 'waiting'; // rematch
    if (this.phase !== 'waiting') return;
    this.seats[color].ready = ready;
    this.broadcastLobby();
    if (this.seats.w.ready && this.seats.b.ready && this.seats.w.peer && this.seats.b.peer) {
      void this.countdownAndStart();
    }
  }

  /** Count down 3, 2, 1, then start — aborted if someone leaves or un-readies. */
  private async countdownAndStart(): Promise<void> {
    this.phase = 'countdown';
    this.broadcastLobby();
    for (let s = COUNTDOWN_SECONDS; s > 0; s--) {
      this.broadcast({ t: 'countdown', seconds: s });
      await this.clock.sleep(1000);
      if (this.phase !== 'countdown') return;
    }
    this.startGame();
  }

  private startGame(): void {
    const game = new Game({ clock: this.clock, config: this.config });
    game.onEvent = (color, kind) => this.seats[color].peer?.send({ t: 'sound', kind });
    this.game = game;
    this.onGameCreated?.(game);
    this.phase = 'playing';
    this.seats.w.ready = this.seats.b.ready = false;
    game.start();
    this.broadcastLobby();
    this.sendViews();
  }

  /** Send each player their own view; called on a timer by the server. */
  sendViews(): void {
    if (!this.game || this.phase === 'waiting' || this.phase === 'countdown') return;
    for (const color of ['w', 'b'] as const) {
      const { peer, god } = this.seats[color];
      if (!peer) continue;
      const view = this.game.viewFor(color);
      if (god && peer.isHost) view.god = this.game.godView();
      peer.send({ t: 'view', view });
    }
    if (this.game.status === 'over' && this.phase === 'playing') {
      this.phase = 'over';
      this.broadcastLobby();
    }
  }

  private broadcast(message: ServerMessage): void {
    this.seats.w.peer?.send(message);
    this.seats.b.peer?.send(message);
  }

  private broadcastLobby(): void {
    const seat = (c: Color): SeatInfo => ({
      connected: !!this.seats[c].peer, ready: this.seats[c].ready, bot: !!this.seats[c].peer?.isBot,
    });
    for (const color of ['w', 'b'] as const) {
      this.seats[color].peer?.send({
        t: 'lobby', room: this.code, you: color, seats: { w: seat('w'), b: seat('b') }, phase: this.phase,
        host: !!this.seats[color].peer?.isHost,
      });
    }
  }
}
