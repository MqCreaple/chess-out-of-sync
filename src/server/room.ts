/**
 * A room pairs its creator with a player who joins by code. When both are ready the game
 * starts after a 3-second countdown. The room owns the Game and forwards each
 * player only their own view.
 */
import { Color, opponent, PieceType, Square } from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { ClientMessage, GameMode, SeatInfo, ServerMessage } from '../shared/protocol';
import { Clock } from '../engine/clock';
import { Game } from '../engine/game';
import { issueMarshalOrder } from './marshalOrder';

/** Anything that can receive server messages (a WebSocket in production, a stub in tests). */
export interface Peer {
  send(message: ServerMessage): void;
  readonly isBot?: boolean;
  stop?(): void;
}

export type Phase = 'waiting' | 'countdown' | 'playing' | 'over';

export const COUNTDOWN_SECONDS = 3;

export class Room {
  readonly seats: Record<Color, { peer: Peer | null; ready: boolean }> = {
    w: { peer: null, ready: false },
    b: { peer: null, ready: false },
  };
  phase: Phase = 'waiting';
  game: Game | null = null;
  config: GameConfig;
  /** Lets the server append game log lines to a file. */
  onGameCreated?: (game: Game) => void;
  /** Tutorial-only hook for explicit requests to move the idle tutorial opponent. */
  onTutorialBotOrder?: (pieceId: string, to: Square, promotion?: PieceType) => void;
  onTutorialBotCancel?: (pieceId: string) => void;

  constructor(
    readonly code: string, private readonly clock: Clock, config = DEFAULT_CONFIG,
    readonly mode: GameMode = 'board', readonly tutorial = false,
  ) {
    this.config = cloneConfig(config);
  }

  /** Seat a new player; returns their colour, or null if the room is full. */
  join(peer: Peer): Color | null {
    const color = (['w', 'b'] as const).find((c) => !this.seats[c].peer);
    if (!color) return null;
    this.seats[color] = { peer, ready: false };
    if (this.phase === 'over') this.phase = 'waiting';
    this.broadcastLobby();
    return color;
  }

  leave(color: Color): void {
    this.seats[color] = { peer: null, ready: false };
    this.seats[opponent(color)].ready = false;
    if (this.phase === 'playing' || this.phase === 'countdown') {
      this.game?.stop();
      this.phase = 'waiting';
      this.seats[opponent(color)].peer?.send({ t: 'error', message: 'Your opponent left the game.' });
    }
    this.broadcastLobby();
  }

  isEmpty(): boolean {
    return !Object.values(this.seats).some(({ peer }) => peer && !peer.isBot);
  }

  close(): void {
    this.game?.stop();
    for (const { peer } of Object.values(this.seats)) peer?.stop?.();
  }

  /** Handle one message from the player sitting at `color`. */
  handle(color: Color, msg: ClientMessage): void {
    const peer = this.seats[color].peer!;
    try {
      switch (msg.t) {
        case 'ready':
          this.setReady(color, msg.ready);
          break;
        case 'command':
          if (this.mode === 'marshal') throw new Error('Enter orders in the Marshal console.');
          this.requireGame().issueCommand(color, msg.pieceId, msg.to, msg.promotion);
          break;
        case 'cancel':
          if (this.mode === 'marshal') throw new Error('Enter cancellations in the Marshal console.');
          this.requireGame().cancelCommand(color, msg.pieceId);
          break;
        case 'marshal:order':
          if (this.mode !== 'marshal') throw new Error('Text orders are available in Marshal Mode.');
          issueMarshalOrder(this.requireGame(), color, msg.notation);
          break;
        case 'tutorial:bot-order':
          if (!this.tutorial || !this.onTutorialBotOrder) throw new Error('Bot move requests are only available in the tutorial.');
          this.onTutorialBotOrder(msg.pieceId, msg.to, msg.promotion);
          break;
        case 'tutorial:bot-cancel':
          if (!this.tutorial || !this.onTutorialBotCancel) throw new Error('Bot cancellation requests are only available in the tutorial.');
          this.onTutorialBotCancel(msg.pieceId);
          break;
        case 'replay': {
          const game = this.requireGame();
          if (game.status !== 'over') throw new Error('The game can be reviewed once it is over.');
          peer.send({ t: 'replay', replay: game.replay() });
          break;
        }
        case 'debug:config': {
          const errors = this.game ? this.game.setConfig(msg.config) : validateConfig(msg.config);
          if (errors.length) throw new Error(errors.join('; '));
          this.config = cloneConfig(msg.config);
          if (this.phase === 'waiting' || this.phase === 'countdown') this.broadcastLobby();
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
        case 'create':
        case 'join':
        case 'play-bot':
        case 'play-tutorial':
          break; // already joined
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
    if (this.phase !== 'waiting' && this.phase !== 'over') return;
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
    const game = new Game({ clock: this.clock, config: this.config, marshal: this.mode === 'marshal' });
    if (this.mode === 'marshal') {
      const send = (color: Color, message: ServerMessage) => {
        if (this.game === game && (this.phase === 'playing' || this.phase === 'over')) {
          this.seats[color].peer?.send(message);
        }
      };
      game.onReport = (color, at, message) => {
        send(color, { t: 'marshal:report', at, message });
      };
      game.onCommandStatus = (color, id, at, message) => {
        send(color, { t: 'marshal:command', id, at, message });
      };
    } else {
      game.onEvent = (color, kind) => this.seats[color].peer?.send({ t: 'sound', kind });
    }
    this.game = game;
    this.onGameCreated?.(game);
    if (this.tutorial) {
      const logLine = game.log.onLine;
      game.log.onLine = (line) => {
        logLine?.(line);
        for (const color of ['w', 'b'] as const) {
          const peer = this.seats[color].peer;
          if (peer && !peer.isBot) peer.send({ t: 'tutorial:log', line });
        }
      };
    }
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
      this.seats[color].peer?.send({ t: 'view', view: this.game.viewFor(color) });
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
    const seat = (c: Color): SeatInfo => {
      const { peer, ready } = this.seats[c];
      return { connected: !!peer, ready, bot: !!peer?.isBot };
    };
    for (const color of ['w', 'b'] as const) {
      this.seats[color].peer?.send({
        t: 'lobby', room: this.code, you: color, seats: { w: seat('w'), b: seat('b') }, phase: this.phase,
        config: this.config, mode: this.mode, review: this.game?.status === 'over',
      });
    }
  }
}
