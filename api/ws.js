'use strict';

const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');

const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
const MAX_PEERS_PER_ROOM = 2;
const MAX_SIGNAL_PAYLOAD_BYTES = 64 * 1024; // 64 KB — signaling only, never file data
const HEARTBEAT_INTERVAL_MS = 25_000;

function sanitizeDeviceName(raw) {
  if (typeof raw !== 'string') return 'Peer Device';
  const cleaned = raw.replace(/[^\w\s().-]/g, '').trim().slice(0, 40);
  return cleaned || 'Peer Device';
}

function sanitizeClientId(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
}

function safeSend(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

// In-memory room registry shared across concurrent Fluid Compute connections
const rooms = globalThis.__filedragyRooms || (globalThis.__filedragyRooms = new Map());

function pruneClosedSockets(room) {
  if (!room) return;
  for (const member of [...room]) {
    if (member.readyState !== WebSocket.OPEN) {
      room.delete(member);
    }
  }
}

function leaveCurrentRoom(ws) {
  const code = ws.roomCode;
  if (!code) return;

  const room = rooms.get(code);
  ws.roomCode = null;
  if (!room) return;

  room.delete(ws);
  pruneClosedSockets(room);

  if (room.size === 0) {
    rooms.delete(code);
  } else {
    for (const peer of room) {
      safeSend(peer, {
        type: 'peer-left',
        room: code,
        role: 'initiator',
        peers: room.size,
      });
    }
  }
}

function getOtherPeer(ws) {
  if (!ws.roomCode) return null;
  const room = rooms.get(ws.roomCode);
  if (!room) return null;
  for (const peer of room) {
    if (peer !== ws && peer.readyState === WebSocket.OPEN) return peer;
  }
  return null;
}

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({
    status: 'ok',
    service: 'FileDragy Vercel WebSocket Signaling',
    activeRooms: rooms.size,
  }));
});

const wss = new WebSocketServer({
  server,
  maxPayload: MAX_SIGNAL_PAYLOAD_BYTES,
});

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.roomCode = null;
  ws.deviceName = 'Peer Device';
  ws.clientId = '';

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (data, isBinary) => {
    // Strictly reject binary payloads: zero server file storage enforced
    if (isBinary) {
      safeSend(ws, {
        type: 'error',
        code: 'BINARY_REJECTED',
        message: 'Server only handles JSON WebRTC signaling.',
      });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'Malformed signaling message.',
      });
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'join': {
        const code = typeof msg.room === 'string' ? msg.room.trim().toUpperCase() : '';
        if (!ROOM_CODE_REGEX.test(code)) {
          safeSend(ws, {
            type: 'error',
            code: 'INVALID_ROOM',
            message: 'Room code must be 6 alphanumeric characters.',
          });
          return;
        }

        const incomingClientId = sanitizeClientId(msg.clientId);
        if (ws.roomCode === code) return;

        leaveCurrentRoom(ws);

        let room = rooms.get(code);
        if (!room) {
          room = new Set();
          rooms.set(code, room);
        }

        pruneClosedSockets(room);

        let replacedSameClient = false;
        if (incomingClientId) {
          for (const member of [...room]) {
            if (member !== ws && member.clientId && member.clientId === incomingClientId) {
              replacedSameClient = true;
              member.roomCode = null;
              room.delete(member);
              try {
                member.close(4001, 'Replaced by reconnecting session');
              } catch {
                // Ignore
              }
            }
          }
        }

        if (room.size >= MAX_PEERS_PER_ROOM) {
          safeSend(ws, {
            type: 'error',
            code: 'ROOM_FULL',
            message: `Room ${code} already has 2 connected devices.`,
          });
          return;
        }

        ws.deviceName = sanitizeDeviceName(msg.deviceName);
        ws.clientId = incomingClientId;
        const existingPeer = room.size === 1 ? [...room][0] : null;

        room.add(ws);
        ws.roomCode = code;

        if (!existingPeer) {
          safeSend(ws, {
            type: 'room-joined',
            room: code,
            role: 'initiator',
            peers: 1,
          });
        } else if (msg.reattach && replacedSameClient) {
          safeSend(ws, {
            type: 'room-reattached',
            room: code,
            peers: 2,
            peerDevice: existingPeer.deviceName,
          });
        } else {
          safeSend(ws, {
            type: 'room-joined',
            room: code,
            role: 'responder',
            peers: 2,
            peerDevice: existingPeer.deviceName,
          });

          safeSend(existingPeer, {
            type: 'peer-joined',
            room: code,
            role: 'initiator',
            peers: 2,
            peerDevice: ws.deviceName,
          });
        }
        break;
      }

      case 'offer': {
        if (!msg.sdp || typeof msg.sdp !== 'object') return;
        const peer = getOtherPeer(ws);
        if (peer) {
          safeSend(peer, { type: 'offer', sdp: msg.sdp, peerDevice: ws.deviceName });
        }
        break;
      }

      case 'answer': {
        if (!msg.sdp || typeof msg.sdp !== 'object') return;
        const peer = getOtherPeer(ws);
        if (peer) {
          safeSend(peer, { type: 'answer', sdp: msg.sdp, peerDevice: ws.deviceName });
        }
        break;
      }

      case 'ice-candidate': {
        if (!msg.candidate || typeof msg.candidate !== 'object') return;
        const peer = getOtherPeer(ws);
        if (peer) {
          safeSend(peer, { type: 'ice-candidate', candidate: msg.candidate });
        }
        break;
      }

      case 'leave': {
        leaveCurrentRoom(ws);
        break;
      }

      default: {
        safeSend(ws, {
          type: 'error',
          code: 'UNSUPPORTED_TYPE',
          message: 'Unsupported signaling message type.',
        });
      }
    }
  });

  ws.on('close', () => leaveCurrentRoom(ws));
  ws.on('error', () => leaveCurrentRoom(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      leaveCurrentRoom(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_INTERVAL_MS);
heartbeat.unref?.();

module.exports = server;
