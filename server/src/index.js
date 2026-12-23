import fs from 'fs';
import https from 'https';
import http from 'http';
import path from 'path';
import express from 'express';
import { Server } from 'socket.io';
import { ExpressPeerServer } from 'peer';

import { initDb, closeDb, getDb } from './db/database.js';
import { startCleanup } from './lib/cleanup.js';
import { rebuildSongIndex } from './lib/songIndex.js';
import { getYtDlpStatus } from './lib/ytdlp.js';
import { registerSocketHandlers } from './socket/handlers.js';
import { ensureCerts } from './lib/certGen.js';
import { getLanIPs, getExtraCertIPs } from './lib/network.js';
import { securityAndCors, isAllowedOrigin } from './lib/security.js';
import songsRouter from './routes/songs.js';
import queueRouter from './routes/queue.js';
import sessionsRouter from './routes/sessions.js';
import uploadRouter from './routes/upload.js';
import {
  HTTP_PORT,
  HTTPS_PORT,
  IS_ELECTRON,
  CERT_PATH,
  KEY_PATH,
  CA_CERT_PATH,
  DB_PATH,
  SONGS_DIR,
  DISPLAY_DIST_PATH,
  MOBILE_DIST_PATH,
} from './config.js';

// Auto-generate self-signed certs if missing (replaces mkcert requirement)
ensureCerts(CERT_PATH, KEY_PATH, CA_CERT_PATH);

// ── Express app ─────────────────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');
app.use(securityAndCors);
app.use(express.json({ limit: '100kb' }));

// Serve built frontend assets
// In Electron, paths are passed via env vars
const displayDist = DISPLAY_DIST_PATH;
const mobileDist  = MOBILE_DIST_PATH;

if (fs.existsSync(displayDist)) app.use('/display', express.static(displayDist));
if (fs.existsSync(mobileDist))  app.use('/remote',  express.static(mobileDist));

// Serve uploaded song files
const songsDir = SONGS_DIR;
fs.mkdirSync(songsDir, { recursive: true });
app.use('/songs', express.static(songsDir));

// Serve root CA cert so phones can install it and trust HTTPS / WebRTC
if (fs.existsSync(CA_CERT_PATH)) {
  app.get('/rootCA.pem', (req, res) => {
    res.setHeader('Content-Type', 'application/x-pem-file');
    res.setHeader('Content-Disposition', 'attachment; filename="rootCA.pem"');
    res.sendFile(CA_CERT_PATH);
  });
}

const hasCerts = fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH);

// ── Health check endpoint (used by Electron + Docker) ───────────────────────
app.get('/health', async (req, res) => {
  let dbStatus = 'ok';
  try {
    getDb().prepare('SELECT 1').get();
  } catch (err) {
    dbStatus = `error: ${err.message}`;
  }
  const ytDlp = await getYtDlpStatus();
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    node: process.version,
    checks: {
      db: dbStatus,
      songsDir: fs.existsSync(songsDir) ? 'ok' : 'missing',
      https: hasCerts ? 'enabled' : 'disabled',
      peerjs: hasCerts ? 'enabled' : 'disabled',
      ytDlp,
    },
  });
});

// ── Runtime network info for display QR links ───────────────────────────────
app.get('/api/server-info', (req, res) => {
  res.json({
    ok: true,
    lanIps: [...new Set([...getLanIPs(), ...getExtraCertIPs()])],
    httpPort: HTTP_PORT,
    httpsPort: HTTPS_PORT,
    hasHttps: hasCerts,
  });
});

// API routes
app.use('/api/songs',    songsRouter);
app.use('/api/queue',    queueRouter);
app.use('/api/sessions', sessionsRouter);
app.use('/api/upload',   uploadRouter);

// Fallback: serve mobile app for /remote and all /remote/* routes (SPA)
app.get(['/remote', '/remote/*'], (req, res) => {
  const index = path.join(mobileDist, 'index.html');
  fs.existsSync(index) ? res.sendFile(index) : res.send('Mobile client not built yet — run pnpm build');
});
app.get(['/display', '/display/*'], (req, res) => {
  const index = path.join(displayDist, 'index.html');
  fs.existsSync(index) ? res.sendFile(index) : res.send('Display client not built yet — run pnpm build');
});

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    display: '/display',
    remote:  '/remote',
    api:     '/api',
    health:  '/health',
  });
});

