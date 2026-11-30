const http = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');

const port = Number(process.env.PORT || 3000);
const rooms = new Map();
const allowedTypes = new Set(['chat', 'offer', 'answer', 'ice', 'hangup']);
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Fuzzy Messenger signaling server is running');
});
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
function broadcast(room, sender, payload) {
  for (const client of room) if (client !== sender && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
}
wss.on('connection', socket => {
  socket.roomId = null; socket.userId = 'Гость';
  socket.on('message', raw => {
    let message; try { message = JSON.parse(raw.toString()); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'join') {
      const roomId = String(message.roomId || '').trim().slice(0, 64);
      const userId = String(message.userId || '').trim().slice(0, 40);
      if (!roomId || !userId) { socket.close(1008, 'Room and name are required'); return; }
      if (socket.roomId && rooms.has(socket.roomId)) rooms.get(socket.roomId).delete(socket);
      socket.roomId = roomId; socket.userId = userId;
      if (!rooms.has(roomId)) rooms.set(roomId, new Set());
      const room = rooms.get(roomId);
      socket.send(JSON.stringify({ type: 'members', members: [...room].map(client => client.userId) }));
      room.add(socket);
      broadcast(room, socket, { type: 'peer_joined', userId: socket.userId });
      return;
    }
    if (!socket.roomId || !allowedTypes.has(message.type)) return;
    const relay = { type: message.type, userId: socket.userId };
    if (message.type === 'chat' && typeof message.text === 'string') relay.text = message.text.slice(0, 2000);
    if ((message.type === 'offer' || message.type === 'answer') && message.sdp && typeof message.sdp === 'object') {
      relay.sdp = message.sdp;
      if (message.callKind === 'audio' || message.callKind === 'video') relay.callKind = message.callKind;
    }
    if (message.type === 'ice' && message.candidate && typeof message.candidate === 'object') relay.candidate = message.candidate;
    broadcast(rooms.get(socket.roomId) || new Set(), socket, relay);
  });
  socket.on('close', () => {
    if (!socket.roomId) return;
    const room = rooms.get(socket.roomId); if (!room) return;
    room.delete(socket); broadcast(room, socket, { type: 'peer_left', userId: socket.userId });
    if (room.size === 0) rooms.delete(socket.roomId);
  });
});
server.listen(port, '0.0.0.0', () => console.log(`Fuzzy Messenger signaling server listening on port ${port}`));
