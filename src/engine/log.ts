/**
 * Debug log of every command, step and capture. Each line is time-stamped with
 * game time; `onLine` lets the server stream lines into a file.
 */
import { Color, colorName, PIECE_NAMES, PieceType, Square, squareName } from '../shared/board';

export interface LoggedPiece { color: Color; type: PieceType; square: Square }

export class GameLog {
  readonly lines: string[] = [];
  onLine?: (line: string) => void;

  constructor(private readonly now: () => number) {}

  write(message: string): void {
    const line = `[${(this.now() / 1000).toFixed(3).padStart(8)}s] ${message}`;
    this.lines.push(line);
    this.onLine?.(line);
  }

  /** "White Rook@a1" */
  static describe(p: LoggedPiece): string {
    return `${colorName(p.color)} ${PIECE_NAMES[p.type]}@${squareName(p.square)}`;
  }

  text(): string {
    return this.lines.join('\n') + '\n';
  }
}
