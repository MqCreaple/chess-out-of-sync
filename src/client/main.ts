/**
 * Browser entry point: connects to the server, shows the lobby (room code, ready,
 * countdown) and the board, and turns clicks into commands.
 */
import { Color, colorName, GLYPHS, opponent, PIECE_NAMES, PIECE_TYPES, PieceType, Square } from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { BotLevel, ClientMessage, GameMode, OwnPiece, PlayerView, ServerMessage } from '../shared/protocol';
import { availableCastling, commandTargets, needsPromotion } from '../shared/rules';
import { BoardView } from './boardView';
import { ConfigForm, DebugPanel } from './debugPanel';
import { MarshalConsole } from './marshalConsole';
import { ReplayViewer } from './replayViewer';
import { playSound, playTelegraph, unlockAudio } from './sound';
import { TrackingBoard } from './trackingBoard';
import { Tutorial } from './tutorial';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Lobby = Extract<ServerMessage, { t: 'lobby' }>;

interface GameDefaults {
  config: GameConfig;
  showStale: boolean;
}

const defaultsKey = 'async-chess.game-defaults';
let gameDefaults = readGameDefaults();
let roomRequest: 'create' | 'join' | 'play-bot' | null = null;
let createMode: GameMode = 'board';

const state = {
  lobby: null as Lobby | null,
  view: null as PlayerView | null,
  /** performance.now() when the latest view arrived, to extrapolate game time. */
  viewReceivedAt: 0,
  selected: null as string | null,
  countdown: 0,
};

// ---------------------------------------------------------------- networking

const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
const send = (msg: ClientMessage) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(msg));

socket.addEventListener('open', () => {
  $('title-status').textContent = '';
  updateRoomButtons();
});
socket.addEventListener('close', () => {
  const message = 'Disconnected from server. Reload the page to reconnect.';
  roomRequest = null;
  if (state.lobby) {
    if (state.lobby.mode === 'marshal') marshal.setStatus(message, false);
    else $('message').textContent = message;
    readyButton.disabled = true;
  }
  $('title-status').textContent = message;
  $('join-error').textContent = message;
  updateRoomButtons();
});
socket.addEventListener('message', (e) => handle(JSON.parse(e.data) as ServerMessage));

function handle(msg: ServerMessage): void {
  switch (msg.t) {
    case 'lobby': {
      const isMarshal = msg.mode === 'marshal';
      if (!state.lobby) {
        debug.showStale = (roomRequest === 'create' || roomRequest === 'play-bot') && gameDefaults.showStale;
        roomRequest = null;
        $('title-screen').classList.add('hidden');
        $('game-screen').classList.remove('hidden');
        if (joinDialog.open) joinDialog.close();
      }
      if (isMarshal && (!state.lobby || (msg.phase === 'playing' && state.lobby.phase === 'countdown'))) {
        trackingBoard.reset(msg.you);
      }
      if (isMarshal && msg.phase === 'countdown' && state.lobby?.phase !== 'countdown') {
        marshal.reset();
        state.view = null;
      }
      state.lobby = msg;
      if (msg.phase === 'playing') state.countdown = 0;
      $('game-screen').classList.toggle('marshal-layout', isMarshal);
      $('board-wrap').classList.toggle('hidden', isMarshal);
      $('marshal-feeds').classList.toggle('hidden', !isMarshal);
      $('marshal-controls').classList.toggle('hidden', !isMarshal);
      $('marshal-status').classList.toggle('hidden', !isMarshal);
      $('capture-bar').classList.toggle('hidden', isMarshal);
      if (!isMarshal) board.setOrientation(msg.you);
      debug.sync(msg.config);
      renderLobby();
      break;
    }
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
    case 'marshal:report':
      marshal.report(msg.at, msg.message);
      playTelegraph('receive');
      break;
    case 'marshal:command':
      marshal.updateCommand(msg.id, msg.at, msg.message);
      break;
    case 'error':
      if (state.lobby) {
        if (state.lobby.mode === 'marshal') marshal.showError(msg.message);
        else showMessage(msg.message);
      } else {
        $(joinDialog.open ? 'join-error' : 'title-status').textContent = msg.message;
        roomRequest = null;
        updateRoomButtons();
      }
      break;
    case 'replay':
      replayViewer.open(msg.replay, state.lobby?.you ?? 'w');
      break;
    case 'debug:text':
      DebugPanel.showText(msg.title, msg.filename, msg.text);
      break;
  }
}

// ---------------------------------------------------------------- board interaction

const board = new BoardView($('board'), onSquareClick, onSquareRightClick);
const debug = new DebugPanel(send);
const marshal = new MarshalConsole((notation) => {
  if (socket.readyState !== WebSocket.OPEN) return;
  send({ t: 'marshal:order', notation });
  playTelegraph('send');
});
const replayViewer = new ReplayViewer();
const trackingBoard = new TrackingBoard($('marshal-tracker'), $('tracker-tray'), $('tracker-captured-pieces'), $('tracker-capture'));

