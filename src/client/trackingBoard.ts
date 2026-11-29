import { Color, colorName, fileOf, GLYPHS, initialPosition, PieceInfo, PIECE_NAMES, rankOf, sq, Square, squareName } from '../shared/board';

interface TrackedPiece extends PieceInfo {
  square: Square | null;
}

/** A local scratch board. Positions come from the starting setup and manual edits. */
export class TrackingBoard {
  private pieces: TrackedPiece[] = [];
  private squares: HTMLButtonElement[] = [];
  private selected: TrackedPiece | null = null;
  private dragging: TrackedPiece | null = null;

  constructor(
    private readonly board: HTMLElement,
    tray: HTMLElement,
    private readonly captured: HTMLElement,
    capture: HTMLButtonElement,
  ) {
    this.acceptDrop(tray, null);
    capture.addEventListener('click', () => {
      if (this.selected) this.place(this.selected, null);
    });
  }

  reset(orientation: Color): void {
    this.pieces = initialPosition();
    this.dragging = null;
    this.selected = null;
    this.board.replaceChildren();
    this.squares = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const square = orientation === 'w' ? sq(col, 7 - row) : sq(7 - col, row);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `tracker-square ${(fileOf(square) + rankOf(square)) % 2 ? 'light' : 'dark'}`;
        if (col === 0) button.dataset.rank = String(rankOf(square) + 1);
        if (row === 7) button.dataset.file = squareName(square)[0];
        button.addEventListener('click', () => {
          const occupant = this.at(square);
          if (this.selected && this.selected !== occupant) this.place(this.selected, square);
          else this.select(this.selected ? null : occupant);
        });
        this.startDrag(button, () => this.at(square));
        this.acceptDrop(button, square);
        this.squares[square] = button;
        this.board.append(button);
      }
    }
    this.render();
  }

  private at(square: Square): TrackedPiece | null {
    return this.pieces.find((piece) => piece.square === square) ?? null;
  }

  private select(piece: TrackedPiece | null): void {
    this.selected = piece;
    for (const button of [...this.squares, ...this.captured.querySelectorAll('button')]) {
      if (button.dataset.piece) button.setAttribute('aria-pressed', String(button.dataset.piece === piece?.id));
    }
  }

  private place(piece: TrackedPiece, square: Square | null): void {
    if (square !== null && square !== piece.square) {
      const occupant = this.at(square);
      if (occupant) occupant.square = null;
    }
    piece.square = square;
    this.selected = null;
    this.render();
  }

  private startDrag(button: HTMLButtonElement, pieceAtSource: () => TrackedPiece | null): void {
    button.addEventListener('dragstart', (event) => {
      const piece = pieceAtSource();
      if (!piece || !event.dataTransfer) return;
      this.dragging = piece;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', piece.id);
    });
    button.addEventListener('dragend', () => { this.dragging = null; });
  }

  private acceptDrop(target: HTMLElement, square: Square | null): void {
    target.addEventListener('dragover', (event) => {
      if (!this.dragging || !event.dataTransfer) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    });
    target.addEventListener('drop', (event) => {
      const piece = this.dragging;
      if (!piece) return;
      event.preventDefault();
      this.dragging = null;
      this.place(piece, square);
    });
  }

  private paint(button: HTMLButtonElement, piece: TrackedPiece | null, location: string): void {
    button.textContent = piece ? GLYPHS[piece.type] : '';
    button.draggable = !!piece;
    button.classList.toggle('w', piece?.color === 'w');
    button.classList.toggle('b', piece?.color === 'b');
    button.setAttribute('aria-label', piece ? `${colorName(piece.color)} ${PIECE_NAMES[piece.type]} ${location}` : `Empty ${location}`);
    if (piece) {
      button.dataset.piece = piece.id;
      button.setAttribute('aria-pressed', 'false');
    } else {
      delete button.dataset.piece;
      button.removeAttribute('aria-pressed');
    }
  }

  private render(): void {
    this.squares.forEach((button, square) => this.paint(button, this.at(square), squareName(square)));
    const captured = this.pieces.filter((piece) => piece.square === null).map((piece) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tracker-piece';
      this.paint(button, piece, 'captured');
      button.addEventListener('click', () => this.select(this.selected === piece ? null : piece));
      this.startDrag(button, () => piece);
      return button;
    });
    this.captured.replaceChildren(...captured);
  }
}
