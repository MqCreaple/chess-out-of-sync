/**
 * Browser entry point: connects to the server, shows the lobby (room code, ready,
 * countdown) and the board, and turns clicks into commands.
 */
import { Color, colorName, GLYPHS, opponent, parseSquare, PIECE_NAMES, PIECE_TYPES, PieceType, Square } from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { BotLevel, ClientMessage, GameMode, OwnPiece, PlayerView, ServerMessage } from '../shared/protocol';
import { availableCastling, commandTargets, isSquareAttacked, needsPromotion, trajectory } from '../shared/rules';
import { BoardView } from './boardView';
import { ConfigForm, DebugPanel } from './debugPanel';
import { MarshalConsole } from './marshalConsole';
import { ReplayViewer } from './replayViewer';
import { playSound, playTelegraph, unlockAudio } from './sound';
import { TrackingBoard } from './trackingBoard';
import { RuleHints } from './ruleHints';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Lobby = Extract<ServerMessage, { t: 'lobby' }>;

interface GameDefaults {
  config: GameConfig;
  showStale: boolean;
}

const defaultsKey = 'async-chess.game-defaults';
let tutorialActive = false;
let gameDefaults = readGameDefaults();
let roomRequest: 'create' | 'join' | 'play-bot' | 'play-tutorial' | null = null;
let createMode: GameMode = 'board';
const tutorial = {
  step: 0, complete: false, started: false, orders: new Set<string>(), orderCounts: new Map<string, number>(), captured: false,
  delayPhase: 'prepare' as 'prepare' | 'outbound' | 'return', delayBaseline: new Map<string, number>(),
  commandIssues: new Map<number, { notation: string; issuedAt: number }>(), commandDelays: new Map<string, number>(),
};
const tutorialLessons = [
  { title: 'Get ready to play', description: 'Click Ready to start the game. The tutorial will continue after the live game begins.', notation: 'Game started' },
  { title: 'Move a pawn', description: 'Click the pawn on e2, then click e4. Send the order and wait for the pawn to move.', notation: 'e4' },
  { title: 'Reveal more squares', description: 'Move your queen from d1 to h5. Watch its actual vision expand as it moves across the board.', notation: 'Qh5' },
  { title: 'The knight jumps', description: 'Move the knight from g1 to f3. It waits for its travel time, then lands directly on the target.', notation: 'Nf3' },
  { title: 'Order two pieces', description: 'Order the queen from h5 to h3, then the knight from f3 to d4 while the queen is still moving.', notation: 'Qh3 + Nd4' },
  { title: 'Capture and cooldown', description: 'Capture an enemy piece with any of your pieces. After capturing, the piece pauses briefly before continuing or taking another order.', notation: 'Capture' },
  { title: 'Command delay', description: 'Commands travel from your king to each piece. Move the knight from d4 to c6, and the other knight from b1 to c3, then d1. Order the knight at d1 to c3 and the knight at c6 to d4 together. Compare when each command arrives, then send them back.', notation: 'Command delay' },
  { title: 'Check warnings', description: 'Move one of your pieces to give check. The board highlights a king under attack using the current game view.', notation: 'Check' },
];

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
        debug.showStale = (roomRequest === 'create' || roomRequest === 'play-bot' || roomRequest === 'play-tutorial') && gameDefaults.showStale;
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
      $('tutorial-guide').classList.toggle('hidden', !tutorialActive);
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
      if (tutorialActive) updateTutorialFromView(msg.view);
      renderSide();
      break;
    case 'tutorial:log':
      if (tutorialActive) recordTutorialLog(msg.line);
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

function tutorialPosition(view: PlayerView): Array<{ id: string; color: Color; type: PieceType } | null> {
  const direct = new Set(view.direct);
  const position = view.cells.map((cell, square) => {
    const age = view.now - cell.refreshedAt;
    const visible = direct.has(square) || debug.showStale || age < view.config.fogSeconds * 1000;
    return visible ? cell.piece : null;
  });
  for (const piece of view.pieces) position[piece.square] = piece;
  return position;
}

