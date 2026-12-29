const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
app.set('trust proxy', 1);
const port = Number(process.env.PORT) || 10000;
const gameFile = 'Backrooms_ Level 0(4).html';
const rooms = new Map();
const adminSessions = new Map();
const adminAttempts = new Map();
const adminCode = process.env.ADMIN_CODE || '';
const sessionLifetime = 30 * 60 * 1000;

app.get('/health', (_req, res) => res.json({ ok: true }));
app.use(express.json({ limit: '2kb' }));
function validCode(value) {
  if (!adminCode || typeof value !== 'string') return false;
  const a = Buffer.from(value), b = Buffer.from(adminCode);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function adminAuth(req, res, next) {
  const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const expires = adminSessions.get(token);
  if (!expires || expires < Date.now()) { adminSessions.delete(token); return res.status(401).json({ error: 'Admin session expired.' }); }
  next();
}
app.post('/api/admin/session', (req, res) => {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now(), attempts = (adminAttempts.get(key) || []).filter(t => now - t < 15 * 60 * 1000);
  if (attempts.length >= 5) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  attempts.push(now); adminAttempts.set(key, attempts);
  if (!validCode(req.body?.code)) return res.status(401).json({ error: 'That code was not accepted.' });
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, now + sessionLifetime);
  res.json({ token, expiresIn: sessionLifetime });
});
app.post('/api/admin/command', adminAuth, (req, res) => {
  const command = String(req.body?.command || '');
  if (!['grin', 'bacteria', 'invincible'].includes(command)) return res.status(400).json({ error: 'Unknown command.' });
  res.json({ ok: true, command, enabled: !!req.body?.enabled });
});
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, gameFile)));
app.use('/assets', express.static(path.join(__dirname, 'assets'), { index: false, dotfiles: 'ignore' }));

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Backrooms server listening on ${port}`);
});
const wss = new WebSocketServer({ server, path: '/multiplayer' });

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(room, data, except = null) {
  for (const player of room.players.values()) if (player.ws !== except) send(player.ws, data);
}
function code() {
  let value;
  do value = crypto.randomBytes(3).toString('hex').toUpperCase();
  while (rooms.has(value));
  return value;
}
function error(ws, message) { send(ws, { type: 'error', message }); }
function removePlayer(ws) {
  const room = ws.room;
  if (!room || !ws.playerId) return;
  room.players.delete(ws.playerId);
  if (room.ownerId === ws.playerId) {
    room.ownerId = room.players.keys().next().value || null;
    if (room.ownerId) broadcast(room, { type: 'owner', id: room.ownerId });
  }
  broadcast(room, { type: 'left', id: ws.playerId });
  if (!room.players.size) rooms.delete(room.code);
  ws.room = null;
  ws.playerId = null;
}
function publicPlayers(room) {
  return [...room.players.values()].map(({ id, name, x, y, angle, level }) => ({ id, name, x, y, angle, level }));
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    if (raw.length > 2048) return error(ws, 'Message too large.');
    let message;
    try { message = JSON.parse(raw.toString()); }
    catch { return error(ws, 'Invalid message.'); }

    if (message.type === 'create' || message.type === 'join') {
      if (ws.room) return error(ws, 'You are already in a room.');
      const creating = message.type === 'create';
      const roomCode = creating ? code() : String(message.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      let room = rooms.get(roomCode);
      if (!creating && !room) return error(ws, 'Room not found. Check the code and try again.');
      if (!creating && room.started) return error(ws, 'That game has already started.');
      if (creating) {
        room = { code: roomCode, seed: crypto.randomInt(1, 0x7fffffff), level: 0, ownerId: null, epochs: {}, started: false, players: new Map() };
        rooms.set(roomCode, room);
      }
      if (room.players.size >= 4) return error(ws, 'That room is full (4 players max).');

      const id = crypto.randomUUID();
      if (!room.ownerId) room.ownerId = id;
      const name = String(message.name || '').trim().replace(/[<>]/g, '').slice(0, 18) || 'Player';
      const player = { id, name, ws, x: 1.5, y: 1.5, angle: 0, level: room.level, updated: Date.now() };
      room.players.set(id, player);
      ws.room = room;
      ws.playerId = id;
      send(ws, { type: 'joined', id, code: room.code, ownerId: room.ownerId, seed: room.seed, level: room.level, epochs: room.epochs, players: publicPlayers(room) });
      broadcast(room, { type: 'arrived', player: { id, name, x: player.x, y: player.y, angle: 0, level: player.level } }, ws);
      return;
    }

    const room = ws.room;
    const id = ws.playerId;
    if (!room || !id) return error(ws, 'Join a room first.');
    const player = room.players.get(id);
    if (message.type === 'start') {
      if (id !== room.ownerId) return error(ws, 'Only the host can start the game.');
      if (room.started) return;
      room.started = true;
      broadcast(room, { type: 'started', seed: room.seed, level: room.level });
      return;
    }
    if (message.type === 'closeRoom') {
      if (id !== room.ownerId) return error(ws, 'Only the host can close the room.');
      broadcast(room, { type: 'closed' });
      rooms.delete(room.code);
      for (const p of room.players.values()) { p.ws.room = null; p.ws.playerId = null; p.ws.close(1000, 'Room closed'); }
      room.players.clear();
      return;
    }
    if (message.type === 'state') {
      const x = Number(message.x), y = Number(message.y), angle = Number(message.angle);
      if (![x, y, angle].every(Number.isFinite) || Math.abs(x) > 100000 || Math.abs(y) > 100000) return;
      player.x = x; player.y = y; player.angle = angle; player.level = room.level; player.updated = Date.now();
      broadcast(room, { type: 'state', id, x, y, angle, level: room.level }, ws);
      return;
    }
    if (message.type === 'level' && id === room.ownerId) {
      const level = Math.max(0, Math.min(1, Number(message.level) | 0));
      const seed = Number(message.seed) | 0;
      if (!seed) return;
      room.level = level;
      room.seed = seed;
      for (const p of room.players.values()) { p.level = level; p.x = 1.5; p.y = 1.5; p.angle = 0; }
      broadcast(room, { type: 'level', level, seed, from: id });
      return;
    }
    if (message.type === 'shift' && id === room.ownerId) {
      const x = Number(message.x) | 0, y = Number(message.y) | 0, epoch = Math.max(0, Number(message.epoch) | 0);
      if (Math.abs(x) > 10000 || Math.abs(y) > 10000 || !epoch) return;
      room.epochs[x + ',' + y] = Math.max(room.epochs[x + ',' + y] || 0, epoch);
      broadcast(room, { type: 'shift', x, y, epoch }, ws);
      return;
    }
    if (message.type === 'mark') {
      const x = Number(message.x), y = Number(message.y), angle = Number(message.angle);
      if (![x, y, angle].every(Number.isFinite) || Math.abs(x) > 100000 || Math.abs(y) > 100000) return;
      broadcast(room, { type: 'mark', id, x, y, angle, expires: Date.now() + 120000 });
      return;
    }
    if (message.type === 'admin') {
      const expiry = adminSessions.get(String(message.token || ''));
      const command = String(message.command || '');
      if (!expiry || expiry < Date.now() || !['grin', 'bacteria', 'invincible'].includes(command)) return error(ws, 'Admin session expired or command denied.');
      if (command === 'invincible') send(ws, { type: 'adminEvent', command, enabled: !!message.enabled });
      else broadcast(room, { type: 'adminEvent', command });
    }
  });
  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);
wss.on('close', () => clearInterval(heartbeat));

process.on('SIGTERM', () => {
  for (const ws of wss.clients) ws.close(1001, 'Server restarting');
  server.close(() => process.exit(0));
});