const myPieces = (): OwnPiece[] => state.view?.pieces ?? [];
const selectedPiece = () => myPieces().find((p) => p.id === state.selected) ?? null;
const playing = () => state.lobby?.phase === 'playing' && state.view?.status === 'playing';

/** Where an idle piece may be sent (castling worked out from the pieces we know). */
function targetsOf(piece: OwnPiece): Square[] {
  const view = state.view;
  if (!view || piece.target !== null) return [];
  const { cells } = view;
  const ownAt = (s: Square) => view.pieces.find((p) => p.square === s);
  const castling = availableCastling(piece,
    (s) => { const r = ownAt(s); return r?.type === 'R' && r.unmoved && r.target === null; },
    (s) => !!ownAt(s) || !!cells[s]?.piece);
  return commandTargets(piece.type, piece.color, piece.square, { castling });
}

function onSquareClick(square: Square): void {
  board.closePopup();
  if (!playing()) return;
  const clicked = myPieces().find((p) => p.square === square);
  const selected = selectedPiece();

  if (selected && targetsOf(selected).includes(square)) {
    if (needsPromotion(selected.type, selected.color, square)) {
      board.showPromotion(square, selected.color, (type: PieceType) => command(selected, square, type));
    } else {
      command(selected, square);
    }
    return;
  }
  if (clicked && clicked.id !== state.selected) {
    state.selected = clicked.id;
    return;
  }
  state.selected = null;
}

function onSquareRightClick(square: Square): void {
  if (!playing()) return;
  const piece = myPieces().find((p) => p.square === square);
  if (!piece || piece.target === null) return;
  board.closePopup();
  send({ t: 'cancel', pieceId: piece.id });
}

function command(piece: OwnPiece, to: Square, promotion?: PieceType): void {
  send({ t: 'command', pieceId: piece.id, to, promotion });
  state.selected = null;
}

/** Redraw the board every frame so the fog fades smoothly. */
function frame(): void {
  if (state.view && state.lobby?.mode !== 'marshal') {
    const now = state.view.now + (performance.now() - state.viewReceivedAt);
    const selected = selectedPiece();
    const active = playing();
    if (state.selected && !selected) state.selected = null;
    board.render({
      view: state.view, playing: active, now, selected: state.selected,
      hints: selected && active ? targetsOf(selected) : [],
      showStale: debug.showStale,
    });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- title screen

const joinDialog = $<HTMLDialogElement>('join-dialog');
const settingsDialog = $<HTMLDialogElement>('settings-dialog');
const defaultShowStale = $<HTMLInputElement>('default-show-stale');
const settingsForm = new ConfigForm($('settings-form'), $('settings-errors'), (config) => {
  gameDefaults = { config, showStale: defaultShowStale.checked };
  try {
    localStorage.setItem(defaultsKey, JSON.stringify(gameDefaults));
    $('title-status').textContent = 'Game settings saved.';
  } catch {
    $('title-status').textContent = 'Game settings saved for this visit. Browser storage is unavailable.';
  }
  settingsDialog.close();
});

function readGameDefaults(): GameDefaults {
  try {
    const saved = localStorage.getItem(defaultsKey);
    const defaults = saved ? JSON.parse(saved) as GameDefaults : null;
    if (defaults && validateConfig(defaults.config).length === 0) {
      return { config: cloneConfig(defaults.config), showStale: defaults.showStale === true };
    }
  } catch {
    // Use the standard defaults if storage is unavailable or contains invalid data.
  }
  return { config: DEFAULT_CONFIG, showStale: false };
}

function updateRoomButtons(): void {
  const disabled = socket.readyState !== WebSocket.OPEN || roomRequest !== null;
  for (const id of ['create-game', 'join-game', 'join-submit']) {
    $<HTMLButtonElement>(id).disabled = disabled;
  }
  const marshalMode = createMode === 'marshal';
  $<HTMLButtonElement>('play-bot').disabled = disabled || marshalMode;
  $<HTMLSelectElement>('bot-level').disabled = marshalMode;
}

$('create-game').addEventListener('click', () => {
  if (roomRequest || socket.readyState !== WebSocket.OPEN) return;
  unlockAudio();
  roomRequest = 'create';
  $('title-status').textContent = 'Creating room…';
  updateRoomButtons();
  send({ t: 'create', config: gameDefaults.config, mode: createMode });
});

$('play-bot').addEventListener('click', () => {
  if (createMode === 'marshal' || roomRequest || socket.readyState !== WebSocket.OPEN) return;
  unlockAudio();
  roomRequest = 'play-bot';
  $('title-status').textContent = 'Starting a game against the computer…';
  updateRoomButtons();
  send({ t: 'play-bot', config: gameDefaults.config, level: $<HTMLSelectElement>('bot-level').value as BotLevel });
});

const marshalToggle = $('marshal-mode');
marshalToggle.addEventListener('click', () => {
  createMode = createMode === 'board' ? 'marshal' : 'board';
  marshalToggle.setAttribute('aria-pressed', String(createMode === 'marshal'));
  updateRoomButtons();
});

const tutorial = new Tutorial();
$('rules-btn').addEventListener('click', () => tutorial.open());

$('join-game').addEventListener('click', () => {
  $('join-error').textContent = '';
  joinDialog.showModal();
});
$('join-cancel').addEventListener('click', () => joinDialog.close());

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (roomRequest || socket.readyState !== WebSocket.OPEN) return;
  unlockAudio();
  roomRequest = 'join';
  $('join-error').textContent = '';
  updateRoomButtons();
  send({ t: 'join', room: $<HTMLInputElement>('room-code').value });
});

