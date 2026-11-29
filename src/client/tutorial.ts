/**
 * The Rules tutorial on the title screen: a few short pages, each with a small
 * picture of the board, that teach a new player enough to start a game.
 */
import { GLYPHS, PieceType } from '../shared/board';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * A small board picture: one string per rank, one token per square.
 *   .  empty           K/k  white/black piece (upper case = White)
 *   K~ faded "target" copy of a piece      :  a square on a piece's route
 *   k! a piece about to be captured         K@ a piece with a countdown ring
 *   %  fading fog      #  unknown square (full fog)
 */
type Diagram = string[];

interface Step {
  title: string;
  body: string[];
  diagram?: Diagram;
}

export const STEPS: Step[] = [
  {
    title: 'No turns',
    body: [
      'Both players move at the same time. Give orders whenever you like, to as many pieces as you like.',
      'Check is only a warning, and there is no checkmate: <b>capture the enemy king to win</b>.',
    ],
    diagram: [
      '. . . . b~',
      '. . . : .',
      '. . b . .',
      '. . . . .',
      'R~ : : R .',
    ],
  },
  {
    title: 'Give an order',
    body: [
      'Click one of your pieces, then click a highlighted square.',
      'A faded copy and a dashed line show where the piece is heading. Each piece follows one order at a time.',
      '<b>Right-click</b> a piece to cancel its order. It stops where it is.',
    ],
    diagram: [
      '. . . . .',
      'R~ . . . .',
      ': . . . .',
      ': . . . .',
      'R . . K .',
    ],
  },
  {
    title: 'Orders take time',
    body: [
      'Orders are carried from your king to the piece, so <b>pieces far from your king react later</b>. Your king obeys at once.',
      'Rings on a piece count down: green until the order arrives, red until its next step.',
    ],
    diagram: [
      '. . . . P@',
      '. . . : .',
      '. . : . .',
      '. : . . .',
      'K . . . .',
    ],
  },
  {
    title: 'Pieces walk',
    body: [
      'A piece moves one square at a time along its path (a knight jumps straight to its square).',
      'Walking onto an enemy <b>captures</b> it, rests a moment, then keeps going. Your own piece in the way makes it wait.',
    ],
    diagram: [
      '. . . . .',
      '. . . . B~',
      '. . . : .',
      '. . p! . .',
      '. B . . .',
    ],
  },
  {
    title: 'Fog of war',
    body: [
      'You always see around your king and under your own pieces. Everything else is what your pieces report.',
      'Reports also travel back to your king, so <b>what you see is a little old</b>. Grey squares are getting stale; solid grey means unknown.',
    ],
    diagram: [
      '# # % % .',
      '# % . . .',
      '% . . . .',
      '. . . K .',
      '. . . . .',
    ],
  },
  {
    title: 'Normal chess moves',
    body: [
      'Pieces move as in chess. Pawns step straight ahead and <b>capture diagonally</b>; a diagonal order with nothing to take just stops.',
      'Castling works when king and rook have not moved and nothing stands between them. A pawn reaching the end promotes.',
    ],
    diagram: [
      '. . . . .',
      '. n! : . .',
      '. . P . .',
      '. . . . .',
      '. . . . .',
    ],
  },
  {
    title: 'Start a game',
    body: [
      '<b>Create Game</b> and send the six-digit room code to a friend, who picks <b>Join Game</b>. Both press <b>Ready</b>.',
      'Tip: keep your king near the action. The closer it is, the faster your orders arrive and the fresher your news.',
      'Want it all on one page? See the <a href="/rules">rules summary</a>.',
    ],
  },
];

/** HTML for a board picture. */
export function renderDiagram(diagram: Diagram): string {
  const rows = diagram.map((rank, r) => rank.trim().split(/\s+/).map((token, f) => {
    const dark = (r + f) % 2 === 1;
    const letter = token[0];
    const isPiece = /[kqrbnp]/i.test(letter);
    const classes = ['tut-sq', dark ? 'dark' : 'light'];
    let inner = '';
    if (isPiece) {
      const color = letter === letter.toUpperCase() ? 'w' : 'b';
      const flags = token.slice(1);
      const pieceClasses = ['tut-piece', color];
      if (flags.includes('~')) pieceClasses.push('ghost');
      if (flags.includes('!')) classes.push('threat');
      inner = `<span class="${pieceClasses.join(' ')}">${GLYPHS[letter.toUpperCase() as PieceType]}</span>`;
      if (flags.includes('@')) inner += '<span class="tut-ring"></span>';
    } else if (token === ':') {
      inner = '<span class="tut-dot"></span>';
    } else if (token === '%') {
      classes.push('fog-half');
    } else if (token === '#') {
      classes.push('fog-full');
    }
    return `<span class="${classes.join(' ')}">${inner}</span>`;
  }).join(''));
  const columns = diagram[0].trim().split(/\s+/).length;
  return `<div class="tut-board" style="--cols:${columns}" aria-hidden="true">${rows.join('')}</div>`;
}

export class Tutorial {
  private readonly dialog = $<HTMLDialogElement>('rules-dialog');
  private readonly content = $('rules-content');
  private readonly back = $<HTMLButtonElement>('rules-back');
  private readonly next = $<HTMLButtonElement>('rules-next');
  private readonly progress = $('rules-progress');
  private step = 0;

  constructor() {
    this.back.addEventListener('click', () => this.show(this.step - 1));
    this.next.addEventListener('click', () => {
      if (this.step === STEPS.length - 1) this.dialog.close();
      else this.show(this.step + 1);
    });
    $('rules-close').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' && this.step < STEPS.length - 1) this.show(this.step + 1);
      else if (e.key === 'ArrowLeft' && this.step > 0) this.show(this.step - 1);
      else return;
      e.preventDefault();
    });
  }

  open(): void {
    this.show(0);
    this.dialog.showModal();
    this.next.focus();
  }

  private show(index: number): void {
    this.step = Math.max(0, Math.min(index, STEPS.length - 1));
    const { title, body, diagram } = STEPS[this.step];
    this.content.innerHTML = `
      <h2 id="rules-heading">${title}</h2>
      ${diagram ? renderDiagram(diagram) : ''}
      ${body.map((p) => `<p>${p}</p>`).join('')}`;
    this.progress.innerHTML = STEPS.map((_, i) =>
      `<span class="${i === this.step ? 'on' : ''}"></span>`).join('');
    this.progress.setAttribute('aria-label', `Step ${this.step + 1} of ${STEPS.length}`);
    this.back.disabled = this.step === 0;
    this.next.textContent = this.step === STEPS.length - 1 ? 'Start playing' : 'Next';
  }
}
