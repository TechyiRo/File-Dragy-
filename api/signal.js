'use strict';

let getCacheFn = null;
try {
  ({ getCache: getCacheFn } = require('@vercel/functions'));
} catch {
  getCacheFn = null;
}

const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
const SLOT_TTL_MS = 45_000;
const STALE_REPLACE_MS = 12_000;
const CACHE_TTL_SEC = 180;
const MAX_BODY_BYTES = 64 * 1024; // 64 KB — signaling JSON only, never file data
const MAX_ICE_CANDIDATES = 60;

// Fallback in-memory store for local unit tests outside Vercel runtime
const memoryStore = new Map();

function getStore() {
  if (getCacheFn && (process.env.VERCEL || process.env.VERCEL_ENV)) {
    const cache = getCacheFn({ namespace: 'filedragy-v2' });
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

function sanitizeNonce(raw, now) {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    if (cleaned) return cleaned;
  }
  return `${now}-${Math.random().toString(36).slice(2, 10)}`;
}

const PRIVATE_TURN_URL_REGEX = /^turn:(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}):\d{2,5}(\?transport=(tcp|udp))?$/;

function sanitizeTurnHint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawUrls = Array.isArray(raw.urls) ? raw.urls : (typeof raw.urls === 'string' ? [raw.urls] : []);
  const urls = rawUrls
    .filter((u) => typeof u === 'string' && PRIVATE_TURN_URL_REGEX.test(u.trim()))
    .map((u) => u.trim())
    .slice(0, 4);
  if (urls.length === 0) return null;
  const username = typeof raw.username === 'string' ? raw.username.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : '';
  const credential = typeof raw.credential === 'string' ? raw.credential.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : '';
  if (!username || !credential) return null;
  return { urls, username, credential };
}

function isSlotAlive(slot, now) {
  return Boolean(slot && slot.clientId && typeof slot.lastSeen === 'number' && now - slot.lastSeen < SLOT_TTL_MS);
}

