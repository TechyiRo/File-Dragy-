'use strict';

const crypto = require('crypto');

let getCacheFn = null;
try {
  ({ getCache: getCacheFn } = require('@vercel/functions'));
} catch {
  getCacheFn = null;
}

const DEVICE_TTL_MS = 22_000;
const REQUEST_TTL_MS = 60_000;
const OUTGOING_RESULT_TTL_MS = 15_000;
const CACHE_TTL_SEC = 90;
const MAX_ROSTER = 30;
const MAX_BODY_BYTES = 16 * 1024;
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// In-memory store fallback for local unit tests outside Vercel runtime
const memoryStore = new Map();

function getStore() {
  if (getCacheFn && (process.env.VERCEL || process.env.VERCEL_ENV)) {
    const cache = getCacheFn({ namespace: 'filedragy-nearby-v1' });
    return {
      async get(key) {
        return await cache.get(key);
      },
      async set(key, value, ttlSec = CACHE_TTL_SEC) {
        await cache.set(key, value, { ttl: ttlSec });
      },
      async del(key) {
        await cache.delete(key);
      },
    };
  }

  return {
    async get(key) {
      const entry = memoryStore.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        memoryStore.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key, value, ttlSec = CACHE_TTL_SEC) {
      memoryStore.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
    },
    async del(key) {
      memoryStore.delete(key);
    },
  };
}

function getNetId(req) {
  const headers = req.headers || {};
  const raw =
    headers['x-vercel-forwarded-for'] ||
    (typeof headers['x-forwarded-for'] === 'string' ? headers['x-forwarded-for'].split(',')[0] : '') ||
    headers['x-real-ip'] ||
    req.socket?.remoteAddress ||
    'local';
  const normalized = String(raw).trim().replace(/^::ffff:/, '') || 'local';
  return crypto.createHash('sha256').update(`fd-net:${normalized}`).digest('hex').slice(0, 16);
}

function sanitizeId(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
}

function sanitizeDeviceName(raw) {
  if (typeof raw !== 'string') return 'Peer Device';
  const cleaned = raw.replace(/[^\w\s().-]/g, '').trim().slice(0, 40);
  return cleaned || 'Peer Device';
}

function sanitizeKind(raw) {
  return raw === 'mobile' ? 'mobile' : 'desktop';
}

function sanitizeMode(raw) {
  return raw === 'hotspot' || raw === 'bluetooth' ? raw : 'wifi';
}

function generatePin() {
  const n = crypto.randomInt(1000, 10000);
  return String(n);
}

function generateRoomCode() {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return out;
}

function generateRequestId() {
  return crypto.randomBytes(6).toString('hex');
}

