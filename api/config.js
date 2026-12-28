'use strict';

/**
 * Vercel Serverless Function: GET /api/config
 * Uses native Vercel Fluid Compute WebSocket signaling at /api/ws by default,
 * or an optional external SIGNALING_URL if configured in Environment Variables.
 */
module.exports = function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');

  const rawSignalingUrl = (process.env.SIGNALING_URL || '').trim().replace(/\/+$/, '');

  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];

  if (process.env.TURN_URL) {
    const turnUrls = process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean);
    const turnConfig = { urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls };
    if (process.env.TURN_USERNAME) turnConfig.username = process.env.TURN_USERNAME;
    if (process.env.TURN_CREDENTIAL) turnConfig.credential = process.env.TURN_CREDENTIAL;
    iceServers.push(turnConfig);
  }

  res.status(200).json({
    platform: 'vercel',
    signalingUrl: rawSignalingUrl,
    signalingPath: '/api/ws',
    iceServers,
  });
};
