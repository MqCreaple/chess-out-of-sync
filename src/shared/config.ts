/**
 * Tunable game speeds. All speeds are in "squares per second" so that every
 * duration in the game is simply `distance / speed`.
 * These values are editable at runtime from the debug panel.
 */
import { PIECE_TYPES, PieceType } from './board';

export interface GameConfig {
  /** How fast each piece type travels. A knight waits `sqrt(5) / speed` and lands. */
  moveSpeed: Record<PieceType, number>;
  /** How fast each piece type's observation range grows. Must exceed its moveSpeed. */
  observeSpeed: Record<PieceType, number>;
  /** How fast a command travels from the king to a piece. */
  commandSpeed: number;
  /** How fast an observation signal travels from a piece to the king. */
  signalSpeed: number;
  /** Seconds after the last observation until a square's grey mask is fully opaque. */
  fogSeconds: number;
}

export const DEFAULT_CONFIG: GameConfig = {
  moveSpeed: { K: 0.5, Q: 0.8, R: 0.8, B: 0.8, N: 0.75, P: 0.4 },
  observeSpeed: { K: 2, Q: 2, R: 2, B: 2, N: 2, P: 1.5 },
  commandSpeed: 2,
  signalSpeed: 2,
  fogSeconds: 10,
};

export const cloneConfig = (c: GameConfig): GameConfig => ({
  ...c, moveSpeed: { ...c.moveSpeed }, observeSpeed: { ...c.observeSpeed },
});

/** Returns a list of human-readable problems; an empty list means the config is valid. */
export function validateConfig(c: GameConfig): string[] {
  const errors: string[] = [];
  const positive = (name: string, v: number) => {
    if (!(Number.isFinite(v) && v > 0)) errors.push(`${name} must be a positive number`);
  };
  for (const t of PIECE_TYPES) {
    positive(`moveSpeed.${t}`, c.moveSpeed[t]);
    positive(`observeSpeed.${t}`, c.observeSpeed[t]);
    if (c.observeSpeed[t] <= c.moveSpeed[t]) {
      errors.push(`observeSpeed.${t} must be greater than moveSpeed.${t}`);
    }
  }
  positive('commandSpeed', c.commandSpeed);
  positive('signalSpeed', c.signalSpeed);
  positive('fogSeconds', c.fogSeconds);
  return errors;
}
