/**
 * yt-dlp helper
 * Extracts a direct audio stream URL from a YouTube video ID.
 * Used as fallback when the YouTube IFrame API reports embedding disabled (error 101/150).
 *
 * Stream URLs expire after a few hours (YouTube CDN tokens) — fetch fresh per session/song.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { YTDLP_TIMEOUT_MS, YTDLP_MAX_CONCURRENCY } from '../config.js';

const execFileAsync = promisify(execFile);

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;
export function isValidVideoId(videoId) {
  return typeof videoId === 'string' && VIDEO_ID_RE.test(videoId);
}

// yt-dlp binary name per platform (override with YTDLP_PATH if needed)
const YTDLP_BIN = process.env.YTDLP_PATH
  || (process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

// Well-known install locations per platform to try if PATH lookup fails
const FALLBACK_PATHS = {
  win32: process.env.LOCALAPPDATA
    ? `${process.env.LOCALAPPDATA}\\Microsoft\\WinGet\\Packages\\yt-dlp.yt-dlp_Microsoft.WinGet.Source_8wekyb3d8bbwe\\yt-dlp.exe`
    : null,
  linux: '/usr/local/bin/yt-dlp',
  darwin: '/opt/homebrew/bin/yt-dlp',
};

function candidateBinaries() {
  const list = [YTDLP_BIN];
  const fallback = FALLBACK_PATHS[process.platform];
  if (fallback && fallback !== YTDLP_BIN) list.push(fallback);
  if (process.platform === 'darwin') list.push('/usr/local/bin/yt-dlp');
  return [...new Set(list)];
}

function installHint() {
  return process.platform === 'win32'
    ? 'winget install yt-dlp.yt-dlp'
    : process.platform === 'darwin'
      ? 'brew install yt-dlp'
      : 'sudo apt install yt-dlp  (or download the binary from GitHub releases)';
}

async function runWithFallback(args) {
  let lastErr;
  for (const binary of candidateBinaries()) {
    try {
      return await execFileAsync(binary, args, {
        timeout: YTDLP_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
    } catch (err) {
      lastErr = err;
      if (err.code !== 'ENOENT') throw err;
    }
  }
  const err = new Error(`yt-dlp not found. Install it with: ${installHint()}`);
  err.code = 'YTDLP_MISSING';
  err.cause = lastErr;
  throw err;
}

// Simple in-memory cache: videoId → { url, expires }
const cache = new Map();
const CACHE_TTL_MS = 90 * 60 * 1000; // 90 minutes (stream URLs last ~6h but be conservative)

let activeResolutions = 0;

/**
 * Returns a direct audio stream URL for the given YouTube video ID.
 * Throws if the video ID is invalid, yt-dlp is missing/busy, or the video is unavailable.
 */
export async function getStreamUrl(videoId) {
  if (!isValidVideoId(videoId)) {
    const err = new Error('Invalid YouTube video ID');
    err.code = 'INVALID_VIDEO_ID';
    throw err;
  }

  const cached = cache.get(videoId);
  if (cached && Date.now() < cached.expires) {
    return cached.url;
  }

  if (activeResolutions >= YTDLP_MAX_CONCURRENCY) {
    const err = new Error('yt-dlp is busy — try again shortly');
    err.code = 'YTDLP_BUSY';
    throw err;
  }

  activeResolutions++;
  try {
    // Re-check cache after waiting slot (another request may have filled it)
    const cachedAgain = cache.get(videoId);
    if (cachedAgain && Date.now() < cachedAgain.expires) return cachedAgain.url;

    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;

    // -f: prefer m4a audio-only, fall back to best audio, then best overall
    // --get-url: print the direct URL and exit (no download)
    // --no-playlist: never process playlists
    // --quiet: suppress progress output
    const args = [
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '--get-url',
      '--no-playlist',
      '--quiet',
      '--no-warnings',
      ytUrl,
    ];

    const { stdout } = await runWithFallback(args);
    const url = stdout.trim().split('\n')[0]; // take first URL if multiple formats returned
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new Error(`yt-dlp returned no usable URL for ${videoId}`);
    }

    cache.set(videoId, { url, expires: Date.now() + CACHE_TTL_MS });
    return url;
  } finally {
    activeResolutions--;
  }
}

/** Evict a cached entry (e.g. after playback error) */
export function evictStreamUrl(videoId) {
  cache.delete(videoId);
}

let statusCache = { value: null, expires: 0, pending: null };

/** Probe yt-dlp availability/version (cached; safe for /health). */
export async function getYtDlpStatus() {
  if (statusCache.value && Date.now() < statusCache.expires) return statusCache.value;
  if (statusCache.pending) return statusCache.pending;

  statusCache.pending = (async () => {
    let result = { available: false, error: 'yt-dlp not found' };
    for (const binary of candidateBinaries()) {
      try {
        const { stdout } = await execFileAsync(binary, ['--version'], { timeout: 3000 });
        result = { available: true, version: stdout.trim().split('\n')[0] || 'unknown' };
        break;
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        result = {
          available: false,
          error: err.code === 'ETIMEDOUT' ? 'timed out' : (err.message || 'failed to run yt-dlp'),
        };
        break;
      }
    }
    statusCache.value = result;
    statusCache.expires = Date.now() + 60_000;
    return result;
  })();

  try {
    return await statusCache.pending;
  } finally {
    statusCache.pending = null;
  }
}