function tutorialFocus(view: PlayerView): { sources: Square[]; targets: Square[] } {
  const sourceSquares: Square[] = [];
  const targetSquares: Square[] = [];
  const addFixed = (from: string, type: PieceType, to: string, notation: string) => {
    if (tutorial.orders.has(notation)) return;
    const piece = view.pieces.find((p) => p.type === type && p.square === parseSquare(from) && p.target === null);
    if (piece) { sourceSquares.push(piece.square); targetSquares.push(parseSquare(to)); }
  };
  if (tutorial.step === 1) addFixed('e2', 'P', 'e4', 'e4');
  if (tutorial.step === 2) addFixed('d1', 'Q', 'h5', 'Qh5');
  if (tutorial.step === 3) addFixed('g1', 'N', 'f3', 'Nf3');
  if (tutorial.step === 4) {
    addFixed('h5', 'Q', 'h3', 'Qh3');
    addFixed('f3', 'N', 'd4', 'Nd4');
  }
  if (tutorial.step === 5) {
    const position = tutorialPosition(view);
    const candidates = position.map((piece, square) => piece?.color === opponent(view.color) ? square : -1).filter((square) => square >= 0);
    for (const piece of view.pieces.filter((p) => p.target === null)) {
      const captures = targetsOf(piece).filter((to) => candidates.includes(to));
      if (captures.length) { sourceSquares.push(piece.square); targetSquares.push(...captures); }
    }
  }
  if (tutorial.step === 6) {
    const near = view.pieces.find((p) => p.id === 'wN4');
    const far = view.pieces.find((p) => p.id === 'wN24');
    const count = (notation: string) => tutorial.orderCounts.get(notation) ?? 0;
    const afterBaseline = (notation: string) => count(notation) > (tutorial.delayBaseline.get(notation) ?? 0);
    if (tutorial.delayPhase === 'prepare') {
      if (far?.square === parseSquare('d4') && far.target === null && !afterBaseline('Nc6')) {
        sourceSquares.push(far.square); targetSquares.push(parseSquare('c6'));
      } else if (afterBaseline('Nc6') && far?.square === parseSquare('c6') && far.target === null) {
        if (near?.square === parseSquare('b1') && near.target === null && !afterBaseline('Nc3')) {
          sourceSquares.push(near.square); targetSquares.push(parseSquare('c3'));
        } else if (afterBaseline('Nc3') && near?.square === parseSquare('c3') && near.target === null && !afterBaseline('Nd1')) {
          sourceSquares.push(near.square); targetSquares.push(parseSquare('d1'));
        }
      }
    } else if (tutorial.delayPhase === 'outbound') {
      if (!afterBaseline('Nc3') && near?.square === parseSquare('d1') && near.target === null) {
        sourceSquares.push(near.square); targetSquares.push(parseSquare('c3'));
      }
      if (!afterBaseline('Nd4') && far?.square === parseSquare('c6') && far.target === null) {
        sourceSquares.push(far.square); targetSquares.push(parseSquare('d4'));
      }
    } else {
      if (!afterBaseline('Nd1') && near?.square === parseSquare('c3') && near.target === null) {
        sourceSquares.push(near.square); targetSquares.push(parseSquare('d1'));
      }
      if (!afterBaseline('Nc6') && far?.square === parseSquare('d4') && far.target === null) {
        sourceSquares.push(far.square); targetSquares.push(parseSquare('c6'));
      }
    }
  }
  if (tutorial.step === 7) {
    const position = tutorialPosition(view);
    const enemyKing = position.findIndex((p) => p?.color === opponent(view.color) && p.type === 'K');
    if (enemyKing >= 0) {
      for (const piece of view.pieces.filter((p) => p.target === null)) {
        const checks = targetsOf(piece).filter((to) => {
          if (position[to]?.type === 'K' || trajectory(piece.type, piece.square, to).slice(0, -1).some((square) => position[square])) return false;
          const next = [...position];
          next[piece.square] = null;
          next[to] = { id: piece.id, color: piece.color, type: piece.type };
          return isSquareAttacked(next, enemyKing, opponent(view.color));
        });
        if (checks.length) { sourceSquares.push(piece.square); targetSquares.push(...checks); }
      }
    }
  }
  return { sources: [...new Set(sourceSquares)], targets: [...new Set(targetSquares)] };
}

function tutorialCheck(view: PlayerView): { own: boolean; enemy: boolean } {
  const position = tutorialPosition(view);
  const ownKing = view.pieces.find((p) => p.type === 'K');
  const enemyKing = position.findIndex((p) => p?.color === opponent(view.color) && p.type === 'K');
  return {
    own: !!ownKing && isSquareAttacked(position, ownKing.square, view.color),
    enemy: enemyKing >= 0 && isSquareAttacked(position, enemyKing, opponent(view.color)),
  };
}

