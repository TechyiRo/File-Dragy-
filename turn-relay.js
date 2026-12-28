'use strict';

const crypto = require('crypto');
const dgram = require('dgram');
const net = require('net');

const STUN_MAGIC_COOKIE = 0x2112a442;
const DEFAULT_LIFETIME_SEC = 600;
const MAX_LIFETIME_SEC = 3600;
const REALM = 'filedragy.local';

// STUN / TURN Message Types
const MSG_BINDING_REQUEST = 0x0001;
const MSG_BINDING_SUCCESS = 0x0101;
const MSG_ALLOCATE_REQUEST = 0x0003;
const MSG_ALLOCATE_SUCCESS = 0x0103;
const MSG_ALLOCATE_ERROR = 0x0113;
const MSG_REFRESH_REQUEST = 0x0004;
const MSG_REFRESH_SUCCESS = 0x0104;
const MSG_REFRESH_ERROR = 0x0114;
const MSG_CREATE_PERMISSION_REQUEST = 0x0008;
const MSG_CREATE_PERMISSION_SUCCESS = 0x0108;
const MSG_CREATE_PERMISSION_ERROR = 0x0118;
const MSG_CHANNEL_BIND_REQUEST = 0x0009;
const MSG_CHANNEL_BIND_SUCCESS = 0x0109;
const MSG_CHANNEL_BIND_ERROR = 0x0119;
const MSG_SEND_INDICATION = 0x0016;
const MSG_DATA_INDICATION = 0x0017;

// STUN / TURN Attribute Types
const ATTR_USERNAME = 0x0006;
const ATTR_MESSAGE_INTEGRITY = 0x0008;
const ATTR_ERROR_CODE = 0x0009;
const ATTR_CHANNEL_NUMBER = 0x000c;
const ATTR_LIFETIME = 0x000d;
const ATTR_XOR_PEER_ADDRESS = 0x0012;
const ATTR_DATA = 0x0013;
const ATTR_REALM = 0x0014;
const ATTR_NONCE = 0x0015;
const ATTR_XOR_RELAYED_ADDRESS = 0x0016;
const ATTR_REQUESTED_TRANSPORT = 0x0019;
const ATTR_XOR_MAPPED_ADDRESS = 0x0020;

function pad4(len) {
  return (4 - (len % 4)) % 4;
}

function normalizeIpv4(ip) {
  if (!ip) return '127.0.0.1';
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  if (ip === '::1') return '127.0.0.1';
  return ip;
}

function ipv4ToBuffer(ip) {
  const parts = normalizeIpv4(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return Buffer.from([127, 0, 0, 1]);
  }
  return Buffer.from(parts);
}

function encodeAttr(type, valueBuf) {
  const padding = pad4(valueBuf.length);
  const out = Buffer.alloc(4 + valueBuf.length + padding);
  out.writeUInt16BE(type, 0);
  out.writeUInt16BE(valueBuf.length, 2);
  valueBuf.copy(out, 4);
  return out;
}

function encodeXorAddress(type, ip, port) {
  const val = Buffer.alloc(8);
  val[0] = 0x00;
  val[1] = 0x01; // IPv4
  val.writeUInt16BE((port ^ (STUN_MAGIC_COOKIE >>> 16)) & 0xffff, 2);
  const ipInt = ipv4ToBuffer(ip).readUInt32BE(0);
  val.writeUInt32BE((ipInt ^ STUN_MAGIC_COOKIE) >>> 0, 4);
  return encodeAttr(type, val);
}

function decodeXorAddress(buf) {
  if (!buf || buf.length < 8) return null;
  const family = buf[1];
  if (family !== 0x01) return null; // IPv4 only
  const port = (buf.readUInt16BE(2) ^ (STUN_MAGIC_COOKIE >>> 16)) & 0xffff;
  const ipInt = (buf.readUInt32BE(4) ^ STUN_MAGIC_COOKIE) >>> 0;
  const ip = [
    (ipInt >>> 24) & 0xff,
    (ipInt >>> 16) & 0xff,
    (ipInt >>> 8) & 0xff,
    ipInt & 0xff,
  ].join('.');
  return { ip, port };
}

