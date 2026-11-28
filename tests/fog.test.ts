/** Rule 4.3 fog of war, as drawn by the client. */
import { describe, expect, it } from 'vitest';
import { fogFor, MAX_FOG } from '../src/client/fog';

describe('fog of war', () => {
  it('directly seen squares are always clear', () => {
    expect(fogFor(60_000, 10, true, false)).toEqual({ opacity: 0, showPieces: true });
  });

  it('the grey mask thickens as information gets older', () => {
    expect(fogFor(0, 10, false, false).opacity).toBe(0);
    expect(fogFor(5_000, 10, false, false).opacity).toBeCloseTo(MAX_FOG / 2);
    expect(fogFor(5_000, 10, false, false).showPieces).toBe(true);
  });

  it('squares out of view are completely hidden', () => {
    expect(fogFor(10_000, 10, false, false)).toEqual({ opacity: 1, showPieces: false });
    expect(fogFor(60_000, 10, false, false)).toEqual({ opacity: 1, showPieces: false });
  });

  it('the debug option keeps out-of-view squares semi-grey with their last known pieces', () => {
    expect(fogFor(60_000, 10, false, true)).toEqual({ opacity: MAX_FOG, showPieces: true });
  });
});