// ── HTTP + HTTPS servers ─────────────────────────────────────────────────────
const httpServer = http.createServer(app);
let httpsServer = null;

if (hasCerts) {
  httpsServer = https.createServer(
    { cert: fs.readFileSync(CERT_PATH), key: fs.readFileSync(KEY_PATH) },
    app
  );
  console.log('🔒 HTTPS enabled (certs found) — phone mic works on port ' + HTTPS_PORT);
} else {
  console.warn('⚠️  HTTPS disabled — cert generation failed. Check write permissions on the certs/ directory.');
}

// ── Socket.io — attach to HTTP server ────────────────────────────────────────
const io = new Server(httpServer, {
  cors: {
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
    methods: ['GET', 'POST'],
  },
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    if (!origin || isAllowedOrigin(origin, req.headers.host)) return cb(null, true);
    cb('Origin not allowed', false);
  },
  pingTimeout: 3000,
  pingInterval: 5000,
});

// Also attach Socket.io to HTTPS server if available
if (httpsServer) {
  io.attach(httpsServer);
}

app.set('io', io);
registerSocketHandlers(io);

// ── PeerJS server (WebRTC signaling for phone mics) ──────────────────────────
// PeerJS requires HTTPS (WebRTC constraint). Only enable when certs are present.
if (hasCerts) {
  const peerServer = ExpressPeerServer(httpsServer || httpServer, {
    allow_discovery: false,
  });
  app.use('/peerjs', peerServer);

  peerServer.on('connection', (client) => {
    console.log(`📱 Peer connected: ${client.getId()}`);
  });
  peerServer.on('disconnect', (client) => {
    console.log(`📱 Peer disconnected: ${client.getId()}`);
  });
} else {
  console.warn('⚠️  PeerJS disabled — requires HTTPS. Phone mic will not work.');
}

// JSON error handler (malformed body, multer errors, etc.)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode
    || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error('Request error:', err);
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : (err.message || 'Bad request') });
});

// ── Init & start ─────────────────────────────────────────────────────────────
initDb();
startCleanup();
rebuildSongIndex(songsDir);
getYtDlpStatus().then(status => {
  if (status.available) console.log(`🎬 yt-dlp ${status.version} detected`);
  else console.warn(`⚠️  yt-dlp unavailable (${status.error}) — YouTube fallback disabled`);
});

// ── Helper to handle listen errors ──────────────────────────────────────────
function onListenError(err, port) {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${port} is already in use. Kill the old process and try again.`);
  } else {
    console.error(`❌ Failed to listen on port ${port}:`, err);
  }
  process.exit(1);
}

// ── Start servers ───────────────────────────────────────────────────────────
httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
  console.log(`\n🎤 Karaoke server running on http://localhost:${HTTP_PORT}`);
  console.log(`   TV Display → http://localhost:${HTTP_PORT}/display`);
  console.log(`   Mobile     → http://localhost:${HTTP_PORT}/remote`);
  console.log(`   Health     → http://localhost:${HTTP_PORT}/health`);
  console.log(`   Database   → ${DB_PATH}`);
  console.log(`   Songs      → ${songsDir}`);

  if (httpsServer) {
    console.log(`   HTTPS      → https://localhost:${HTTPS_PORT}/display`);
    console.log(`   Mobile     → https://localhost:${HTTPS_PORT}/remote`);
    console.log(`   Mic works  → https://<lan-ip>:${HTTPS_PORT}/remote (phones, one-tap through warning)\n`);
  }
});

httpServer.on('error', (err) => onListenError(err, HTTP_PORT));

if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
    console.log(`🔒 HTTPS ready on port ${HTTPS_PORT} — phone mic available`);
  });
  httpsServer.on('error', (err) => onListenError(err, HTTPS_PORT));
}

// ── Graceful shutdown ──────────────────────────────────────────────────────
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 ${signal} received — shutting down gracefully…`);

  // Notify all connected clients
  io.emit('server:shutdown');

  // In Electron, give clients a brief moment to see the shutdown message
  const closeDelay = IS_ELECTRON ? 500 : 0;

  setTimeout(() => {
    io.close(() => {
      httpServer.close(() => {
        if (httpsServer) {
          httpsServer.close(() => { closeDb(); process.exit(0); });
        } else {
          closeDb();
          process.exit(0);
        }
      });
    });
  }, closeDelay);

  // Force exit after 5 s if something hangs
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
