import { Color, InitialPiece, parseSquare, PieceType, Square, squareName } from '../src/shared/board';
import { DEFAULT_CONFIG, GameConfig, cloneConfig } from '../src/shared/config';
import { VirtualClock } from '../src/engine/clock';
import { Game } from '../src/engine/game';

/** Round, easy-to-reason-about speeds for tests (squares per second). */
export function testConfig(overrides: Partial<GameConfig> = {}): GameConfig {
  const c = cloneConfig(DEFAULT_CONFIG);
  c.moveSpeed = { K: 1, Q: 1, R: 1, B: 1, N: 1, P: 1 };
  c.observeSpeed = { K: 2, Q: 2, R: 2, B: 2, N: 2, P: 2 };
  c.commandSpeed = 1;
  c.signalSpeed = 1;
  return { ...c, ...overrides };
}

/** Builds a setup from tokens like "wKe1" (colour, type, square). Ids equal the tokens. */
export function setup(...tokens: string[]): InitialPiece[] {
  return tokens.map((t) => ({
    id: t, color: t[0] as Color, type: t[1] as PieceType, square: parseSquare(t.slice(2)),
  }));
}

export function makeGame(tokens: string[], config: GameConfig = testConfig()) {
  const clock = new VirtualClock();
  const game = new Game({ clock, config, setup: setup(...tokens) });
  game.start();
  /** Square name the piece with this id stands on. */
  const at = (id: string) => squareName(game.pieceById(id)!.square);
  const s = (name: string): Square => parseSquare(name);
  /**
   * Advance the simulation to an absolute time in seconds. A microsecond of slack makes
   * events computed with a different floating-point sum land on the expected side.
   */
  const until = (seconds: number) => clock.advance(seconds * 1000 + 1e-3 - clock.now());
  const known = (color: Color, name: string) => game.knowledge[color].cells[parseSquare(name)];
  return { game, clock, at, s, until, known };
}
