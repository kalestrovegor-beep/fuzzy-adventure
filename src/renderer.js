const $ = (id) => document.getElementById(id);
const saved = (() => { try { return JSON.parse(localStorage.getItem('fuzzy-settings') || '{}'); } catch { return {}; } })();
$('name').value = saved.name || '';
$('server').value = saved.server || 'ws://localhost:3000';
$('room').value = saved.room || '';

let socket = null;
let peer = null;
let localStream = null;
let remoteIceQueue = [];
let connected = false;
let remoteUser = '';
let callKind = 'audio';
const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];

function setStatus(text, online = false) {
  $('status').textContent = text;
  $('headerStatus').textContent = online ? 'В сети' : 'Офлайн';
  $('statusDot').classList.toggle('online', online);
  $('headerDot').classList.toggle('online', online);
}
function systemMessage(text) {
  const item = document.createElement('div'); item.className = 'system-message'; item.textContent = text; $('messages').appendChild(item); $('messages').scrollTop = $('messages').scrollHeight;
}
function addMessage(name, text, mine = false) {
  const item = document.createElement('div'); item.className = `message${mine ? ' mine' : ''}`;
  const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = mine ? 'Вы' : name;
  const body = document.createElement('div'); body.className = 'body'; body.textContent = text;
  item.append(meta, body); $('messages').appendChild(item); $('messages').scrollTop = $('messages').scrollHeight;
}
function sendSignal(payload) {
  if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('Нет соединения с сервером сигналинга');
  socket.send(JSON.stringify(payload));
}
function updatePeer(userId) {
  remoteUser = userId || '';
  $('peerName').textContent = remoteUser || 'Ожидание собеседника';
  $('peerAvatar').textContent = remoteUser ? remoteUser.slice(0, 1).toUpperCase() : '?';
  $('peerHint').textContent = remoteUser ? 'В комнате' : 'Поделитесь кодом комнаты';
}
function createPeer() {
  if (peer) peer.close();
  remoteIceQueue = [];
  peer = new RTCPeerConnection({ iceServers });
  peer.onicecandidate = ({ candidate }) => { if (candidate) sendSignal({ type: 'ice', candidate }); };
  peer.ontrack = (event) => {
    const stream = event.streams[0];
    if (stream) { $('remoteVideo').srcObject = stream; $('remoteAudio').srcObject = stream; }
  };
  peer.onconnectionstatechange = () => {
    if (!peer) return;
    if (peer.connectionState === 'connected') { $('callLabel').textContent = callKind === 'video' ? 'Видеозвонок активен' : 'Аудиозвонок активен'; }
    if (['failed', 'disconnected'].includes(peer.connectionState)) systemMessage('Связь прервалась. Проверьте сеть или TURN-настройки сервера.');
  };
  if (localStream) localStream.getTracks().forEach(track => peer.addTrack(track, localStream));
  $('callArea').hidden = false; $('hangup').hidden = false; $('audioCall').hidden = true; $('videoCall').hidden = true;
}
async function startCall(kind, incomingOffer = null) {
  if (!connected) throw new Error('Сначала подключитесь к комнате');
  if (peer) throw new Error('Звонок уже начат');
  callKind = kind;
  localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === 'video' });
  $('localVideo').srcObject = kind === 'video' ? localStream : null;
  createPeer();
  if (incomingOffer) {
    await peer.setRemoteDescription(incomingOffer);
    for (const candidate of remoteIceQueue.splice(0)) await peer.addIceCandidate(candidate).catch(() => {});
    const answer = await peer.createAnswer(); await peer.setLocalDescription(answer);
    sendSignal({ type: 'answer', sdp: peer.localDescription, callKind: kind });
    systemMessage(`${remoteUser || 'Собеседник'} начал${remoteUser.endsWith('а') ? 'а' : ''} звонок`);
  } else {
    const offer = await peer.createOffer(); await peer.setLocalDescription(offer);
    sendSignal({ type: 'offer', sdp: peer.localDescription, callKind: kind });
    systemMessage('Вы начали звонок. Дождитесь ответа собеседника.');
  }
}
function endCall(notify = true) {
  if (notify && socket?.readyState === WebSocket.OPEN && peer) { try { sendSignal({ type: 'hangup' }); } catch {} }
  if (peer) { peer.ontrack = null; peer.close(); peer = null; }
  if (localStream) { localStream.getTracks().forEach(track => track.stop()); localStream = null; }
  $('localVideo').srcObject = null; $('remoteVideo').srcObject = null; $('remoteAudio').srcObject = null;
  $('callArea').hidden = true; $('hangup').hidden = true; $('audioCall').hidden = false; $('videoCall').hidden = false;
}
function disconnect() {
  endCall(false);
  if (socket) { socket.onclose = null; socket.close(); socket = null; }
  connected = false; updatePeer(''); $('chatPanel').hidden = true; $('welcome').hidden = false;
  $('connect').disabled = false; $('disconnect').disabled = true; $('messageInput').disabled = true; $('sendButton').disabled = true;
  setStatus('Не подключено', false);
}
$('connect').addEventListener('click', () => {
  const name = $('name').value.trim(), room = $('room').value.trim(), server = $('server').value.trim();
  if (!name || !room || !server) { alert('Заполните имя, адрес сервера и код комнаты.'); return; }
  let parsed; try { parsed = new URL(server); } catch { alert('Введите корректный адрес WebSocket-сервера.'); return; }
  if (!['ws:', 'wss:'].includes(parsed.protocol)) { alert('Адрес сервера должен начинаться с ws:// или wss://'); return; }
  localStorage.setItem('fuzzy-settings', JSON.stringify({ name, room, server }));
  $('roomTitle').textContent = `Комната ${room}`; $('welcome').hidden = true; $('chatPanel').hidden = false;
  $('connect').disabled = true; $('disconnect').disabled = false; setStatus('Подключение…');
  socket = new WebSocket(server);
  socket.onopen = () => { connected = true; sendSignal({ type: 'join', roomId: room, userId: name }); setStatus('Подключено к серверу', true); systemMessage(`Вы подключились к комнате «${room}».`); $('messageInput').disabled = false; $('sendButton').disabled = false; };
  socket.onmessage = async (event) => {
    let message; try { message = JSON.parse(event.data); } catch { return; }
    try {
      if (message.type === 'members') { const other = message.members?.[0]; if (other) { updatePeer(other); systemMessage(`${other} уже в комнате.`); } }
      else if (message.type === 'peer_joined') { updatePeer(message.userId); systemMessage(`${message.userId} присоединился к комнате.`); }
      else if (message.type === 'peer_left') { systemMessage(`${message.userId} покинул комнату.`); updatePeer(''); endCall(false); }
      else if (message.type === 'chat') addMessage(message.userId || 'Собеседник', String(message.text || ''));
      else if (message.type === 'offer') { if (peer) endCall(false); await startCall(message.callKind === 'video' ? 'video' : 'audio', message.sdp); }
      else if (message.type === 'answer' && peer) { await peer.setRemoteDescription(message.sdp); for (const candidate of remoteIceQueue.splice(0)) await peer.addIceCandidate(candidate).catch(() => {}); }
      else if (message.type === 'ice' && message.candidate) { if (peer?.remoteDescription) await peer.addIceCandidate(message.candidate); else remoteIceQueue.push(message.candidate); }
      else if (message.type === 'hangup') { endCall(false); systemMessage('Собеседник завершил звонок.'); }
    } catch (error) { systemMessage(`Ошибка: ${error.message}`); }
  };
  socket.onerror = () => { setStatus('Ошибка соединения', false); systemMessage('Не удалось подключиться. Проверьте, запущен ли сервер и доступен ли адрес.'); };
  socket.onclose = () => { connected = false; setStatus('Соединение закрыто', false); if (!$('chatPanel').hidden) systemMessage('Соединение с сервером закрыто.'); endCall(false); };
});
$('disconnect').addEventListener('click', disconnect);
$('messageForm').addEventListener('submit', (event) => {
  event.preventDefault(); const text = $('messageInput').value.trim(); if (!text || !connected) return;
  try { sendSignal({ type: 'chat', text }); addMessage($('name').value.trim(), text, true); $('messageInput').value = ''; }
  catch (error) { systemMessage(error.message); }
});
$('audioCall').addEventListener('click', () => startCall('audio').catch(error => systemMessage(error.message)));
$('videoCall').addEventListener('click', () => startCall('video').catch(error => systemMessage(error.message)));
$('hangup').addEventListener('click', () => { endCall(); systemMessage('Вы завершили звонок.'); });
window.addEventListener('beforeunload', () => endCall());
