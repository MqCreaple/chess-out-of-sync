/**
 * The tutorial opponent joins and readies like a bot, but never thinks or moves
 * on its own. A tutorial action must explicitly request a particular order.
 */
import { Color, PieceType, Square } from '../shared/board';
import { ServerMessage } from '../shared/protocol';
import { Room, Peer } from './room';

export class TutorialBot implements Peer {
  readonly isBot = true;
  color: Color | null = null;
  private stopped = false;

  constructor(private readonly room: Room) {}

  sit(): Color | null {
    this.color = this.room.join(this);
    return this.color;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Ready automatically, but ignore views and perform no autonomous moves. */
  send(message: ServerMessage): void {
    if (this.stopped || message.t !== 'lobby') return;
    if ((message.phase === 'waiting' || message.phase === 'over') && !message.seats[message.you].ready) {
      const color = message.you;
      queueMicrotask(() => {
        if (!this.stopped && this.color === color) this.room.handle(color, { t: 'ready', ready: true });
      });
    }
  }

  /** Execute exactly the order named by an explicit tutorial request. */
  requestOrder(pieceId: string, to: Square, promotion?: PieceType): void {
    if (this.stopped || !this.color) throw new Error('The tutorial bot is unavailable.');
    const game = this.room.game;
    if (!game || game.status !== 'playing') throw new Error('The tutorial bot cannot move right now.');
    game.issueCommand(this.color, pieceId, to, promotion);
  }

  /** Cancel one of the bot's orders only when explicitly requested. */
  requestCancel(pieceId: string): void {
    if (this.stopped || !this.color) throw new Error('The tutorial bot is unavailable.');
    const game = this.room.game;
    if (!game || game.status !== 'playing') throw new Error('The tutorial bot cannot cancel an order right now.');
    game.cancelCommand(this.color, pieceId);
  }
}
