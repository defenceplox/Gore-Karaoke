import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { randomBytes } from 'node:crypto';
import { getSessionByPin } from '../db/queries.js';
import { indexUploadedFiles } from '../lib/songIndex.js';
import { isRateLimited } from '../lib/rateLimit.js';
import { clientKey } from '../lib/security.js';
import { SONGS_DIR } from '../config.js';

const MAX_FILE_BYTES        = 50 * 1024 * 1024;   // 50 MB per file
const MAX_REQUEST_BYTES     = 100 * 1024 * 1024;  // 100 MB per upload request
const MAX_SESSION_BYTES     = 300 * 1024 * 1024;  // 300 MB per session
const MAX_SESSION_SONGS     = 200;                // MP3+CDG pairs per session
const ALLOWED_EXTENSIONS    = new Set(['.mp3', '.cdg']);

function cleanupFiles(files) {
  for (const file of files || []) {
    if (!file?.path) continue;
    try { fs.unlinkSync(file.path); } catch { /* ignore */ }
  }
}

function dirStats(dir) {
  let bytes = 0;
  let mp3Count = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const stat = fs.statSync(path.join(dir, entry.name));
      bytes += stat.size;
      if (entry.name.toLowerCase().endsWith('.mp3')) mp3Count++;
    }
  } catch { /* missing dir */ }
  return { bytes, mp3Count };
}

function hasValidMagic(filePath, ext) {
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return false;
  if (ext === '.cdg') {
    // CDG is a stream of fixed 24-byte packets.
    return stat.size % 24 === 0;
  }
  // MP3: ID3v2 tag or MPEG frame sync (11 set bits).
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(12);
    fs.readSync(fd, header, 0, header.length, 0);
    if (header.subarray(0, 3).toString('ascii') === 'ID3') return true;
    return header[0] === 0xff && (header[1] & 0xe0) === 0xe0;
  } finally {
    fs.closeSync(fd);
  }
}