function encodeErrorCode(code, reason) {
  const reasonBuf = Buffer.from(reason, 'utf8');
  const val = Buffer.alloc(4 + reasonBuf.length);
  val[0] = 0;
  val[1] = 0;
  val[2] = Math.floor(code / 100);
  val[3] = code % 100;
  reasonBuf.copy(val, 4);
  return encodeAttr(ATTR_ERROR_CODE, val);
}

function encodeUint32Attr(type, value) {
  const val = Buffer.alloc(4);
  val.writeUInt32BE(value >>> 0, 0);
  return encodeAttr(type, val);
}

function parseStunMessage(packet) {
  if (!packet || packet.length < 20) return null;
  const type = packet.readUInt16BE(0);
  if ((type & 0xc000) !== 0) return null;
  if (packet.readUInt32BE(4) !== STUN_MAGIC_COOKIE) return null;

  const msgLen = packet.readUInt16BE(2);
  if (packet.length < 20 + msgLen) return null;

  const txId = packet.subarray(8, 20);
  const attrs = [];
  let offset = 20;
  const end = 20 + msgLen;

  while (offset + 4 <= end) {
    const attrType = packet.readUInt16BE(offset);
    const attrLen = packet.readUInt16BE(offset + 2);
    const valStart = offset + 4;
    const valEnd = valStart + attrLen;
    if (valEnd > end) break;

    attrs.push({
      type: attrType,
      offset,
      value: packet.subarray(valStart, valEnd),
    });

    offset = valEnd + pad4(attrLen);
  }

  return { type, msgLen, txId, attrs, raw: packet.subarray(0, end) };
}

function buildStunMessage(type, txId, attrBuffers, integrityKey = null) {
  const body = Buffer.concat(attrBuffers);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  header.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
  txId.copy(header, 8, 0, 12);

  if (!integrityKey) {
    header.writeUInt16BE(body.length, 2);
    return Buffer.concat([header, body]);
  }

  // RFC 5389 §15.4: length covers up to and including MESSAGE-INTEGRITY (24 bytes)
  const totalLen = body.length + 24;
  header.writeUInt16BE(totalLen, 2);
  const preHmac = Buffer.concat([header, body]);
  const hmac = crypto.createHmac('sha1', integrityKey).update(preHmac).digest();
  const miAttr = encodeAttr(ATTR_MESSAGE_INTEGRITY, hmac);
  return Buffer.concat([preHmac, miAttr]);
}

function buildChannelDataFrame(channelNumber, payload, isTcp) {
  const padding = isTcp ? pad4(payload.length) : 0;
  const frame = Buffer.alloc(4 + payload.length + padding);
  frame.writeUInt16BE(channelNumber, 0);
  frame.writeUInt16BE(payload.length, 2);
  payload.copy(frame, 4);
  return frame;
}

/**
 * Lightweight, zero-dependency, zero-storage RFC 5389/5766 Local STUN+TURN server
 * supporting both UDP and TCP client transports.
 *
 * Designed specifically so WebRTC DTLS DataChannels connect instantaneously
 * over Mobile Hotspots (Android/iOS), strict Windows Public Firewalls, and
 * symmetric cellular CGNAT without any cloud relay or disk storage.
 */
class LocalTurnServer {
  constructor({
    port = 3478,
    relayIp = '127.0.0.1',
    username,
    credential,
    quiet = false,
  } = {}) {
    this.requestedPort = port;
    this.port = port;
    this.relayIp = normalizeIpv4(relayIp);
    this.username = username || `fd_${crypto.randomBytes(4).toString('hex')}`;
    this.credential = credential || crypto.randomBytes(12).toString('hex');
    this.realm = REALM;
    this.nonce = crypto.randomBytes(12).toString('hex');
    this.integrityKey = crypto
      .createHash('md5')
      .update(`${this.username}:${this.realm}:${this.credential}`)
      .digest();
    this.quiet = quiet;

    this.udpServer = null;
    this.tcpServer = null;
    this.allocations = new Map(); // clientKey -> allocation
    this.allocationsByPort = new Map(); // relayPort -> allocation (zero-drop local shortcut)
    this.cleanupTimer = null;
  }

