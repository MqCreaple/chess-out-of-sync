/**
 * LAN game server. Serves the built browser client and a WebSocket at /ws.
 * Run it on one machine; both players open http://<that machine's IP>:8080
 * and type the same room code.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { Color } from '../shared/board';
import { ClientMessage, ServerMessage } from '../shared/protocol';
import { RealClock } from '../engine/clock';
import { Bot, BOT_LEVELS } from './bot';
import { Room } from './room';

const PORT = Number(process.env.PORT ?? 8080);
const ROOT = resolve(import.meta.dirname, '../..');
const CLIENT_DIR = join(ROOT, 'dist/client');
const LOG_DIR = join(ROOT, 'logs');
const VIEW_INTERVAL_MS = 100;

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const clock = new RealClock();
const rooms = new Map<string, Room>();

/** Static file server for the built client. */
const http = createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const file = normalize(join(CLIENT_DIR, urlPath === '/' ? 'index.html' : urlPath));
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

function createRoom(code: string): Room {
  const room = new Room(code, clock);
  attachFileLogging(room);
  rooms.set(code, room);
  return room;
}

const wss = new WebSocketServer({ server: http, path: '/ws' });

/** Addresses of this computer, so connections from it can be recognised as the host. */
function isLocalAddress(address: string | undefined): boolean {
  const ip = (address ?? '').replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  return Object.values(networkInterfaces()).some((list) => list?.some((n) => n.address === ip));
}

wss.on('connection', (socket: WebSocket, request) => {
  const peer = {
    isHost: isLocalAddress(request.socket.remoteAddress),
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
    if (msg.t === 'play-bot' && !room) {
      // A private room: the human plays White, the computer plays Black.
      if (!(msg.level in BOT_LEVELS)) return peer.send({ t: 'error', message: 'Unknown difficulty.' });
      const target = createRoom(`BOT-${Math.random().toString(36).slice(2, 6).toUpperCase()}`);
      room = target;
      color = target.join(peer);
      new Bot(target, clock, msg.level).sit();
      return;
    }
    if (msg.t === 'join' && !room) {
      const code = String(msg.room).trim().toUpperCase().slice(0, 16);
      if (!code) return peer.send({ t: 'error', message: 'Enter a room code.' });
      if (code.startsWith('BOT-')) return peer.send({ t: 'error', message: 'That code is reserved for games against the computer.' });
      const target = rooms.get(code) ?? createRoom(code);
      const seat = target.join(peer);
      if (!seat) return peer.send({ t: 'error', message: `Room ${code} already has two players.` });
      room = target;
      color = seat;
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
