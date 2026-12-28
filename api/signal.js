'use strict';

let getCacheFn = null;
try {
  ({ getCache: getCacheFn } = require('@vercel/functions'));
} catch {
  getCacheFn = null;
}

const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
const SLOT_TTL_MS = 45_000;
const CACHE_TTL_SEC = 120;
const MAX_INBOX_ITEMS = 80;
const MAX_BODY_BYTES = 64 * 1024; // 64 KB — signaling JSON only, never file data

// Fallback in-memory store for local unit tests outside Vercel runtime
const memoryStore = new Map();

function getStore() {
  if (getCacheFn && (process.env.VERCEL || process.env.VERCEL_ENV)) {
    const cache = getCacheFn({ namespace: 'filedragy-sig' });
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

function sanitizeRoom(raw) {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return ROOM_CODE_REGEX.test(code) ? code : '';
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

function isSlotAlive(slot, now) {
  return Boolean(slot && slot.clientId && typeof slot.lastSeen === 'number' && now - slot.lastSeen < SLOT_TTL_MS);
}

async function pushToInbox(store, room, targetClientId, payloads) {
  if (!targetClientId || !Array.isArray(payloads) || payloads.length === 0) return;
  const key = `inbox:${room}:${targetClientId}`;
  const current = (await store.get(key)) || { seq: 0, messages: [] };
  let seq = Number(current.seq) || 0;
  const messages = Array.isArray(current.messages) ? [...current.messages] : [];

  for (const item of payloads) {
    seq += 1;
    messages.push({ ...item, seq, ts: Date.now() });
  }

  // Keep only the newest bounded signaling messages
  const trimmed = messages.length > MAX_INBOX_ITEMS ? messages.slice(-MAX_INBOX_ITEMS) : messages;
  await store.set(key, { seq, messages: trimmed }, 90);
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

/**
 * Vercel Shared Signaling Endpoint: GET / POST /api/signal
 * Uses Vercel Runtime Cache (@vercel/functions getCache) so peers landing on
 * different Fluid Compute instances in the same region always pair reliably.
 * Zero file storage: strictly accepts tiny SDP/ICE JSON signaling messages.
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
  const now = Date.now();

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://localhost');
      const room = sanitizeRoom(url.searchParams.get('room'));
      const clientId = sanitizeId(url.searchParams.get('clientId'));
      const since = Number(url.searchParams.get('since')) || 0;

      if (!room || !clientId) {
        res.status(400).json({ error: 'INVALID_PARAMS' });
        return;
      }

      // Refresh caller's slot heartbeat so peer sees us alive
      const [slotA, slotB, inbox] = await Promise.all([
        store.get(`slot:${room}:A`),
        store.get(`slot:${room}:B`),
        store.get(`inbox:${room}:${clientId}`),
      ]);

      const aAlive = isSlotAlive(slotA, now);
      const bAlive = isSlotAlive(slotB, now);

      if (aAlive && slotA.clientId === clientId) {
        await store.set(`slot:${room}:A`, { ...slotA, lastSeen: now }, CACHE_TTL_SEC);
      } else if (bAlive && slotB.clientId === clientId) {
        await store.set(`slot:${room}:B`, { ...slotB, lastSeen: now }, CACHE_TTL_SEC);
      }

      const allMsgs = Array.isArray(inbox?.messages) ? inbox.messages : [];
      const newMessages = allMsgs.filter((m) => m.seq > since);
      const nextSeq = Number(inbox?.seq) || since;

      res.status(200).json({
        ok: true,
        seq: nextSeq,
        messages: newMessages,
      });
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
      return;
    }

    const body = await readJsonBody(req);
    const type = typeof body?.type === 'string' ? body.type : '';
    const room = sanitizeRoom(body?.room);
    const clientId = sanitizeId(body?.clientId);

    if (!room || !clientId) {
      res.status(400).json({ type: 'error', code: 'INVALID_ROOM', message: 'Room code must be 6 alphanumeric characters.' });
      return;
    }

    const slotAKey = `slot:${room}:A`;
    const slotBKey = `slot:${room}:B`;

    switch (type) {
      case 'join': {
        const deviceName = sanitizeDeviceName(body.deviceName);
        const [rawA, rawB] = await Promise.all([store.get(slotAKey), store.get(slotBKey)]);
        const slotA = isSlotAlive(rawA, now) ? rawA : null;
        const slotB = isSlotAlive(rawB, now) ? rawB : null;

        // Already occupying Slot A or Slot B (refresh / reattach)
        if (slotA && slotA.clientId === clientId) {
          await store.set(slotAKey, { ...slotA, deviceName, lastSeen: now }, CACHE_TTL_SEC);
          if (slotB) {
            if (!body.reattach) {
              await pushToInbox(store, room, slotB.clientId, [{
                type: 'peer-joined',
                room,
                role: 'initiator',
                peers: 2,
                peerDevice: deviceName,
              }]);
            }
            res.status(200).json({
              type: body.reattach ? 'room-reattached' : 'room-joined',
              room,
              role: 'responder',
              peers: 2,
              peerDevice: slotB.deviceName,
            });
            return;
          }
          res.status(200).json({ type: 'room-joined', room, role: 'initiator', peers: 1 });
          return;
        }

        if (slotB && slotB.clientId === clientId) {
          await store.set(slotBKey, { ...slotB, deviceName, lastSeen: now }, CACHE_TTL_SEC);
          if (slotA) {
            if (!body.reattach) {
              await pushToInbox(store, room, slotA.clientId, [{
                type: 'peer-joined',
                room,
                role: 'initiator',
                peers: 2,
                peerDevice: deviceName,
              }]);
            }
            res.status(200).json({
              type: body.reattach ? 'room-reattached' : 'room-joined',
              room,
              role: 'responder',
              peers: 2,
              peerDevice: slotA.deviceName,
            });
            return;
          }
          res.status(200).json({ type: 'room-joined', room, role: 'initiator', peers: 1 });
          return;
        }

        // Fresh join into an open slot
        if (!slotA && !slotB) {
          await store.set(slotAKey, { clientId, deviceName, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await store.del(`inbox:${room}:${clientId}`);
          res.status(200).json({ type: 'room-joined', room, role: 'initiator', peers: 1 });
          return;
        }

        if (slotA && !slotB) {
          await store.set(slotBKey, { clientId, deviceName, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await store.del(`inbox:${room}:${clientId}`);
          await pushToInbox(store, room, slotA.clientId, [{
            type: 'peer-joined',
            room,
            role: 'initiator',
            peers: 2,
            peerDevice: deviceName,
          }]);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'responder',
            peers: 2,
            peerDevice: slotA.deviceName,
          });
          return;
        }

        if (!slotA && slotB) {
          await store.set(slotAKey, { clientId, deviceName, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await store.del(`inbox:${room}:${clientId}`);
          await pushToInbox(store, room, slotB.clientId, [{
            type: 'peer-joined',
            room,
            role: 'initiator',
            peers: 2,
            peerDevice: deviceName,
          }]);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'responder',
            peers: 2,
            peerDevice: slotB.deviceName,
          });
          return;
        }

        // Both slots occupied — if a slot stopped polling for >10s (closed mobile app), replace it cleanly
        const STALE_REPLACE_MS = 10_000;
        if (now - slotB.lastSeen > STALE_REPLACE_MS) {
          await store.set(slotBKey, { clientId, deviceName, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await store.del(`inbox:${room}:${clientId}`);
          await pushToInbox(store, room, slotA.clientId, [{
            type: 'peer-joined',
            room,
            role: 'initiator',
            peers: 2,
            peerDevice: deviceName,
          }]);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'responder',
            peers: 2,
            peerDevice: slotA.deviceName,
          });
          return;
        }

        if (now - slotA.lastSeen > STALE_REPLACE_MS) {
          await store.set(slotAKey, { clientId, deviceName, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await store.del(`inbox:${room}:${clientId}`);
          await pushToInbox(store, room, slotB.clientId, [{
            type: 'peer-joined',
            room,
            role: 'initiator',
            peers: 2,
            peerDevice: deviceName,
          }]);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'responder',
            peers: 2,
            peerDevice: slotB.deviceName,
          });
          return;
        }

        res.status(200).json({
          type: 'error',
          code: 'ROOM_FULL',
          message: `Room ${room} already has 2 connected devices.`,
        });
        return;
      }

      case 'offer':
      case 'answer':
      case 'ice-candidate':
      case 'ice-batch': {
        const [rawA, rawB] = await Promise.all([store.get(slotAKey), store.get(slotBKey)]);
        const slotA = isSlotAlive(rawA, now) ? rawA : null;
        const slotB = isSlotAlive(rawB, now) ? rawB : null;

        let senderName = 'Peer Device';
        let peerId = '';
        if (slotA && slotA.clientId === clientId) {
          senderName = slotA.deviceName;
          peerId = slotB?.clientId || '';
        } else if (slotB && slotB.clientId === clientId) {
          senderName = slotB.deviceName;
          peerId = slotA?.clientId || '';
        }

        if (!peerId) {
          res.status(200).json({ ok: true, delivered: false });
          return;
        }

        if (type === 'offer' && body.sdp && typeof body.sdp === 'object') {
          await pushToInbox(store, room, peerId, [{ type: 'offer', sdp: body.sdp, peerDevice: senderName }]);
        } else if (type === 'answer' && body.sdp && typeof body.sdp === 'object') {
          await pushToInbox(store, room, peerId, [{ type: 'answer', sdp: body.sdp, peerDevice: senderName }]);
        } else if (type === 'ice-candidate' && body.candidate && typeof body.candidate === 'object') {
          await pushToInbox(store, room, peerId, [{ type: 'ice-candidate', candidate: body.candidate }]);
        } else if (type === 'ice-batch' && Array.isArray(body.candidates)) {
          const batch = body.candidates
            .filter((c) => c && typeof c === 'object')
            .slice(0, 30)
            .map((candidate) => ({ type: 'ice-candidate', candidate }));
          await pushToInbox(store, room, peerId, batch);
        }

        res.status(200).json({ ok: true, delivered: true });
        return;
      }

      case 'leave': {
        const [rawA, rawB] = await Promise.all([store.get(slotAKey), store.get(slotBKey)]);
        const slotA = isSlotAlive(rawA, now) ? rawA : null;
        const slotB = isSlotAlive(rawB, now) ? rawB : null;

        if (slotA && slotA.clientId === clientId) {
          await store.del(slotAKey);
          await store.del(`inbox:${room}:${clientId}`);
          if (slotB) {
            await pushToInbox(store, room, slotB.clientId, [{ type: 'peer-left', room, role: 'initiator', peers: 1 }]);
          }
        } else if (slotB && slotB.clientId === clientId) {
          await store.del(slotBKey);
          await store.del(`inbox:${room}:${clientId}`);
          if (slotA) {
            await pushToInbox(store, room, slotA.clientId, [{ type: 'peer-left', room, role: 'initiator', peers: 1 }]);
          }
        }
        res.status(200).json({ ok: true });
        return;
      }

      default:
        res.status(400).json({ type: 'error', code: 'UNSUPPORTED_TYPE', message: 'Unsupported signaling message type.' });
    }
  } catch (err) {
    res.status(500).json({ type: 'error', code: 'SIGNAL_ERROR', message: err?.message || 'Signaling error' });
  }
};