  /**
   * Fast-path delivery: if the destination peer is another allocation on this same
   * local TURN server (e.g., Phone <-> Laptop over Mobile Hotspot), deliver directly
   * in memory with zero OS UDP drops; otherwise transmit over the UDP relay socket.
   */
  forwardToPeer(srcAlloc, payload, peerIp, peerPort) {
    const isLocalHost = peerIp === this.relayIp || peerIp === '127.0.0.1';
    if (isLocalHost) {
      const dstAlloc = this.allocationsByPort.get(peerPort);
      if (dstAlloc && dstAlloc !== srcAlloc) {
        const srcIp = this.relayIp;
        if (dstAlloc.permissions.has(srcIp) || dstAlloc.permissions.has('127.0.0.1')) {
          const boundChan =
            dstAlloc.channelsByPeer.get(`${srcIp}:${srcAlloc.relayPort}`) ??
            dstAlloc.channelsByPeer.get(`127.0.0.1:${srcAlloc.relayPort}`);
          if (boundChan !== undefined) {
            dstAlloc.client.send(buildChannelDataFrame(boundChan, payload, dstAlloc.client.isTcp));
          } else {
            const ind = buildStunMessage(MSG_DATA_INDICATION, crypto.randomBytes(12), [
              encodeXorAddress(ATTR_XOR_PEER_ADDRESS, srcIp, srcAlloc.relayPort),
              encodeAttr(ATTR_DATA, payload),
            ]);
            dstAlloc.client.send(ind);
          }
          return;
        }
      }
    }
    srcAlloc.relaySocket.send(payload, peerPort, peerIp, () => {});
  }

  log(...args) {
    if (!this.quiet) console.log(...args);
  }

  /**
   * Attaches an incoming TCP socket (either from our dedicated TCP listener
   * or multiplexed from the main HTTP/WS port 3000) to the TURN handler.
   */
  handleTcpSocket(socket, initialBuffer = null) {
    socket.setNoDelay(true);
    const clientIp = normalizeIpv4(socket.remoteAddress);
    const clientPort = socket.remotePort;
    const clientKey = `tcp:${clientIp}:${clientPort}`;
    let recvBuf = initialBuffer ? Buffer.from(initialBuffer) : Buffer.alloc(0);

    const clientCtx = {
      key: clientKey,
      ip: clientIp,
      port: clientPort,
      isTcp: true,
      send: (buf) => {
        if (!socket.destroyed && socket.writable) {
          socket.write(buf);
        }
      },
    };

    const drainBuffer = () => {
      // Process all complete framed messages (STUN or ChannelData) in buffer
      while (recvBuf.length >= 4) {
        const firstTwoBits = recvBuf[0] & 0xc0;

        if (firstTwoBits === 0x00) {
          // STUN / TURN message
          if (recvBuf.length < 20) break;
          const msgLen = recvBuf.readUInt16BE(2);
          const totalLen = 20 + msgLen;
          if (recvBuf.length < totalLen) break;
          const packet = recvBuf.subarray(0, totalLen);
          recvBuf = recvBuf.subarray(totalLen);
          this.handlePacket(packet, clientCtx);
        } else if (firstTwoBits === 0x40) {
          // ChannelData message (4-byte padded on TCP per RFC 5766 §11.5)
          const dataLen = recvBuf.readUInt16BE(2);
          const paddedLen = 4 + dataLen + pad4(dataLen);
          if (recvBuf.length < paddedLen) break;
          const frame = recvBuf.subarray(0, 4 + dataLen);
          recvBuf = recvBuf.subarray(paddedLen);
          this.handlePacket(frame, clientCtx);
        } else {
          // Invalid framing on stream; close socket cleanly
          socket.destroy();
          return;
        }
      }
      // Release old parent buffer for GC as soon as stream buffer drains empty
      if (recvBuf.length === 0) {
        recvBuf = Buffer.alloc(0);
      }
    };

    socket.on('data', (chunk) => {
      // Zero-copy fast path when previous buffer drained cleanly
      recvBuf = recvBuf.length === 0 ? chunk : Buffer.concat([recvBuf, chunk]);
      drainBuffer();
    });

    const onEnd = () => {
      this.removeAllocation(clientKey);
    };
    socket.on('close', onEnd);
    socket.on('error', onEnd);

    if (recvBuf.length > 0) {
      drainBuffer();
    }
  }

