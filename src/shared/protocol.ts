/** Messages exchanged between browser and server over the WebSocket (JSON). */
import { Color, PieceInfo, PieceType, Square } from './board';
import { GameConfig } from './config';

/** One square of a player's knowledge board. */
export interface KnownCell {
  /** Last known enemy piece on the square (friendly pieces are tracked separately). */
  piece: PieceInfo | null;
  /** Game time (ms) the square was last refreshed by an observation; -1 = never. */
  refreshedAt: number;
}

/** A piece where it really is, with the square it is heading to. */
export interface TruePiece extends PieceInfo {
  square: Square;
  target: Square | null;
  promotion: PieceType | null;
}

/** A friendly piece as its owner sees it (owners always know where their pieces are). */
export interface OwnPiece extends TruePiece {
  /** True for kings/rooks that have not moved yet (castling rights). */
  unmoved: boolean;
}

/** Everything one player is allowed to know, sent several times per second. */
export interface PlayerView {
  /** Current game time in ms (for fading the fog of war on the client). */
  now: number;
  color: Color;
  status: 'playing' | 'over';
  winner: Color | null;
  cells: KnownCell[];
  /** Squares seen directly right now (around the king and under friendly pieces). */
  direct: Square[];
  /** Squares in view: watched by a friendly piece (as last reported) or seen directly. */
  inView: Square[];
  pieces: OwnPiece[];
  /** Captures this player has been told about. */
  captured: { byMe: PieceType[]; ofMine: PieceType[] };
  config: GameConfig;
  /** Debug god view (server computer only): every piece where it really is. */
  god?: TruePiece[];
}

/** Seat state shown in the lobby; `bot` marks the computer player. */
export interface SeatInfo { connected: boolean; ready: boolean; bot: boolean }

/** Computer opponent strength. */
export type BotLevel = 'easy' | 'normal' | 'hard';
export const BOT_LEVEL_NAMES: Record<BotLevel, string> = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };

export type ClientMessage =
  | { t: 'join'; room: string }
  | { t: 'play-bot'; level: BotLevel }
  | { t: 'ready'; ready: boolean }
  | { t: 'command'; pieceId: string; to: Square; promotion?: PieceType }
  | { t: 'cancel'; pieceId: string }
  | { t: 'debug:config'; config: GameConfig }
  | { t: 'debug:dump' }
  | { t: 'debug:log' }
  | { t: 'debug:god'; on: boolean };

export type SoundKind = 'move' | 'capture';

export type ServerMessage =
  | {
    t: 'lobby'; room: string; you: Color; seats: Record<Color, SeatInfo>;
    phase: 'waiting' | 'countdown' | 'playing' | 'over';
    /** This browser runs on the server computer, so the debug tools are available. */
    host: boolean;
  }
  | { t: 'countdown'; seconds: number }
  | { t: 'view'; view: PlayerView }
  | { t: 'sound'; kind: SoundKind }
  | { t: 'error'; message: string }
  | { t: 'debug:text'; title: string; filename: string; text: string };
