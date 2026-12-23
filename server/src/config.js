/**
 * Central runtime configuration and path resolution.
 *
 * All paths default to the repo layout (server/... and ../certs) but can be
 * overridden via environment variables for Docker, tests and smoke runs.
 */

import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT   = path.resolve(SERVER_ROOT, '..');

function resolveFromServerRoot(value, fallback) {
  if (!value) return path.resolve(SERVER_ROOT, fallback);
  return path.resolve(SERVER_ROOT, value);
}

export const HTTP_PORT  = Number(process.env.HTTP_PORT || process.env.PORT) || 3000;
export const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;

export const DATA_DIR = resolveFromServerRoot(process.env.DATA_DIR, 'data');
export const DB_PATH  = process.env.DB_PATH
  ? resolveFromServerRoot(process.env.DB_PATH)
  : path.join(DATA_DIR, 'karaoke.db');
export const SONGS_DIR = resolveFromServerRoot(
  process.env.SONGS_DIR,
  'public/songs'
);

export const CERT_PATH    = resolveFromServerRoot(process.env.CERT_PATH, '../certs/server.pem');
export const KEY_PATH     = resolveFromServerRoot(process.env.KEY_PATH, '../certs/server-key.pem');
export const CA_CERT_PATH = resolveFromServerRoot(process.env.CA_CERT_PATH, '../certs/rootCA.pem');

export const DISPLAY_DIST_PATH = resolveFromServerRoot(
  process.env.DISPLAY_DIST_PATH,
  '../client/display/dist'
);
export const MOBILE_DIST_PATH = resolveFromServerRoot(
  process.env.MOBILE_DIST_PATH,
  '../client/mobile/dist'
);

export const SESSION_EXPIRY_HOURS = Number(process.env.SESSION_EXPIRY_HOURS) || 8;
export const IS_ELECTRON = process.env.ELECTRON_RUN === '1';

export const YTDLP_TIMEOUT_MS     = Number(process.env.YTDLP_TIMEOUT_MS) || 20000;
export const YTDLP_MAX_CONCURRENCY = Number(process.env.YTDLP_MAX_CONCURRENCY) || 2;

/** Comma-separated list of extra allowed browser origins (e.g. dev Vite hosts). */
export const CORS_ORIGINS = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
