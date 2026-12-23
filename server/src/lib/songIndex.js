import fs from 'fs';
import path from 'path';

/**
 * In-memory index of locally uploaded CDG+MP3 song pairs.
 * Key: sessionId → array of song objects
 * Rebuilt from disk on startup via rebuildSongIndex().
 */
const index = new Map();

// Uploads are stored as `<10-hex-prefix>__<original name>.<ext>` so stored
// filenames are collision-resistant without losing the song title.
const UPLOAD_PREFIX_RE = /^[0-9a-f]{10}__/i;

/**
 * Parse artist & title from a filename.
 * Supports common formats:
 *   "Artist - Title.mp3"
 *   "Title (Artist).mp3"
 *   "01 Artist - Title.mp3"
 */
export function parseFilename(filename) {
  const base = path.basename(filename, path.extname(filename))
    .replace(UPLOAD_PREFIX_RE, '')
    .replace(/^\d+[\s._-]+/, '') // strip leading track numbers
    .trim();

  const dashMatch = base.match(/^(.+?)\s+-\s+(.+)$/);
  if (dashMatch) {
    return { artistName: dashMatch[1].trim(), songTitle: dashMatch[2].trim() };
  }

  const parenMatch = base.match(/^(.+?)\s+\(([^)]+)\)$/);
  if (parenMatch) {
    return { songTitle: parenMatch[1].trim(), artistName: parenMatch[2].trim() };
  }

  return { artistName: 'Unknown Artist', songTitle: base };
}

/**
 * Index uploaded files for a session.
 * Pairs .mp3 files with same-named .cdg files (case-insensitive).
 * Returns array of newly added song objects.
 */
export function indexUploadedFiles(sessionId, dir, filenames) {
  const existing = index.get(sessionId) || [];
  const lowerNames = new Map(filenames.map(f => [f.toLowerCase(), f]));

  const mp3Files = filenames.filter(f => path.extname(f).toLowerCase() === '.mp3');
  const newSongs = [];

  for (const mp3 of mp3Files) {
    const ext = path.extname(mp3);
    const rawBase = mp3.slice(0, -ext.length);
    const cdgFile = lowerNames.get((rawBase + '.cdg').toLowerCase()) || null;
    const cleanBase = rawBase.replace(UPLOAD_PREFIX_RE, '');

    const { artistName, songTitle } = parseFilename(mp3);
    const songId = `cdg-${sessionId}-${cleanBase}`;

    const song = {
      songId,
      source:     'cdg',
      songTitle,
      artistName,
      mp3Url:  `/songs/${sessionId}/${encodeURIComponent(mp3)}`,
      cdgUrl:  cdgFile ? `/songs/${sessionId}/${encodeURIComponent(cdgFile)}` : null,
    };

    // Avoid duplicate entries
    if (!existing.some(s => s.songId === songId)) {
      existing.push(song);
      newSongs.push(song);
    }
  }

  index.set(sessionId, existing);
  return newSongs;
}

/**
 * Rebuild the in-memory index from server/public/songs/<session>/ on startup.
 * Restores uploaded songs after a restart without re-uploading.
 */
export function rebuildSongIndex(songsDir) {
  index.clear();
  if (!fs.existsSync(songsDir)) return 0;

  let total = 0;
  for (const entry of fs.readdirSync(songsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sessionId = entry.name;
    const sessionDir = path.join(songsDir, sessionId);
    let filenames = [];
    try {
      filenames = fs.readdirSync(sessionDir, { withFileTypes: true })
        .filter(f => f.isFile())
        .map(f => f.name);
    } catch {
      continue;
    }
    if (!filenames.some(f => path.extname(f).toLowerCase() === '.mp3')) continue;
    const added = indexUploadedFiles(sessionId, sessionDir, filenames);
    total += added.length;
  }

  if (total > 0) console.log(`🎵 Rebuilt local song index from disk (${total} song(s))`);
  return total;
}

/**
 * Full-text search across song title and artist name.
 */
export function searchLocalSongs(query) {
  const q = query.toLowerCase();
  const results = [];

  for (const songs of index.values()) {
    for (const song of songs) {
      if (
        song.songTitle.toLowerCase().includes(q) ||
        song.artistName.toLowerCase().includes(q)
      ) {
        results.push(song);
      }
    }
  }

  // Sort: title matches first
  return results.sort((a, b) => {
    const aTitle = a.songTitle.toLowerCase().includes(q) ? 0 : 1;
    const bTitle = b.songTitle.toLowerCase().includes(q) ? 0 : 1;
    return aTitle - bTitle;
  });
}

export function getAllLocalSongs() {
  const all = [];
  for (const songs of index.values()) all.push(...songs);
  return all;
}

export function clearSessionIndex(sessionId) {
  index.delete(sessionId);
}
