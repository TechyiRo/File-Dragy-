'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const net = require('net');
const { WebSocket } = require('ws');
const {
  createAppServer,
  buildLanCompanionCandidates,
  extractLanCandidatesFromSdp,
} = require('../server');
const turn = require('../turn-relay');

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString('utf8'));
      if (waiters.length > 0) {
        waiters.shift()(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.nextMessage = (timeoutMs = 3000) => {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          res(msg);
        });
      });
    };

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

/**
 * Helper: opens a real TCP TURN client and verifies RFC 5766 Allocate,
 * CreatePermission, ChannelBind, and bidirectional ChannelData relay.
 */
async function createTcpTurnClient(port, username, credential) {
  const socket = net.createConnection({ host: '127.0.0.1', port });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });

  let recvBuf = Buffer.alloc(0);
  const frames = [];
  const waiters = [];

  function pushFrame(buf) {
    if (waiters.length > 0) {
      waiters.shift()(buf);
    } else {
      frames.push(buf);
    }
  }

  socket.on('data', (chunk) => {
    recvBuf = Buffer.concat([recvBuf, chunk]);
    while (recvBuf.length >= 4) {
      const bits = recvBuf[0] & 0xc0;
      if (bits === 0x00) {
        if (recvBuf.length < 20) break;
        const total = 20 + recvBuf.readUInt16BE(2);
        if (recvBuf.length < total) break;
        pushFrame(recvBuf.subarray(0, total));
        recvBuf = recvBuf.subarray(total);
      } else if (bits === 0x40) {
        const len = recvBuf.readUInt16BE(2);
        const padded = 4 + len + ((4 - (len % 4)) % 4);
        if (recvBuf.length < padded) break;
        pushFrame(recvBuf.subarray(0, 4 + len));
        recvBuf = recvBuf.subarray(padded);
      } else {
        break;
      }
    }
  });

  function nextFrame(timeoutMs = 3000) {
    if (frames.length > 0) return Promise.resolve(frames.shift());
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('Timed out waiting for TURN frame')), timeoutMs);
      waiters.push((f) => {
        clearTimeout(timer);
        res(f);
      });
    });
  }

  // Step 1: Unauthenticated Allocate -> expect 401 with REALM + NONCE
  const reqTransport = Buffer.from([17, 0, 0, 0]);
  socket.write(turn.buildStunMessage(turn.MSG_ALLOCATE_REQUEST, crypto.randomBytes(12), [
    turn.encodeAttr(turn.ATTR_REQUESTED_TRANSPORT, reqTransport),
  ]));

  const unauthResp = turn.parseStunMessage(await nextFrame());
  assert.strictEqual(unauthResp.type, turn.MSG_ALLOCATE_ERROR);
  const realm = unauthResp.attrs.find((a) => a.type === turn.ATTR_REALM).value.toString('utf8');
  const nonce = unauthResp.attrs.find((a) => a.type === turn.ATTR_NONCE).value.toString('utf8');
  const key = crypto.createHash('md5').update(`${username}:${realm}:${credential}`).digest();

  // Step 2: Authenticated Allocate -> expect 200 Allocate Success + XOR-RELAYED-ADDRESS
  socket.write(turn.buildStunMessage(
    turn.MSG_ALLOCATE_REQUEST,
    crypto.randomBytes(12),
    [
      turn.encodeAttr(turn.ATTR_REQUESTED_TRANSPORT, reqTransport),
      turn.encodeAttr(turn.ATTR_USERNAME, Buffer.from(username, 'utf8')),
      turn.encodeAttr(turn.ATTR_REALM, Buffer.from(realm, 'utf8')),
      turn.encodeAttr(turn.ATTR_NONCE, Buffer.from(nonce, 'utf8')),
    ],
    key
  ));

  const allocResp = turn.parseStunMessage(await nextFrame());
  assert.strictEqual(allocResp.type, turn.MSG_ALLOCATE_SUCCESS);
  const relAttr = allocResp.attrs.find((a) => a.type === turn.ATTR_XOR_RELAYED_ADDRESS);
  const relayed = turn.decodeXorAddress(relAttr.value);

  async function channelBind(channelNum, peerIp, peerPort) {
    const chanBuf = Buffer.alloc(4);
    chanBuf.writeUInt16BE(channelNum, 0);
    socket.write(turn.buildStunMessage(
      turn.MSG_CHANNEL_BIND_REQUEST,
      crypto.randomBytes(12),
      [
        turn.encodeAttr(turn.ATTR_CHANNEL_NUMBER, chanBuf),
        turn.encodeXorAddress(turn.ATTR_XOR_PEER_ADDRESS, peerIp, peerPort),
        turn.encodeAttr(turn.ATTR_USERNAME, Buffer.from(username, 'utf8')),
        turn.encodeAttr(turn.ATTR_REALM, Buffer.from(realm, 'utf8')),
        turn.encodeAttr(turn.ATTR_NONCE, Buffer.from(nonce, 'utf8')),
      ],
      key
    ));
    const bindResp = turn.parseStunMessage(await nextFrame());
    assert.strictEqual(bindResp.type, turn.MSG_CHANNEL_BIND_SUCCESS);
  }

  return {
    socket,
    relayed,
    channelBind,
    sendChannelData(channelNum, payloadBuf) {
      socket.write(turn.buildChannelDataFrame(channelNum, payloadBuf, true));
    },
    nextFrame,
    close() {
      socket.destroy();
    },
  };
}