function isDeviceAlive(dev, now) {
  return Boolean(dev && dev.clientId && typeof dev.lastSeen === 'number' && now - dev.lastSeen < DEVICE_TTL_MS);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);

  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function handleHeartbeat({ store, netId, now, clientId, deviceName, deviceKind, mode, busy, pairedWith }) {
  const devKey = `dev:${netId}:${clientId}`;
  const rosterKey = `roster:${netId}`;

  const [existingRoster, existingReqIn, existingReqOut] = await Promise.all([
    store.get(rosterKey),
    store.get(`req:${clientId}`),
    store.get(`reqout:${clientId}`),
  ]);

  const selfRecord = {
    clientId,
    deviceName,
    deviceKind,
    mode,
    busy: Boolean(busy),
    pairedWith: busy ? sanitizeId(pairedWith) : '',
    lastSeen: now,
  };

  // Upsert caller in roster, prune stale entries, cap to MAX_ROSTER
  const nextRoster = Array.isArray(existingRoster)
    ? existingRoster.filter((entry) => entry && entry.clientId && entry.clientId !== clientId && now - (entry.ts || 0) < DEVICE_TTL_MS + 10_000)
    : [];
  nextRoster.push({ clientId, ts: now });
  const trimmedRoster = nextRoster.slice(-MAX_ROSTER);

  await Promise.all([
    store.set(devKey, selfRecord, CACHE_TTL_SEC),
    store.set(rosterKey, trimmedRoster, CACHE_TTL_SEC),
  ]);

  // Fetch all other roster members in parallel
  const otherIds = trimmedRoster.map((e) => e.clientId).filter((id) => id !== clientId);
  const otherDevicesRaw = otherIds.length > 0
    ? await Promise.all(otherIds.map((id) => store.get(`dev:${netId}:${id}`)))
    : [];

  const devices = [];
  for (const dev of otherDevicesRaw) {
    if (isDeviceAlive(dev, now) && dev.clientId !== clientId) {
      devices.push({
        clientId: dev.clientId,
        deviceName: dev.deviceName,
        deviceKind: dev.deviceKind,
        mode: dev.mode || 'wifi',
        busy: Boolean(dev.busy),
      });
    }
  }

  // Never leak PIN or roomCode in incomingRequest
  let incomingRequest = null;
  if (existingReqIn && existingReqIn.status === 'pending' && now < existingReqIn.expiresAt) {
    incomingRequest = {
      requestId: existingReqIn.requestId,
      fromId: existingReqIn.fromId,
      fromName: existingReqIn.fromName,
      fromKind: existingReqIn.fromKind,
      expiresAt: existingReqIn.expiresAt,
    };
  }

  let outgoingRequest = null;
  if (existingReqOut && now < (existingReqOut.expiresAt || 0) + OUTGOING_RESULT_TTL_MS) {
    outgoingRequest = {
      requestId: existingReqOut.requestId,
      toId: existingReqOut.toId,
      toName: existingReqOut.toName,
      pin: existingReqOut.pin,
      status: existingReqOut.status,
      roomCode: existingReqOut.status === 'accepted' ? existingReqOut.roomCode : '',
      expiresAt: existingReqOut.expiresAt,
    };
  }

  return {
    ok: true,
    networkTag: netId.slice(0, 6),
    devices,
    incomingRequest,
    outgoingRequest,
  };
}

