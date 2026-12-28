'use strict';

const crypto = require('crypto');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const { LocalTurnServer } = require('./turn-relay');

const STUN_MAGIC_COOKIE = 0x2112a442;

const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_PEERS_PER_ROOM = 2;
const MAX_SIGNAL_PAYLOAD_BYTES = 64 * 1024; // 64 KB — signaling only, never file data
const HEARTBEAT_INTERVAL_MS = 20_000;
const PAIR_REQUEST_TTL_MS = 60_000;
const MDNS_HOST_REGEX = /(\s)([a-zA-Z0-9-]+\.local)(\s+\d+\s+typ\s+host\b)/;

function generatePairPin() {
  return String(crypto.randomInt(1000, 10000));
}

function generateRoomCodeServer() {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return out;
}

/**
 * Collects non-internal IPv4 addresses on this machine, prioritizing
 * likely Wi-Fi / Ethernet LAN interfaces so desktop QR codes work
 * immediately when scanned by a mobile phone on the same Wi-Fi.
 */
function getLocalNetworkAddresses() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;

      const lower = name.toLowerCase();
      let priority = 50;

      // Prefer Wi-Fi and primary Ethernet adapters
      if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan') || lower === 'en0') {
        priority = 10;
      } else if (lower.includes('ethernet') || lower.startsWith('eth') || lower.startsWith('en')) {
        priority = 20;
      }

      // Deprioritize virtual adapters (WSL, Docker, Hyper-V, VPN, VirtualBox, VMware)
      if (
        lower.includes('vethernet') ||
        lower.includes('wsl') ||
        lower.includes('docker') ||
        lower.includes('virtual') ||
        lower.includes('vmware') ||
        lower.includes('vbox') ||
        lower.includes('tailscale') ||
        lower.includes('zerotier') ||
        lower.includes('vgate') ||
        lower.includes('loopback') ||
        entry.address.startsWith('169.254.')
      ) {
        priority = 90;
      }

      // Prefer standard private RFC1918 LAN ranges
      if (entry.address.startsWith('192.168.')) {
        priority -= 5;
      } else if (entry.address.startsWith('10.')) {
        priority -= 3;
      }

      candidates.push({ name, address: entry.address, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.map(({ name, address }) => ({ name, address }));
}

function normalizeIp(rawAddress) {
  if (!rawAddress || typeof rawAddress !== 'string') return '';
  if (rawAddress.startsWith('::ffff:')) {
    return rawAddress.slice(7);
  }
  return rawAddress;
}

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

function isPrivateIpv4(ip) {
  if (!ip) return false;
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  const match = ip.match(/^172\.(\d+)\./);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function sameSubnetPrefix(ipA, ipB) {
  if (!ipA || !ipB) return false;
  const a = ipA.split('.');
  const b = ipB.split('.');
  if (a.length !== 4 || b.length !== 4) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/**
 * Resolves the sender's LAN IPv4 address(es) to accompany `.local` mDNS
 * ICE candidates. On Windows + Mobile Wi-Fi/hotspots, browsers hide LAN IPs
 * behind `.local` mDNS hostnames that often fail to resolve across devices.
 * Sending a companion ICE candidate with the sender's known LAN IPv4 lets
 * WebRTC complete a direct LAN P2P handshake in <100 ms.
 */
function resolveSenderLanIps(senderIp, peerIp) {
  if (isPrivateIpv4(senderIp)) {
    return [senderIp];
  }

  if (isLoopbackIp(senderIp)) {
    const lanList = getLocalNetworkAddresses()
      .map((item) => item.address)
      .filter(isPrivateIpv4);

    if (lanList.length === 0) return [];

    // Prioritize interface in the same /24 subnet as the mobile peer
    const sameNet = lanList.filter((ip) => sameSubnetPrefix(ip, peerIp));
    if (sameNet.length > 0) return sameNet;

    return lanList.slice(0, 2);
  }

  return [];
}

/**
 * Generates companion LAN IPv4 ICE candidate(s) if an ICE candidate uses `.local` mDNS.
 */
function buildLanCompanionCandidates(candidateObj, senderIp, peerIp) {
  if (!candidateObj || typeof candidateObj.candidate !== 'string') return [];
  if (!MDNS_HOST_REGEX.test(candidateObj.candidate)) return [];

  const lanIps = resolveSenderLanIps(senderIp, peerIp);
  return lanIps.map((ip) => ({
    ...candidateObj,
    candidate: candidateObj.candidate.replace(MDNS_HOST_REGEX, `$1${ip}$3`),
  }));
}

/**
 * Extracts any `.local` host candidates embedded inside an SDP offer/answer
 * and returns companion LAN IPv4 trickle candidates.
 */
function extractLanCandidatesFromSdp(sdpObj, senderIp, peerIp) {
  if (!sdpObj || typeof sdpObj.sdp !== 'string') return [];
  const results = [];
  const lines = sdpObj.sdp.split(/\r?\n/);

  for (const line of lines) {
    if (!line.startsWith('a=candidate:')) continue;
    const candStr = line.slice(2); // strip "a="
    if (!MDNS_HOST_REGEX.test(candStr)) continue;

    const lanIps = resolveSenderLanIps(senderIp, peerIp);
    for (const ip of lanIps) {
      results.push({
        candidate: candStr.replace(MDNS_HOST_REGEX, `$1${ip}$3`),
        sdpMid: '0',
        sdpMLineIndex: 0,
      });
    }
  }
  return results;
}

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

/**
 * Creates the Express HTTP server + WebSocket signaling server.
 * Zero file storage: only relays small JSON WebRTC signaling messages.
 */
function createAppServer({ quiet = false, turnServer = null } = {}) {
  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  const app = express();
  app.disable('x-powered-by');

  // Lightweight security headers + CORS for Vercel frontend + disable stale mobile caching
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api/') || req.path === '/health') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
    }
    if (req.path === '/' || req.path.endsWith('.html') || req.path.endsWith('.js') || req.path.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-store, must-revalidate');
    }
    next();
  });

  // Serve frontend static assets
  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir, { extensions: ['html'] }));

  // Serve bundled lightweight QR code generator locally (works offline on LAN)
  app.get('/vendor/qrcode.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'qrcode-generator', 'qrcode.js'));
  });

  // Serve Android APK with proper MIME type & attachment header
  app.get('/downloads/FileDragy.apk', (req, res) => {
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="FileDragy.apk"');
    res.sendFile(path.join(publicDir, 'downloads', 'FileDragy.apk'));
  });

  // In-memory room registry: Map<roomCode, Set<WebSocket>>
  const rooms = new Map();
  // In-memory pending 1-to-1 PIN pairing requests: Map<toClientId, record>
  const pendingPairRequests = new Map();

  // Exposes LAN IPv4 addresses so desktop QR codes point to a phone-reachable LAN URL
  app.get('/api/network-info', (req, res) => {
    const addr = server.address();
    const activePort = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT) || 3000;
    res.json({
      port: activePort,
      addresses: getLocalNetworkAddresses(),
    });
  });

  function buildIceServers(req) {
    const iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];

    // Optional external TURN server(s) for cloud deployments (comma-separated URLs supported)
    if (process.env.TURN_URL) {
      const turnUrls = process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean);
      const externalTurn = { urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls };
      if (process.env.TURN_USERNAME) externalTurn.username = process.env.TURN_USERNAME;
      if (process.env.TURN_CREDENTIAL) externalTurn.credential = process.env.TURN_CREDENTIAL;
      iceServers.push(externalTurn);
    }

    // Built-in zero-storage local LAN TURN server (UDP + TCP) for Mobile Hotspots & strict firewalls
    if (turnServer) {
      const reqHost = normalizeIp(req.hostname || '');
      const lanAddresses = getLocalNetworkAddresses();
      const targetIp = isPrivateIpv4(reqHost)
        ? reqHost
        : (lanAddresses[0]?.address || turnServer.relayIp);

      if (isPrivateIpv4(targetIp)) {
        turnServer.relayIp = targetIp;
      }

      const addr = server.address();
      const httpPort = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT) || 3000;

      // Multiplex TCP TURN on the SAME port as HTTP/WS (e.g. 3000) so NO extra firewall port is needed!
      const turnUrls = [`turn:${targetIp}:${httpPort}?transport=tcp`];
      if (turnServer.port) {
        turnUrls.push(`turn:${targetIp}:${turnServer.port}`);
        turnUrls.push(`turn:${targetIp}:${turnServer.port}?transport=tcp`);
      }

      iceServers.push({
        urls: turnUrls,
        username: turnServer.username,
        credential: turnServer.credential,
      });
    }

    return iceServers;
  }

  // Exposes runtime config (matches Vercel /api/config contract)
  app.get('/api/config', (req, res) => {
    res.json({
      platform: 'node',
      signalingMode: 'ws',
      signalingUrl: '',
      signalingPath: '/ws',
      iceServers: buildIceServers(req),
    });
  });

  // Exposes WebRTC ICE server config (Google STUN + local hotspot TURN UDP/TCP fallback)
  app.get('/api/ice-config', (req, res) => {
    res.json({ iceServers: buildIceServers(req) });
  });

  // Healthcheck endpoint for production platforms
  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'FileDragy Signaling',
      activeRooms: rooms.size,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  // SPA fallback to index.html
  app.get('*', (req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // HTTP server handles Express + WebSocket upgrades; raw TCP multiplexer sits in front
  // so STUN/TURN-over-TCP shares port 3000 seamlessly with zero extra firewall rules!
  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: MAX_SIGNAL_PAYLOAD_BYTES,
  });

  const server = net.createServer((socket) => {
    if (!turnServer) {
      httpServer.emit('connection', socket);
      return;
    }

    let peekBuf = Buffer.alloc(0);
    let routed = false;

    const cleanup = () => {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
    };

    const routeToHttp = () => {
      if (routed) return;
      routed = true;
      cleanup();
      socket.pause();
      if (peekBuf.length > 0) {
        socket.unshift(peekBuf);
      }
      httpServer.emit('connection', socket);
      socket.resume();
    };

    const routeToTurn = () => {
      if (routed) return;
      routed = true;
      cleanup();
      turnServer.handleTcpSocket(socket, peekBuf);
    };

    const onError = () => {
      cleanup();
    };

    const onData = (chunk) => {
      peekBuf = Buffer.concat([peekBuf, chunk]);

      // HTTP requests start with ASCII letters (top 2 bits != 00); route immediately
      if (peekBuf.length >= 1 && (peekBuf[0] & 0xc0) !== 0x00) {
        routeToHttp();
        return;
      }

      if (peekBuf.length < 8) return;

      // RFC 5389/5766 STUN/TURN packets always carry magic cookie 0x2112A442 at bytes 4..7
      if (peekBuf.readUInt32BE(4) === STUN_MAGIC_COOKIE) {
        routeToTurn();
      } else {
        routeToHttp();
      }
    };

    socket.on('data', onData);
    socket.on('error', onError);
  });

  server.on('close', () => {
    httpServer.close();
  });

  function pruneClosedSockets(room) {
    if (!room) return;
    for (const member of [...room]) {
      if (member.readyState !== WebSocket.OPEN) {
        room.delete(member);
      }
    }
  }

  function isSocketBusy(ws) {
    if (!ws || !ws.roomCode) return false;
    const room = rooms.get(ws.roomCode);
    return Boolean(room && room.size >= MAX_PEERS_PER_ROOM);
  }

  function findClientSocket(clientId) {
    if (!clientId) return null;
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN && client.clientId === clientId) {
        return client;
      }
    }
    return null;
  }

  function broadcastNearbyDevices() {
    const online = [];
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN && client.presenceEnabled && client.clientId) {
        online.push({
          client,
          clientId: client.clientId,
          deviceName: client.deviceName || 'Peer Device',
          deviceKind: client.deviceKind || 'desktop',
          mode: client.transportMode || 'wifi',
          busy: isSocketBusy(client),
        });
      }
    }

    for (const entry of online) {
      const devices = online
        .filter((other) => other.clientId !== entry.clientId)
        .map(({ clientId, deviceName, deviceKind, mode, busy }) => ({
          clientId,
          deviceName,
          deviceKind,
          mode,
          busy,
        }));
      safeSend(entry.client, { type: 'nearby-devices', devices });
    }
  }

  function cleanupPairRequestsFor(clientId) {
    if (!clientId) return;
    const incoming = pendingPairRequests.get(clientId);
    if (incoming) {
      pendingPairRequests.delete(clientId);
      const fromWs = findClientSocket(incoming.fromId);
      if (fromWs) {
        safeSend(fromWs, { type: 'pair-declined', requestId: incoming.requestId, byName: incoming.toName || 'Peer' });
      }
    }
    for (const [toId, rec] of [...pendingPairRequests.entries()]) {
      if (rec.fromId === clientId) {
        pendingPairRequests.delete(toId);
        const toWs = findClientSocket(toId);
        if (toWs) {
          safeSend(toWs, { type: 'pair-cancelled', requestId: rec.requestId });
        }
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
      // Promote remaining peer to initiator so another device can pair immediately
      for (const peer of room) {
        safeSend(peer, {
          type: 'peer-left',
          room: code,
          role: 'initiator',
          peers: room.size,
        });
      }
    }
    broadcastNearbyDevices();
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

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.roomCode = null;
    ws.deviceName = 'Peer Device';
    ws.deviceKind = 'desktop';
    ws.transportMode = 'wifi';
    ws.presenceEnabled = false;
    ws.clientId = '';
    ws.remoteIp = normalizeIp(req?.socket?.remoteAddress || '');

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      // Strictly reject binary payloads: file data must ONLY travel over WebRTC P2P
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

          // Already in this room — ignore duplicate join
          if (ws.roomCode === code) return;

          leaveCurrentRoom(ws);

          let room = rooms.get(code);
          if (!room) {
            room = new Set();
            rooms.set(code, room);
          }

          pruneClosedSockets(room);

          // If the same browser tab/device reconnected (refresh or QR rescan), replace its stale socket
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
                  // Ignore close error
                }
              }
            }
          }

          // Mobile QR scanner handoff: if the same phone LAN IP opens the room link
          // in Chrome right after an in-app QR preview, evict the older tab with code 4001
          // so it does NOT auto-reconnect and ping-pong with the active tab.
          if (room.size >= MAX_PEERS_PER_ROOM && isPrivateIpv4(ws.remoteIp)) {
            const members = [...room];
            const samePhone = members.find((m) => m !== ws && m.remoteIp === ws.remoteIp);
            const otherDevice = members.find((m) => m !== samePhone && m.remoteIp !== ws.remoteIp);
            if (samePhone && otherDevice) {
              samePhone.roomCode = null;
              room.delete(samePhone);
              try {
                samePhone.close(4001, 'Replaced by newer tab on same device');
              } catch {
                // Ignore close error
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
            log(`  [Room ${code}] ${ws.deviceName} (${ws.remoteIp || 'local'}) waiting (1/2)`);
            safeSend(ws, {
              type: 'room-joined',
              room: code,
              role: 'initiator',
              peers: 1,
            });
          } else if (msg.reattach && replacedSameClient) {
            // Signaling socket resumed while P2P DataChannel is already open — do not reset P2P!
            log(`  [Room ${code}] ${ws.deviceName} resumed signaling silently`);
            safeSend(ws, {
              type: 'room-reattached',
              room: code,
              peers: 2,
              peerDevice: existingPeer.deviceName,
            });
          } else {
            log(`  [Room ${code}] ${ws.deviceName} (${ws.remoteIp || 'local'}) paired with ${existingPeer.deviceName} (2/2)`);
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
          broadcastNearbyDevices();
          break;
        }

        case 'presence': {
          const cid = sanitizeClientId(msg.clientId);
          if (cid) ws.clientId = cid;
          if (msg.deviceName) ws.deviceName = sanitizeDeviceName(msg.deviceName);
          ws.deviceKind = msg.deviceKind === 'mobile' ? 'mobile' : 'desktop';
          ws.transportMode = msg.mode === 'hotspot' || msg.mode === 'bluetooth' ? msg.mode : 'wifi';
          ws.presenceEnabled = true;
          broadcastNearbyDevices();
          break;
        }

        case 'pair-request': {
          if (!ws.clientId) {
            const cid = sanitizeClientId(msg.clientId);
            if (cid) ws.clientId = cid;
          }
          if (msg.deviceName) ws.deviceName = sanitizeDeviceName(msg.deviceName);
          if (msg.deviceKind) ws.deviceKind = msg.deviceKind === 'mobile' ? 'mobile' : 'desktop';

          const toId = sanitizeClientId(msg.toId);
          if (!ws.clientId || !toId || toId === ws.clientId) {
            safeSend(ws, { type: 'pair-error', code: 'INVALID_TARGET', message: 'Invalid target device.' });
            break;
          }

          if (isSocketBusy(ws)) {
            safeSend(ws, { type: 'pair-error', code: 'SELF_BUSY', message: 'You are already connected to a device. Disconnect first.' });
            break;
          }

          const target = findClientSocket(toId);
          if (!target) {
            safeSend(ws, { type: 'pair-error', code: 'TARGET_OFFLINE', message: 'Target device is no longer online.' });
            break;
          }

          if (isSocketBusy(target)) {
            safeSend(ws, { type: 'pair-error', code: 'TARGET_BUSY', message: 'That device is already connected to another peer (only 1 device allowed at a time).' });
            break;
          }

          const existing = pendingPairRequests.get(toId);
          if (existing && Date.now() < existing.expiresAt && existing.fromId !== ws.clientId) {
            safeSend(ws, { type: 'pair-error', code: 'TARGET_BUSY', message: 'That device already has a pending request.' });
            break;
          }

          const requestId = crypto.randomBytes(6).toString('hex');
          const pin = generatePairPin();
          const roomCode = generateRoomCodeServer();
          const expiresAt = Date.now() + PAIR_REQUEST_TTL_MS;

          const record = {
            requestId,
            fromId: ws.clientId,
            fromName: ws.deviceName,
            fromKind: ws.deviceKind,
            toId,
            toName: target.deviceName,
            pin,
            roomCode,
            expiresAt,
          };
          pendingPairRequests.set(toId, record);

          safeSend(ws, {
            type: 'pair-request-sent',
            requestId,
            pin,
            toId,
            toName: target.deviceName,
            expiresAt,
          });

          // Never send the PIN to the target device!
          safeSend(target, {
            type: 'pair-request-incoming',
            requestId,
            fromId: ws.clientId,
            fromName: ws.deviceName,
            fromKind: ws.deviceKind,
            expiresAt,
          });
          break;
        }

        case 'pair-verify-pin': {
          const rec = pendingPairRequests.get(ws.clientId);
          if (!rec || (msg.requestId && rec.requestId !== msg.requestId) || Date.now() >= rec.expiresAt) {
            pendingPairRequests.delete(ws.clientId);
            safeSend(ws, { type: 'pair-pin-error', requestId: msg.requestId || '', message: 'Pairing request expired or was cancelled.' });
            break;
          }

          const requester = findClientSocket(rec.fromId);
          if (!requester) {
            pendingPairRequests.delete(ws.clientId);
            safeSend(ws, { type: 'pair-pin-error', requestId: rec.requestId, message: 'Requesting device went offline.' });
            break;
          }

          if (isSocketBusy(ws) || isSocketBusy(requester)) {
            pendingPairRequests.delete(ws.clientId);
            safeSend(ws, { type: 'pair-pin-error', requestId: rec.requestId, message: 'One of the devices is already connected to another peer.' });
            break;
          }

          if (String(msg.pin || '').trim() !== rec.pin) {
            safeSend(ws, {
              type: 'pair-pin-error',
              requestId: rec.requestId,
              message: 'Incorrect PIN. Check the 4-digit PIN on the requesting device.',
            });
            break;
          }

          pendingPairRequests.delete(ws.clientId);
          safeSend(requester, {
            type: 'pair-approved',
            requestId: rec.requestId,
            roomCode: rec.roomCode,
            role: 'initiator',
            peerId: ws.clientId,
            peerName: ws.deviceName,
          });
          safeSend(ws, {
            type: 'pair-approved',
            requestId: rec.requestId,
            roomCode: rec.roomCode,
            role: 'responder',
            peerId: requester.clientId,
            peerName: requester.deviceName,
          });
          break;
        }

        case 'pair-decline': {
          const rec = pendingPairRequests.get(ws.clientId);
          if (rec && (!msg.requestId || rec.requestId === msg.requestId)) {
            pendingPairRequests.delete(ws.clientId);
            const requester = findClientSocket(rec.fromId);
            if (requester) {
              safeSend(requester, { type: 'pair-declined', requestId: rec.requestId, byName: ws.deviceName });
            }
          }
          break;
        }

        case 'pair-cancel': {
          for (const [toId, rec] of [...pendingPairRequests.entries()]) {
            if (rec.fromId === ws.clientId && (!msg.requestId || rec.requestId === msg.requestId)) {
              pendingPairRequests.delete(toId);
              const target = findClientSocket(toId);
              if (target) {
                safeSend(target, { type: 'pair-cancelled', requestId: rec.requestId });
              }
            }
          }
          break;
        }

        case 'offer': {
          if (!msg.sdp || typeof msg.sdp !== 'object') return;
          const peer = getOtherPeer(ws);
          if (peer) {
            safeSend(peer, {
              type: 'offer',
              sdp: msg.sdp,
              peerDevice: ws.deviceName,
            });
            // Also relay companion LAN IPv4 candidates for any embedded .local host candidates
            const companions = extractLanCandidatesFromSdp(msg.sdp, ws.remoteIp, peer.remoteIp);
            for (const cand of companions) {
              safeSend(peer, { type: 'ice-candidate', candidate: cand });
            }
          }
          break;
        }

        case 'answer': {
          if (!msg.sdp || typeof msg.sdp !== 'object') return;
          const peer = getOtherPeer(ws);
          if (peer) {
            safeSend(peer, {
              type: 'answer',
              sdp: msg.sdp,
              peerDevice: ws.deviceName,
            });
            const companions = extractLanCandidatesFromSdp(msg.sdp, ws.remoteIp, peer.remoteIp);
            for (const cand of companions) {
              safeSend(peer, { type: 'ice-candidate', candidate: cand });
            }
          }
          break;
        }

        case 'ice-candidate': {
          if (!msg.candidate || typeof msg.candidate !== 'object') return;
          const peer = getOtherPeer(ws);
          if (peer) {
            safeSend(peer, {
              type: 'ice-candidate',
              candidate: msg.candidate,
            });
            // If browser concealed LAN IP via .local mDNS, also send direct LAN IPv4 companion candidate
            const companions = buildLanCompanionCandidates(msg.candidate, ws.remoteIp, peer.remoteIp);
            for (const cand of companions) {
              safeSend(peer, {
                type: 'ice-candidate',
                candidate: cand,
              });
            }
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

    ws.on('close', () => {
      cleanupPairRequestsFor(ws.clientId);
      leaveCurrentRoom(ws);
      broadcastNearbyDevices();
    });

    ws.on('error', () => {
      cleanupPairRequestsFor(ws.clientId);
      leaveCurrentRoom(ws);
      broadcastNearbyDevices();
    });
  });

  // Periodic heartbeat to purge silent mobile disconnects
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

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  return { app, server, wss, rooms };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '0.0.0.0';
  const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME);
  const ENABLE_LOCAL_TURN = process.env.ENABLE_LOCAL_TURN !== 'false' && !IS_CLOUD;
  const TURN_PORT = Number(process.env.TURN_PORT) || 3478;

  const lanAddresses = getLocalNetworkAddresses();
  const primaryLanIp = lanAddresses[0]?.address || '127.0.0.1';

  const turnServer = ENABLE_LOCAL_TURN
    ? new LocalTurnServer({ port: TURN_PORT, relayIp: primaryLanIp })
    : null;

  const startAll = async () => {
    let activeTurnPort = null;
    if (turnServer) {
      try {
        activeTurnPort = await turnServer.start();
      } catch {
        // Fallback to any free OS port if 3478 is busy
        turnServer.requestedPort = 0;
        try {
          activeTurnPort = await turnServer.start();
        } catch {
          // Proceed with STUN-only if TURN bind fails
        }
      }
    }

    const { server, wss } = createAppServer({ turnServer: activeTurnPort ? turnServer : null });

    server.listen(PORT, HOST, () => {
      console.log('\n  ⚡ FileDragy — Zero-Storage P2P File Transfer');
      console.log('  ─────────────────────────────────────────────');
      console.log(`  Local:    http://localhost:${PORT}`);
      if (lanAddresses.length > 0) {
        lanAddresses.forEach((item, idx) => {
          const tag = idx === 0 ? ' (Recommended for Mobile)' : '';
          console.log(`  Wi-Fi:    http://${item.address}:${PORT}  [${item.name}]${tag}`);
        });
      } else {
        console.log('  Wi-Fi:    No external IPv4 LAN interface detected');
      }
      if (activeTurnPort) {
        console.log(`  Hotspot:  Local TURN Relay active on port ${PORT} (TCP) & ${activeTurnPort} (UDP+TCP)`);
      }
      console.log('  Storage:  0 bytes (WebRTC DTLS P2P direct streaming)');
      console.log('  ─────────────────────────────────────────────\n');
    });

    const shutdown = () => {
      console.log('\nShutting down FileDragy signaling server...');
      turnServer?.close();
      wss.close();
      server.close(() => process.exit(0));
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  };

  startAll();
}

module.exports = {
  createAppServer,
  getLocalNetworkAddresses,
  buildLanCompanionCandidates,
  extractLanCandidatesFromSdp,
};