$('game-settings').addEventListener('click', () => {
  settingsForm.reset(gameDefaults.config);
  defaultShowStale.checked = gameDefaults.showStale;
  settingsDialog.showModal();
});
$('settings-cancel').addEventListener('click', () => settingsDialog.close());

// ---------------------------------------------------------------- side panel & lobby

const readyButton = $<HTMLButtonElement>('ready-btn');
readyButton.addEventListener('click', () => {
  if (readyButton.disabled || readyButton.classList.contains('hidden')) return;
  unlockAudio();
  readyButton.disabled = true;
  send({ t: 'ready', ready: true });
});

$('review-btn').addEventListener('click', () => send({ t: 'replay' }));

let messageTimer = 0;
function showMessage(text: string): void {
  $('message').textContent = text;
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => ($('message').textContent = ''), 5000);
}

function renderLobby(): void {
  const lobby = state.lobby;
  if (!lobby) return;
  const opponentSeat = lobby.seats[opponent(lobby.you)];
  $('room-code-display').textContent = lobby.room;
  $('room-code-label').classList.toggle('hidden', opponentSeat.bot);
  $('computer-opponent').classList.toggle('hidden', !opponentSeat.bot);
  const canReady = lobby.phase === 'waiting' || lobby.phase === 'over';
  readyButton.classList.toggle('hidden', !canReady);
  $('leave-room').classList.toggle('hidden', !canReady);
  $('review-btn').classList.toggle('hidden', !lobby.review || lobby.phase === 'countdown' || lobby.phase === 'playing');
  const opponentConnected = opponentSeat.connected;
  const alreadyReady = lobby.seats[lobby.you].ready;
  readyButton.disabled = !canReady || !opponentConnected || alreadyReady;
  if (!opponentConnected) readyButton.textContent = 'Waiting for opponent';
  else if (alreadyReady) readyButton.textContent = 'Opponent not ready';
  else readyButton.textContent = lobby.phase === 'over' ? 'Rematch' : 'Ready';
  if (lobby.phase === 'waiting') state.countdown = 0;
  renderOverlay();
}

function renderOverlay(): void {
  const overlay = $('overlay');
  const view = state.view;
  const lobby = state.lobby;
  if (lobby?.mode === 'marshal') {
    let status = colorName(lobby.you);
    if (lobby.phase === 'countdown' && state.countdown > 0) status = `Starting in ${state.countdown}…`;
    if (lobby.phase === 'over' && view?.winner) status = `${colorName(view.winner)} wins`;
    marshal.setStatus(status, playing() && socket.readyState === WebSocket.OPEN);
    return;
  }
  let html = '';
  if (state.lobby?.phase === 'countdown' && state.countdown > 0) {
    html = String(state.countdown);
  } else if (state.lobby?.phase === 'over' && view?.winner) {
    html = `${colorName(view.winner)} wins<small>${view.winner === view.color ? 'You captured the king!' : 'Your king was captured.'}</small>`;
  }
  overlay.innerHTML = html;
  overlay.classList.toggle('hidden', !html);
}

function renderSide(): void {
  const view = state.view!;
  if (state.lobby?.mode !== 'marshal') {
    renderCaptures($('captured-by-me'), view.captured.byMe, opponent(view.color));
    renderCaptures($('captured-of-mine'), view.captured.ofMine, view.color);
  }
  renderOverlay();
}

function renderCaptures(group: HTMLElement, pieces: PieceType[], color: Color): void {
  const glyphs = PIECE_TYPES.map((type) =>
    `<span class="${color}" role="img" aria-label="${PIECE_NAMES[type]}">${GLYPHS[type]}</span>`
      .repeat(pieces.filter((piece) => piece === type).length),
  ).join('');
  if (group.innerHTML === glyphs) return;
  group.innerHTML = glyphs;
  group.style.setProperty('--capture-count', String(Math.max(1, pieces.length)));
}
