/**
 * How a square's fog is drawn.
 *
 * - Seen directly (around the king, under a friendly piece): clear.
 * - In view (inside the reported observation range of a friendly piece): a grey mask
 *   that thickens from clear to MAX_FOG as the last report on the square gets older.
 * - Out of view: completely hidden — unless the debug option `showStale` is on, which
 *   keeps the last known pieces visible under the same ageing grey mask.
 */
export const MAX_FOG = 0.72;

export interface Fog {
  /** Mask opacity, 0..1. */
  opacity: number;
  /** Whether last-known enemy pieces on the square may be drawn. */
  showPieces: boolean;
}

export interface FogInput {
  ageMs: number;
  fogSeconds: number;
  direct: boolean;
  inView: boolean;
  showStale: boolean;
}

export function fogFor({ ageMs, fogSeconds, direct, inView, showStale }: FogInput): Fog {
  if (direct) return { opacity: 0, showPieces: true };
  if (!inView && !showStale) return { opacity: 1, showPieces: false };
  const age = Math.min(1, Math.max(0, ageMs) / (fogSeconds * 1000));
  return { opacity: age * MAX_FOG, showPieces: true };
}
