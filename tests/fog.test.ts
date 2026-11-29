/** Rule 4.3 fog of war, as drawn by the client. */
import { describe, expect, it } from 'vitest';
import { fogFor, MAX_FOG } from '../src/client/fog';
import { makeGame, testConfig } from './helpers';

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

  it('a multi-step order crosses a fully grey square with a stale enemy sighting', async () => {
    const config = testConfig({ commandSpeed: 10, signalSpeed: 0.1, fogSeconds: 0.5 });
    const { game, at, s, until } = makeGame(['wKe1', 'wRa3', 'bNa5', 'bKg8'], config);
    const square = s('a5');
    game.issueCommand('b', 'bNa5', s('b7'));
    await until(3);
    game.issueCommand('w', 'wRa3', s('a6'));
    await until(5.4);

    const view = game.viewFor('w');
    const cell = view.cells[square];
    expect(at('wRa3')).toBe('a4');
    expect(game.pieceAt(square)).toBeNull();
    expect(cell.piece?.id).toBe('bNa5');
    expect(fogFor(view.now - cell.refreshedAt, config.fogSeconds, view.direct.includes(square), false).opacity).toBe(1);

    await until(5.5);
    expect(at('wRa3')).toBe('a5');
    expect(game.viewFor('w').direct).toContain(square);
    await until(6.5);
    expect(at('wRa3')).toBe('a6');
  });
});
