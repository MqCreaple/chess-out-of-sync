/** Rule 4.3 fog of war, as drawn by the client. */
import { describe, expect, it } from 'vitest';
import { fogFor, FogInput, MAX_FOG } from '../src/client/fog';

const square = (o: Partial<FogInput>): FogInput =>
  ({ ageMs: 0, fogSeconds: 10, direct: false, inView: true, showStale: false, ...o });

describe('fog of war', () => {
  it('directly seen squares are always clear', () => {
    expect(fogFor(square({ ageMs: 60_000, direct: true, inView: false }))).toEqual({ opacity: 0, showPieces: true });
  });

  it('in view, the grey mask thickens as the last report gets older', () => {
    expect(fogFor(square({ ageMs: 0 })).opacity).toBe(0);
    expect(fogFor(square({ ageMs: 5_000 })).opacity).toBeCloseTo(MAX_FOG / 2);
    expect(fogFor(square({ ageMs: 60_000 }))).toEqual({ opacity: MAX_FOG, showPieces: true });
  });

  it('squares out of view are completely hidden, however fresh the information', () => {
    expect(fogFor(square({ ageMs: 0, inView: false }))).toEqual({ opacity: 1, showPieces: false });
  });

  it('the debug option keeps out-of-view squares semi-grey with their last known pieces', () => {
    expect(fogFor(square({ ageMs: 60_000, inView: false, showStale: true }))).toEqual({ opacity: MAX_FOG, showPieces: true });
  });
});
