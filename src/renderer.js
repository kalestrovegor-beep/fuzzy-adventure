const $ = (id) => document.getElementById(id);
const saved = (() => { try { return JSON.parse(localStorage.getItem('fuzzy-settings') || '{}'); } catch { return {}; } })();
$('name').value = saved.name || '';
$('server').value = saved.server || 'wss://fuzzy-adventure-4f3d.onrender.com';
$('room').value = saved.room || '';
$('myStatus').value = saved.status || 'online';
$('myAvatar').textContent = ($('name').value.trim()[0] || '?').toUpperCase();

let socket = null, peer = null, localStream = null, remoteIceQueue = [], connected = false;
let remoteUser = '', callKind = 'audio', bots = [];
const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
const statusText = { online: 'В сети', away: 'Отошёл', busy: 'Не беспокоить' };
function setStatus(text, online = false) {
  $('status').textContent = text;
  $('headerStatus').textContent = online ? statusText[$('myStatus').value] : 'Офлайн';
  $('statusDot').classList.toggle('online', online);
  $('headerDot').classList.toggle('online', online);
}
function persistSettings() {
  localStorage.setItem('fuzzy-settings', JSON.stringify({ name: $('name').value.trim(), server: $('server').value.trim(), room: $('room').value.trim(), status: $('myStatus').value }));
}
function systemMessage(text) {
  const item = document.createElement('div'); item.className = 'system-message'; item.textContent = text; $('messages').appendChild(item); $('messages').scrollTop = $('messages').scrollHeight;
}
function addMessage(name, text, mine = false, isBot = false) {
  $('messages').querySelector('.chat-empty')?.remove();
  const item = document.createElement('article'); item.className = `message${mine ? ' mine' : ''}`;
  const avatar = document.createElement('div'); avatar.className = 'message-avatar'; avatar.textContent = (mine ? $('name').value.trim() : name).slice(0, 1).toUpperCase() || '?';
  const content = document.createElement('div'); content.className = 'message-content';
  const meta = document.createElement('div'); meta.className = 'message-meta';
  const author = document.createElement('strong'); author.textContent = mine ? $('name').value.trim() : name;
  const time = document.createElement('time'); time.textContent = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' }).format(new Date());
  meta.append(author); if (isBot) { const badge = document.createElement('span'); badge.className = 'bot-badge'; badge.textContent = 'БОТ'; meta.append(badge); } meta.append(time);
  const bubble = document.createElement('div'); bubble.className = 'message-bubble'; bubble.textContent = text;
  content.append(meta, bubble); item.append(avatar, content); $('messages').append(item); $('messages').scrollTop = $('messages').scrollHeight;
}
function sendSignal(payload) {
  if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('Нет соединения с сервером');
  socket.send(JSON.stringify(payload));
}
function updatePeer(userId, status = 'online') {
  remoteUser = userId || '';
  $('roomMembersText').textContent = remoteUser ? `${remoteUser} · ${statusText[status] || statusText.online}` : 'Только вы';
  $('memberCount').textContent = remoteUser ? '2' : '1';
  const avatars = $('memberAvatars'); avatars.replaceChildren();
  for (const name of [($('name').value.trim() || '?'), ...(remoteUser ? [remoteUser] : [])]) {
    const chip = document.createElement('span'); chip.className = 'member-avatar'; chip.textContent = name.slice(0, 1).toUpperCase(); chip.title = name; avatars.append(chip);
  }
}
function renderBots() {
  const list = $('botList'); list.replaceChildren();
  if (!bots.length) { const empty = document.createElement('div'); empty.className = 'empty-bots'; empty.textContent = connected ? 'Создайте первого бота' : 'Боты появятся в комнате'; list.append(empty); return; }
  for (const bot of bots) {
    const row = document.createElement('div'); row.className = 'bot-row';
    const avatar = document.createElement('span'); avatar.className = 'bot-avatar'; avatar.textContent = bot.name.slice(0, 1).toUpperCase();
    const copy = document.createElement('span'); copy.textContent = bot.name; const info = document.createElement('small'); info.textContent = `${bot.triggers.length} триггера`; copy.append(info);
    const remove = document.createElement('button'); remove.className = 'remove-bot'; remove.type = 'button'; remove.title = 'Удалить бота'; remove.textContent = '×'; remove.addEventListener('click', () => { try { sendSignal({ type: 'bot_remove', botId: bot.id }); } catch (error) { systemMessage(error.message); } });
    row.append(avatar, copy, remove); list.append(row);
  }
}
function addBot(bot) {
  if (!bot || !bot.id || !bot.name || !Array.isArray(bot.triggers)) return;
  if (!bots.some(item => item.id === bot.id)) bots.push(bot);
  renderBots();
}
function updatePresence(status) {
  if (status === 'online' || status === 'away' || status === 'busy') {
    $('roomMembersText').textContent = remoteUser ? `${remoteUser} · ${statusText[status]}` : 'Только вы';
  }
}
function createPeer() {
  if (peer) peer.close(); remoteIceQueue = [];
  peer = new RTCPeerConnection({ iceServers });
  peer.onicecandidate = ({ candidate }) => { if (candidate) sendSignal({ type: 'ice', candidate }); };
  peer.ontrack = (event) => { const stream = event.streams[0]; if (stream) { $('remoteVideo').srcObject = stream; $('remoteAudio').srcObject = stream; } };
  peer.onconnectionstatechange = () => {
    if (!peer) return;
    if (peer.connectionState === 'connected') $('callLabel').textContent = callKind === 'video' ? 'Видеозвонок активен' : 'Аудиозвонок активен';
    if (['failed', 'disconnected'].includes(peer.connectionState)) systemMessage('Связь прервалась. Проверьте сеть или TURN-настройки.');
  };
  if (localStream) localStream.getTracks().forEach(track => peer.addTrack(track, localStream));
  $('callArea').hidden = false; $('hangup').hidden = false; $('audioCall').hidden = true; $('videoCall').hidden = true;
}
async function startCall(kind, incomingOffer = null) {
  if (!connected) throw new Error('Сначала подключитесь к комнате');
  if (peer) throw new Error('Звонок уже начат');
  callKind = kind; localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === 'video' });
  $('localVideo').srcObject = kind === 'video' ? localStream : null; createPeer();
  if (incomingOffer) {
    await peer.setRemoteDescription(incomingOffer);
    for (const candidate of remoteIceQueue.splice(0)) await peer.addIceCandidate(candidate).catch(() => {});
    const answer = await peer.createAnswer(); await peer.setLocalDescription(answer); sendSignal({ type: 'answer', sdp: peer.localDescription, callKind: kind });
    systemMessage(`${remoteUser || 'Собеседник'} начал звонок`);
  } else {
    const offer = await peer.createOffer(); await peer.setLocalDescription(offer); sendSignal({ type: 'offer', sdp: peer.localDescription, callKind: kind }); systemMessage('Вы начали звонок. Дождитесь ответа собеседника.');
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
  endCall(false); if (socket) { socket.onclose = null; socket.close(); socket = null; }
  connected = false; bots = []; renderBots(); updatePeer(''); $('chatPanel').hidden = true; $('welcome').hidden = false;
  $('connect').disabled = false; $('disconnect').disabled = true; $('shareRoom').disabled = true; $('messageInput').disabled = true; $('sendButton').disabled = true; setStatus('Не подключено');
}
$('connect').addEventListener('click', () => {
  const name = $('name').value.trim(), room = $('room').value.trim(), server = $('server').value.trim();
  if (!name || !room || !server) { alert('Заполните имя, адрес сервера и код комнаты.'); return; }
  let parsed; try { parsed = new URL(server); } catch { alert('Проверьте адрес WebSocket-сервера.'); return; }
  if (!['ws:', 'wss:'].includes(parsed.protocol)) { alert('Адрес должен начинаться с ws:// или wss://'); return; }
  persistSettings(); bots = []; renderBots(); $('messages').replaceChildren();
  const divider = document.createElement('div'); divider.className = 'date-divider'; const label = document.createElement('span'); label.textContent = 'СЕГОДНЯ'; divider.append(label); $('messages').append(divider);
  $('roomTitle').textContent = room; $('chatRoomName').textContent = room; $('welcome').hidden = true; $('chatPanel').hidden = false;
  $('connect').disabled = true; $('disconnect').disabled = false; $('shareRoom').disabled = false; setStatus('Подключение…');
  try { socket = new WebSocket(server); } catch { setStatus('Неверный адрес'); $('connect').disabled = false; return; }
  socket.onopen = () => { connected = true; sendSignal({ type: 'join', roomId: room, userId: name, status: $('myStatus').value }); setStatus('Подключено к серверу', true); systemMessage(`Вы вошли в комнату «${room}».`); $('messageInput').disabled = false; $('sendButton').disabled = false; renderBots(); };
  socket.onmessage = async (event) => {
    let message; try { message = JSON.parse(event.data); } catch { return; }
    try {
      if (message.type === 'members') { const other = message.members?.find(item => (typeof item === 'string' ? item : item.userId) !== name); if (other) { const member = typeof other === 'string' ? { userId: other } : other; updatePeer(member.userId, member.status); systemMessage(`${member.userId} уже в комнате.`); } else updatePeer(''); for (const bot of message.bots || []) addBot(bot); }
      else if (message.type === 'peer_joined') { if (message.userId !== name) { updatePeer(message.userId, message.status); systemMessage(`${message.userId} присоединился.`); } }
      else if (message.type === 'peer_left') { systemMessage(`${message.userId} покинул комнату.`); updatePeer(''); endCall(false); }
      else if (message.type === 'presence') { if (message.userId !== name) updatePresence(message.status); }
      else if (message.type === 'chat') addMessage(message.userId || 'Собеседник', String(message.text || ''), message.userId === name, Boolean(message.isBot));
      else if (message.type === 'bot_created') { addBot(message.bot); systemMessage(`Бот «${message.bot.name}» добавлен в комнату.`); }
      else if (message.type === 'bot_removed') { bots = bots.filter(bot => bot.id !== message.botId); renderBots(); if (message.name) systemMessage(`Бот «${message.name}» удалён.`); }
      else if (message.type === 'offer') { if (peer) endCall(false); await startCall(message.callKind === 'video' ? 'video' : 'audio', message.sdp); }
      else if (message.type === 'answer' && peer) { await peer.setRemoteDescription(message.sdp); for (const candidate of remoteIceQueue.splice(0)) await peer.addIceCandidate(candidate).catch(() => {}); }
      else if (message.type === 'ice' && message.candidate) { if (peer?.remoteDescription) await peer.addIceCandidate(message.candidate); else remoteIceQueue.push(message.candidate); }
      else if (message.type === 'hangup') { endCall(false); systemMessage('Собеседник завершил звонок.'); }
    } catch (error) { systemMessage(`Ошибка: ${error.message}`); }
  };
  socket.onerror = () => { setStatus('Ошибка соединения'); systemMessage('Не удалось подключиться. Проверьте адрес сервера.'); };
  socket.onclose = () => { connected = false; setStatus('Соединение закрыто'); if (!$('chatPanel').hidden) systemMessage('Соединение с сервером закрыто.'); endCall(false); };
});
$('disconnect').addEventListener('click', disconnect);
$('messageForm').addEventListener('submit', event => {
  event.preventDefault(); const text = $('messageInput').value.trim(); if (!text || !connected) return;
  try { sendSignal({ type: 'chat', text }); addMessage($('name').value.trim(), text, true); $('messageInput').value = ''; }
  catch (error) { systemMessage(error.message); }
});
$('audioCall').addEventListener('click', () => startCall('audio').catch(error => systemMessage(error.message)));
$('videoCall').addEventListener('click', () => startCall('video').catch(error => systemMessage(error.message)));
$('hangup').addEventListener('click', () => { endCall(); systemMessage('Вы завершили звонок.'); });
$('myStatus').addEventListener('change', () => { persistSettings(); setStatus(connected ? 'Подключено к серверу' : 'Не подключено', connected); if (connected) try { sendSignal({ type: 'presence', status: $('myStatus').value }); } catch (error) { systemMessage(error.message); } });
$('name').addEventListener('input', () => { $('myAvatar').textContent = ($('name').value.trim()[0] || '?').toUpperCase(); });
$('name').addEventListener('change', persistSettings); $('server').addEventListener('change', persistSettings); $('room').addEventListener('change', persistSettings);
$('openBotDialog').addEventListener('click', () => { if (!connected) { systemMessage('Сначала подключитесь к комнате, чтобы создать бота.'); return; } $('botDialog').showModal(); $('botName').focus(); });
$('closeBotDialog').addEventListener('click', () => $('botDialog').close()); $('cancelBot').addEventListener('click', () => $('botDialog').close());
$('botForm').addEventListener('submit', event => {
  event.preventDefault(); const name = $('botName').value.trim(); const triggers = $('botTriggers').value.split(',').map(value => value.trim()).filter(Boolean); const reply = $('botReply').value.trim();
  if (!name || !triggers.length || !reply) return;
  try { sendSignal({ type: 'bot_create', bot: { name, triggers, reply } }); $('botForm').reset(); $('botDialog').close(); }
  catch (error) { systemMessage(error.message); }
});
$('shareRoom').addEventListener('click', async () => { const room = $('room').value.trim(); try { await navigator.clipboard.writeText(room); systemMessage('Код комнаты скопирован. Передайте его собеседнику вместе с адресом сервера.'); } catch { systemMessage(`Код комнаты: ${room}`); } });
$('emojiButton').addEventListener('click', () => { $('messageInput').value += ' 🙂'; $('messageInput').focus(); });
window.addEventListener('beforeunload', () => endCall());
