/**
 * LAN game server. Serves the built browser client and a WebSocket at /ws.
 * Run it on one machine; both players open http://<that machine's IP>:8080
 * and share a room code.
 */
import { randomInt } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { Color } from '../shared/board';
import { validateConfig } from '../shared/config';
import { ClientMessage, ServerMessage } from '../shared/protocol';
import { RealClock } from '../engine/clock';
import { Bot, BOT_LEVELS } from './bot';
import { TutorialBot } from './tutorialBot';
import { Room } from './room';

const PORT = Number(process.env.PORT ?? 8080);
const ROOT = resolve(import.meta.dirname, '../..');
const CLIENT_DIR = join(ROOT, 'dist/client');
const LOG_DIR = join(ROOT, 'logs');
const VIEW_INTERVAL_MS = 100;

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
};

const clock = new RealClock();
const rooms = new Map<string, Room>();
const ROOM_CODE_COUNT = 1_000_000;

function availableRoomCode(): string | null {
  if (rooms.size >= ROOM_CODE_COUNT) return null;
  let code: string;
  do {
    code = String(randomInt(ROOM_CODE_COUNT)).padStart(6, '0');
  } while (rooms.has(code));
  return code;
}

/** Static file server for the built client. */
const http = createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const relativePath = urlPath === '/' ? 'index.html'
    : urlPath === '/rules' ? 'rules.html' : urlPath;
  const file = normalize(join(CLIENT_DIR, relativePath));
  if (!file.startsWith(CLIENT_DIR) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end(existsSync(CLIENT_DIR) ? 'Not found' : 'Client not built: run "npm start".');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});

/** Write every game's move/capture log, and every board dump, under logs/. */
function attachFileLogging(room: Room): void {
  mkdirSync(LOG_DIR, { recursive: true });
  room.onGameCreated = (game) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(LOG_DIR, `game-${room.code}-${stamp}.log`);
    game.log.onLine = (line) => appendFileSync(file, line + '\n');
    console.log(`Room ${room.code}: game started, logging to ${file}`);
  };
}

const wss = new WebSocketServer({ server: http, path: '/ws' });

wss.on('connection', (socket: WebSocket) => {
  const peer = {
    send(message: ServerMessage) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
  };
  let room: Room | null = null;
  let color: Color | null = null;

  socket.on('message', (data) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (!room && (msg.t === 'create' || msg.t === 'join' || msg.t === 'play-bot' || msg.t === 'play-tutorial')) {
      let target: Room;
      if (msg.t === 'create' || msg.t === 'play-bot' || msg.t === 'play-tutorial') {
        if (msg.t === 'play-bot' && !Object.hasOwn(BOT_LEVELS, msg.level)) {
          return peer.send({ t: 'error', message: 'Unknown difficulty.' });
        }
        const errors = validateConfig(msg.config);
        if (errors.length) return peer.send({ t: 'error', message: errors.join('. ') });
        const code = availableRoomCode();
        if (!code) return peer.send({ t: 'error', message: 'All room codes are in use. Try again later.' });
        target = new Room(
          code, clock, msg.config,
          msg.t === 'create' && msg.mode === 'marshal' ? 'marshal' : 'board',
          msg.t === 'play-tutorial',
        );
        attachFileLogging(target);
        rooms.set(code, target);
      } else {
        const code = typeof msg.room === 'string' ? msg.room.trim() : '';
        if (!/^\d{6}$/.test(code)) return peer.send({ t: 'error', message: 'Enter a six-digit room code.' });
        const existing = rooms.get(code);
        if (!existing || existing.seats.b.peer?.isBot) return peer.send({ t: 'error', message: 'Room not found. Check the code and try again.' });
        target = existing;
      }
      const seat = target.join(peer);
      if (!seat) return peer.send({ t: 'error', message: `Room ${target.code} already has two players.` });
      room = target;
      color = seat;
      if (msg.t === 'play-bot') new Bot(target, clock, msg.level).sit();
      else if (msg.t === 'play-tutorial') {
        const bot = new TutorialBot(target);
        target.onTutorialBotOrder = (pieceId, to, promotion) => bot.requestOrder(pieceId, to, promotion);
        target.onTutorialBotCancel = (pieceId) => bot.requestCancel(pieceId);
        bot.sit();
      }
      return;
    }
    if (room && color) {
      room.handle(color, msg);
      if (msg.t === 'debug:dump' && room.game) {
        mkdirSync(LOG_DIR, { recursive: true });
        writeFileSync(join(LOG_DIR, `board-${room.code}.txt`), room.game.dumpState());
      }
    }
  });

  socket.on('close', () => {
    if (!room || !color) return;
    room.leave(color);
    if (room.isEmpty()) {
      room.close();
      rooms.delete(room.code);
    }
  });
});

setInterval(() => rooms.forEach((r) => r.sendViews()), VIEW_INTERVAL_MS);

http.listen(PORT, '0.0.0.0', () => {
  console.log('Async chess server running. Open one of these in a browser on the same network:');
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4') console.log(`  http://${net.address}:${PORT}`);
    }
  }
});