  async start() {
    // 1. Start UDP listener
    this.udpServer = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udpServer.on('error', () => {
      // Handled via start promise or logged softly
    });

    this.udpServer.on('message', (msg, rinfo) => {
      const clientIp = normalizeIpv4(rinfo.address);
      const clientPort = rinfo.port;
      const clientKey = `udp:${clientIp}:${clientPort}`;
      const sendFn = (buf) => {
        if (this.udpServer) {
          this.udpServer.send(buf, clientPort, clientIp, () => {});
        }
      };
      this.handlePacket(msg, { key: clientKey, ip: clientIp, port: clientPort, isTcp: false, send: sendFn });
    });

    await new Promise((resolve, reject) => {
      this.udpServer.once('error', reject);
      this.udpServer.bind(this.requestedPort, '0.0.0.0', () => {
        this.udpServer.removeListener('error', reject);
        this.port = this.udpServer.address().port;
        try {
          this.udpServer.setRecvBufferSize(2 * 1024 * 1024);
          this.udpServer.setSendBufferSize(2 * 1024 * 1024);
        } catch {
          // OS may cap UDP buffer size; ignore safely
        }
        resolve();
      });
    });

    // 2. Start TCP listener on the exact same port (for `?transport=tcp` fallback)
    this.tcpServer = net.createServer((socket) => {
      this.handleTcpSocket(socket);
    });

    await new Promise((resolve, reject) => {
      this.tcpServer.once('error', reject);
      this.tcpServer.listen(this.port, '0.0.0.0', () => {
        this.tcpServer.removeListener('error', reject);
        resolve();
      });
    });

    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, alloc] of this.allocations.entries()) {
        if (alloc.expiresAt <= now) {
          this.removeAllocation(key);
        }
      }
    }, 30_000);
    this.cleanupTimer.unref?.();

    return this.port;
  }

  verifyAuth(msg) {
    const userAttr = msg.attrs.find((a) => a.type === ATTR_USERNAME);
    const realmAttr = msg.attrs.find((a) => a.type === ATTR_REALM);
    const nonceAttr = msg.attrs.find((a) => a.type === ATTR_NONCE);
    const miAttr = msg.attrs.find((a) => a.type === ATTR_MESSAGE_INTEGRITY);

    if (!userAttr || !realmAttr || !nonceAttr || !miAttr) {
      return { ok: false, code: 401, reason: 'Unauthorized' };
    }

    const user = userAttr.value.toString('utf8');
    const realm = realmAttr.value.toString('utf8');
    const nonce = nonceAttr.value.toString('utf8');

    if (user !== this.username || realm !== this.realm || nonce !== this.nonce) {
      return { ok: false, code: 401, reason: 'Unauthorized' };
    }

    if (miAttr.value.length !== 20) {
      return { ok: false, code: 401, reason: 'Unauthorized' };
    }

    // Recompute HMAC-SHA1 over packet up to MESSAGE-INTEGRITY
    const preMi = Buffer.from(msg.raw.subarray(0, miAttr.offset));
    preMi.writeUInt16BE((miAttr.offset - 20) + 24, 2);
    const expected = crypto.createHmac('sha1', this.integrityKey).update(preMi).digest();

    if (!crypto.timingSafeEqual(expected, miAttr.value)) {
      return { ok: false, code: 401, reason: 'Unauthorized' };
    }

    return { ok: true };
  }

  sendUnauthorized(errorMsgType, txId, client) {
    const resp = buildStunMessage(errorMsgType, txId, [
      encodeErrorCode(401, 'Unauthorized'),
      encodeAttr(ATTR_REALM, Buffer.from(this.realm, 'utf8')),
      encodeAttr(ATTR_NONCE, Buffer.from(this.nonce, 'utf8')),
    ]);
    client.send(resp);
  }

  handlePacket(packet, client) {
    if (!packet || packet.length < 4) return;

    // Fast path: ChannelData (first 2 bits === 01)
    if ((packet[0] & 0xc0) === 0x40) {
      const channelNumber = packet.readUInt16BE(0);
      const dataLen = packet.readUInt16BE(2);
      if (packet.length < 4 + dataLen) return;
      const alloc = this.allocations.get(client.key);
      if (!alloc) return;
      const peer = alloc.channelsByNum.get(channelNumber);
      if (!peer) return;
      const payload = packet.subarray(4, 4 + dataLen);
      this.forwardToPeer(alloc, payload, peer.ip, peer.port);
      return;
    }

    const msg = parseStunMessage(packet);
    if (!msg) return;

    // Standard STUN Binding Request (no auth required)
    if (msg.type === MSG_BINDING_REQUEST) {
      const resp = buildStunMessage(MSG_BINDING_SUCCESS, msg.txId, [
        encodeXorAddress(ATTR_XOR_MAPPED_ADDRESS, client.ip, client.port),
      ]);
      client.send(resp);
      return;
    }

    // Send Indication (no response, no auth required on existing allocation)
    if (msg.type === MSG_SEND_INDICATION) {
      const alloc = this.allocations.get(client.key);
      if (!alloc) return;
      const peerAttr = msg.attrs.find((a) => a.type === ATTR_XOR_PEER_ADDRESS);
      const dataAttr = msg.attrs.find((a) => a.type === ATTR_DATA);
      if (!peerAttr || !dataAttr) return;
      const peer = decodeXorAddress(peerAttr.value);
      if (!peer || !alloc.permissions.has(peer.ip)) return;
      this.forwardToPeer(alloc, dataAttr.value, peer.ip, peer.port);
      return;
    }

    // All other TURN requests require Long-Term Credential authentication
    const errorTypeMap = {
      [MSG_ALLOCATE_REQUEST]: MSG_ALLOCATE_ERROR,
      [MSG_REFRESH_REQUEST]: MSG_REFRESH_ERROR,
      [MSG_CREATE_PERMISSION_REQUEST]: MSG_CREATE_PERMISSION_ERROR,
      [MSG_CHANNEL_BIND_REQUEST]: MSG_CHANNEL_BIND_ERROR,
    };
    const errType = errorTypeMap[msg.type];
    if (!errType) return;

    const auth = this.verifyAuth(msg);
    if (!auth.ok) {
      this.sendUnauthorized(errType, msg.txId, client);
      return;
    }

    switch (msg.type) {
      case MSG_ALLOCATE_REQUEST:
        this.handleAllocate(msg, client);
        break;
      case MSG_REFRESH_REQUEST:
        this.handleRefresh(msg, client);
        break;
      case MSG_CREATE_PERMISSION_REQUEST:
        this.handleCreatePermission(msg, client);
        break;
      case MSG_CHANNEL_BIND_REQUEST:
        this.handleChannelBind(msg, client);
        break;
    }
  }

  handleAllocate(msg, client) {
    // Only UDP transport (17) is requested by WebRTC clients
    const transportAttr = msg.attrs.find((a) => a.type === ATTR_REQUESTED_TRANSPORT);
    if (!transportAttr || transportAttr.value.length < 1 || transportAttr.value[0] !== 17) {
      const resp = buildStunMessage(
        MSG_ALLOCATE_ERROR,
        msg.txId,
        [encodeErrorCode(442, 'Unsupported Transport Protocol')],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    const lifetimeAttr = msg.attrs.find((a) => a.type === ATTR_LIFETIME);
    const reqLifetime = lifetimeAttr && lifetimeAttr.value.length >= 4
      ? Math.min(Math.max(lifetimeAttr.value.readUInt32BE(0), 60), MAX_LIFETIME_SEC)
      : DEFAULT_LIFETIME_SEC;

    // Return existing allocation if re-allocated on same 5-tuple
    const existing = this.allocations.get(client.key);
    if (existing) {
      existing.expiresAt = Date.now() + reqLifetime * 1000;
      const resp = buildStunMessage(
        MSG_ALLOCATE_SUCCESS,
        msg.txId,
        [
          encodeXorAddress(ATTR_XOR_RELAYED_ADDRESS, this.relayIp, existing.relayPort),
          encodeXorAddress(ATTR_XOR_MAPPED_ADDRESS, client.ip, client.port),
          encodeUint32Attr(ATTR_LIFETIME, reqLifetime),
        ],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    const relaySocket = dgram.createSocket('udp4');
    relaySocket.on('error', () => {
      this.removeAllocation(client.key);
    });

    relaySocket.bind(0, '0.0.0.0', () => {
      const relayPort = relaySocket.address().port;
      try {
        relaySocket.setRecvBufferSize(2 * 1024 * 1024);
        relaySocket.setSendBufferSize(2 * 1024 * 1024);
      } catch {
        // Ignore OS socket buffer cap
      }
      const alloc = {
        clientKey: client.key,
        client,
        relaySocket,
        relayPort,
        expiresAt: Date.now() + reqLifetime * 1000,
        permissions: new Set(),
        channelsByNum: new Map(),  // channelNumber -> { ip, port }
        channelsByPeer: new Map(), // "ip:port" -> channelNumber
      };

      this.allocationsByPort.set(relayPort, alloc);

      relaySocket.on('message', (data, rinfo) => {
        let peerIp = normalizeIpv4(rinfo.address);
        const peerPort = rinfo.port;

        // Normalize loopback self-relay on Windows back to advertised relayIp
        if (peerIp === '127.0.0.1' && this.relayIp !== '127.0.0.1' && alloc.permissions.has(this.relayIp)) {
          peerIp = this.relayIp;
        }

        const peerKey = `${peerIp}:${peerPort}`;
        if (!alloc.permissions.has(peerIp)) return;

        const boundChannel = alloc.channelsByPeer.get(peerKey);
        if (boundChannel !== undefined) {
          client.send(buildChannelDataFrame(boundChannel, data, client.isTcp));
        } else {
          const ind = buildStunMessage(MSG_DATA_INDICATION, crypto.randomBytes(12), [
            encodeXorAddress(ATTR_XOR_PEER_ADDRESS, peerIp, peerPort),
            encodeAttr(ATTR_DATA, data),
          ]);
          client.send(ind);
        }
      });

      this.allocations.set(client.key, alloc);

      const resp = buildStunMessage(
        MSG_ALLOCATE_SUCCESS,
        msg.txId,
        [
          encodeXorAddress(ATTR_XOR_RELAYED_ADDRESS, this.relayIp, relayPort),
          encodeXorAddress(ATTR_XOR_MAPPED_ADDRESS, client.ip, client.port),
          encodeUint32Attr(ATTR_LIFETIME, reqLifetime),
        ],
        this.integrityKey
      );
      client.send(resp);
    });
  }

  handleRefresh(msg, client) {
    const alloc = this.allocations.get(client.key);
    if (!alloc) {
      const resp = buildStunMessage(
        MSG_REFRESH_ERROR,
        msg.txId,
        [encodeErrorCode(437, 'Allocation Mismatch')],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    const lifetimeAttr = msg.attrs.find((a) => a.type === ATTR_LIFETIME);
    const reqLifetime = lifetimeAttr && lifetimeAttr.value.length >= 4
      ? Math.min(lifetimeAttr.value.readUInt32BE(0), MAX_LIFETIME_SEC)
      : DEFAULT_LIFETIME_SEC;

    if (reqLifetime === 0) {
      this.removeAllocation(client.key);
    } else {
      alloc.expiresAt = Date.now() + reqLifetime * 1000;
    }

    const resp = buildStunMessage(
      MSG_REFRESH_SUCCESS,
      msg.txId,
      [encodeUint32Attr(ATTR_LIFETIME, reqLifetime)],
      this.integrityKey
    );
    client.send(resp);
  }

  handleCreatePermission(msg, client) {
    const alloc = this.allocations.get(client.key);
    if (!alloc) {
      const resp = buildStunMessage(
        MSG_CREATE_PERMISSION_ERROR,
        msg.txId,
        [encodeErrorCode(437, 'Allocation Mismatch')],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    for (const attr of msg.attrs) {
      if (attr.type === ATTR_XOR_PEER_ADDRESS) {
        const peer = decodeXorAddress(attr.value);
        if (peer) {
          alloc.permissions.add(peer.ip);
        }
      }
    }

    const resp = buildStunMessage(MSG_CREATE_PERMISSION_SUCCESS, msg.txId, [], this.integrityKey);
    client.send(resp);
  }

  handleChannelBind(msg, client) {
    const alloc = this.allocations.get(client.key);
    if (!alloc) {
      const resp = buildStunMessage(
        MSG_CHANNEL_BIND_ERROR,
        msg.txId,
        [encodeErrorCode(437, 'Allocation Mismatch')],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    const chanAttr = msg.attrs.find((a) => a.type === ATTR_CHANNEL_NUMBER);
    const peerAttr = msg.attrs.find((a) => a.type === ATTR_XOR_PEER_ADDRESS);
    if (!chanAttr || chanAttr.value.length < 2 || !peerAttr) {
      const resp = buildStunMessage(
        MSG_CHANNEL_BIND_ERROR,
        msg.txId,
        [encodeErrorCode(400, 'Bad Request')],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    const channelNumber = chanAttr.value.readUInt16BE(0);
    const peer = decodeXorAddress(peerAttr.value);
    if (!peer || channelNumber < 0x4000 || channelNumber > 0x7fff) {
      const resp = buildStunMessage(
        MSG_CHANNEL_BIND_ERROR,
        msg.txId,
        [encodeErrorCode(400, 'Bad Request')],
        this.integrityKey
      );
      client.send(resp);
      return;
    }

    alloc.permissions.add(peer.ip);
    alloc.channelsByNum.set(channelNumber, peer);
    alloc.channelsByPeer.set(`${peer.ip}:${peer.port}`, channelNumber);

    const resp = buildStunMessage(MSG_CHANNEL_BIND_SUCCESS, msg.txId, [], this.integrityKey);
    client.send(resp);
  }

  removeAllocation(clientKey) {
    const alloc = this.allocations.get(clientKey);
    if (!alloc) return;
    this.allocations.delete(clientKey);
    this.allocationsByPort.delete(alloc.relayPort);
    try {
      alloc.relaySocket.close();
    } catch {
      // Ignore close errors
    }
  }

  close() {
    clearInterval(this.cleanupTimer);
    for (const key of [...this.allocations.keys()]) {
      this.removeAllocation(key);
    }
    if (this.udpServer) {
      try {
        this.udpServer.close();
      } catch {
        // Ignore
      }
      this.udpServer = null;
    }
    if (this.tcpServer) {
      try {
        this.tcpServer.close();
      } catch {
        // Ignore
      }
      this.tcpServer = null;
    }
  }
}

module.exports = {
  LocalTurnServer,
  // Exported for unit testing
  buildStunMessage,
  parseStunMessage,
  encodeAttr,
  encodeXorAddress,
  decodeXorAddress,
  encodeUint32Attr,
  buildChannelDataFrame,
  ATTR_USERNAME,
  ATTR_REALM,
  ATTR_NONCE,
  ATTR_REQUESTED_TRANSPORT,
  ATTR_XOR_PEER_ADDRESS,
  ATTR_XOR_RELAYED_ADDRESS,
  ATTR_CHANNEL_NUMBER,
  ATTR_DATA,
  MSG_ALLOCATE_REQUEST,
  MSG_ALLOCATE_SUCCESS,
  MSG_ALLOCATE_ERROR,
  MSG_CREATE_PERMISSION_REQUEST,
  MSG_CREATE_PERMISSION_SUCCESS,
  MSG_CHANNEL_BIND_REQUEST,
  MSG_CHANNEL_BIND_SUCCESS,
  MSG_SEND_INDICATION,
  MSG_DATA_INDICATION,
};
