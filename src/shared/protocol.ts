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

export interface PieceTimer {
  kind: 'command' | 'step' | 'cancel' | 'cooldown';
  /** Scheduled arrival in milliseconds on the game clock. */
  endsAt: number;
}

/** A friendly piece as its owner sees it (owners always know where their pieces are). */
export interface OwnPiece extends PieceInfo {
  square: Square;
  target: Square | null;
  promotion: PieceType | null;
  timers: PieceTimer[];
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
  pieces: OwnPiece[];
  /** Captures this player has been told about. */
  captured: { byMe: PieceType[]; ofMine: PieceType[] };
  config: GameConfig;
}

export interface SeatInfo { connected: boolean; ready: boolean; bot: boolean }
export type BotLevel = 'easy' | 'normal' | 'hard';

/** One piece on the true board in a replay frame: [id, colour, type, square, target or -1]. */
export type ReplayPiece = [id: string, color: Color, type: PieceType, square: Square, target: Square | -1];

/** The true board from `at` (ms since the game started) until the next frame. */
export interface ReplayFrame { at: number; pieces: ReplayPiece[] }

/** One line of the game log, `at` ms since the game started. */
export interface ReplayLogEntry { at: number; text: string }

/** Everything needed to review a finished game from the god view. */
export interface GameReplay {
  duration: number;
  winner: Color | null;
  frames: ReplayFrame[];
  log: ReplayLogEntry[];
}
export type GameMode = 'board' | 'marshal';

export type ClientMessage =
  | { t: 'create'; config: GameConfig; mode?: GameMode }
  | { t: 'join'; room: string }
  | { t: 'play-bot'; config: GameConfig; level: BotLevel }
  | { t: 'play-tutorial'; config: GameConfig }
  | { t: 'tutorial:bot-order'; pieceId: string; to: Square; promotion?: PieceType }
  | { t: 'tutorial:bot-cancel'; pieceId: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'command'; pieceId: string; to: Square; promotion?: PieceType }
  | { t: 'cancel'; pieceId: string }
  | { t: 'marshal:order'; notation: string }
  | { t: 'replay' }
  | { t: 'debug:config'; config: GameConfig }
  | { t: 'debug:dump' }
  | { t: 'debug:log' };

export type SoundKind = 'move' | 'capture';

export type ServerMessage =
  | { t: 'lobby'; room: string; you: Color; seats: Record<Color, SeatInfo>; phase: 'waiting' | 'countdown' | 'playing' | 'over'; config: GameConfig; mode: GameMode;
    /** A finished game can be reviewed from the god view. */
    review: boolean }
  | { t: 'countdown'; seconds: number }
  | { t: 'view'; view: PlayerView }
  | { t: 'sound'; kind: SoundKind }
  | { t: 'marshal:report'; at: number; message: string }
  | { t: 'marshal:command'; id: number; at: number; message: string }
  | { t: 'tutorial:log'; line: string }
  | { t: 'replay'; replay: GameReplay }
  | { t: 'error'; message: string }
  | { t: 'debug:text'; title: string; filename: string; text: string };
