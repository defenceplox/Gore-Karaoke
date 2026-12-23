/**
 * CORS allow-listing + basic security headers (no helmet dependency).
 *
 * Allowed origins:
 *   - no Origin header (same-origin navigations / curl / native apps)
 *   - exact match against CORS_ORIGINS env (comma separated)
 *   - same host as the request Host header
 *   - localhost / 127.0.0.1 / ::1 (Vite dev servers on 3001/3002)
 *   - this machine's LAN IP addresses
 */

import { CORS_ORIGINS } from '../config.js';
import { getLanIPs } from './network.js';

const CONFIGURED = new Set(CORS_ORIGINS);

export function isAllowedOrigin(origin, requestHost) {
  if (!origin) return true;
  let parsed;
  try { parsed = new URL(origin); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (CONFIGURED.has(origin)) return true;
  if (requestHost && parsed.host.toLowerCase() === String(requestHost).toLowerCase()) return true;
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
  if (getLanIPs().includes(hostname)) return true;
  return false;
}

export function clientKey(req) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `ip:${ip}`;
}

export function securityAndCors(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  if (req.path.startsWith('/api') || req.path === '/health') {
    res.setHeader('Cache-Control', 'no-store');
  }

  const origin = req.headers.origin;
  if (origin) {
    if (!isAllowedOrigin(origin, req.headers.host)) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader(
      'Access-Control-Allow-Headers',
      req.headers['access-control-request-headers'] || 'Content-Type, x-session-pin',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
}
