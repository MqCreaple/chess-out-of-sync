/**
 * Tunable game settings. Base speeds are in squares per second.
 */
import { PIECE_TYPES, PieceType } from './board';

export interface GameConfig {
  /** Multiplier for movement, observation, command and signal speeds. */
  speedMultiplier: number;
  /** How fast each piece type travels. A knight waits `sqrt(5) / speed` and lands. */
  moveSpeed: Record<PieceType, number>;
  /** How fast each piece type's observation range grows. Must exceed its moveSpeed. */
  observeSpeed: Record<PieceType, number>;
  /** How fast a command travels from the king to a piece. */
  commandSpeed: number;
  /** How fast an observation signal travels from a piece to the king. */
  signalSpeed: number;
  /** Cooldown after a capture, in seconds per unit of the piece's move speed. */
  captureCooldownMultiplier: number;
  /** Seconds after the last observation until a square's grey mask is fully opaque. */
  fogSeconds: number;
  /** Seconds represented by one full countdown circle. */
  timerCircleSeconds: number;
  /** Divisor for movement, observation, command and signal speeds in Marshal Mode. */
  marshalSlowdown: number;
}

export const DEFAULT_CONFIG: GameConfig = {
  speedMultiplier: 1,
  moveSpeed: { K: 0.5, Q: 0.5, R: 0.8, B: 0.8, N: 0.8, P: 0.5 },
  observeSpeed: { K: 2, Q: 2, R: 2, B: 2, N: 2, P: 2 },
  commandSpeed: 2,
  signalSpeed: 2,
  captureCooldownMultiplier: 1,
  fogSeconds: 10,
  timerCircleSeconds: 2,
  marshalSlowdown: 20,
};

export const cloneConfig = (c: GameConfig): GameConfig => ({
  ...c, moveSpeed: { ...c.moveSpeed }, observeSpeed: { ...c.observeSpeed },
  speedMultiplier: c.speedMultiplier ?? DEFAULT_CONFIG.speedMultiplier,
  captureCooldownMultiplier: c.captureCooldownMultiplier ?? DEFAULT_CONFIG.captureCooldownMultiplier,
  marshalSlowdown: c.marshalSlowdown ?? DEFAULT_CONFIG.marshalSlowdown,
});

/** Returns a list of human-readable problems; an empty list means the config is valid. */
export function validateConfig(c: GameConfig): string[] {
  if (!c?.moveSpeed || !c?.observeSpeed) return ['Invalid game settings'];
  const errors: string[] = [];
  const positive = (name: string, v: number) => {
    if (!(Number.isFinite(v) && v > 0)) errors.push(`${name} must be a positive number`);
  };
  if (c.speedMultiplier !== undefined) positive('Global speed multiplier', c.speedMultiplier);
  for (const t of PIECE_TYPES) {
    positive(`moveSpeed.${t}`, c.moveSpeed[t]);
    positive(`observeSpeed.${t}`, c.observeSpeed[t]);
    if (c.observeSpeed[t] <= c.moveSpeed[t]) {
      errors.push(`observeSpeed.${t} must be greater than moveSpeed.${t}`);
    }
  }
  positive('commandSpeed', c.commandSpeed);
  positive('signalSpeed', c.signalSpeed);
  const cooldown = c.captureCooldownMultiplier ?? DEFAULT_CONFIG.captureCooldownMultiplier;
  if (!Number.isFinite(cooldown) || cooldown < 0) errors.push('Capture cooldown multiplier must be a non-negative number');
  positive('fogSeconds', c.fogSeconds);
  positive('timerCircleSeconds', c.timerCircleSeconds);
  const slowdown = c.marshalSlowdown ?? DEFAULT_CONFIG.marshalSlowdown;
  if (!Number.isFinite(slowdown) || slowdown < 1) errors.push('Marshal slowdown must be at least 1');
  return errors;
}