async function resetSignals(store, room, callerClientId) {
  const ops = [
    store.del(`offer:${room}`),
    store.del(`answer:${room}`),
  ];
  if (callerClientId) {
    ops.push(store.del(`ice:${room}:${callerClientId}`));
  }
  await Promise.all(ops);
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
 * Vercel Shared Signaling Endpoint: GET / POST /api/signal (v2 CRDT / key-per-writer)
 *
 * Each writer owns its own cache keys (no read-modify-write shared inbox lists),
 * so Vercel Runtime Cache eventual consistency can never drop peer-joined, SDP, or ICE:
 *   slot:<ROOM>:A           -> { clientId, deviceName, joinedAt, lastSeen }
 *   slot:<ROOM>:B           -> { clientId, deviceName, joinedAt, lastSeen }
 *   offer:<ROOM>            -> { fromId, peerDevice, sdp, nonce, ts }
 *   answer:<ROOM>           -> { fromId, peerDevice, sdp, nonce, ts }
 *   ice:<ROOM>:<clientId>   -> { candidates, ts } (cumulative, max 60)
 *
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

      if (!room || !clientId) {
        res.status(400).json({ error: 'INVALID_PARAMS' });
        return;
      }

      const [rawA, rawB, offer, answer] = await Promise.all([
        store.get(`slot:${room}:A`),
        store.get(`slot:${room}:B`),
        store.get(`offer:${room}`),
        store.get(`answer:${room}`),
      ]);

      const slotA = isSlotAlive(rawA, now) ? rawA : null;
      const slotB = isSlotAlive(rawB, now) ? rawB : null;

      let mySlot = null;
      let otherSlot = null;
      if (slotA && slotA.clientId === clientId) {
        mySlot = 'A';
        otherSlot = slotB;
        await store.set(`slot:${room}:A`, { ...slotA, lastSeen: now }, CACHE_TTL_SEC);
      } else if (slotB && slotB.clientId === clientId) {
        mySlot = 'B';
        otherSlot = slotA;
        await store.set(`slot:${room}:B`, { ...slotB, lastSeen: now }, CACHE_TTL_SEC);
      }

      const peerIceObj = otherSlot
        ? await store.get(`ice:${room}:${otherSlot.clientId}`)
        : null;

      const role = mySlot === 'B' && otherSlot ? 'responder' : 'initiator';
      const peers = (slotA ? 1 : 0) + (slotB ? 1 : 0);

      res.status(200).json({
        ok: true,
        inRoom: Boolean(mySlot),
        room,
        role,
        peers,
        peerId: otherSlot ? otherSlot.clientId : '',
        peerDevice: otherSlot ? otherSlot.deviceName : '',
        peerJoinedAt: otherSlot ? (otherSlot.joinedAt || 0) : 0,
        peerTurnHint: otherSlot ? (otherSlot.turnHint || null) : null,
        offer: otherSlot && offer && offer.fromId !== clientId ? offer : null,
        answer: otherSlot && answer && answer.fromId !== clientId ? answer : null,
        peerIce: otherSlot && Array.isArray(peerIceObj?.candidates) ? peerIceObj.candidates : [],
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
        const turnHint = sanitizeTurnHint(body.turnHint);
        const [rawA, rawB] = await Promise.all([store.get(slotAKey), store.get(slotBKey)]);
        const slotA = isSlotAlive(rawA, now) ? rawA : null;
        const slotB = isSlotAlive(rawB, now) ? rawB : null;

        // Already occupying Slot A (refresh / reattach)
        if (slotA && slotA.clientId === clientId) {
          await store.set(slotAKey, { ...slotA, deviceName, turnHint: turnHint || slotA.turnHint || null, lastSeen: now }, CACHE_TTL_SEC);
          if (slotB) {
            if (!body.reattach) {
              await resetSignals(store, room, clientId);
            }
            res.status(200).json({
              type: body.reattach ? 'room-reattached' : 'room-joined',
              room,
              role: 'initiator',
              peers: 2,
              peerId: slotB.clientId,
              peerDevice: slotB.deviceName,
              peerTurnHint: slotB.turnHint || null,
            });
            return;
          }
          res.status(200).json({ type: 'room-joined', room, role: 'initiator', peers: 1, peerId: '' });
          return;
        }

        // Already occupying Slot B (refresh / reattach)
        if (slotB && slotB.clientId === clientId) {
          await store.set(slotBKey, { ...slotB, deviceName, turnHint: turnHint || slotB.turnHint || null, lastSeen: now }, CACHE_TTL_SEC);
          if (slotA) {
            if (!body.reattach) {
              await resetSignals(store, room, clientId);
            }
            res.status(200).json({
              type: body.reattach ? 'room-reattached' : 'room-joined',
              room,
              role: 'responder',
              peers: 2,
              peerId: slotA.clientId,
              peerDevice: slotA.deviceName,
              peerTurnHint: slotA.turnHint || null,
            });
            return;
          }
          res.status(200).json({ type: 'room-joined', room, role: 'initiator', peers: 1, peerId: '' });
          return;
        }

        // Empty room -> join Slot A as initiator
        if (!slotA && !slotB) {
          await store.set(slotAKey, { clientId, deviceName, turnHint, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await resetSignals(store, room, clientId);
          res.status(200).json({ type: 'room-joined', room, role: 'initiator', peers: 1, peerId: '' });
          return;
        }

        // Slot A occupied -> join Slot B as responder
        if (slotA && !slotB) {
          await store.set(slotBKey, { clientId, deviceName, turnHint, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await resetSignals(store, room, clientId);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'responder',
            peers: 2,
            peerId: slotA.clientId,
            peerDevice: slotA.deviceName,
            peerTurnHint: slotA.turnHint || null,
          });
          return;
        }

        // Slot B occupied -> join Slot A as initiator
        if (!slotA && slotB) {
          await store.set(slotAKey, { clientId, deviceName, turnHint, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await resetSignals(store, room, clientId);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'initiator',
            peers: 2,
            peerId: slotB.clientId,
            peerDevice: slotB.deviceName,
            peerTurnHint: slotB.turnHint || null,
          });
          return;
        }

        // Both slots occupied — replace stale slot (>12s idle) cleanly
        if (now - slotB.lastSeen > STALE_REPLACE_MS) {
          await store.set(slotBKey, { clientId, deviceName, turnHint, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await resetSignals(store, room, clientId);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'responder',
            peers: 2,
            peerId: slotA.clientId,
            peerDevice: slotA.deviceName,
            peerTurnHint: slotA.turnHint || null,
          });
          return;
        }

        if (now - slotA.lastSeen > STALE_REPLACE_MS) {
          await store.set(slotAKey, { clientId, deviceName, turnHint, joinedAt: now, lastSeen: now }, CACHE_TTL_SEC);
          await resetSignals(store, room, clientId);
          res.status(200).json({
            type: 'room-joined',
            room,
            role: 'initiator',
            peers: 2,
            peerId: slotB.clientId,
            peerDevice: slotB.deviceName,
            peerTurnHint: slotB.turnHint || null,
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

      case 'offer': {
        if (!body.sdp || typeof body.sdp !== 'object') {
          res.status(400).json({ ok: false, error: 'INVALID_SDP' });
          return;
        }
        const nonce = sanitizeNonce(body.nonce, now);
        const peerDevice = sanitizeDeviceName(body.deviceName);
        await store.set(
          `offer:${room}`,
          { fromId: clientId, peerDevice, sdp: body.sdp, nonce, ts: now },
          CACHE_TTL_SEC
        );
        res.status(200).json({ ok: true, nonce });
        return;
      }

      case 'answer': {
        if (!body.sdp || typeof body.sdp !== 'object') {
          res.status(400).json({ ok: false, error: 'INVALID_SDP' });
          return;
        }
        const nonce = sanitizeNonce(body.nonce, now);
        const peerDevice = sanitizeDeviceName(body.deviceName);
        await store.set(
          `answer:${room}`,
          { fromId: clientId, peerDevice, sdp: body.sdp, nonce, ts: now },
          CACHE_TTL_SEC
        );
        res.status(200).json({ ok: true, nonce });
        return;
      }

      case 'ice-state': {
        const candidates = Array.isArray(body.candidates)
          ? body.candidates.filter((c) => c && typeof c === 'object').slice(0, MAX_ICE_CANDIDATES)
          : [];
        await store.set(`ice:${room}:${clientId}`, { candidates, ts: now }, CACHE_TTL_SEC);
        res.status(200).json({ ok: true, count: candidates.length });
        return;
      }

      case 'leave': {
        const [rawA, rawB] = await Promise.all([store.get(slotAKey), store.get(slotBKey)]);
        const slotA = isSlotAlive(rawA, now) ? rawA : null;
        const slotB = isSlotAlive(rawB, now) ? rawB : null;

        if (slotA && slotA.clientId === clientId) {
          await Promise.all([
            store.del(slotAKey),
            resetSignals(store, room, clientId),
          ]);
        } else if (slotB && slotB.clientId === clientId) {
          await Promise.all([
            store.del(slotBKey),
            resetSignals(store, room, clientId),
          ]);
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
