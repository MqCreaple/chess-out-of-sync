/**
 * Browser entry point: connects to the server, shows the lobby (room code, ready,
 * countdown) and the board, and turns clicks into commands.
 */
import { Color, colorName, GLYPHS, PieceType, Square } from '../shared/board';
import { BotLevel, ClientMessage, OwnPiece, PlayerView, ServerMessage } from '../shared/protocol';
import { availableCastling, commandTargets, needsPromotion } from '../shared/rules';
import { BoardView } from './boardView';
import { DebugPanel } from './debugPanel';
import { playSound, unlockAudio } from './sound';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Lobby = Extract<ServerMessage, { t: 'lobby' }>;

const state = {
  lobby: null as Lobby | null,
  view: null as PlayerView | null,
  /** performance.now() when the latest view arrived, to extrapolate game time. */
  viewReceivedAt: 0,
  selected: null as string | null,
  ready: false,
  countdown: 0,
};

// ---------------------------------------------------------------- networking

const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
const send = (msg: ClientMessage) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(msg));

socket.addEventListener('open', () => setStatus('Connected. Enter a room code shared with your opponent.'));
socket.addEventListener('close', () => setStatus('Disconnected from server. Reload the page to reconnect.'));
socket.addEventListener('message', (e) => handle(JSON.parse(e.data) as ServerMessage));

function handle(msg: ServerMessage): void {
  switch (msg.t) {
    case 'lobby':
      state.lobby = msg;
      debug.setHost(msg.host);
      debug.resendGodView();
      if (msg.phase === 'playing') state.countdown = 0;
      board.setOrientation(msg.you);
      renderLobby();
      break;
    case 'countdown':
      state.countdown = msg.seconds;
      renderOverlay();
      break;
    case 'view':
      state.view = msg.view;
      state.viewReceivedAt = performance.now();
      debug.sync(msg.view.config);
      renderSide();
      break;
    case 'sound':
      playSound(msg.kind);
      break;
    case 'error':
      showMessage(msg.message);
      break;
    case 'debug:text':
      DebugPanel.showText(msg.title, msg.filename, msg.text);
      break;
  }
}

// ---------------------------------------------------------------- board interaction

const board = new BoardView($('board'), onSquareClick);
const debug = new DebugPanel(send);

const myPieces = (): OwnPiece[] => state.view?.pieces ?? [];
const selectedPiece = () => myPieces().find((p) => p.id === state.selected) ?? null;
const playing = () => state.lobby?.phase === 'playing' && state.view?.status === 'playing';

/** Where an idle piece may be sent (castling worked out from the pieces we know). */
function targetsOf(piece: OwnPiece): Square[] {
  if (piece.target !== null) return [];
  const cells = state.view?.cells ?? [];
  const ownAt = (s: Square) => myPieces().find((p) => p.square === s);
  const castling = availableCastling(piece,
    (s) => { const r = ownAt(s); return r?.type === 'R' && r.unmoved && r.target === null; },
    (s) => !!ownAt(s) || !!cells[s]?.piece);
  return commandTargets(piece.type, piece.color, piece.square, {
    castling,
    knownEnemy: (s) => !!cells[s]?.piece, // knowledge cells only ever hold enemy pieces
  });
}

function onSquareClick(square: Square): void {
  board.closePopup();
  if (!playing()) return;
  const clicked = myPieces().find((p) => p.square === square);
  const selected = selectedPiece();

  if (selected && !clicked && targetsOf(selected).includes(square)) {
    if (needsPromotion(selected.type, selected.color, square)) {
      board.showPromotion(square, selected.color, (type: PieceType) => command(selected, square, type));
    } else {
      command(selected, square);
    }
    return;
  }
  if (clicked && clicked.id !== state.selected) {
    state.selected = clicked.id;
    if (clicked.target !== null) {
      board.showCancel(square, () => send({ t: 'cancel', pieceId: clicked.id }));
    }
    return;
  }
  state.selected = null;
}

function command(piece: OwnPiece, to: Square, promotion?: PieceType): void {
  send({ t: 'command', pieceId: piece.id, to, promotion });
  state.selected = null;
}