async function runTests() {
  const turnServer = new turn.LocalTurnServer({ port: 0, relayIp: '127.0.0.1', quiet: true });
  await turnServer.start();

  const { server, wss, rooms } = createAppServer({ quiet: true, turnServer });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseHttp = `http://127.0.0.1:${port}`;
  const baseWs = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. Health, network-info, ice-config & static routes
    const healthRes = await httpGet(`${baseHttp}/health`);
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(JSON.parse(healthRes.body).status, 'ok');

    const iceRes = await httpGet(`${baseHttp}/api/ice-config`);
    assert.strictEqual(iceRes.status, 200);
    assert.strictEqual(iceRes.headers['access-control-allow-origin'], '*');
    const iceJson = JSON.parse(iceRes.body);
    assert(iceJson.iceServers.some((s) => String(s.urls).includes('stun.l.google.com')));
    assert(iceJson.iceServers.some((s) => Array.isArray(s.urls) && s.urls.some((u) => u.includes('transport=tcp'))));

    const cfgRes = await httpGet(`${baseHttp}/api/config`);
    assert.strictEqual(cfgRes.status, 200);
    const cfgJson = JSON.parse(cfgRes.body);
    assert.strictEqual(cfgJson.platform, 'node');
    assert.strictEqual(cfgJson.signalingUrl, '');
    assert(Array.isArray(cfgJson.iceServers));

    const netRes = await httpGet(`${baseHttp}/api/network-info`);
    assert.strictEqual(netRes.status, 200);
    assert.strictEqual(JSON.parse(netRes.body).port, port);

    const qrRes = await httpGet(`${baseHttp}/vendor/qrcode.js`);
    assert.strictEqual(qrRes.status, 200);

    const indexRes = await httpGet(`${baseHttp}/`);
    assert.strictEqual(indexRes.status, 200);
    assert(indexRes.headers['cache-control'].includes('no-store'));

    // 2. Real TCP TURN Multiplexed on the SAME HTTP/WS port (zero extra firewall ports needed!)
    const turnClientA = await createTcpTurnClient(port, turnServer.username, turnServer.credential);
    const turnClientB = await createTcpTurnClient(port, turnServer.username, turnServer.credential);

    await turnClientA.channelBind(0x4000, turnClientB.relayed.ip, turnClientB.relayed.port);
    await turnClientB.channelBind(0x4001, turnClientA.relayed.ip, turnClientA.relayed.port);

    const payloadAtoB = Buffer.from('FileDragy-DTLS-Encrypted-Test-Packet-A2B');
    turnClientA.sendChannelData(0x4000, payloadAtoB);
    const frameAtB = await turnClientB.nextFrame();
    assert.strictEqual(frameAtB.readUInt16BE(0), 0x4001);
    assert.deepStrictEqual(frameAtB.subarray(4), payloadAtoB);

    const payloadBtoA = Buffer.from('FileDragy-DTLS-Encrypted-Test-Packet-B2A');
    turnClientB.sendChannelData(0x4001, payloadBtoA);
    const frameAtA = await turnClientA.nextFrame();
    assert.strictEqual(frameAtA.readUInt16BE(0), 0x4000);
    assert.deepStrictEqual(frameAtA.subarray(4), payloadBtoA);

    turnClientA.close();
    turnClientB.close();
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(turnServer.allocations.size, 0);

    // 3. LAN mDNS companion candidate helper tests
    const mdnsCand = {
      candidate: 'candidate:123 1 udp 2122260223 9b2d3c4e-1234-5678.local 54321 typ host generation 0',
      sdpMid: '0',
      sdpMLineIndex: 0,
    };
    const companions = buildLanCompanionCandidates(mdnsCand, '10.128.24.105', '10.128.24.231');
    assert.strictEqual(companions.length, 1);
    assert(companions[0].candidate.includes(' 10.128.24.105 54321 typ host'));

    const sdpCompanions = extractLanCandidatesFromSdp(
      {
        type: 'offer',
        sdp: 'v=0\r\na=candidate:1 1 udp 2122260223 abcdef12.local 55555 typ host generation 0\r\n',
      },
      '192.168.1.44',
      '192.168.1.10'
    );
    assert.strictEqual(sdpCompanions.length, 1);

    // 4. Signaling Room Pairing, Reconnect, Relay & Zero-Storage Binary Rejection
    const peerA = await connectWs(baseWs);
    const peerB = await connectWs(baseWs);

    peerA.send(JSON.stringify({ type: 'join', room: 'ABC234', clientId: 'pc-1', deviceName: 'Windows PC' }));
    const aJoined = await peerA.nextMessage();
    assert.strictEqual(aJoined.role, 'initiator');

    peerB.send(JSON.stringify({ type: 'join', room: 'ABC234', clientId: 'phone-1', deviceName: 'iPhone' }));
    const [bJoined, aPeerJoined] = await Promise.all([peerB.nextMessage(), peerA.nextMessage()]);
    assert.strictEqual(bJoined.role, 'responder');
    assert.strictEqual(aPeerJoined.type, 'peer-joined');

    // Third peer rejected
    const peerC = await connectWs(baseWs);
    peerC.send(JSON.stringify({ type: 'join', room: 'ABC234', clientId: 'other-3', deviceName: 'Android' }));
    const cErr = await peerC.nextMessage();
    assert.strictEqual(cErr.code, 'ROOM_FULL');
    peerC.close();

    // Same clientId refresh replaces old socket with close code 4001 (prevents tab ping-pong!)
    const oldCloseCodePromise = new Promise((resolve) => peerB.once('close', (code) => resolve(code)));
    const peerBRefresh = await connectWs(baseWs);
    peerBRefresh.send(JSON.stringify({ type: 'join', room: 'ABC234', clientId: 'phone-1', deviceName: 'iPhone' }));
    const [bRefJoined, aRefPeerJoined, oldCloseCode] = await Promise.all([
      peerBRefresh.nextMessage(),
      peerA.nextMessage(),
      oldCloseCodePromise,
    ]);
    assert.strictEqual(oldCloseCode, 4001);
    assert.strictEqual(bRefJoined.peers, 2);
    assert.strictEqual(aRefPeerJoined.type, 'peer-joined');

    // Reattaching signaling WS while P2P DataChannel is open does NOT trigger peer-joined reset
    const peerBReattach = await connectWs(baseWs);
    peerBReattach.send(JSON.stringify({
      type: 'join',
      room: 'ABC234',
      clientId: 'phone-1',
      deviceName: 'iPhone',
      reattach: true,
    }));
    const bReattached = await peerBReattach.nextMessage();
    assert.strictEqual(bReattached.type, 'room-reattached');

    // Binary frames rejected on WS
    peerA.send(Buffer.from([1, 2, 3, 4]));
    const binErr = await peerA.nextMessage();
    assert.strictEqual(binErr.code, 'BINARY_REJECTED');

    peerBReattach.close();
    const aLeft = await peerA.nextMessage();
    assert.strictEqual(aLeft.type, 'peer-left');

    peerA.close();
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(rooms.size, 0);

    // 5. Test Vercel Runtime Cache Shared Signaling (/api/signal.js v2 CRDT key-per-writer)
    const signalHandler = require('../api/signal');
    async function invokeSignal(method, urlPath, body = null) {
      let statusCode = 200;
      let payload = null;
      const req = { method, url: urlPath, body };
      const res = {
        setHeader() {},
        status(code) { statusCode = code; return this; },
        json(data) { payload = data; },
        end() {},
      };
      await signalHandler(req, res);
      return { statusCode, payload };
    }

    const sJoinA = await invokeSignal('POST', '/api/signal', { type: 'join', room: 'VCL999', clientId: 'web-a', deviceName: 'Windows PC' });
    assert.strictEqual(sJoinA.payload.type, 'room-joined');
    assert.strictEqual(sJoinA.payload.role, 'initiator');
    assert.strictEqual(sJoinA.payload.peers, 1);

    const sJoinB = await invokeSignal('POST', '/api/signal', { type: 'join', room: 'VCL999', clientId: 'and-b', deviceName: 'Android App' });
    assert.strictEqual(sJoinB.payload.type, 'room-joined');
    assert.strictEqual(sJoinB.payload.role, 'responder');
    assert.strictEqual(sJoinB.payload.peers, 2);
    assert.strictEqual(sJoinB.payload.peerId, 'web-a');
    assert.strictEqual(sJoinB.payload.peerDevice, 'Windows PC');

    const sPollA = await invokeSignal('GET', '/api/signal?room=VCL999&clientId=web-a');
    assert.strictEqual(sPollA.payload.ok, true);
    assert.strictEqual(sPollA.payload.inRoom, true);
    assert.strictEqual(sPollA.payload.role, 'initiator');
    assert.strictEqual(sPollA.payload.peers, 2);
    assert.strictEqual(sPollA.payload.peerId, 'and-b');
    assert.strictEqual(sPollA.payload.peerDevice, 'Android App');

    // Unknown clientId reports inRoom === false and does not leak peer metadata
    const sPollGhost = await invokeSignal('GET', '/api/signal?room=VCL999&clientId=ghost-x');
    assert.strictEqual(sPollGhost.payload.ok, true);
    assert.strictEqual(sPollGhost.payload.inRoom, false);
    assert.strictEqual(sPollGhost.payload.peerId, '');

    // Offer + cumulative ICE state from Web -> Android
    const sOffer = await invokeSignal('POST', '/api/signal', { type: 'offer', room: 'VCL999', clientId: 'web-a', deviceName: 'Windows PC', sdp: { type: 'offer', sdp: 'v=0-vercel' } });
    assert.strictEqual(sOffer.payload.ok, true);
    assert.ok(sOffer.payload.nonce);
    await invokeSignal('POST', '/api/signal', { type: 'ice-state', room: 'VCL999', clientId: 'web-a', candidates: [{ candidate: 'cand-1' }, { candidate: 'cand-2' }] });

    const sPollB = await invokeSignal('GET', '/api/signal?room=VCL999&clientId=and-b');
    assert.strictEqual(sPollB.payload.ok, true);
    assert.strictEqual(sPollB.payload.inRoom, true);
    assert.strictEqual(sPollB.payload.offer.sdp.sdp, 'v=0-vercel');
    assert.strictEqual(sPollB.payload.offer.nonce, sOffer.payload.nonce);
    assert.strictEqual(sPollB.payload.peerIce.length, 2);
    assert.strictEqual(sPollB.payload.peerIce[0].candidate, 'cand-1');
    assert.strictEqual(sPollB.payload.peerIce[1].candidate, 'cand-2');

    // Answer + cumulative ICE state from Android -> Web
    const sAnswer = await invokeSignal('POST', '/api/signal', { type: 'answer', room: 'VCL999', clientId: 'and-b', deviceName: 'Android App', sdp: { type: 'answer', sdp: 'v=0-android' } });
    assert.strictEqual(sAnswer.payload.ok, true);
    await invokeSignal('POST', '/api/signal', { type: 'ice-state', room: 'VCL999', clientId: 'and-b', candidates: [{ candidate: 'cand-b1' }] });

    const sPollAWithAns = await invokeSignal('GET', '/api/signal?room=VCL999&clientId=web-a');
    assert.strictEqual(sPollAWithAns.payload.answer.sdp.sdp, 'v=0-android');
    assert.strictEqual(sPollAWithAns.payload.answer.nonce, sAnswer.payload.nonce);
    assert.strictEqual(sPollAWithAns.payload.peerIce.length, 1);
    assert.strictEqual(sPollAWithAns.payload.peerIce[0].candidate, 'cand-b1');

    // Leave cleanup
    await invokeSignal('POST', '/api/signal', { type: 'leave', room: 'VCL999', clientId: 'and-b' });
    const sPollA2 = await invokeSignal('GET', '/api/signal?room=VCL999&clientId=web-a');
    assert.strictEqual(sPollA2.payload.peers, 1);
    assert.strictEqual(sPollA2.payload.peerId, '');
    assert.strictEqual(sPollA2.payload.offer, null);
    assert.strictEqual(sPollA2.payload.answer, null);
    assert.deepStrictEqual(sPollA2.payload.peerIce, []);

    // 5b. Verify private LAN turnHint relay (accepts RFC1918, rejects public IP)
    const privateHint = {
      urls: ['turn:192.168.43.1:54321?transport=tcp', 'turn:8.8.8.8:3478?transport=tcp'],
      username: 'fd_abc123',
      credential: 'secretcred99',
    };
    await invokeSignal('POST', '/api/signal', {
      type: 'join',
      room: 'TRN123',
      clientId: 'and-t1',
      deviceName: 'Android APK',
      turnHint: privateHint,
    });
    const tJoinB = await invokeSignal('POST', '/api/signal', {
      type: 'join',
      room: 'TRN123',
      clientId: 'web-t2',
      deviceName: 'Laptop Chrome',
    });
    assert.ok(tJoinB.payload.peerTurnHint);
    assert.deepStrictEqual(tJoinB.payload.peerTurnHint.urls, ['turn:192.168.43.1:54321?transport=tcp']);
    assert.strictEqual(tJoinB.payload.peerTurnHint.username, 'fd_abc123');
    const tPollB = await invokeSignal('GET', '/api/signal?room=TRN123&clientId=web-t2');
    assert.deepStrictEqual(tPollB.payload.peerTurnHint.urls, ['turn:192.168.43.1:54321?transport=tcp']);
    await invokeSignal('POST', '/api/signal', { type: 'leave', room: 'TRN123', clientId: 'and-t1' });
    await invokeSignal('POST', '/api/signal', { type: 'leave', room: 'TRN123', clientId: 'web-t2' });

    // 6. Test Vercel Nearby Discovery & 4-Digit PIN 1-to-1 Lock (/api/nearby.js)
    const nearbyHandler = require('../api/nearby');
    async function invokeNearby(method, urlPath, body = null, ip = '203.0.113.42') {
      let statusCode = 200;
      let payload = null;
      const req = { method, url: urlPath, body, headers: { 'x-forwarded-for': ip } };
      const res = {
        setHeader() {},
        status(code) { statusCode = code; return this; },
        json(data) { payload = data; },
        end() {},
      };
      await nearbyHandler(req, res);
      return { statusCode, payload };
    }

    const nA = await invokeNearby('GET', '/api/nearby?clientId=pc-1&deviceName=Laptop&deviceKind=desktop&mode=wifi');
    assert.strictEqual(nA.payload.ok, true);
    assert.strictEqual(nA.payload.devices.length, 0);

    const nB = await invokeNearby('GET', '/api/nearby?clientId=mob-1&deviceName=Android&deviceKind=mobile&mode=hotspot');
    assert.strictEqual(nB.payload.devices.length, 1);
    assert.strictEqual(nB.payload.devices[0].clientId, 'pc-1');

    const nReq = await invokeNearby('POST', '/api/nearby', {
      action: 'request',
      clientId: 'mob-1',
      deviceName: 'Android',
      deviceKind: 'mobile',
      toId: 'pc-1',
    });
    assert.strictEqual(nReq.payload.ok, true);
    assert.match(nReq.payload.pin, /^\d{4}$/);

    // Target sees incoming request WITHOUT PIN leaked
    const nAPoll = await invokeNearby('GET', '/api/nearby?clientId=pc-1&deviceName=Laptop&deviceKind=desktop&mode=wifi');
    assert.ok(nAPoll.payload.incomingRequest);
    assert.strictEqual(nAPoll.payload.incomingRequest.requestId, nReq.payload.requestId);
    assert.strictEqual(nAPoll.payload.incomingRequest.pin, undefined);

    // Wrong PIN rejected
    const nWrong = await invokeNearby('POST', '/api/nearby', {
      action: 'verify-pin',
      clientId: 'pc-1',
      requestId: nReq.payload.requestId,
      pin: nReq.payload.pin === '0000' ? '1111' : '0000',
    });
    assert.strictEqual(nWrong.payload.ok, false);
    assert.strictEqual(nWrong.payload.code, 'WRONG_PIN');

    // Correct PIN accepted and locks BOTH devices 1-to-1
    const nOk = await invokeNearby('POST', '/api/nearby', {
      action: 'verify-pin',
      clientId: 'pc-1',
      requestId: nReq.payload.requestId,
      pin: nReq.payload.pin,
    });
    assert.strictEqual(nOk.payload.ok, true);
    assert.strictEqual(nOk.payload.status, 'accepted');
    assert.match(nOk.payload.roomCode, /^[A-Z0-9]{6}$/);

    const nBPollAccepted = await invokeNearby('GET', '/api/nearby?clientId=mob-1&deviceName=Android&deviceKind=mobile&mode=hotspot');
    assert.strictEqual(nBPollAccepted.payload.outgoingRequest.status, 'accepted');
    assert.strictEqual(nBPollAccepted.payload.outgoingRequest.roomCode, nOk.payload.roomCode);

    // Third device C cannot connect to locked A or B (1-to-1 exclusive lock)
    await invokeNearby('GET', '/api/nearby?clientId=tab-1&deviceName=Tablet&deviceKind=mobile&mode=wifi');
    const nBlocked = await invokeNearby('POST', '/api/nearby', {
      action: 'request',
      clientId: 'tab-1',
      deviceName: 'Tablet',
      deviceKind: 'mobile',
      toId: 'pc-1',
    });
    assert.strictEqual(nBlocked.payload.ok, false);
    assert.strictEqual(nBlocked.payload.code, 'TARGET_BUSY');

    // Unpair immediately unlocks BOTH devices so neither stays stuck as Busy
    await invokeNearby('POST', '/api/nearby', { action: 'unpair', clientId: 'mob-1', peerId: 'pc-1' });
    const nAfterUnpair = await invokeNearby('GET', '/api/nearby?clientId=tab-1&deviceName=Tablet&deviceKind=mobile&mode=wifi');
    const pcAfterUnpair = nAfterUnpair.payload.devices.find((d) => d.clientId === 'pc-1');
    const mobAfterUnpair = nAfterUnpair.payload.devices.find((d) => d.clientId === 'mob-1');
    assert.strictEqual(pcAfterUnpair.busy, false);
    assert.strictEqual(mobAfterUnpair.busy, false);

    // 7. Test Local WebSocket Nearby Discovery, PIN Request & 1-to-1 Lock
    const wsA = await connectWs(baseWs);
    const wsB = await connectWs(baseWs);
    const wsC = await connectWs(baseWs);

    wsA.send(JSON.stringify({ type: 'presence', clientId: 'lan-a', deviceName: 'Office PC', deviceKind: 'desktop', mode: 'wifi' }));
    await wsA.nextMessage(); // nearby-devices []
    wsB.send(JSON.stringify({ type: 'presence', clientId: 'lan-b', deviceName: 'My Phone', deviceKind: 'mobile', mode: 'hotspot' }));
    const [aList, bList] = await Promise.all([wsA.nextMessage(), wsB.nextMessage()]);
    assert.strictEqual(aList.type, 'nearby-devices');
    assert.strictEqual(aList.devices[0].clientId, 'lan-b');
    assert.strictEqual(bList.devices[0].clientId, 'lan-a');

    wsC.send(JSON.stringify({ type: 'presence', clientId: 'lan-c', deviceName: 'Guest Tab', deviceKind: 'mobile', mode: 'wifi' }));
    await Promise.all([wsA.nextMessage(), wsB.nextMessage(), wsC.nextMessage()]);

    wsB.send(JSON.stringify({ type: 'pair-request', toId: 'lan-a' }));
    const [bSent, aInc] = await Promise.all([wsB.nextMessage(), wsA.nextMessage()]);
    assert.strictEqual(bSent.type, 'pair-request-sent');
    assert.match(bSent.pin, /^\d{4}$/);
    assert.strictEqual(aInc.type, 'pair-request-incoming');
    assert.strictEqual(aInc.pin, undefined);

    // Wrong PIN fails
    wsA.send(JSON.stringify({ type: 'pair-verify-pin', requestId: aInc.requestId, pin: bSent.pin === '9999' ? '8888' : '9999' }));
    const aPinErr = await wsA.nextMessage();
    assert.strictEqual(aPinErr.type, 'pair-pin-error');

    // Correct PIN approves both
    wsA.send(JSON.stringify({ type: 'pair-verify-pin', requestId: aInc.requestId, pin: bSent.pin }));
    const [bApp, aApp] = await Promise.all([wsB.nextMessage(), wsA.nextMessage()]);
    assert.strictEqual(bApp.type, 'pair-approved');
    assert.strictEqual(aApp.type, 'pair-approved');
    assert.strictEqual(bApp.roomCode, aApp.roomCode);

    // Both join approved room -> C receives busy:true and is blocked with TARGET_BUSY
    wsA.send(JSON.stringify({ type: 'join', room: aApp.roomCode, clientId: 'lan-a', deviceName: 'Office PC' }));
    await wsA.nextMessage();
    wsB.send(JSON.stringify({ type: 'join', room: bApp.roomCode, clientId: 'lan-b', deviceName: 'My Phone' }));
    await new Promise((r) => setTimeout(r, 60));

    wsC.send(JSON.stringify({ type: 'pair-request', toId: 'lan-a' }));
    let wsCErr = await wsC.nextMessage();
    while (wsCErr.type === 'nearby-devices') {
      wsCErr = await wsC.nextMessage();
    }
    assert.strictEqual(wsCErr.type, 'pair-error');
    assert.strictEqual(wsCErr.code, 'TARGET_BUSY');

    wsA.close();
    wsB.close();
    wsC.close();

    console.log('ALL SIGNALING, VERCEL SHARED CACHE, LOCAL TCP/UDP TURN RELAY & ZERO-STORAGE TESTS PASSED!');
  } finally {
    turnServer.close();
    wss.close();
    server.close();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
