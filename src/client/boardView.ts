/**
 * Renders a PlayerView onto the DOM board: squares, pieces, fog masks, move hints,
 * target ghosts with dashed lines, countdown timers, and the promotion popup.
 */
import {
  Color, fileOf, GLYPHS, PieceInfo, PieceType, PROMOTION_TYPES, rankOf, sq, Square,
} from '../shared/board';
import { DEFAULT_CONFIG } from '../shared/config';
import { PieceTimer, PlayerView } from '../shared/protocol';
import { isSquareAttacked } from '../shared/rules';
import { fogFor } from './fog';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_TIMER_CIRCLES = 6;
const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact' });
const timerLabels: Record<PieceTimer['kind'], string> = {
  command: 'Order arrival', step: 'Next square', cancel: 'Cancellation arrival', cooldown: 'Capture cooldown',
};

interface SquareEls {
  root: HTMLDivElement;
  piece: HTMLSpanElement;
  ghost: HTMLSpanElement;
  mask: HTMLDivElement;
  hint: HTMLDivElement;
  timers: HTMLDivElement;
}

export interface RenderState {
  view: PlayerView;
  playing: boolean;
  /** Estimated current game time (ms). */
  now: number;
  selected: string | null;
  hints: Square[];
  tutorialSources?: Square[];
  tutorialTargets?: Square[];
  /** Debug: keep out-of-view squares semi-grey with their last known pieces. */
  showStale: boolean;
}

export class BoardView {
  private squares: SquareEls[] = [];
  private orientation: Color = 'w';
  private readonly lines: SVGSVGElement;
  private popup: HTMLDivElement | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly onClick: (square: Square) => void,
    private readonly onRightClick: (square: Square) => void,
  ) {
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
        const timers = div('timers');
        root.append(ghost, piece, mask, hint, timers);
        root.addEventListener('click', () => this.onClick(s));
        root.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          this.onRightClick(s);
        });
        this.squares[s] = { root, piece, ghost, mask, hint, timers };
        this.el.append(root);
      }
    }
    this.el.append(this.lines);
  }

  render({ view, playing, now, selected, hints, showStale, tutorialSources = [], tutorialTargets = [] }: RenderState): void {
    const own = new Map(view.pieces.map((p) => [p.square, p]));
    const ghosts = new Map<Square, PieceInfo>();
    for (const p of view.pieces) {
      if (p.target !== null) ghosts.set(p.target, { ...p, type: p.promotion ?? p.type });
    }
    const direct = new Set(view.direct);
    const hintSet = new Set(hints);
    const circleSeconds = view.config.timerCircleSeconds ?? DEFAULT_CONFIG.timerCircleSeconds;
    const fog = view.cells.map((cell, s) => fogFor(now - cell.refreshedAt, view.config.fogSeconds, direct.has(s), showStale));
    const position = view.cells.map((cell, s) => own.get(s) ?? (fog[s].showPieces ? cell.piece : null));

    for (let s = 0; s < 64; s++) {
      const els = this.squares[s];
      const friendly = own.get(s);
      const piece = position[s];
      const inCheck = playing && piece?.type === 'K' && isSquareAttacked(position, s, piece.color);
      setPiece(els.piece, piece);
      setPiece(els.ghost, ghosts.get(s) ?? null);
      els.mask.style.opacity = fog[s].opacity.toFixed(3);
      els.hint.classList.toggle('hidden', !hintSet.has(s));
      els.hint.classList.toggle('occupied', !!piece);
      els.root.classList.toggle('selected', friendly?.id === selected);
      els.root.classList.toggle('in-check', inCheck);
      els.root.classList.toggle('opponent-in-check', inCheck && piece.color !== view.color);
      els.root.classList.toggle('tutorial-source', tutorialSources.includes(s));
      els.root.classList.toggle('tutorial-target', tutorialTargets.includes(s));
      const timers = friendly?.timers?.map((timer) => timerRow(timer, now, circleSeconds)).join('') ?? '';
      if (els.timers.innerHTML !== timers) els.timers.innerHTML = timers;
    }
    this.drawTargetLines(view);
  }

  /** Dashed line from each moving piece to its target. */
  private drawTargetLines(view: PlayerView): void {
    const parts: string[] = [];
    for (const p of view.pieces) {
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
    const popup = this.openPopup(target);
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

  closePopup(): void {
    this.popup?.remove();
    this.popup = null;
  }

  private openPopup(anchor: Square): HTMLDivElement {
    this.closePopup();
    const { row, col } = this.cell(anchor);
    const popup = div('popup');
    popup.style.left = `${col * 12.5}%`;
    if (row <= 3) popup.style.top = `${row * 12.5}%`;
    else popup.style.bottom = `${(7 - row) * 12.5}%`;
    this.el.append(popup);
    this.popup = popup;
    return popup;
  }
}

function timerRow(timer: PieceTimer, now: number, circleSeconds: number): string {
  const remaining = (timer.endsAt - now) / 1000;
  if (remaining <= 0) return '';
  const count = Math.max(1, Math.ceil(remaining / circleSeconds));
  // Only the leftmost circle drains. Later circles stay full until their turn.
  const first = (remaining % circleSeconds) / circleSeconds || 1;
  const shown = count > MAX_TIMER_CIRCLES ? MAX_TIMER_CIRCLES - 1 : count;
  const extra = count > shown ? `<span>+${compactNumber.format(count - shown)}</span>` : '';
  const label = `${timerLabels[timer.kind]}, ${Math.ceil(remaining * 10) / 10} seconds`;
  const circles = '<span class="timer-circle"></span>'.repeat(shown);
  return `<div class="timer-row ${timer.kind}" role="img" aria-label="${label}" style="--timer-progress:${Math.ceil(first * 100)}%">${circles}${extra}</div>`;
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
