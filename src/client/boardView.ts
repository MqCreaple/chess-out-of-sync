/**
 * Renders a PlayerView onto the DOM board: squares, pieces, fog masks, move hints,
 * target "ghost" pieces with dashed lines, and the promotion / cancel popups.
 */
import {
  Color, fileOf, GLYPHS, PieceInfo, PieceType, PROMOTION_TYPES, rankOf, sq, Square,
} from '../shared/board';
import { PlayerView, TruePiece } from '../shared/protocol';
import { fogFor } from './fog';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface SquareEls {
  root: HTMLDivElement;
  piece: HTMLSpanElement;
  ghost: HTMLSpanElement;
  mask: HTMLDivElement;
  hint: HTMLDivElement;
}

export interface RenderState {
  view: PlayerView;
  /** Estimated current game time (ms). */
  now: number;
  selected: string | null;
  hints: Square[];
  /** Debug: keep out-of-view squares semi-grey with their last known pieces. */
  showStale: boolean;
}

export class BoardView {
  private squares: SquareEls[] = [];
  private orientation: Color = 'w';
  private readonly lines: SVGSVGElement;
  private popup: HTMLDivElement | null = null;

  constructor(private readonly el: HTMLElement, private readonly onClick: (square: Square) => void) {
    this.lines = document.createElementNS(SVG_NS, 'svg');
    this.lines.setAttribute('viewBox', '0 0 8 8');
    this.lines.classList.add('lines');
    this.build();
  }

  setOrientation(color: Color): void {
    if (color === this.orientation) return;
    this.orientation = color;
    this.build();
  }

  /** Display row/column (0,0 = top-left) of a square for the current orientation. */
  private cell(s: Square): { row: number; col: number } {
    return this.orientation === 'w'
      ? { row: 7 - rankOf(s), col: fileOf(s) }
      : { row: rankOf(s), col: 7 - fileOf(s) };
  }

  private build(): void {
    this.el.replaceChildren();
    this.squares = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const s = this.orientation === 'w' ? sq(col, 7 - row) : sq(7 - col, row);
        const root = document.createElement('div');
        root.className = `sq ${(fileOf(s) + rankOf(s)) % 2 === 0 ? 'dark' : 'light'}`;
        root.style.gridRow = String(row + 1);
        root.style.gridColumn = String(col + 1);
        if (col === 7) root.append(label('rank', String(rankOf(s) + 1)));
        if (row === 7) root.append(label('file', String.fromCharCode(97 + fileOf(s))));
        const ghost = span('piece ghost');
        const piece = span('piece');
        const mask = div('mask');
        const hint = div('hint hidden');
        root.append(ghost, piece, mask, hint);
        root.addEventListener('click', () => this.onClick(s));
        this.squares[s] = { root, piece, ghost, mask, hint };
        this.el.append(root);
      }
    }
    this.el.append(this.lines);
  }

  render({ view, now, selected, hints, showStale }: RenderState): void {
    // God view (debug, server computer only) draws the real board instead of the player's.
    const god = view.god ?? null;
    const shown: TruePiece[] = god ?? view.pieces;
    const own = new Map(shown.map((p) => [p.square, p]));
    const ghosts = new Map<Square, PieceInfo>();
    for (const p of shown) {
      if (p.target !== null) ghosts.set(p.target, { ...p, type: p.promotion ?? p.type });
    }
    const direct = new Set(view.direct);
    const inView = new Set(view.inView);
    const hintSet = new Set(hints);

    for (let s = 0; s < 64; s++) {
      const els = this.squares[s];
      const cell = view.cells[s];
      const fog = god ? { opacity: 0, showPieces: false } : fogFor({
        ageMs: now - cell.refreshedAt, fogSeconds: view.config.fogSeconds,
        direct: direct.has(s), inView: inView.has(s), showStale,
      });
      const enemy = fog.showPieces ? cell.piece : null;
      setPiece(els.piece, own.get(s) ?? enemy);
      setPiece(els.ghost, ghosts.get(s) ?? null);
      els.mask.style.opacity = fog.opacity.toFixed(3);
      els.hint.classList.toggle('hidden', !hintSet.has(s));
      els.hint.classList.toggle('occupied', !!enemy || own.has(s));
      els.root.classList.toggle('selected', own.get(s)?.id === selected);
      els.root.classList.toggle('target', ghosts.has(s));
    }
    this.drawTargetLines(shown);
  }

  /** Dashed line from each moving piece to its target. */
  private drawTargetLines(pieces: TruePiece[]): void {
    const parts: string[] = [];
    for (const p of pieces) {
      if (p.target === null) continue;
      const a = this.cell(p.square);
      const b = this.cell(p.target);
      const colour = p.color === 'w' ? '#ffffff' : '#111111';
      parts.push(`<line x1="${a.col + 0.5}" y1="${a.row + 0.5}" x2="${b.col + 0.5}" y2="${b.row + 0.5}"
        stroke="${colour}" stroke-opacity="0.85" stroke-width="0.07" stroke-dasharray="0.18 0.14" stroke-linecap="round"/>`);
    }
    const html = parts.join('');
    if (this.lines.innerHTML !== html) this.lines.innerHTML = html;
  }

  /** Floating column of promotion choices over the target square. */
  showPromotion(target: Square, color: Color, onPick: (type: PieceType) => void): void {
    const popup = this.openPopup(target, 'popup');
    for (const type of PROMOTION_TYPES) {
      const b = document.createElement('button');
      b.innerHTML = `<span class="piece ${color}" style="position:static">${GLYPHS[type]}</span>`;
      b.title = type;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closePopup();
        onPick(type);
      });
      popup.append(b);
    }
  }

  /** Small "cancel move" button next to a piece that already has a target. */
  showCancel(square: Square, onCancel: () => void): void {
    const popup = this.openPopup(square, 'popup cancel');
    const b = document.createElement('button');
    b.textContent = 'Cancel move';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closePopup();
      onCancel();
    });
    popup.append(b);
  }

  closePopup(): void {
    this.popup?.remove();
    this.popup = null;
  }

  private openPopup(anchor: Square, className: string): HTMLDivElement {
    this.closePopup();
    const { row, col } = this.cell(anchor);
    const popup = div(className);
    popup.style.left = `${col * 12.5}%`;
    if (row <= 3) popup.style.top = `${row * 12.5}%`;
    else popup.style.bottom = `${(7 - row) * 12.5}%`;
    this.el.append(popup);
    this.popup = popup;
    return popup;
  }
}

function setPiece(el: HTMLElement, piece: PieceInfo | null): void {
  const text = piece ? GLYPHS[piece.type] : '';
  const cls = piece ? piece.color : '';
  if (el.textContent !== text) el.textContent = text;
  if (el.dataset.color !== cls) {
    el.classList.remove('w', 'b');
    if (cls) el.classList.add(cls);
    el.dataset.color = cls;
  }
}

function div(className: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  return d;
}

function span(className: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = className;
  return s;
}

function label(kind: 'rank' | 'file', text: string): HTMLSpanElement {
  const s = span(`coord ${kind}`);
  s.textContent = text;
  return s;
}
