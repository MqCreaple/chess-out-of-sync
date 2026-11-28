/**
 * Rules 2 (incomplete information) and 3.2 (observation signals).
 * testConfig: observation range grows at 2 squares/s, signals travel at 1 square/s.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, validateConfig, cloneConfig } from '../src/shared/config';
import { makeGame } from './helpers';

const TOLERANCE = 3; // decimal digits for toBeCloseTo on seconds

describe('expanding observation', () => {
  it('a queen reports neighbours at t, diagonals at √2·t, two-step squares at 2t', async () => {
    const { until, known } = makeGame(['wKa1', 'wQd4', 'bKh8']);
    const delay = Math.hypot(3, 3); // d4 → king a1
    await until(6);
    expect(known('w', 'd5').refreshedAt / 1000).toBeCloseTo(0.5 + delay, TOLERANCE);
    expect(known('w', 'e5').refreshedAt / 1000).toBeCloseTo(Math.SQRT2 / 2 + delay, TOLERANCE);
    expect(known('w', 'd6').refreshedAt / 1000).toBeCloseTo(1 + delay, TOLERANCE);
  });

  it('pieces only observe squares they could move to', async () => {
    const { until, known } = makeGame(['wKa1', 'wRd4', 'bKh8']);
    await until(20);
    expect(known('w', 'd7').refreshedAt).toBeGreaterThan(0); // same file
    expect(known('w', 'g4').refreshedAt).toBeGreaterThan(0); // same rank
    expect(known('w', 'e5').refreshedAt).toBe(0); // diagonal: never observed
  });

  it('a piece in the way blocks the view beyond it', async () => {
    const { until, known } = makeGame(['wKa1', 'wRd4', 'bPd6', 'bKh8']);
    await until(20);
    expect(known('w', 'd6').refreshedAt).toBeGreaterThan(0);
    expect(known('w', 'd6').piece?.type).toBe('P');
    expect(known('w', 'd7').refreshedAt).toBe(0);
  });

  it('an enemy moving into the range is reported, and the report takes time to arrive', async () => {
    const { game, s, until, known } = makeGame(['wKa1', 'wRd4', 'bKg8', 'bRh5']);
    game.issueCommand('b', 'bRh5', s('h4')); // enters h4 (in the white rook's range) at √10 + 1
    const heard = Math.sqrt(10) + 1 + Math.hypot(3, 3); // d4 → king a1
    await until(heard - 0.01);
    expect(game.pieceAt(s('h4'))?.id).toBe('bRh5'); // the truth
    expect(known('w', 'h4').piece).toBeNull(); // white does not know yet
    expect(known('w', 'h5').piece?.id).toBe('bRh5'); // still believes the old position
    await until(heard);
    expect(known('w', 'h4').piece?.id).toBe('bRh5');
  });

  it('an enemy moving out of the range is reported', async () => {
    const { game, s, until, known } = makeGame(['wKa1', 'wRd4', 'bKg8', 'bRh4']);
    game.issueCommand('b', 'bRh4', s('h6')); // leaves h4 at √17 + 1
    const heard = Math.sqrt(17) + 1 + Math.hypot(3, 3);
    await until(heard - 0.01);
    expect(known('w', 'h4').piece?.id).toBe('bRh4');
    await until(heard);
    expect(known('w', 'h4').piece).toBeNull();
  });

  it('once the range is fully grown, nothing is reported while nothing changes', async () => {
    const { until, known } = makeGame(['wKa1', 'wQd4', 'bKh8']);
    await until(10);
    const before = known('w', 'd5').refreshedAt;
    await until(60);
    expect(known('w', 'd5').refreshedAt).toBe(before);
  });

  it('the player sees which squares are in view, and a move resets that range at once', async () => {
    const { game, s, until } = makeGame(['wKa1', 'wRd4', 'bKh8']);
    const inView = () => new Set(game.viewFor('w').inView);
    expect(inView().has(s('h4'))).toBe(false); // range not grown yet
    await until(7); // range reaches 4 squares at 2s, heard 4.24s later
    expect(inView().has(s('h4'))).toBe(true);
    expect(inView().has(s('d8'))).toBe(true);
    expect(inView().has(s('e5'))).toBe(false); // rooks do not watch diagonals
    game.issueCommand('w', 'wRd4', s('d5'));
    const entered = 7 + Math.hypot(3, 3) + 1;
    await until(entered);
    expect(inView().has(s('h4'))).toBe(false); // known in real time: own piece moved
    await until(entered + 2 + 5); // new range fully grown and reported from d5
    expect(inView().has(s('h5'))).toBe(true);
  });

  it('a piece in the way shrinks the range, and the squares behind leave the view', async () => {
    const { game, clock, s, until } = makeGame(['wKa1', 'wRd4', 'bKh8', 'bNf8']);
    await until(7);
    expect(new Set(game.viewFor('w').inView).has(s('d8'))).toBe(true);
    game.issueCommand('b', 'bNf8', s('d7')); // command 2s (h8 → f8), jump √5
    const heard = clock.now() / 1000 + 2 + Math.sqrt(5) + Math.hypot(3, 3);
    await until(heard - 0.01);
    expect(new Set(game.viewFor('w').inView).has(s('d8'))).toBe(true); // not told yet
    await until(heard);
    const view = new Set(game.viewFor('w').inView);
    expect(view.has(s('d7'))).toBe(true);
    expect(view.has(s('d8'))).toBe(false);
  });

  it('moving resets the observation range', async () => {
    const { game, s, until, known } = makeGame(['wKa1', 'wRd4', 'bKh8']);
    game.issueCommand('w', 'wRd4', s('d5')); // arrives at √18 ≈ 4.24, enters d5 one second later
    const entered = Math.hypot(3, 3) + 1;
    // From d5, d6 is one square away: seen 0.5s after arriving, heard 5s later (d5 → a1).
    await until(entered + 0.5 + 5 - 0.01);
    expect(known('w', 'd6').refreshedAt / 1000).toBeLessThan(entered + 5);
    await until(entered + 0.5 + 5);
    expect(known('w', 'd6').refreshedAt / 1000).toBeCloseTo(entered + 5.5, TOLERANCE);
  });

  it('observation must expand faster than pieces move', () => {
    const config = cloneConfig(DEFAULT_CONFIG);
    expect(validateConfig(config)).toEqual([]);
    config.observeSpeed.R = config.moveSpeed.R;
    expect(validateConfig(config)).toContain('observeSpeed.R must be greater than moveSpeed.R');
  });
});

describe('event signals', () => {
  it('both sides are told about a capture, each after its own delay', async () => {
    const { game, s, until, known } = makeGame(['wKe1', 'wRa1', 'bPa5', 'bKh8']);
    game.issueCommand('w', 'wRa1', s('a8')); // captures on a5 at 8s
    const whiteHears = 8 + Math.hypot(4, 4); // a5 → e1
    const blackHears = 8 + Math.hypot(7, 3); // a5 → h8
    await until(whiteHears - 0.01);
    expect(game.knowledge.w.capturedByMe).toEqual([]);
    await until(whiteHears);
    expect(game.knowledge.w.capturedByMe).toEqual(['P']);

    await until(blackHears - 0.01);
    expect(game.viewFor('b').pieces.map((p) => p.id)).toContain('bPa5'); // not told yet
    expect(known('b', 'a5').piece).toBeNull();
    await until(blackHears);
    expect(game.viewFor('b').pieces.map((p) => p.id)).not.toContain('bPa5');
    expect(game.knowledge.b.capturedOfMine).toEqual(['P']);
    expect(known('b', 'a5').piece?.id).toBe('wRa1'); // learns who took it
  });

  it('a pawn reports an enemy arriving diagonally in front of it', async () => {
    const { game, s, until, known } = makeGame(['wKa1', 'wPd4', 'bKh8', 'bBg7']);
    game.issueCommand('b', 'bBg7', s('e5')); // command √2, then two √2 steps → 3√2
    const heard = 3 * Math.SQRT2 + Math.hypot(3, 3); // pawn d4 → king a1
    await until(heard - 0.01);
    expect(known('w', 'e5').piece).toBeNull();
    await until(heard);
    expect(known('w', 'e5').piece?.id).toBe('bBg7');
  });

  it('squares around the king are seen without delay', async () => {
    const { game, s, until, known } = makeGame(['wKe1', 'bKe8', 'bNg3']);
    game.issueCommand('b', 'bNg3', s('e2'));
    const lands = Math.hypot(2, 5) + Math.sqrt(5);
    await until(lands);
    expect(known('w', 'e2').piece?.id).toBe('bNg3');
    expect(known('w', 'e2').refreshedAt / 1000).toBeCloseTo(lands, TOLERANCE);
  });

  it('keeps three separate boards: the truth and one per player', async () => {
    const { game, s, until, known } = makeGame(['wKe1', 'wRa1', 'bKe8', 'bRh8']);
    game.issueCommand('b', 'bRh8', s('h6'));
    await until(5);
    expect(game.pieceAt(s('h6'))?.id).toBe('bRh8');
    expect(known('w', 'h8').piece?.id).toBe('bRh8'); // white still believes h8
    expect(known('b', 'h6').piece).toBeNull(); // own pieces are not stored as knowledge
    expect(game.viewFor('b').pieces.find((p) => p.id === 'bRh8')!.square).toBe(s('h6'));
  });
});
