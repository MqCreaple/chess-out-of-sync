/**
 * Log of every order, step and capture, written in algebraic notation. Each line is
 * time-stamped with game time; `onLine` lets the server stream lines into a file.
 */
import { Color, colorName, PieceType, Square } from '../shared/board';
import { pieceNotation } from '../shared/notation';

export interface LoggedPiece { color: Color; type: PieceType; square: Square }

export interface LogEntry {
  /** Game clock time (ms) when the line was written. */
  at: number;
  message: string;
}

export class GameLog {
  readonly entries: LogEntry[] = [];
  readonly lines: string[] = [];
  onLine?: (line: string) => void;

  constructor(private readonly now: () => number) {}

  /** Returns the game time the line was stamped with. */
  write(message: string): number {
    const at = this.now();
    const line = `[${(at / 1000).toFixed(3).padStart(8)}s] ${message}`;
    this.entries.push({ at, message });
    this.lines.push(line);
    this.onLine?.(line);
    return at;
  }

  /** "White Ra1", "Black e7" */
  static describe(p: LoggedPiece): string {
    return `${colorName(p.color)} ${pieceNotation(p.type, p.square)}`;
  }

  text(): string {
    return this.lines.join('\n') + '\n';
  }
}
