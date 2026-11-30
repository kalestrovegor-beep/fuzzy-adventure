const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const port = Number(process.env.PORT || 3000);
const rooms = new Map();
const botsByRoom = new Map();
const allowedTypes = new Set(['chat', 'offer', 'answer', 'ice', 'hangup', 'presence', 'bot_create', 'bot_remove']);
const allowedStatuses = new Set(['online', 'away', 'busy']);
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Fuzzy Messenger signaling server is running');
});
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
function broadcast(room, sender, payload) {
  for (const client of room) if (client !== sender && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
}
function sendBotReply(roomId, bot, text) {
  const payload = { type: 'chat', userId: bot.name, text: bot.reply, isBot: true };
  for (const client of rooms.get(roomId) || []) if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
  bot.lastReplyAt = Date.now();
}
wss.on('connection', socket => {
  socket.roomId = null; socket.userId = 'Гость'; socket.status = 'online';
  socket.on('message', raw => {
    let message; try { message = JSON.parse(raw.toString()); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.type === 'join') {
      const roomId = String(message.roomId || '').trim().slice(0, 64);
      const userId = String(message.userId || '').trim().slice(0, 40);
      if (!roomId || !userId) { socket.close(1008, 'Room and name are required'); return; }
      if (socket.roomId && rooms.has(socket.roomId)) rooms.get(socket.roomId).delete(socket);
      socket.roomId = roomId; socket.userId = userId; socket.status = allowedStatuses.has(message.status) ? message.status : 'online';
      if (!rooms.has(roomId)) rooms.set(roomId, new Set());
      if (!botsByRoom.has(roomId)) botsByRoom.set(roomId, new Map());
      const room = rooms.get(roomId);
      const members = [...room].map(client => ({ userId: client.userId, status: client.status }));
      const bots = [...botsByRoom.get(roomId).values()].map(({ id, name, triggers }) => ({ id, name, triggers }));
      socket.send(JSON.stringify({ type: 'members', members, bots }));
      room.add(socket);
      broadcast(room, socket, { type: 'peer_joined', userId: socket.userId, status: socket.status });
      return;
    }
    if (!socket.roomId || !allowedTypes.has(message.type)) return;
    if (message.type === 'presence') {
      if (!allowedStatuses.has(message.status)) return;
      socket.status = message.status;
      broadcast(rooms.get(socket.roomId) || new Set(), socket, { type: 'presence', userId: socket.userId, status: socket.status });
      return;
    }
    if (message.type === 'bot_create') {
      const name = String(message.bot?.name || '').trim().slice(0, 32);
      const triggers = Array.isArray(message.bot?.triggers) ? [...new Set(message.bot.triggers.map(value => String(value).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 8) : [];
      const reply = String(message.bot?.reply || '').trim().slice(0, 500);
      const room = rooms.get(socket.roomId);
      if (!name || !triggers.length || !reply || !room) return;
      const bots = botsByRoom.get(socket.roomId) || new Map();
      if (bots.size >= 20) { socket.send(JSON.stringify({ type: 'error', message: 'В комнате уже достигнут лимит в 20 ботов.' })); return; }
      const bot = { id: randomUUID(), name, triggers, reply, owner: socket.userId, lastReplyAt: 0 };
      bots.set(bot.id, bot); botsByRoom.set(socket.roomId, bots);
      const publicBot = { id: bot.id, name: bot.name, triggers: bot.triggers };
      for (const client of room) if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'bot_created', bot: publicBot }));
      return;
    }
    if (message.type === 'bot_remove') {
      const bots = botsByRoom.get(socket.roomId); const bot = bots?.get(String(message.botId || ''));
      if (!bot) return;
      if (bot.owner !== socket.userId) { socket.send(JSON.stringify({ type: 'error', message: 'Удалить этого бота может только его создатель.' })); return; }
      bots.delete(bot.id);
      for (const client of rooms.get(socket.roomId) || []) if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'bot_removed', botId: bot.id, name: bot.name }));
      return;
    }
    const roomId = socket.roomId;
    const relay = { type: message.type, userId: socket.userId };
    if (message.type === 'chat' && typeof message.text === 'string') {
      const text = message.text.trim().slice(0, 2000); if (!text) return;
      relay.text = text;
      const room = rooms.get(roomId) || new Set();
      broadcast(room, socket, relay);
      const normalized = text.toLowerCase();
      for (const bot of botsByRoom.get(roomId)?.values() || []) {
        if (bot.owner === socket.userId && bot.lastReplyAt && Date.now() - bot.lastReplyAt < 1500) continue;
        if (bot.triggers.some(trigger => normalized.includes(trigger)) && Date.now() - bot.lastReplyAt >= 3000) {
          setTimeout(() => { if (botsByRoom.get(roomId)?.has(bot.id)) sendBotReply(roomId, bot, text); }, 450);
        }
      }
      return;
    }
    if ((message.type === 'offer' || message.type === 'answer') && message.sdp && typeof message.sdp === 'object') {
      relay.sdp = message.sdp;
      if (message.callKind === 'audio' || message.callKind === 'video') relay.callKind = message.callKind;
    }
    if (message.type === 'ice' && message.candidate && typeof message.candidate === 'object') relay.candidate = message.candidate;
    broadcast(rooms.get(roomId) || new Set(), socket, relay);
  });
  socket.on('close', () => {
    if (!socket.roomId) return;
    const roomId = socket.roomId; const room = rooms.get(roomId); if (!room) return;
    room.delete(socket); broadcast(room, socket, { type: 'peer_left', userId: socket.userId });
    const bots = botsByRoom.get(roomId);
    if (bots) for (const [id, bot] of bots) if (bot.owner === socket.userId) {
      bots.delete(id);
      for (const client of room) if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'bot_removed', botId: id, name: bot.name }));
    }
    if (room.size === 0) { rooms.delete(roomId); botsByRoom.delete(roomId); }
  });
});
server.listen(port, '0.0.0.0', () => console.log(`Fuzzy Messenger signaling server listening on port ${port}`));
