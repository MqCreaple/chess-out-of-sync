/**
 * How a square's fog is drawn, from how old the player's information about it is.
 *
 * A square stays "in view" while reports keep arriving: its grey mask thickens from
 * clear to MAX_FOG over `fogSeconds`. Once no report has arrived for `fogSeconds`
 * the square is out of view and completely hidden — unless the debug option
 * `showStale` is on, which keeps the last known pieces visible under a grey mask.
 */
export const MAX_FOG = 0.72;

export interface Fog {
  /** Mask opacity, 0..1. */
  opacity: number;
  /** Whether last-known enemy pieces on the square may be drawn. */
  showPieces: boolean;
}

export function fogFor(ageMs: number, fogSeconds: number, direct: boolean, showStale: boolean): Fog {
  if (direct) return { opacity: 0, showPieces: true };
  const age = Math.max(0, ageMs) / (fogSeconds * 1000);
  if (age >= 1 && !showStale) return { opacity: 1, showPieces: false };
  return { opacity: Math.min(1, age) * MAX_FOG, showPieces: true };
}