/**
 * Vercel Nearby Device Discovery & 4-Digit PIN Pairing API: GET / POST /api/nearby
 * - Groups peers sharing the same public Wi-Fi / Hotspot egress IP (hashed SHA-256, never stored raw)
 * - Enforces strict 1-to-1 exclusive device lock (busy flag + single pending request)
 * - Zero file storage: tiny presence & PIN verification JSON only
 */
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const store = getStore();
  const netId = getNetId(req);
  const now = Date.now();

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://localhost');
      const clientId = sanitizeId(url.searchParams.get('clientId'));
      if (!clientId) {
        res.status(400).json({ ok: false, error: 'INVALID_CLIENT_ID' });
        return;
      }

      const payload = await handleHeartbeat({
        store,
        netId,
        now,
        clientId,
        deviceName: sanitizeDeviceName(url.searchParams.get('deviceName')),
        deviceKind: sanitizeKind(url.searchParams.get('deviceKind')),
        mode: sanitizeMode(url.searchParams.get('mode')),
        busy: url.searchParams.get('busy') === '1' || url.searchParams.get('busy') === 'true',
        pairedWith: url.searchParams.get('pairedWith') || '',
      });
      res.status(200).json(payload);
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
      return;
    }

    const body = await readJsonBody(req);
    const action = typeof body?.action === 'string' ? body.action : '';
    const clientId = sanitizeId(body?.clientId);

    if (!clientId) {
      res.status(400).json({ ok: false, error: 'INVALID_CLIENT_ID' });
      return;
    }

    switch (action) {
      case 'heartbeat': {
        const payload = await handleHeartbeat({
          store,
          netId,
          now,
          clientId,
          deviceName: sanitizeDeviceName(body.deviceName),
          deviceKind: sanitizeKind(body.deviceKind),
          mode: sanitizeMode(body.mode),
          busy: Boolean(body.busy),
          pairedWith: body.pairedWith || '',
        });
        res.status(200).json(payload);
        return;
      }

      case 'request': {
        const toId = sanitizeId(body.toId);
        const fromName = sanitizeDeviceName(body.deviceName);
        const fromKind = sanitizeKind(body.deviceKind);

        if (!toId || toId === clientId) {
          res.status(200).json({ ok: false, code: 'INVALID_TARGET', message: 'Invalid target device.' });
          return;
        }

        const [senderDev, targetDev, existingReq] = await Promise.all([
          store.get(`dev:${netId}:${clientId}`),
          store.get(`dev:${netId}:${toId}`),
          store.get(`req:${toId}`),
        ]);

        if (isDeviceAlive(senderDev, now) && senderDev.busy) {
          res.status(200).json({
            ok: false,
            code: 'SELF_BUSY',
            message: 'You are already connected to a device. Disconnect first.',
          });
          return;
        }

        if (!isDeviceAlive(targetDev, now)) {
          res.status(200).json({
            ok: false,
            code: 'TARGET_OFFLINE',
            message: 'Target device is no longer online.',
          });
          return;
        }

        if (targetDev.busy) {
          res.status(200).json({
            ok: false,
            code: 'TARGET_BUSY',
            message: 'That device is already connected to another peer (only 1 device allowed at a time).',
          });
          return;
        }

        if (existingReq && existingReq.status === 'pending' && now < existingReq.expiresAt && existingReq.fromId !== clientId) {
          res.status(200).json({
            ok: false,
            code: 'TARGET_BUSY',
            message: 'That device already has a pending request.',
          });
          return;
        }

        const requestId = generateRequestId();
        const pin = generatePin();
        const roomCode = generateRoomCode();
        const expiresAt = now + REQUEST_TTL_MS;

        const incomingRecord = {
          requestId,
          fromId: clientId,
          fromName,
          fromKind,
          toId,
          toName: targetDev.deviceName,
          pin,
          roomCode,
          status: 'pending',
          createdAt: now,
          expiresAt,
        };

        const outgoingRecord = {
          requestId,
          toId,
          toName: targetDev.deviceName,
          pin,
          roomCode,
          status: 'pending',
          createdAt: now,
          expiresAt,
        };

        await Promise.all([
          store.set(`req:${toId}`, incomingRecord, CACHE_TTL_SEC),
          store.set(`reqout:${clientId}`, outgoingRecord, CACHE_TTL_SEC),
        ]);

        res.status(200).json({
          ok: true,
          requestId,
          pin,
          toId,
          toName: targetDev.deviceName,
          expiresAt,
        });
        return;
      }

      case 'verify-pin': {
        const requestId = sanitizeId(body.requestId);
        const submittedPin = String(body.pin || '').trim();

        const reqRecord = await store.get(`req:${clientId}`);
        if (!reqRecord || reqRecord.requestId !== requestId || reqRecord.status !== 'pending' || now >= reqRecord.expiresAt) {
          res.status(200).json({
            ok: false,
            code: 'REQUEST_EXPIRED',
            message: 'Pairing request expired or was cancelled.',
          });
          return;
        }

        const [senderDev, targetDev] = await Promise.all([
          store.get(`dev:${netId}:${reqRecord.fromId}`),
          store.get(`dev:${netId}:${clientId}`),
        ]);

        if ((isDeviceAlive(senderDev, now) && senderDev.busy) || (isDeviceAlive(targetDev, now) && targetDev.busy)) {
          res.status(200).json({
            ok: false,
            code: 'DEVICE_BUSY',
            message: 'One of the devices is already connected to another peer.',
          });
          return;
        }

        if (submittedPin !== String(reqRecord.pin)) {
          res.status(200).json({
            ok: false,
            code: 'WRONG_PIN',
            message: 'Incorrect PIN. Enter the 4-digit PIN shown on the requesting device.',
          });
          return;
        }

        const acceptedIncoming = { ...reqRecord, status: 'accepted' };
        const acceptedOutgoing = {
          requestId: reqRecord.requestId,
          toId: clientId,
          toName: reqRecord.toName,
          pin: reqRecord.pin,
          roomCode: reqRecord.roomCode,
          status: 'accepted',
          createdAt: reqRecord.createdAt,
          expiresAt: reqRecord.expiresAt,
        };

        const updatedSelf = {
          ...(targetDev || { clientId, deviceName: reqRecord.toName, deviceKind: 'desktop', mode: 'wifi' }),
          clientId,
          busy: true,
          pairedWith: reqRecord.fromId,
          lastSeen: now,
        };

        const updatedPeer = {
          ...(senderDev || { clientId: reqRecord.fromId, deviceName: reqRecord.fromName, deviceKind: reqRecord.fromKind, mode: 'wifi' }),
          clientId: reqRecord.fromId,
          busy: true,
          pairedWith: clientId,
          lastSeen: now,
        };

        await Promise.all([
          store.set(`req:${clientId}`, acceptedIncoming, CACHE_TTL_SEC),
          store.set(`reqout:${reqRecord.fromId}`, acceptedOutgoing, CACHE_TTL_SEC),
          store.set(`dev:${netId}:${clientId}`, updatedSelf, CACHE_TTL_SEC),
          store.set(`dev:${netId}:${reqRecord.fromId}`, updatedPeer, CACHE_TTL_SEC),
        ]);

        res.status(200).json({
          ok: true,
          status: 'accepted',
          roomCode: reqRecord.roomCode,
          role: 'responder',
          peerId: reqRecord.fromId,
          peerName: reqRecord.fromName,
        });
        return;
      }

      case 'decline': {
        const requestId = sanitizeId(body.requestId);
        const reqRecord = await store.get(`req:${clientId}`);
        if (reqRecord && (!requestId || reqRecord.requestId === requestId)) {
          const declinedOutgoing = {
            requestId: reqRecord.requestId,
            toId: clientId,
            toName: reqRecord.toName,
            pin: reqRecord.pin,
            roomCode: '',
            status: 'declined',
            createdAt: reqRecord.createdAt,
            expiresAt: now,
          };
          await Promise.all([
            store.set(`reqout:${reqRecord.fromId}`, declinedOutgoing, CACHE_TTL_SEC),
            store.del(`req:${clientId}`),
          ]);
        }
        res.status(200).json({ ok: true });
        return;
      }

      case 'cancel': {
        const requestId = sanitizeId(body.requestId);
        const reqOut = await store.get(`reqout:${clientId}`);
        if (reqOut && (!requestId || reqOut.requestId === requestId)) {
          const targetReq = await store.get(`req:${reqOut.toId}`);
          const ops = [store.del(`reqout:${clientId}`)];
          if (targetReq && targetReq.requestId === reqOut.requestId) {
            ops.push(store.del(`req:${reqOut.toId}`));
          }
          await Promise.all(ops);
        }
        res.status(200).json({ ok: true });
        return;
      }

      case 'unpair': {
        const selfDev = await store.get(`dev:${netId}:${clientId}`);
        const peerId = sanitizeId(body.peerId) || sanitizeId(selfDev?.pairedWith || '');
        const ops = [];

        if (isDeviceAlive(selfDev, now)) {
          ops.push(
            store.set(`dev:${netId}:${clientId}`, { ...selfDev, busy: false, pairedWith: '', lastSeen: now }, CACHE_TTL_SEC)
          );
        }
        ops.push(store.del(`req:${clientId}`), store.del(`reqout:${clientId}`));

        if (peerId && peerId !== clientId) {
          const peerDev = await store.get(`dev:${netId}:${peerId}`);
          if (isDeviceAlive(peerDev, now) && (!peerDev.pairedWith || peerDev.pairedWith === clientId)) {
            ops.push(
              store.set(`dev:${netId}:${peerId}`, { ...peerDev, busy: false, pairedWith: '', lastSeen: now }, CACHE_TTL_SEC)
            );
          }
          ops.push(store.del(`req:${peerId}`), store.del(`reqout:${peerId}`));
        }

        await Promise.all(ops);
        res.status(200).json({ ok: true });
        return;
      }

      case 'leave': {
        await Promise.all([
          store.del(`dev:${netId}:${clientId}`),
          store.del(`req:${clientId}`),
          store.del(`reqout:${clientId}`),
        ]);
        res.status(200).json({ ok: true });
        return;
      }

      default:
        res.status(400).json({ ok: false, error: 'UNSUPPORTED_ACTION' });
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'NEARBY_ERROR' });
  }
};