/** Redraw the board every frame so the fog fades smoothly. */
function frame(): void {
  if (state.view) {
    const now = state.view.now + (performance.now() - state.viewReceivedAt);
    const selected = selectedPiece();
    if (state.selected && !selected) state.selected = null;
    board.render({
      view: state.view, now, selected: state.selected,
      hints: selected && playing() ? targetsOf(selected) : [],
      showStale: debug.showStale,
    });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- side panel & lobby

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  unlockAudio();
  send({ t: 'join', room: $<HTMLInputElement>('room-code').value });
});

$('play-bot').addEventListener('click', () => {
  unlockAudio();
  send({ t: 'play-bot', level: $<HTMLSelectElement>('bot-level').value as BotLevel });
});

$('ready-btn').addEventListener('click', () => {
  unlockAudio();
  state.ready = !(state.lobby && state.lobby.seats[state.lobby.you].ready);
  send({ t: 'ready', ready: state.ready });
});

function setStatus(text: string): void {
  $('status').textContent = text;
}

let messageTimer = 0;
function showMessage(text: string): void {
  $('message').textContent = text;
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => ($('message').textContent = ''), 5000);
}

function renderLobby(): void {
  const lobby = state.lobby;
  if (!lobby) return;
  $('join-form').classList.add('hidden');
  $('bot-form').classList.add('hidden');
  const seatLine = (c: Color) => {
    const s = lobby.seats[c];
    const who = c === lobby.you ? ' (you)' : '';
    const inGame = lobby.phase === 'playing' || lobby.phase === 'countdown';
    const status = !s.connected ? '— waiting for player' : inGame ? '♟ playing' : s.ready ? '✅ ready' : '⏳ not ready';
    const name = s.bot ? ' 🤖 Computer' : '';
    return `<div>${colorName(c)}${who}${name}: ${status}</div>`;
  };
  const seats = $('seats');
  seats.classList.remove('hidden');
  const vsComputer = lobby.seats.w.bot || lobby.seats.b.bot;
  const title = vsComputer ? 'Game against the computer' : `Room ${lobby.room}`;
  seats.innerHTML = `<div><b>${title}</b></div>${seatLine('w')}${seatLine('b')}`;

  const readyBtn = $('ready-btn');
  const canReady = lobby.phase === 'waiting' || lobby.phase === 'over';
  readyBtn.classList.toggle('hidden', !canReady);
  const meReady = lobby.seats[lobby.you].ready;
  readyBtn.textContent = meReady ? 'Not ready' : lobby.phase === 'over' ? 'Ready for rematch' : 'Ready';
  readyBtn.classList.toggle('on', meReady);

  const phaseText: Record<Lobby['phase'], string> = {
    waiting: vsComputer ? 'Press Ready to start.' : 'Waiting for both players to be ready.',
    countdown: 'Get ready…',
    playing: `You play ${colorName(lobby.you)}. Click a piece, then a square.`,
    over: 'Game over.',
  };
  setStatus(phaseText[lobby.phase]);
  if (lobby.phase === 'waiting') state.countdown = 0;
  renderOverlay();
}

function renderOverlay(): void {
  const overlay = $('overlay');
  const view = state.view;
  let html = '';
  if (state.lobby?.phase === 'countdown' && state.countdown > 0) {
    html = String(state.countdown);
  } else if (state.lobby?.phase === 'over' && view?.winner) {
    html = `${colorName(view.winner)} wins<small>${view.winner === view.color ? 'You captured the king!' : 'Your king was captured.'}</small>`;
  } else if (!state.lobby || state.lobby.phase === 'waiting') {
    html = '<small>Waiting for both players to press Ready</small>';
  }
  overlay.innerHTML = html;
  overlay.classList.toggle('hidden', !html);
}

function renderSide(): void {
  const view = state.view!;
  const glyphs = (types: PieceType[], color: Color) =>
    types.map((t) => `<span class="${color}">${GLYPHS[t]}</span>`).join('');
  const enemy: Color = view.color === 'w' ? 'b' : 'w';
  const byMe = glyphs(view.captured.byMe, enemy);
  const ofMine = glyphs(view.captured.ofMine, view.color);
  if ($('captured-by-me').innerHTML !== byMe) $('captured-by-me').innerHTML = byMe;
  if ($('captured-of-mine').innerHTML !== ofMine) $('captured-of-mine').innerHTML = ofMine;
  renderOverlay();
}