function recordTutorialLog(line: string): void {
  const event = line.replace(/^\[[^\]]+\]\s*/, '');
  const timestamp = /^\[\s*([\d.]+)s\]/.exec(line);
  const atSeconds = timestamp ? Number(timestamp[1]) : 0;
  if (event === 'Game started') tutorial.started = true;
  const order = /^White orders (.+?) \[#(\d+)\]/.exec(event);
  if (order) {
    tutorial.orders.add(order[1]);
    tutorial.orderCounts.set(order[1], (tutorial.orderCounts.get(order[1]) ?? 0) + 1);
    tutorial.commandIssues.set(Number(order[2]), { notation: order[1], issuedAt: atSeconds });
  }
  const delivery = /^Order #(\d+) (.+?) reaches White (.+)$/.exec(event);
  if (delivery && tutorial.step === 6 && tutorial.delayPhase === 'outbound') {
    const issued = tutorial.commandIssues.get(Number(delivery[1]));
    if (issued?.notation === 'Nc3') tutorial.commandDelays.set('near', atSeconds - issued.issuedAt);
    if (issued?.notation === 'Nd4') tutorial.commandDelays.set('far', atSeconds - issued.issuedAt);
  }
  if (tutorial.step === 5 && /^White .*capturing /.test(event)) tutorial.captured = true;
  if (state.view) updateTutorialFromView(state.view);
}

function updateTutorialFromView(view: PlayerView): void {
  if (!tutorialActive || tutorial.complete) return;
  const at = (type: PieceType, square: string) => view.pieces.some((p) => p.type === type && p.square === parseSquare(square) && p.target === null);
  let complete = false;
  if (tutorial.step === 0) complete = tutorial.started;
  if (tutorial.step === 1) complete = tutorial.orders.has('e4') && at('P', 'e4');
  if (tutorial.step === 2) complete = tutorial.orders.has('Qh5') && at('Q', 'h5');
  if (tutorial.step === 3) complete = tutorial.orders.has('Nf3') && at('N', 'f3');
  if (tutorial.step === 4) complete = tutorial.orders.has('Qh3') && tutorial.orders.has('Nd4') && at('Q', 'h3') && at('N', 'd4');
  if (tutorial.step === 5) complete = tutorial.captured;
  if (tutorial.step === 6) {
    const knightNear = view.pieces.find((p) => p.id === 'wN4');
    const knightFar = view.pieces.find((p) => p.id === 'wN24');
    const count = (notation: string) => tutorial.orderCounts.get(notation) ?? 0;
    const baseline = (notation: string) => tutorial.delayBaseline.get(notation) ?? 0;
    if (tutorial.delayPhase === 'prepare') {
      complete = knightNear?.square === parseSquare('d1') && knightNear.target === null
        && knightFar?.square === parseSquare('c6') && knightFar.target === null
        && count('Nc6') > baseline('Nc6') && count('Nc3') > baseline('Nc3') && count('Nd1') > baseline('Nd1');
      if (complete) {
        tutorial.delayPhase = 'outbound';
        tutorial.delayBaseline = new Map<string, number>([
          ['Nc3', count('Nc3')], ['Nd4', count('Nd4')],
        ]);
        tutorial.commandDelays.clear();
        complete = false;
      }
    } else if (tutorial.delayPhase === 'outbound') {
      complete = count('Nc3') > baseline('Nc3') && count('Nd4') > baseline('Nd4')
        && knightNear?.square === parseSquare('c3') && knightNear.target === null
        && knightFar?.square === parseSquare('d4') && knightFar.target === null
        && tutorial.commandDelays.has('near') && tutorial.commandDelays.has('far');
      if (complete) {
        tutorial.delayPhase = 'return';
        tutorial.delayBaseline = new Map<string, number>([
          ['Nd1', count('Nd1')], ['Nc6', count('Nc6')],
        ]);
        complete = false;
      }
    } else {
      complete = count('Nd1') > baseline('Nd1') && count('Nc6') > baseline('Nc6')
        && knightNear?.square === parseSquare('d1') && knightNear.target === null
        && knightFar?.square === parseSquare('c6') && knightFar.target === null;
    }
  }
  if (tutorial.step === 7) {
    const check = tutorialCheck(view);
    complete = check.own || check.enemy;
  }
  if (complete) {
    tutorial.complete = true;
    $('tutorial-status').textContent = 'Lesson complete. Continue when you are ready.';
    $('tutorial-next').classList.remove('hidden');
  }
  renderTutorialGuide();
}

