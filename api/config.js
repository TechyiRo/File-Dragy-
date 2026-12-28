'use strict';

/**
 * Vercel Serverless Function: GET /api/config
 * Uses Vercel Runtime Cache shared HTTP signaling (/api/signal) by default so
 * peers landing on different Fluid Compute instances ALWAYS see each other and pair.
 * If SIGNALING_URL is set, switches automatically to external WebSocket signaling.
 */
module.exports = async function handler(req, res) {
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

  // Optional dynamic Metered TURN credentials (20 GB/mo free tier) for Hotspot / 4G Symmetric NAT
  const meteredDomain = (process.env.METERED_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const meteredApiKey = (process.env.METERED_API_KEY || '').trim();
  if (meteredDomain && meteredApiKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const meteredRes = await fetch(
        `https://${meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredApiKey)}`,
        { signal: controller.signal }
      );
      if (meteredRes.ok) {
        const dynamicServers = await meteredRes.json();
        if (Array.isArray(dynamicServers)) {
          for (const entry of dynamicServers) {
            if (entry && entry.urls) {
              iceServers.push(entry);
            }
          }
        }
      }
    } catch {
      // Keep STUN / static TURN fallback gracefully
    } finally {
      clearTimeout(timer);
    }
  }

  res.status(200).json({
    platform: 'vercel',
    signalingMode: rawSignalingUrl ? 'ws' : 'http',
    signalingUrl: rawSignalingUrl,
    signalingPath: rawSignalingUrl ? '/ws' : '/api/signal',
    iceServers,
  });
};