const storage = multer.diskStorage({
  destination(req, file, cb) {
    const session = req.sessionObj;
    if (!session) return cb(new Error('Invalid session PIN'));

    const dir = path.join(SONGS_DIR, session.id);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return cb(err);
    }
    if (!req.uploadPrefix) req.uploadPrefix = randomBytes(5).toString('hex');
    cb(null, dir);
  },
  filename(req, file, cb) {
    const original = path.basename(file.originalname || '');
    const ext = path.extname(original).toLowerCase();
    let base = path.basename(original, path.extname(original))
      .replace(/[^a-zA-Z0-9._\- ]/g, '_')
      .replace(/\.{2,}/g, '.')
      .replace(/^[.\s]+/, '')
      .trim()
      .slice(0, 120);
    if (!base) base = 'song';
    const prefix = req.uploadPrefix || (req.uploadPrefix = randomBytes(5).toString('hex'));
    cb(null, `${prefix}__${base}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: 20,
  },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      const err = new Error(`Unsupported file type: ${ext || '(none)'} — only .mp3 + .cdg pairs are accepted`);
      err.status = 400;
      return cb(err);
    }
    cb(null, true);
  },
});

function flattenFiles(filesObj) {
  if (!filesObj) return [];
  const out = [];
  for (const value of Object.values(filesObj)) {
    if (Array.isArray(value)) out.push(...value);
    else if (value) out.push(value);
  }
  return out;
}

const router = express.Router();

// Resolve session from PIN header / query parameter.
router.use((req, res, next) => {
  const pin = req.headers['x-session-pin'] || (typeof req.query.pin === 'string' ? req.query.pin : null);
  if (!pin) return res.status(400).json({ error: 'Missing session PIN' });
  const session = getSessionByPin(String(pin));
  if (!session) return res.status(404).json({ error: 'Session not found' });
  req.sessionObj = session;
  next();
});

// Rate limit before accepting multipart body.
router.use((req, res, next) => {
  const key = clientKey(req);
  if (isRateLimited(key, 'upload:burst') || isRateLimited(key, 'upload')) {
    return res.status(429).json({ error: 'Slow down — uploads are rate limited' });
  }

  const sessionDir = path.join(SONGS_DIR, req.sessionObj.id);
  const stats = dirStats(sessionDir);
  if (stats.bytes >= MAX_SESSION_BYTES) {
    return res.status(413).json({ error: 'Session upload quota exceeded' });
  }
  if (stats.mp3Count >= MAX_SESSION_SONGS) {
    return res.status(413).json({ error: 'Session song limit exceeded' });
  }
  next();
});

const uploadMiddleware = upload.fields([
  { name: 'files', maxCount: 20 },
  { name: 'mp3',  maxCount: 1 },
  { name: 'cdg',  maxCount: 1 },
]);

// POST /api/upload — upload CDG+MP3 pair(s)
router.post('/', (req, res) => {
  uploadMiddleware(req, res, (err) => {
    if (err) {
      cleanupFiles(flattenFiles(req.files));
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413
        : err.code === 'LIMIT_FILE_COUNT' || err.name === 'MulterError' ? 400
          : (err.status || 400);
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? `File too large (max ${MAX_FILE_BYTES / 1024 / 1024} MB per file)`
        : err.message || 'Upload failed';
      return res.status(status).json({ error: message });
    }

    const files = flattenFiles(req.files);
    if (!files.length) return res.status(400).json({ error: 'No files uploaded' });

    try {
      // Basic filename / pair validation before touching metadata.
      const seenNames = new Set();
      const byBase = new Map();
      let totalBytes = 0;

      for (const file of files) {
        if (seenNames.has(file.filename.toLowerCase())) {
          throw Object.assign(new Error('Duplicate filename in upload'), { status: 400 });
        }
        seenNames.add(file.filename.toLowerCase());
        totalBytes += file.size;

        const ext = path.extname(file.filename).toLowerCase();
        const base = file.filename.slice(0, -ext.length);
        if (!byBase.has(base)) byBase.set(base, {});
        byBase.get(base)[ext] = file;
      }

      if (totalBytes > MAX_REQUEST_BYTES) {
        throw Object.assign(new Error(`Upload too large (max ${MAX_REQUEST_BYTES / 1024 / 1024} MB per request)`), { status: 413 });
      }

      const sessionDir = path.join(SONGS_DIR, req.sessionObj.id);
      const stats = dirStats(sessionDir);
      if (stats.bytes + totalBytes > MAX_SESSION_BYTES) {
        throw Object.assign(new Error('Session upload quota exceeded'), { status: 413 });
      }
      const newMp3s = [...byBase.values()].filter(pair => pair['.mp3']).length;
      if (stats.mp3Count + newMp3s > MAX_SESSION_SONGS) {
        throw Object.assign(new Error('Session song limit exceeded'), { status: 413 });
      }

      // Require complete .mp3 + .cdg pairs and valid magic bytes.
      const mp3Count = [...byBase.values()].filter(pair => pair['.mp3']).length;
      if (mp3Count === 0) {
        throw Object.assign(new Error('Upload must include an .mp3 file'), { status: 400 });
      }
      for (const pair of byBase.values()) {
        if (!pair['.mp3'] || !pair['.cdg']) {
          throw Object.assign(new Error('Upload must include a matching .mp3 + .cdg pair'), { status: 400 });
        }
        for (const ext of ['.mp3', '.cdg']) {
          if (!hasValidMagic(pair[ext].path, ext)) {
            throw Object.assign(new Error(`Invalid ${ext} file content`), { status: 400 });
          }
        }
      }

      const indexed = indexUploadedFiles(
        req.sessionObj.id,
        sessionDir,
        files.map(f => f.filename),
      );

      res.json({ ok: true, songs: indexed });
    } catch (validationErr) {
      cleanupFiles(files);
      res.status(validationErr.status || 400).json({ error: validationErr.message || 'Upload failed' });
    }
  });
});

export default router;