function renderTutorialGuide(): void {
  if (!tutorialActive) return;
  $('ready-btn').classList.toggle('tutorial-ready', tutorial.step === 0 && state.lobby?.phase === 'waiting');
  const lesson = tutorialLessons[tutorial.step];
  if (!lesson) return;
  $('tutorial-progress').textContent = `Lesson ${tutorial.step + 1} of ${tutorialLessons.length}`;
  $('tutorial-title').textContent = lesson.title;
  $('tutorial-description').textContent = lesson.description;
  $('tutorial-next').classList.toggle('hidden', !tutorial.complete);
  if (tutorial.complete) return;
  if (tutorial.step === 0 && state.lobby?.phase === 'waiting' && state.lobby.seats[state.lobby.you].ready) $('tutorial-status').textContent = 'Ready. Waiting for the computer to start the game.';
  else if (tutorial.step === 0 && state.lobby?.phase === 'waiting') $('tutorial-status').textContent = 'Click the Ready button to begin.';
  else if (state.lobby?.phase === 'waiting') $('tutorial-status').textContent = 'Press Ready to start the game against the computer.';
  else if (state.lobby?.phase === 'countdown') $('tutorial-status').textContent = 'The live game is starting…';
  else if (tutorial.step === 4) $('tutorial-status').textContent = `${Number(tutorial.orders.has('Qh3')) + Number(tutorial.orders.has('Nd4'))} of 2 orders recorded. Send the second while the first is moving.`;
  else if (tutorial.step === 5) $('tutorial-status').textContent = 'Capture any highlighted enemy piece to see its brief pause.';
  else if (tutorial.step === 6 && tutorial.delayPhase === 'prepare') $('tutorial-status').textContent = 'First place the knights on d1 and c6 using the highlighted moves.';
  else if (tutorial.step === 6 && tutorial.delayPhase === 'outbound') {
    const near = tutorial.commandDelays.get('near');
    const far = tutorial.commandDelays.get('far');
    if (near !== undefined && far !== undefined) {
      $('tutorial-status').textContent = `The d1 knight received its order in ${near.toFixed(2)}s; the c6 knight took ${far.toFixed(2)}s. The farther piece receives commands later.`;
    } else {
      $('tutorial-status').textContent = 'Order both knights together and compare their green command timers.';
    }
  }
  else if (tutorial.step === 6 && tutorial.delayPhase === 'return') {
    const near = tutorial.commandDelays.get('near') ?? 0;
    const far = tutorial.commandDelays.get('far') ?? 0;
    $('tutorial-status').textContent = `Command delay was ${near.toFixed(2)}s from d1 and ${far.toFixed(2)}s from c6. Send both knights back to finish.`;
  }
  else if (tutorial.step === 7) $('tutorial-status').textContent = 'Choose a highlighted move that attacks the enemy king.';
  else if (tutorial.orders.has(lesson.notation)) $('tutorial-status').textContent = 'Order recorded. Wait for the piece to reach its target.';
  else $('tutorial-status').textContent = 'Highlighted squares mark the piece and target for this lesson.';
}

function nextTutorialLesson(): void {
  if (!tutorial.complete) return;
  if (tutorial.step + 1 >= tutorialLessons.length) {
    tutorial.complete = false;
    $('tutorial-title').textContent = 'Tutorial complete';
    $('tutorial-description').textContent = 'You completed the lessons in a live game against the computer. Keep playing, or start another game from the main page.';
    $('tutorial-status').textContent = '';
    $('tutorial-progress').textContent = 'Complete';
    $('tutorial-next').classList.add('hidden');
    tutorial.step = tutorialLessons.length;
    return;
  }
  tutorial.step++;
  tutorial.complete = false;
  tutorial.orders.clear();
  tutorial.captured = false;
  if (tutorial.step === 6) {
    tutorial.delayPhase = 'prepare';
    tutorial.delayBaseline = new Map<string, number>(['Nc6', 'Nc3', 'Nd1'].map((notation): [string, number] => [notation, tutorial.orderCounts.get(notation) ?? 0]));
    tutorial.commandDelays.clear();
  }
  renderTutorialGuide();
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
      tutorialSources: tutorialActive ? tutorialFocus(state.view).sources : [],
      tutorialTargets: tutorialActive ? tutorialFocus(state.view).targets : [],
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
  for (const id of ['create-game', 'join-game', 'join-submit', 'tutorial-game']) {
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

$('tutorial-game').addEventListener('click', () => {
  if (roomRequest || socket.readyState !== WebSocket.OPEN) return;
  unlockAudio();
  tutorialActive = true;
  roomRequest = 'play-tutorial';
  $('title-status').textContent = 'Starting the interactive tutorial…';
  updateRoomButtons();
  send({ t: 'play-tutorial', config: gameDefaults.config });
});

$('tutorial-next').addEventListener('click', nextTutorialLesson);

const marshalToggle = $('marshal-mode');
marshalToggle.addEventListener('click', () => {
  createMode = createMode === 'board' ? 'marshal' : 'board';
  marshalToggle.setAttribute('aria-pressed', String(createMode === 'marshal'));
  updateRoomButtons();
});

const ruleHints = new RuleHints();
$('rules-btn').addEventListener('click', () => ruleHints.open());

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
  if (tutorialActive) renderTutorialGuide();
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
