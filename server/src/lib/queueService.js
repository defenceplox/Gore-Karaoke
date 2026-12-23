/**
 * Single queue mutation path shared by REST routes and Socket.io handlers.
 * Centralises input validation, duplicate checks and rate limiting.
 */

import {
  getQueue,
  addToQueue,
  removeFromQueue,
  reorderQueue,
  voteForItem,
  isVideoInQueue,
} from '../db/queries.js';
import { isRateLimited } from './rateLimit.js';

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;
const SOURCES = new Set(['youtube', 'cdg']);

function text(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function optionalSongUrl(value, label) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value !== 'string' || value.length > 1024) {
    return { error: `Invalid ${label}` };
  }
  if (!value.startsWith('/songs/') || value.includes('..') || value.includes('//') || value.includes('\\')) {
    return { error: `Invalid ${label}` };
  }
  try {
    const pathname = new URL(value, 'http://local').pathname;
    if (!pathname.startsWith('/songs/')) return { error: `Invalid ${label}` };
  } catch {
    return { error: `Invalid ${label}` };
  }
  return { value };
}

export function validateSongData(songData, singerName) {
  if (!songData || typeof songData !== 'object' || Array.isArray(songData)) {
    return { error: 'Invalid songData' };
  }
  const source = songData.source;
  if (!SOURCES.has(source)) return { error: 'Invalid song source' };

  const songTitle = text(songData.songTitle, 500);
  if (!songTitle) return { error: 'Missing or invalid songTitle' };

  let artistName = '';
  if (songData.artistName !== undefined && songData.artistName !== null) {
    if (typeof songData.artistName !== 'string' || songData.artistName.length > 300) {
      return { error: 'Invalid artistName' };
    }
    artistName = songData.artistName.trim();
  }

  let youtubeId = null;
  let mp3Url = null;
  let cdgUrl = null;
  let songId;

  if (source === 'youtube') {
    if (typeof songData.youtubeId !== 'string' || !VIDEO_ID_RE.test(songData.youtubeId)) {
      return { error: 'Invalid YouTube video ID' };
    }
    youtubeId = songData.youtubeId;
    songId = text(songData.songId, 256) || `yt-${youtubeId}`;
  } else {
    songId = text(songData.songId, 256);
    if (!songId) return { error: 'Missing or invalid songId' };
    const mp3 = optionalSongUrl(songData.mp3Url, 'mp3Url');
    if (mp3.error) return { error: mp3.error };
    if (!mp3.value) return { error: 'Missing mp3Url' };
    mp3Url = mp3.value;
    const cdg = optionalSongUrl(songData.cdgUrl, 'cdgUrl');
    if (cdg.error) return { error: cdg.error };
    cdgUrl = cdg.value;
  }

  let lyricsData = null;
  if (songData.lyricsData !== undefined && songData.lyricsData !== null) {
    if (typeof songData.lyricsData !== 'string' && typeof songData.lyricsData !== 'object') {
      return { error: 'Invalid lyricsData' };
    }
    try {
      const serialized = JSON.stringify(songData.lyricsData);
      if (serialized.length > 150_000) return { error: 'lyricsData too large' };
      lyricsData = songData.lyricsData;
    } catch {
      return { error: 'Invalid lyricsData' };
    }
  }

  let cleanSinger = 'Anonymous';
  if (singerName !== undefined && singerName !== null && singerName !== '') {
    if (typeof singerName !== 'string' || singerName.length > 80) {
      return { error: 'Invalid singerName' };
    }
    cleanSinger = singerName.trim() || 'Anonymous';
  }

  return {
    songData: {
      songId,
      source,
      songTitle,
      artistName,
      youtubeId,
      mp3Url,
      cdgUrl,
      lyricsData,
    },
    singerName: cleanSinger,
  };
}

export function addSongToQueue({ sessionId, actorKey, songData, singerName }) {
  const validated = validateSongData(songData, singerName);
  if (validated.error) return { ok: false, status: 400, error: validated.error };

  const normalized = validated.songData;
  if (normalized.youtubeId && isVideoInQueue(sessionId, normalized.youtubeId)) {
    return { ok: false, status: 409, error: 'This song is already in the queue', duplicate: true };
  }

  if (isRateLimited(actorKey, 'queue:add')) {
    return { ok: false, status: 429, error: 'Slow down — one song every 2 seconds' };
  }

  const queue = addToQueue(sessionId, { ...normalized, singerName: validated.singerName });
  return { ok: true, queue };
}

export function removeQueueItem({ sessionId, itemId }) {
  if (typeof itemId !== 'string' || !itemId.trim() || itemId.length > 100) {
    return { ok: false, status: 400, error: 'Invalid itemId' };
  }
  const queue = removeFromQueue(sessionId, itemId);
  return { ok: true, queue };
}

export function reorderQueueItems({ sessionId, actorKey, orderedIds }) {
  if (!Array.isArray(orderedIds) || orderedIds.length > 500
      || orderedIds.some(id => typeof id !== 'string' || !id || id.length > 100)) {
    return { ok: false, status: 400, error: 'orderedIds must be an array of item IDs' };
  }
  if (isRateLimited(actorKey, 'queue:reorder')) {
    return { ok: false, status: 429, error: 'Too many reorders' };
  }
  const queue = reorderQueue(sessionId, orderedIds);
  return { ok: true, queue };
}

export function voteQueueItem({ sessionId, actorKey, itemId, voterId }) {
  if (typeof itemId !== 'string' || !itemId.trim() || itemId.length > 100) {
    return { ok: false, status: 400, error: 'Invalid itemId' };
  }
  if (typeof voterId !== 'string' || !voterId.trim() || voterId.length > 100) {
    return { ok: false, status: 400, error: 'Missing voterId' };
  }
  if (isRateLimited(actorKey, 'queue:vote')) {
    return { ok: false, status: 429, error: 'Too many votes' };
  }
  const queue = voteForItem(sessionId, itemId, voterId.trim());
  if (!queue) return { ok: false, status: 404, error: 'Queue item not found' };
  return { ok: true, queue };
}

export function getSessionQueue(sessionId) {
  return getQueue(sessionId);
}
